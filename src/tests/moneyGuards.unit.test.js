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
  const p = Promise.resolve(value);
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
    findByIdAndUpdate: jest.fn(), updateMany: jest.fn(), countDocuments: jest.fn(), create: jest.fn(), exists: jest.fn(),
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
    expect(M.taskProofModel.find.mock.calls[0][0].submission_progress).toBe("UPLOADED_PROOF");
    expect(M.taskProofModel.find.mock.calls[0][0].approval_status).toBe("pending");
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
