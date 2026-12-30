/**
 * Unit tests for the campaign and submission money guards (no database):
 *  - the server prices campaigns; the browser's total is ignored
 *  - employers can only touch their own campaigns and submissions
 *  - workers can only submit proof on their own submission, and only proof
 *  - a submission can only be reviewed (and paid) once
 *  - starting a task respects approval, pause, slots and one-attempt rules
 *  - the nightly job only pays submitted proof, in both approval modes
 *  - closing a campaign and rejecting one refund unused money
 */
const chain = (value) => {
  const p = Promise.resolve(value) as Promise<unknown> & Record<string, unknown>;
  p.session = () => p;
  p.sort = () => p;
  p.select = () => p;
  p.lean = () => p;
  return p;
};
const model = () => ({
  findById: jest.fn(),
  findOne: jest.fn(),
  find: jest.fn(),
  findOneAndUpdate: jest.fn(),
  findByIdAndUpdate: jest.fn(),
  updateMany: jest.fn(),
  countDocuments: jest.fn(),
  create: jest.fn(),
  exists: jest.fn(),
});

jest.mock("../models", () => {
  const mk = () => ({
    findById: jest.fn(), findOne: jest.fn(), find: jest.fn(), findOneAndUpdate: jest.fn(),
    findByIdAndUpdate: jest.fn(), updateMany: jest.fn(), updateOne: jest.fn(async () => ({})), countDocuments: jest.fn(), create: jest.fn(), exists: jest.fn(),
  });
  return {
    screeningResultModel: { findOne: jest.fn(() => ({ select: () => ({ lean: async () => null }) })) },
    workerListModel: { findOne: jest.fn(() => ({ select: () => ({ lean: async () => null }) })), find: jest.fn(() => ({ select: () => ({ lean: async () => [] }) })) },
    taskModel: mk(), taskProofModel: mk(), userModel: mk(), advertiserModel: mk(), adminModel: mk(),
    walletModel: mk(), transactionModel: mk(), bonusModel: mk(), referralModel: mk(), settingModel: mk(),
  };
});
jest.mock("mongoose", () => {
  const actual = jest.requireActual("mongoose");
  return Object.assign({}, actual, {
    startSession: jest.fn(async () => ({ withTransaction: async (fn) => fn(), endSession: async () => {} })),
  });
});
jest.mock("../services/advertisers", () => ({ walletBalance: jest.fn() }));
jest.mock("../services/notifications", () => ({ notify: jest.fn() }));
jest.mock("../services/trails", () => ({ create: jest.fn() }));
jest.mock("../services/payments", () => ({ processTaskPayout: jest.fn(), processBulkTaskPayout: jest.fn() }));
jest.mock("../services/rollingJacket", () => ({ recordApproval: jest.fn(), recordRejection: jest.fn() }));
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const M = require("../models");
const payments = require("../services/payments");
const tasks = require("../services/tasks");
const proofs = require("../services/taskProof");

const ADV = "64b0000000000000000000a1";
const OTHER = "64b0000000000000000000a2";
const WORKER = "64b0000000000000000000w1".replace("w", "0");
const TASK = "64b0000000000000000000t1".replace("t", "0");

const baseTask = (over = {}) => ({
  _id: TASK, advertiser_id: ADV, title: "Follow us", category: "Instagram", sub_category: "Follow & Like",
  reward: { amount_per_worker: 20, amount: 460, currency: "NGN" }, slots: { max: 20, used: 3 },
  admin_approval_status: "approved", status: true, completion_status: "Active", is_archived: false,
  approval: { mode: "Self", num_days: 3 }, closed_at: null, refunded_amount: 0,
  toObject() { return this; }, ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  tasks._notifyAdminsTaskCreated = jest.fn();
  tasks._notifyActiveUsers = jest.fn();
  tasks._notifyAdvertiserTaskStarted = jest.fn();
  tasks._notifyAdvertiserTaskRejected = jest.fn();
  proofs._notifyUserSubmissionStatus = jest.fn();
  M.walletModel.findOne.mockReturnValue(chain({ _id: "admin", balance: 1e7 }));
  M.walletModel.findByIdAndUpdate.mockReturnValue(chain({}));
  M.transactionModel.create.mockReturnValue(chain([{}]));
});

