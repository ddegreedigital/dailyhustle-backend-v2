/**
 * Second approval for Special Task budgets, payout hold for new workers,
 * cross-worker fraud flags, and staff roles made by a Super Admin.
 */
const chain = (value: any) => { const p: any = Promise.resolve(value); p.session = () => p; p.sort = () => p; p.select = () => p; p.lean = () => p; p.limit = () => p; p.populate = () => p; return p; };
jest.mock("../models", () => {
  const mk = () => ({
    findById: jest.fn(), findOne: jest.fn(), find: jest.fn(), findOneAndUpdate: jest.fn(), findByIdAndUpdate: jest.fn(),
    updateMany: jest.fn(async () => ({ modifiedCount: 0 })), updateOne: jest.fn(async () => ({})), countDocuments: jest.fn(async () => 0), create: jest.fn(),
    exists: jest.fn(), distinct: jest.fn(async () => []), aggregate: jest.fn(async () => []), deleteOne: jest.fn(async () => ({})),
  });
  return {
    screeningResultModel: { findOne: jest.fn(() => ({ select: () => ({ lean: async () => null }) })) },
    workerListModel: { findOne: jest.fn(() => ({ select: () => ({ lean: async () => null }) })), find: jest.fn(() => ({ select: () => ({ lean: async () => [] }) })) },
    taskModel: mk(), taskProofModel: mk(), userModel: mk(), advertiserModel: mk(), adminModel: mk(), adminRoleModel: mk(),
    walletModel: mk(), transactionModel: mk(), bonusModel: mk(), referralModel: mk(), settingModel: mk(), proofImageModel: mk(), platformFundingModel: mk(), reconciliationModel: mk(),
  };
});
jest.mock("mongoose", () => {
  const actual = jest.requireActual("mongoose");
  return Object.assign({}, actual, { startSession: jest.fn(async () => ({ withTransaction: async (fn) => fn(), endSession: async () => {} })) });
});
jest.mock("../services/advertisers", () => ({ walletBalance: jest.fn() }));
jest.mock("../services/notifications", () => ({ notify: jest.fn() }));
jest.mock("../services/trails", () => ({ create: jest.fn() }));
jest.mock("../services/payments", () => ({ processTaskPayout: jest.fn(async () => {}), processBulkTaskPayout: jest.fn(async (docs) => ({ paidCount: docs.length, totalPaid: docs.length * 200 })) }));
jest.mock("../services/rollingJacket", () => ({ recordApproval: jest.fn(), recordRejection: jest.fn() }));
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const M = require("../models");
const payments = require("../services/payments");
const tasks = require("../services/tasks");
const proofs = require("../services/taskProof");
const hold = require("../services/payoutHold");
const spendRules = require("../utils/spendRules");
const adminRoles = require("../utils/adminRoles");
const store = require("../services/adminRolesStore");

const ID = (n) => `64b${String(n).padStart(21, "0")}`;
const ADV = ID(1), TASK = ID(2), W1 = ID(3), W2 = ID(4), ADA = ID(5), BAYO = ID(6);
const staff = (id, first) => ({ _id: id, type: "Admin", first_name: first, last_name: "Staff" });
const special = (over = {}) => ({
  title: "Download Nova app and sign up", description: "Download the Nova app and make an account.", instructions: "1. Open the link 2. Install 3. Sign up",
  category: "Bank App Download (Special)", sub_category: "Mobile App Download", country: "Nigeria", task_site: "https://nova.example", min_duration: "5-10 minutes",
  is_screenshot_required: true, advertiser_id: ADV, approval: { mode: "Platform", num_days: 3 },
  reward: { currency: "NGN", amount: 1, amount_per_worker: 200 }, slots: { max: 100 }, ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  spendRules.reset();
  tasks._notifyActiveUsers = jest.fn();
  tasks._notifyAdminsTaskCreated = jest.fn();
  proofs._notifyUserSubmissionStatus = jest.fn();
  M.walletModel.findOne.mockReturnValue(chain({ _id: "admin", balance: 1e7 }));
  M.taskModel.aggregate.mockResolvedValue([]);
  M.taskModel.find.mockReturnValue(chain([]));
  M.taskProofModel.aggregate.mockResolvedValue([]);
  M.platformFundingModel.aggregate.mockResolvedValue([]);
  M.taskModel.create.mockImplementation(async (p) => ({ _id: TASK, ...p }));
  adminRoles.setCustom([]);
});