const campaign = (over = {}) => ({
  title: "Follow us on Instagram", description: "d", instructions: "1. Follow", category: "Instagram",
  sub_category: "Follow & Like", country: "Nigeria", task_site: "https://x.example", min_duration: "1-5 minutes",
  is_screenshot_required: true, advertiser_id: ADV, approval: { mode: "Self", num_days: 3 },
  reward: { currency: "NGN", amount: 1, amount_per_worker: 20 }, slots: { max: 20 }, ...over,
});

describe("campaign pricing", () => {
  test("charges the server-computed total, not the browser's", async () => {
    M.walletModel.findOneAndUpdate.mockReturnValue(chain({ balance: 1000 }));
    M.taskModel.create.mockResolvedValue([baseTask()]);
    await tasks.create(campaign(), { type: "Advertiser" });
    const [filter, update] = M.walletModel.findOneAndUpdate.mock.calls[0];
    expect(filter.balance).toEqual({ $gte: 464.5 }); // 20 x 20 + 15% fee + 7.5% VAT on the fee
    expect(update).toEqual({ $inc: { balance: -464.5 } });
    const saved = M.taskModel.create.mock.calls[0][0][0].reward;
    expect([saved.fee, saved.vat, saved.vat_rate]).toEqual([60, 4.5, 7.5]);
    expect(M.taskModel.create.mock.calls[0][0][0].admin_approval_status).toBe("pending");
  });
  test("refuses a price below the list minimum", async () => {
    await expect(tasks.create(campaign({ reward: { amount: 1, amount_per_worker: 1 } }), { type: "Advertiser" }))
      .rejects.toThrow("Pay at least 15");
  });
  test("refuses fewer than 10 workers", async () => {
    await expect(tasks.create(campaign({ slots: { max: 3 } }), { type: "Advertiser" })).rejects.toThrow("at least 10 workers");
  });
  test("refuses when the wallet can't cover it, without creating the task", async () => {
    M.walletModel.findOneAndUpdate.mockReturnValue(chain(null));
    await expect(tasks.create(campaign(), { type: "Advertiser" })).rejects.toThrow("Insufficient funds");
    expect(M.taskModel.create).not.toHaveBeenCalled();
  });
});

describe("employer edits", () => {
  test("another employer's campaign looks like it doesn't exist", async () => {
    M.taskModel.findById.mockResolvedValue(baseTask());
    await expect(tasks.update({ id: TASK, title: "x", user: { _id: OTHER, type: "Advertiser" } })).rejects.toThrow("Task not found");
  });
  test("price per worker can't change after posting", async () => {
    M.taskModel.findById.mockResolvedValue(baseTask());
    await expect(tasks.update({ id: TASK, reward: { amount_per_worker: 500 }, user: { _id: ADV, type: "Advertiser" } }))
      .rejects.toThrow("can't change after posting");
  });
  test("adding workers charges rewards plus fee", async () => {
    M.taskModel.findById.mockResolvedValue(baseTask());
    M.walletModel.findOneAndUpdate.mockReturnValue(chain({}));
    M.taskModel.findOneAndUpdate.mockReturnValue(chain({}));
    M.taskModel.findByIdAndUpdate.mockReturnValue(chain(baseTask({ slots: { max: 30, used: 3 } })));
    await tasks.update({ id: TASK, slots: { max: 30 }, user: { _id: ADV, type: "Advertiser" } });
    expect(M.walletModel.findOneAndUpdate.mock.calls[0][1]).toEqual({ $inc: { balance: -230 } }); // 10 x 20 + 15%
  });
});

describe("starting a task", () => {
  beforeEach(() => M.userModel.findById.mockResolvedValue({ _id: WORKER }));
  test("refuses a campaign that is not approved", async () => {
    M.taskModel.findById.mockResolvedValue(baseTask({ admin_approval_status: "pending" }));
    await expect(tasks.start({ task_id: TASK, user_id: WORKER })).rejects.toThrow("not yet approved");
  });
  test("refuses a paused campaign", async () => {
    M.taskModel.findById.mockResolvedValue(baseTask({ status: false }));
    await expect(tasks.start({ task_id: TASK, user_id: WORKER })).rejects.toThrow("not open");
  });
  test("refuses when the atomic slot claim fails (full)", async () => {
    M.taskModel.findById.mockResolvedValue(baseTask());
    M.taskProofModel.findOne.mockReturnValue(chain(null));
    M.taskModel.findOneAndUpdate.mockResolvedValue(null);
    await expect(tasks.start({ task_id: TASK, user_id: WORKER })).rejects.toThrow("filled up");
    expect(M.taskProofModel.create).not.toHaveBeenCalled();
  });
  test("a worker can't take a second slot on a normal task", async () => {
    M.taskModel.findById.mockResolvedValue(baseTask());
    M.taskProofModel.findOne.mockReturnValue(chain({ approval_status: "approved" }));
    await expect(tasks.start({ task_id: TASK, user_id: WORKER })).rejects.toThrow("already done");
    expect(M.taskModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe("submission updates", () => {
  const proof = (over = {}) => ({ _id: "p1", task_id: TASK, user_id: WORKER, approval_status: "pending", submission_progress: "UPLOADED_PROOF", is_archived: false, ...over });

  test("a worker can't touch someone else's submission", async () => {
    M.taskProofModel.findById.mockResolvedValue(proof({ user_id: "someone-else", submission_progress: "STARTED" }));
    await expect(proofs.update({ id: "p1", src: "x", user: { _id: WORKER, type: "User" } })).rejects.toThrow("Record not found");
  });
  test("a worker can't approve their own submission", async () => {
    M.taskProofModel.findById.mockResolvedValue(proof({ submission_progress: "STARTED" }));
    M.taskProofModel.findOneAndUpdate.mockResolvedValue(proof());
    M.taskModel.findByIdAndUpdate.mockResolvedValue({});
    await proofs.update({ id: "p1", src: "img.png", approval_status: "approved", is_approved: true, user: { _id: WORKER, type: "User" } });
    const set = M.taskProofModel.findOneAndUpdate.mock.calls[0][1].$set;
    expect(set.approval_status).toBe("pending");
    expect(set.is_approved).toBeUndefined();
    expect(payments.processTaskPayout).not.toHaveBeenCalled();
  });
  test("an employer can't review a submission on another employer's campaign", async () => {
    M.taskProofModel.findById.mockResolvedValue(proof());
    M.taskModel.findById.mockResolvedValue(baseTask({ advertiser_id: OTHER }));
    await expect(proofs.update({ id: "p1", approval_status: "approved", user: { _id: ADV, type: "Advertiser" } })).rejects.toThrow("Record not found");
    expect(payments.processTaskPayout).not.toHaveBeenCalled();
  });
  test("a submission already being reviewed is not paid again", async () => {
    M.taskProofModel.findById.mockResolvedValue(proof());
    M.taskModel.findById.mockResolvedValue(baseTask());
    M.taskProofModel.findOneAndUpdate.mockResolvedValue(null); // lock not acquired
    await expect(proofs.update({ id: "p1", approval_status: "approved", user: { _id: ADV, type: "Advertiser" } })).rejects.toThrow("not waiting for review");
    expect(payments.processTaskPayout).not.toHaveBeenCalled();
  });
  test("the owner's approval pays exactly once", async () => {
    M.taskProofModel.findById.mockResolvedValue(proof());
    M.taskModel.findById.mockResolvedValue(baseTask());
    M.taskProofModel.findOneAndUpdate.mockResolvedValue(proof());
    M.taskProofModel.findByIdAndUpdate.mockResolvedValue(proof({ approval_status: "approved" }));
    M.userModel.findById.mockResolvedValue({ _id: WORKER });
    await proofs.update({ id: "p1", approval_status: "approved", user: { _id: ADV, type: "Advertiser" } });
    expect(payments.processTaskPayout).toHaveBeenCalledTimes(1);
  });
  test("an unrecognised role is refused", async () => {
    M.taskProofModel.findById.mockResolvedValue(proof());
    await expect(proofs.update({ id: "p1", approval_status: "approved", user: { _id: "x", type: "Admin" } })).rejects.toThrow("can't change");
  });
});

describe("nightly auto-approve", () => {
  test("covers both modes and only submitted proof", async () => {
    const q = { select: () => q, limit: async () => [] };
    M.taskProofModel.find.mockReturnValue(q);
    await tasks.platformAutoApprove();
    const filter = M.taskProofModel.find.mock.calls[0][0];
    expect(filter.approval_status).toBe("pending");
    const proofClause = filter.$and.find((c) => Array.isArray(c.$or) && c.$or.some((o) => o.submission_progress === "UPLOADED_PROOF"));
    expect(proofClause).toBeDefined();
    expect(proofClause.$or).toEqual(expect.arrayContaining([
      { submission_progress: "UPLOADED_PROOF" },
      { src: { $exists: true, $nin: [null, "", {}, []] } },
      { "link_proofs.0": { $exists: true } },
    ]));
  });
});

describe("refunds", () => {
  test("closing refunds unused slots plus their fee, once", async () => {
    M.taskModel.findById.mockResolvedValue(baseTask());
    M.taskModel.findOneAndUpdate.mockResolvedValue(baseTask({ closed_at: new Date() }));
    M.taskProofModel.countDocuments.mockReturnValue(chain(5)); // 5 paid or open of 20
    M.walletModel.findOneAndUpdate.mockReturnValue(chain({}));
    M.taskModel.findByIdAndUpdate.mockReturnValue(chain({}));
    const r = await tasks.closeCampaign({ id: TASK, advertiser_id: ADV });
    expect(r.refunded).toBe(345); // 15 slots x 20 x 1.15
  });
  test("can't close someone else's campaign", async () => {
    M.taskModel.findById.mockResolvedValue(baseTask());
    await expect(tasks.closeCampaign({ id: TASK, advertiser_id: OTHER })).rejects.toThrow("Task not found");
  });
  test("rejecting a pending campaign refunds the employer in full", async () => {
    M.taskModel.findById.mockResolvedValue(baseTask({ admin_approval_status: "pending", slots: { max: 20, used: 0 } }));
    M.taskModel.findOneAndUpdate.mockResolvedValue(baseTask({ admin_approval_status: "rejected", slots: { max: 20, used: 0 } }));
    M.taskProofModel.countDocuments.mockReturnValue(chain(0));
    M.walletModel.findOneAndUpdate.mockReturnValue(chain({}));
    M.taskModel.findByIdAndUpdate.mockReturnValue(chain({}));
    const r = await tasks.adminTaskApproval({ id: TASK, admin_approval_status: "rejected", admin_rejection_reason: "Broken link" });
    expect(r.refunded).toBe(460);
  });
});

describe("UGC campaigns", () => {
  const ugcBrief = {
    product: { name: "Mango Fresh" }, brief: "A natural 30-second video enjoying Mango Fresh, pack clearly shown.",
    messages: ["No added sugar"], style: "testimonial", handling: "reimburse", reimburse_cap: 2000,
    rights: { use: "organic", term: "3_months", territory: "nigeria" }, confirmed: true,
  };
  const ugc = (over = {}) => campaign({ title: "Mango Fresh UGC", category: "UGC", sub_category: "UGC Video", reward: { currency: "NGN", amount: 1, amount_per_worker: 2500 }, slots: { max: 3 }, ugc: ugcBrief, ...over });
  test("must come from the UGC form, with a minimum pay set by the brief", async () => {
    await expect(tasks.create(ugc({ ugc: undefined }), { type: "Advertiser" })).rejects.toThrow("UGC brief form");
    await expect(tasks.create(ugc({ ugc: { ...ugcBrief, rights: { use: "paid_ads", term: "perpetual", territory: "worldwide" } } }), { type: "Advertiser" })).rejects.toThrow("at least ₦");
    await expect(tasks.create(ugc({ slots: { max: 60 } }), { type: "Advertiser" })).rejects.toThrow("1 to 50");
  });
  test("charges pay for every place plus the product money held for purchases", async () => {
    M.walletModel.findOneAndUpdate.mockReturnValue(chain({ balance: 1e6 }));
    M.taskModel.create.mockImplementation(async ([doc]) => [{ ...doc, _id: TASK }]);
    await tasks.create(ugc(), { type: "Advertiser" });
    const created = M.taskModel.create.mock.calls[0][0][0];
    expect(created.ugc).toMatchObject({ template: "ugc", hold: { per: 2000, total: 6000, used: 0, refunded: 0 } });
    expect(created.workflow.steps[0]).toBe("Apply with a pitch");
    expect(created.workflow.requirements.kyc).toBe(true);
    // 3 x 2,500 = 7,500; fee 1,125; VAT 84.38 => 8,709.38, plus 6,000 held.
    const debit = M.walletModel.findOneAndUpdate.mock.calls[0][1].$inc.balance;
    expect(debit).toBe(-14709.38);
  });
  test("UGC jobs can't be started like ordinary tasks", async () => {
    M.taskModel.findById.mockReturnValue(chain(baseTask({ category: "UGC", ugc: { template: "ugc" } })));
    M.userModel.findById.mockReturnValue(chain({ _id: WORKER, kyc: { status: "verified" } }));
    await expect(tasks.start({ task_id: TASK, user_id: WORKER })).rejects.toThrow(/Apply from the campaign/);
  });
});

describe("FMCG campaigns", () => {
  const fm = (sub, over = {}) => campaign({ title: "Mango Fresh shelf check", category: "FMCG", sub_category: sub, reward: { currency: "NGN", amount: 1, amount_per_worker: 600 }, slots: { max: 20 }, fmcg: { brand: "Nectar Foods", product_type: "beverages", products: ["Mango Fresh 1L"], confirmed: true, ...over } });
  test("each task type gets its own proof; store audits need ID-checked workers and can be repeated", async () => {
    M.walletModel.findOneAndUpdate.mockReturnValue(chain({ balance: 1e6 }));
    M.taskModel.create.mockImplementation(async ([doc]) => [{ ...doc, _id: TASK }]);
    await tasks.create(fm("Shelf Check"), { type: "Advertiser" });
    const c = M.taskModel.create.mock.calls[0][0][0];
    expect(c.fmcg.template).toBe("fmcg");
    expect(c.workflow.proof.map((p) => p.key)).toEqual(["location", "outlet", "outlet_type", "in_stock", "facings", "price", "screenshot", "photo_ok"]);
    expect(c.workflow).toMatchObject({ review: "Self", repeat: "multi" });
    expect(c.workflow.requirements.kyc).toBe(true);
  });
  test("tobacco and the general wizard's missing settings are refused", async () => {
    await expect(tasks.create(fm("Shelf Check", { products: ["Cigarettes 20s"] }), { type: "Advertiser" })).rejects.toThrow("Tobacco");
    await expect(tasks.create(campaign({ category: "FMCG", sub_category: "Shelf Check", reward: { amount: 1, amount_per_worker: 500 } }), { type: "Advertiser" })).rejects.toThrow("brand");
  });
});

describe("Account Opening campaigns (employers)", () => {
  const bank = (over = {}) => ({
    bank_name: "Nova Microfinance Bank", link: "https://open.novamfb.example/signup", referral_code: "DH2026",
    min_deposit: 1000, licence_type: "CBN microfinance bank", licence_no: "MFB-0042", authorised: true, self_onboarding: true,
    milestones: [{ rule: "opened_funded", amount: 400 }, { rule: "flag", key: "card", label: "Debit card issued", amount: 100 }], ...over,
  });
  const acct = (over = {}) => campaign({ title: "Open a Nova account", category: "Account Opening", sub_category: "Microfinance bank account", reward: { currency: "NGN", amount: 1, amount_per_worker: 1 }, slots: { max: 20 }, bank: bank(), ...over });
  test("prices each entry at the most a customer can earn and keeps the safety instructions", async () => {
    M.walletModel.findOneAndUpdate.mockReturnValue(chain({ balance: 1e6 }));
    M.taskModel.create.mockImplementation(async ([doc]) => [{ ...doc, _id: TASK }]);
    await tasks.create(acct({ instructions: "Just fill the form for them" }), { type: "Advertiser" });
    const c = M.taskModel.create.mock.calls[0][0][0];
    expect(c.reward.amount_per_worker).toBe(500);
    expect(c.bank).toMatchObject({ template: "bank_account", by_employer: true, provider_type: "Bank", licence_no: "MFB-0042" });
    expect(c.workflow).toMatchObject({ review: "Platform", repeat: "multi" });
    expect(c.instructions).toMatch(/Never type a customer's BVN/);
    expect(c.instructions).not.toMatch(/fill the form for them/);
    expect(c.task_site).toBe("https://open.novamfb.example/signup");
    // 20 x 500 = 10,000; fee 1,500; VAT 112.5
    expect(M.walletModel.findOneAndUpdate.mock.calls[0][1].$inc.balance).toBe(-11612.5);
  });
  test("needs a referral code, a licence, authorisation and self-onboarding", async () => {
    await expect(tasks.create(acct({ bank: bank({ referral_code: "" }) }), { type: "Advertiser" })).rejects.toThrow("referral code");
    await expect(tasks.create(acct({ bank: bank({ licence_type: "" }) }), { type: "Advertiser" })).rejects.toThrow("licence");
    await expect(tasks.create(acct({ bank: bank({ authorised: false }) }), { type: "Advertiser" })).rejects.toThrow("authorised");
    await expect(tasks.create(acct({ bank: bank({ self_onboarding: false }) }), { type: "Advertiser" })).rejects.toThrow("own phones");
    await expect(tasks.create(acct({ bank: bank({ milestones: [{ rule: "opened", amount: 100 }] }) }), { type: "Advertiser" })).rejects.toThrow("at least 300");
  });
  test("closing keeps money for sent entries; settling returns what wasn't earned", async () => {
    const t = baseTask({ category: "Account Opening", reward: { amount_per_worker: 500, amount: 11612.5, spent: 1500, vat_rate: 7.5, currency: "NGN" }, slots: { max: 20, used: 6 }, bank: { template: "bank_account", by_employer: true } });
    M.taskModel.findById.mockResolvedValue(t);
    M.taskModel.findOneAndUpdate.mockResolvedValue({ ...t, closed_at: new Date() });
    M.taskProofModel.countDocuments.mockReturnValue(chain(6));
    M.walletModel.findOneAndUpdate.mockReturnValue(chain({}));
    M.taskModel.findByIdAndUpdate.mockReturnValue(chain({}));
    const r = await tasks.closeCampaign({ id: TASK, advertiser_id: ADV });
    expect(r.refunded).toBe(8128.75); // 14 unused x 500 + fee + VAT
    expect(M.taskModel.updateOne).toHaveBeenCalledWith({ _id: TASK }, { $set: { "bank.kept_entries": 6 } }, expect.anything());
    // Settle: 6 kept x 500 = 3,000; 1,500 paid; 1,500 left + fee 225 + VAT 16.88
    const closed: Record<string, unknown> = { ...t, closed_at: new Date(Date.now() - 2 * 86400000), refunded_amount: 8128.75, bank: { ...((t as Record<string, unknown>).bank as Record<string, unknown>), kept_entries: 6, settled_at: null } };
    M.taskModel.findById.mockResolvedValue(closed);
    M.taskProofModel.countDocuments.mockReturnValue(chain(2));
    await expect(tasks.settleAccountOpening({ id: TASK, advertiser_id: ADV })).rejects.toThrow("still waiting");
    M.taskProofModel.countDocuments.mockReturnValue(chain(0));
    M.taskModel.findOneAndUpdate.mockResolvedValue({ ...closed, bank: { ...(closed.bank as Record<string, unknown>), settled_at: new Date() } });
    const s = await tasks.settleAccountOpening({ id: TASK, advertiser_id: ADV });
    expect(s.refunded).toBe(1741.88);
  });
});

describe("bundles: Account Opening then a closed review", () => {
  const bundles = require("../services/bundles");
  const BUNDLE = require("../utils/bundleKey");
  const bank = { bank_name: "Nova Microfinance Bank", link: "https://open.novamfb.example/signup", referral_code: "DH2026", min_deposit: 1000, licence_type: "CBN microfinance bank", licence_no: "MFB-0042", authorised: true, self_onboarding: true, milestones: [{ rule: "opened_funded", amount: 400 }] };
  const items = (n = 10) => [
    campaign({ title: "Open a Nova account", category: "Account Opening", sub_category: "Microfinance bank account", slots: { max: n }, bank }),
    campaign({ title: "Review the Nova app", category: "Review", sub_category: "Google Review", review_type: "Closed", closed_review_options: Array.from({ length: n }, (_, i) => `Review text ${i + 1}`), reward: { currency: "NGN", amount: 1, amount_per_worker: 100 }, slots: { max: n } }),
  ];
  test("the review step gets the own-account rule and the steps their order", async () => {
    M.walletModel.findOne.mockReturnValue(chain({ balance: 1e6 }));
    const made = [];
    const svc = { create: jest.fn(async (p) => { made.push(p); return { _id: "t" + made.length }; }), closeCampaign: jest.fn() };
    const r = await bundles.launch({ advertiser_id: ADV, items: items() }, { type: "Advertiser" }, null, svc);
    expect(r.created).toHaveLength(2);
    expect(made[0][BUNDLE]).toMatchObject({ step: 0, rule: null });
    expect(made[1][BUNDLE]).toMatchObject({ step: 1, rule: "own_account" });
  });
  test("a closed review needs a text for every worker, and a failed step undoes the bundle", async () => {
    M.walletModel.findOne.mockReturnValue(chain({ balance: 1e6 }));
    const short: Array<Record<string, unknown>> = items(); short[1].closed_review_options = ["only one"];
    await expect(bundles.launch({ advertiser_id: ADV, items: short }, {}, null, {})).rejects.toThrow("one review per worker");
    const svc = { create: jest.fn().mockResolvedValueOnce({ _id: "t1" }).mockRejectedValueOnce(new Error("Policy")), closeCampaign: jest.fn(async () => ({})) };
    const r = await bundles.launch({ advertiser_id: ADV, items: items() }, {}, null, svc);
    expect(r.created).toEqual([]);
    expect(svc.closeCampaign).toHaveBeenCalledWith({ id: "t1", advertiser_id: ADV, system: true });
  });
  test("employers can't set bundle steps themselves", async () => {
    M.walletModel.findOneAndUpdate.mockReturnValue(chain({ balance: 1e6 }));
    M.taskModel.create.mockImplementation(async ([doc]) => [{ ...doc, _id: TASK }]);
    await tasks.create(campaign({ bundle_id: "BND-X", bundle_step: 1, bundle_rule: "after" }), { type: "Advertiser" });
    const c = M.taskModel.create.mock.calls[0][0][0];
    expect(c.bundle_id).toBeUndefined();
    expect(c.bundle_rule).toBeUndefined();
  });
  test("the review opens only after the worker's own account is confirmed", async () => {
    const review = { _id: TASK, bundle_id: "BND-1", bundle_step: 1, bundle_rule: "own_account", title: "Review" };
    M.taskModel.findOne.mockReturnValue(chain({ _id: "acct", title: "Open a Nova account", bank: { bank_name: "Nova" } }));
    const user = { _id: WORKER, first_name: "Ada", last_name: "Okafor" };
    M.taskProofModel.find.mockReturnValue(chain([{ src: { customer_name: "Bola Ade" } }]));
    await expect(tasks._checkBundleStep(review, user)).rejects.toThrow("in your own name");
    M.taskProofModel.find.mockReturnValue(chain([{ src: { customer_name: "OKAFOR Ada Chioma" } }]));
    await expect(tasks._checkBundleStep(review, user)).resolves.toBeUndefined();
  });
});

describe("bundles: email sign-up then a closed review", () => {
  const bundles = require("../services/bundles");
  const BUNDLE = require("../utils/bundleKey");
  const review = (n = 10) => campaign({ title: "Review Nectar", category: "Review", sub_category: "Google Review", review_type: "Closed", closed_review_options: Array.from({ length: n }, (_, i) => `Review ${i + 1}`), reward: { currency: "NGN", amount: 1, amount_per_worker: 100 }, slots: { max: n } });
  const signup = campaign({ title: "Join Nectar Club", category: "Sign Up", sub_category: "Quick Email Sign Up", reward: { currency: "NGN", amount: 1, amount_per_worker: 50 }, slots: { max: 10 } });
  test("the review after an email sign-up gets the own-email rule", async () => {
    M.walletModel.findOne.mockReturnValue(chain({ balance: 1e6 }));
    const made = [];
    const svc = { create: jest.fn(async (p) => { made.push(p); return { _id: "t" + made.length }; }), closeCampaign: jest.fn() };
    await bundles.launch({ advertiser_id: ADV, items: [signup, review()] }, {}, null, svc);
    expect(made[1][BUNDLE]).toMatchObject({ step: 1, rule: "own_email" });
  });
  test("a closed review can't follow other steps or come first", async () => {
    M.walletModel.findOne.mockReturnValue(chain({ balance: 1e6 }));
    await expect(bundles.launch({ advertiser_id: ADV, items: [campaign(), review()] }, {}, null, {})).rejects.toThrow("straight after an Account Opening or an email sign-up");
    await expect(bundles.launch({ advertiser_id: ADV, items: [review(), signup] }, {}, null, {})).rejects.toThrow("can't be the first step");
    const kyc = { ...signup, sub_category: "Sign Up & Submit KYC", reward: { currency: "NGN", amount: 1, amount_per_worker: 200 } };
    await expect(bundles.launch({ advertiser_id: ADV, items: [kyc, review()] }, {}, null, {})).rejects.toThrow("email sign-up");
  });
  test("the review opens only after an approved sign-up with the worker's own email", async () => {
    const step = { _id: TASK, bundle_id: "BND-2", bundle_step: 1, bundle_rule: "own_email", title: "Review" };
    M.taskModel.findOne.mockReturnValue(chain({ _id: "su", title: "Join Nectar Club" }));
    const user = { _id: WORKER, email: "Ada@Example.com" };
    M.taskProofModel.find.mockReturnValue(chain([{ src: { email_used_to_sign_up: "fresh.account@example.com" } }]));
    await expect(tasks._checkBundleStep(step, user)).rejects.toThrow("with your own email");
    M.taskProofModel.find.mockReturnValue(chain([{ src: { email_used_to_sign_up: "ada@example.com" } }]));
    await expect(tasks._checkBundleStep(step, user)).resolves.toBeUndefined();
  });
});