describe("Second approval for Special Task budgets", () => {
  test("a budget above the limit waits for a second approval and workers aren't told yet", async () => {
    const doc = await tasks.create(special({ slots: { max: 600 } }), staff(ADA, "Ada")); // ₦120,000 > ₦100,000
    expect(doc.admin_approval_status).toBe("pending");
    expect(doc.spend_approval).toMatchObject({ status: "waiting", budget: 120000, over: 100000, requested_by: ADA });
    expect(tasks._notifyActiveUsers).not.toHaveBeenCalled();
  });
  test("a budget at or under the limit goes live at once", async () => {
    const doc = await tasks.create(special({ slots: { max: 500 } }), staff(ADA, "Ada")); // ₦100,000
    expect(doc.admin_approval_status).toBe("approved");
    expect(doc.spend_approval.status).toBe("not_needed");
    expect(tasks._notifyActiveUsers).toHaveBeenCalled();
  });
  test("limit 0 means every Special Task needs a second approval", async () => {
    spendRules.set({ second_approval_over: 0 });
    expect((await tasks.create(special({ slots: { max: 1 } }), staff(ADA, "Ada"))).spend_approval.status).toBe("waiting");
  });
  test("DailyHustle's wallet must cover the task on top of what live tasks may still pay", async () => {
    M.walletModel.findOne.mockReturnValue(chain({ balance: 150000 }));
    // An employer campaign still owes ₦60,000 and a Special Task ₦40,000: ₦50,000 is free.
    M.taskModel.find.mockReturnValue(chain([{ _id: ID(90), slots: { max: 300 }, reward: { amount_per_worker: 200 } }, { _id: ID(91), slots: { max: 200 }, reward: { amount_per_worker: 200 }, is_admin_created: true }]));
    await expect(tasks.create(special({ slots: { max: 300 } }), staff(ADA, "Ada"))).rejects.toThrow("₦50,000 is free and this task needs ₦60,000");
    expect(M.taskModel.create).not.toHaveBeenCalled();
  });
  test("the creator can't approve their own task", async () => {
    M.taskModel.findById.mockReturnValue(chain({ _id: TASK, title: "T", reward: { amount: 120000 }, spend_approval: { status: "waiting", requested_by: ADA } }));
    await expect(tasks.decideSpend({ id: TASK, decision: "approved" }, staff(ADA, "Ada"))).rejects.toThrow("another staff member must approve it");
    expect(M.taskModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
  test("another staff member approves: live, recorded, workers told", async () => {
    M.taskModel.findById.mockReturnValue(chain({ _id: TASK, title: "T", reward: { amount: 120000 }, spend_approval: { status: "waiting", requested_by: ADA } }));
    M.taskModel.findOneAndUpdate.mockResolvedValue({ _id: TASK, title: "T", admin_approval_status: "approved" });
    const r = await tasks.decideSpend({ id: TASK, decision: "approved" }, staff(BAYO, "Bayo"));
    const [q, upd] = M.taskModel.findOneAndUpdate.mock.calls[0];
    expect(q).toMatchObject({ "spend_approval.status": "waiting", "spend_approval.requested_by": { $ne: BAYO } });
    expect(upd.$set).toMatchObject({ admin_approval_status: "approved", "spend_approval.status": "approved", "spend_approval.decided_by": BAYO, "spend_approval.decided_by_name": "Bayo Staff" });
    expect(r.decision).toBe("approved");
    expect(tasks._notifyActiveUsers).toHaveBeenCalled();
  });
  test("rejecting needs a reason; the wallet is re-checked on approval", async () => {
    M.taskModel.findById.mockReturnValue(chain({ _id: TASK, title: "T", reward: { amount: 120000 }, spend_approval: { status: "waiting", requested_by: ADA } }));
    await expect(tasks.decideSpend({ id: TASK, decision: "rejected", reason: "" }, staff(BAYO, "Bayo"))).rejects.toThrow("Say why");
    M.walletModel.findOne.mockReturnValue(chain({ balance: 1000 }));
    await expect(tasks.decideSpend({ id: TASK, decision: "approved" }, staff(BAYO, "Bayo"))).rejects.toThrow("can't cover this");
  });
  test("a rejected budget can be fixed and sent again; the sender then can't approve it", async () => {
    M.taskModel.findById.mockReturnValue(chain({ _id: TASK, title: "T", is_admin_created: true, reward: { amount: 120000 }, spend_approval: { status: "rejected", requested_by: ADA, reason: "Too many places" } }));
    M.taskModel.findOneAndUpdate.mockResolvedValue({ _id: TASK, title: "T" });
    const r = await tasks.resubmitSpend({ id: TASK, note: "Cut places to 120" }, staff(BAYO, "Bayo"));
    const [q, upd] = M.taskModel.findOneAndUpdate.mock.calls[0];
    expect(q).toMatchObject({ "spend_approval.status": "rejected" });
    expect(upd.$set.spend_approval).toMatchObject({ status: "waiting", requested_by: BAYO, previous_reason: "Too many places", note: "Cut places to 120", resubmitted: true });
    expect(upd.$set.admin_approval_status).toBe("pending");
    expect(r.status).toBe("waiting");
    M.taskModel.findById.mockReturnValue(chain({ _id: TASK, title: "T", reward: { amount: 120000 }, spend_approval: { status: "waiting", requested_by: BAYO } }));
    await expect(tasks.decideSpend({ id: TASK, decision: "approved" }, staff(BAYO, "Bayo"))).rejects.toThrow("another staff member must approve it");
  });
  test("two people deciding at once: the second gets a clear message", async () => {
    M.taskModel.findById.mockReturnValue(chain({ _id: TASK, title: "T", reward: { amount: 120000 }, spend_approval: { status: "waiting", requested_by: ADA } }));
    M.taskModel.findOneAndUpdate.mockResolvedValue(null);
    await expect(tasks.decideSpend({ id: TASK, decision: "approved" }, staff(BAYO, "Bayo"))).rejects.toThrow("Someone else has just decided");
  });
  test("the limits are checked when saved", () => {
    expect(() => spendRules.check("hold_days", 0)).toThrow("from 1 to 14");
    expect(() => spendRules.check("second_approval_over", -5)).toThrow();
    expect(spendRules.check("hold_first", 5)).toBe(5);
  });
});

describe("Payout hold for new workers", () => {
  const task = { _id: TASK, is_admin_created: true, category: "Bank App Download (Special)", reward: { amount_per_worker: 200 }, advertiser_id: ADV };
  test("a new worker's first entries are held; an experienced worker is paid now", async () => {
    M.taskProofModel.countDocuments.mockResolvedValueOnce(1);
    expect(await hold.decide(task, { user_id: W1 })).toMatchObject({ payout_held: true });
    M.taskProofModel.countDocuments.mockResolvedValueOnce(3);
    expect(await hold.decide(task, { user_id: W2 })).toBeNull();
  });
  test("employer campaigns: a new worker's first payouts are held too (clawback window); off when set to 0", async () => {
    M.taskProofModel.countDocuments.mockResolvedValue(2);
    expect(await hold.decide({ ...task, is_admin_created: false }, { user_id: W1 })).toMatchObject({ payout_held: true });
    M.taskProofModel.countDocuments.mockResolvedValue(5);
    expect(await hold.decide({ ...task, is_admin_created: false }, { user_id: W1 })).toBeNull();
    spendRules.set({ hold_campaigns_first: 0 });
    M.taskProofModel.countDocuments.mockResolvedValue(0);
    expect(await hold.decide({ ...task, is_admin_created: false }, { user_id: W1 })).toBeNull();
    spendRules.set({ hold_campaigns_first: 5 });
  });
  test("not held: Account Opening, or hold switched off", async () => {
    expect(await hold.decide({ ...task, bank: { template: "bank_account" } }, { user_id: W1 })).toBeNull();
    spendRules.set({ hold_first: 0 });
    expect(await hold.decide(task, { user_id: W1 })).toBeNull();
  });
  test("in a batch, a new worker's entries count up: first 3 held, the rest paid", async () => {
    M.taskProofModel.countDocuments.mockResolvedValue(0);
    const docs = [1, 2, 3, 4, 5].map((n) => ({ _id: ID(n + 10), user_id: W1 }));
    const held = await hold.decideMany(task, docs);
    expect([...held]).toEqual([ID(11), ID(12), ID(13)]);
  });
  test("approving a held entry marks it approved but pays nothing yet", async () => {
    M.taskProofModel.findById.mockResolvedValue({ _id: ID(20), task_id: TASK, user_id: W1, approval_status: "pending", advertiser_approval_status: "pending", submission_progress: "UPLOADED_PROOF" });
    M.taskModel.findById.mockResolvedValue({ ...task, advertiser_id: { toString: () => ADV } });
    M.taskProofModel.findOneAndUpdate.mockResolvedValue({ _id: ID(20), task_id: TASK, user_id: W1 });
    M.taskProofModel.findByIdAndUpdate.mockResolvedValue({ _id: ID(20), task_id: TASK, user_id: W1, approval_status: "approved" });
    M.taskProofModel.countDocuments.mockResolvedValue(0);
    await proofs.update({ id: ID(20), approval_status: "approved", user: { _id: BAYO, type: "system" } }).catch(() => {});
    expect(payments.processTaskPayout).not.toHaveBeenCalled();
    const set = M.taskProofModel.findByIdAndUpdate.mock.calls.map((c) => c[1] && c[1].$set).find((x) => x && x.approval_status === "approved");
    expect(set).toMatchObject({ payout_held: true });
  });
  test("release pays once: claimed first, then paid as if not yet approved", async () => {
    M.taskProofModel.findOneAndUpdate.mockReturnValueOnce(chain({ _id: ID(21), task_id: TASK, user_id: W1, approval_status: "approved" })).mockReturnValueOnce(chain(null));
    expect(await hold.releaseOne(ID(21), payments)).toBe(true);
    expect(payments.processTaskPayout.mock.calls[0][0]).toMatchObject({ user_id: W1, approval_status: "pending", advertiser_approval_status: "pending" });
    expect(M.taskProofModel.findOneAndUpdate.mock.calls[0][0]).toMatchObject({ payout_held: true });
    expect(await hold.releaseOne(ID(21), payments)).toBe(false);
    expect(payments.processTaskPayout).toHaveBeenCalledTimes(1);
  });
  test("a failed payout goes back to held", async () => {
    M.taskProofModel.findOneAndUpdate.mockReturnValueOnce(chain({ _id: ID(22), task_id: TASK, user_id: W1 }));
    payments.processTaskPayout.mockRejectedValueOnce(new Error("Insufficient admin wallet balance"));
    await expect(hold.releaseOne(ID(22), payments)).rejects.toThrow("Insufficient");
    expect(M.taskProofModel.updateOne).toHaveBeenCalledWith({ _id: ID(22) }, { $set: { payout_held: true, payout_releasing: false } });
  });
  test("stopping a held payout needs a reason, rejects the entry and frees its place", async () => {
    await expect(hold.stop({ task_id: TASK, ids: [ID(23)], reason: "" }, staff(BAYO, "Bayo"))).rejects.toThrow("Give the worker a reason");
    M.taskProofModel.updateMany.mockResolvedValueOnce({ modifiedCount: 1 });
    const r = await hold.stop({ task_id: TASK, ids: [ID(23)], reason: "Same customer as another worker" }, staff(BAYO, "Bayo"));
    expect(r.stopped).toBe(1);
    const [q, upd] = M.taskProofModel.updateMany.mock.calls[0];
    expect(q).toMatchObject({ payout_held: true, task_id: TASK });
    expect(upd.$set).toMatchObject({ approval_status: "rejected", payout_held: false });
    expect(M.taskModel.updateOne.mock.calls[0][1]).toEqual({ $inc: { "slots.used": -1 } });
  });
});

describe("Fraud flags across workers", () => {
  const rows = (list) => list.map(([id, user, key, mins]) => ({ _id: id, user_id: { _id: user }, entry_key: key, src: {}, createdAt: new Date(Date.UTC(2026, 11, 23, 9, mins)) }));
  test("same customer sent by two workers is flagged on both", async () => {
    const f = await tasks._entryRiskFlags(rows([[ID(30), W1, "k1", 0], [ID(31), W2, "k1", 5], [ID(32), W2, "k2", 6]]));
    expect(f.get(ID(30))).toContain("Same customer as another worker's entry");
    expect(f.get(ID(31))).toContain("Same customer as another worker's entry");
    expect(f.get(ID(32))).toBeUndefined();
  });
  test("too many entries in 10 minutes is flagged", async () => {
    spendRules.set({ fast_entries: 3 });
    const f = await tasks._entryRiskFlags(rows([0, 1, 2, 3].map((m) => [ID(40 + m), W1, `k${m}`, m])));
    expect(f.get(ID(43))).toContain("More than 3 entries in 10 minutes");
    const slow = await tasks._entryRiskFlags(rows([0, 11, 22, 33].map((m, i) => [ID(50 + i), W1, `s${i}`, m])));
    expect(slow.size).toBe(0);
  });
});

describe("Staff roles made by a Super Admin", () => {
  test("a made role can only do what it was given, always can view, never manages staff", () => {
    adminRoles.setCustom([{ name: "Payout desk", permissions: ["view", "spend.approve", "staff.manage"] }]);
    expect(adminRoles.can("Payout desk", "spend.approve")).toBe(true);
    expect(adminRoles.can("Payout desk", "staff.manage")).toBe(false);
    expect(adminRoles.can("Payout desk", "finance.manage")).toBe(false);
    expect(adminRoles.can("Gone role", "view")).toBe(false);
  });
  test("new routes need the right permission", () => {
    expect(adminRoles.required("POST", "/api/v1/admin/roles")).toBe("staff.manage");
    expect(adminRoles.required("POST", `/api/v1/tasks/${TASK}/spend-approval/admins`)).toBe("spend.approve");
    expect(adminRoles.required("GET", "/api/v1/tasks/spend-approvals/admins")).toBe("view");
    expect(adminRoles.required("POST", `/api/v1/tasks/${TASK}/entries/release/admins`)).toBe("spend.approve");
    expect(adminRoles.required("POST", `/api/v1/tasks/${TASK}/entries/review/admins`)).toBe("tasks.review");
  });
  test("create: view is added, built-in names and staff.manage refused, duplicates refused", async () => {
    M.adminRoleModel.countDocuments.mockResolvedValue(0);
    M.adminRoleModel.findOne.mockResolvedValueOnce(null);
    M.adminRoleModel.create.mockImplementation(async (d) => d);
    M.adminRoleModel.find.mockReturnValue(chain([]));
    const r = await store.create({ name: "  Payout   desk ", description: "Second approvals", permissions: ["spend.approve"] }, staff(ADA, "Ada"));
    expect(r).toMatchObject({ name: "Payout desk", permissions: ["view", "spend.approve"] });
    expect(M.adminRoleModel.create.mock.calls[0][0].key).toBe("payout desk");
    await expect(store.create({ name: "finance", permissions: ["export"] })).rejects.toThrow("built-in role");
    await expect(store.create({ name: "Boss", permissions: ["staff.manage"] })).rejects.toThrow("Only the Super Admin role");
    await expect(store.create({ name: "Looker", permissions: ["view"] })).rejects.toThrow("at least one thing");
    M.adminRoleModel.findOne.mockResolvedValueOnce({ name: "Payout desk" });
    await expect(store.create({ name: "PAYOUT DESK", permissions: ["export"] })).rejects.toThrow("already exists");
  });
  test("built-in roles can't be changed or deleted; a role in use can't be deleted", async () => {
    await expect(store.update("Admin", { permissions: ["view", "export"] })).rejects.toThrow("Built-in roles can't be changed");
    await expect(store.remove("Finance")).rejects.toThrow("can't be deleted");
    M.adminRoleModel.findOne.mockResolvedValueOnce({ _id: "r1", name: "Payout desk" });
    M.adminModel.countDocuments.mockResolvedValueOnce(2);
    await expect(store.remove("Payout desk")).rejects.toThrow("2 staff members still have this role");
  });
  test("renaming a role moves its staff to the new name", async () => {
    M.adminRoleModel.findOne.mockResolvedValueOnce({ _id: "r1", name: "Payout desk", description: "", permissions: ["view", "spend.approve"] }).mockResolvedValueOnce(null);
    M.adminModel.updateMany.mockResolvedValueOnce({ modifiedCount: 2 });
    M.adminRoleModel.find.mockReturnValue(chain([{ name: "Payouts", permissions: ["view", "spend.approve"] }]));
    const r = await store.update("Payout desk", { name: "Payouts" }, staff(ADA, "Ada"));
    expect(M.adminModel.updateMany).toHaveBeenCalledWith({ role: "Payout desk" }, { $set: { role: "Payouts" } });
    expect(r.moved).toBe(2);
    expect(adminRoles.can("Payouts", "spend.approve")).toBe(true);
  });
});

describe("No way round the second approval", () => {
  test("the normal campaign Approve button can't put a waiting task live", async () => {
    M.taskModel.findById.mockResolvedValue({ _id: TASK, admin_approval_status: "pending", spend_approval: { status: "waiting" } });
    await expect(tasks.adminTaskApproval({ id: TASK, admin_approval_status: "approved" })).rejects.toThrow("waiting for a second approval");
  });
  test("editing can't raise a budget past what was approved; the stored budget follows the edit", async () => {
    const doc = { _id: TASK, is_admin_created: true, category: "Bank App Download (Special)", reward: { amount_per_worker: 200, amount: 80000, spent: 0 }, slots: { max: 400, used: 10 }, spend_approval: { status: "not_needed" } };
    M.taskModel.findById.mockReturnValue(chain(doc));
    await expect(tasks.adminUpdate({ id: TASK, slots: { max: 600 } })).rejects.toThrow("needs a second approval");
    M.taskModel.findByIdAndUpdate.mockReturnValue(chain({ _id: TASK }));
    await tasks.adminUpdate({ id: TASK, slots: { max: 450 } }).catch(() => {});
    const set = M.taskModel.findByIdAndUpdate.mock.calls[0][1].$set;
    expect(set).toMatchObject({ "slots.max": 450, "reward.amount": 90000 });
  });
});

test("held entries count towards the first N, so the 4th entry is paid even while 3 are still held", async () => {
  const task = { _id: ID(2), is_admin_created: true, category: "Bank App Download (Special)" };
  M.taskProofModel.countDocuments.mockResolvedValueOnce(3);
  expect(await hold.decide(task, { user_id: ID(3) })).toBeNull();
  expect(M.taskProofModel.countDocuments.mock.calls[0][0]).not.toHaveProperty("payout_held");
});
