/**
 * Second money audit (24 Dec 2026):
 *  - a faked or replayed Paystack "charge.success" credits nothing
 *  - a submission is paid once, and never beyond its campaign's own money
 *  - withdrawals Paystack hasn't confirmed are settled by asking Paystack
 *  - a closed campaign returns money kept for work that was later rejected
 */
const chain = (v: unknown) => {
  const p = Promise.resolve(v) as Promise<unknown> & Record<string, () => unknown>;
  p.session = () => p; p.select = () => p; p.lean = () => p; p.sort = () => p; p.limit = () => p;
  return p;
};
jest.mock("../models", () => {
  const mk = () => ({
    findById: jest.fn(), findOne: jest.fn(), find: jest.fn(), findOneAndUpdate: jest.fn(), findByIdAndUpdate: jest.fn(),
    updateOne: jest.fn(async () => ({})), updateMany: jest.fn(async () => ({})), countDocuments: jest.fn(async () => 0), create: jest.fn(async (d: unknown) => d),
    exists: jest.fn(async () => null), aggregate: jest.fn(async () => []), insertMany: jest.fn(async () => []),
  });
  return {
    taskModel: mk(), taskProofModel: mk(), userModel: mk(), advertiserModel: mk(), adminModel: mk(), walletModel: mk(), transactionModel: mk(),
    bonusModel: mk(), referralModel: mk(), settingModel: mk(), platformFundingModel: mk(), platformRewardModel: mk(), proofImageModel: mk(), notificationModel: mk(),
    screeningResultModel: { findOne: jest.fn(() => ({ select: () => ({ lean: async () => null }) })) },
    workerListModel: { findOne: jest.fn(() => ({ select: () => ({ lean: async () => null }) })), find: jest.fn(() => ({ select: () => ({ lean: async () => [] }) })) },
  };
});
const session = () => ({ withTransaction: async (fn: () => Promise<unknown>) => fn(), endSession: async () => {}, startTransaction: () => {}, commitTransaction: async () => {}, abortTransaction: async () => {}, inTransaction: () => true });
jest.mock("mongoose", () => {
  const actual = jest.requireActual("mongoose");
  return Object.assign({}, actual, { startSession: jest.fn(async () => session()) });
});
jest.mock("../thirdParty/paystack", () => ({ verifyTransaction: jest.fn(), verifyTransfer: jest.fn(), initiateTransfer: jest.fn() }));
jest.mock("../services/referrals", () => ({ awardTaskLinkReward: jest.fn(async () => null), awardReferralPoints: jest.fn(async () => null) }));
jest.mock("../services/notifications", () => ({ notify: jest.fn() }));
jest.mock("../services/trails", () => ({ create: jest.fn() }));
jest.mock("../services/advertisers", () => ({ walletBalance: jest.fn() }));
jest.mock("../services/rollingJacket", () => ({ recordApproval: jest.fn(), recordRejection: jest.fn() }));
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const M = require("../models");
const paystack = require("../thirdParty/paystack");
const payments = require("../services/payments");
const mongoose = require("mongoose");
const ID = (n: number) => new mongoose.Types.ObjectId(String(n).padStart(24, "0"));

beforeEach(() => { jest.clearAllMocks(); M.transactionModel.create.mockImplementation(async (d: unknown) => d); });

describe("Paystack messages are checked with Paystack", () => {
  test("a faked charge.success that Paystack doesn't confirm credits nothing", async () => {
    M.transactionModel.findOne.mockResolvedValue({ _id: ID(1), reference: "DH_1", amount: 1000000, status: "pending", advertiser_id: ID(2), description: "wallet_funding" });
    paystack.verifyTransaction.mockResolvedValue({ status: true, data: { status: "abandoned" } });
    const r = await payments.handleWebhook({ event: "charge.success", data: { reference: "DH_1", amount: 100000000, currency: "NGN" } }, "sig", null);
    expect(r.message).toBe("Not confirmed");
    expect(M.walletModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(M.walletModel.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  test("the amount credited is Paystack's verified amount, not the message's", async () => {
    M.transactionModel.findOne.mockResolvedValue({ _id: ID(1), reference: "DH_2", amount: 50000, status: "pending", advertiser_id: ID(2), description: "wallet_funding" });
    paystack.verifyTransaction.mockResolvedValue({ status: true, data: { status: "success", reference: "DH_2", amount: 1000000, currency: "NGN" } }); // only ₦10,000 really paid
    M.transactionModel.findOneAndUpdate.mockResolvedValue({});
    await payments.handleWebhook({ event: "charge.success", data: { reference: "DH_2", amount: 5000000, currency: "NGN" } }, "sig", null);
    // Underpaid against the request: marked failed, never credited.
    expect(M.transactionModel.findOneAndUpdate.mock.calls[0][1]).toMatchObject({ status: "failed" });
    expect(M.walletModel.findByIdAndUpdate).not.toHaveBeenCalled();
  });
});

describe("Submissions are paid once and within the campaign's money", () => {
  const task = { _id: ID(5), title: "T", category: "Social", reward: { amount_per_worker: 200 } };
  test("a payout beyond the campaign's money is refused, not taken from other employers", async () => {
    M.taskModel.findById.mockResolvedValue(task);
    M.walletModel.findOne.mockResolvedValue({ _id: ID(9), balance: 1000000 });
    M.walletModel.findOneAndUpdate.mockResolvedValue({ _id: ID(9), balance: 999800 });
    M.taskModel.findOneAndUpdate.mockResolvedValue(null); // budget used up
    await expect(payments.processTaskPayout({ _id: ID(7), task_id: ID(5), user_id: ID(8), approval_status: "pending", advertiser_approval_status: "pending" })).rejects.toThrow("money is used up");
    const filter = M.taskModel.findOneAndUpdate.mock.calls[0][0];
    expect(filter.$expr).toBeTruthy();
  });
  test("payout references are one per submission, so a repeat can't pay twice", async () => {
    M.taskModel.findById.mockResolvedValue(task);
    M.walletModel.findOne.mockResolvedValue({ _id: ID(9), balance: 1000000 });
    M.walletModel.findOneAndUpdate.mockResolvedValue({ _id: ID(9), balance: 999800 });
    M.taskModel.findOneAndUpdate.mockResolvedValue({ _id: ID(5) });
    await payments.processTaskPayout({ _id: ID(7), task_id: ID(5), user_id: ID(8), approval_status: "pending", advertiser_approval_status: "pending" });
    const refs = M.transactionModel.create.mock.calls.map((c: Array<Array<{ reference: string }>>) => c[0][0].reference);
    expect(refs).toEqual([`ADMIN-TASKPAY-${ID(7)}`, `TASKPAY-${ID(7)}`]);
  });
});

describe("Withdrawals Paystack hasn't confirmed", () => {
  const old = (min: number) => new Date(Date.now() - min * 60000);
  test("paid at Paystack: marked paid; failed: money back; no record after an hour: money back; still processing: wait", async () => {
    const rows = [
      { _id: ID(1), reference: "wd_a", amount: 2000, user_id: ID(11), createdAt: old(30), metadata: {} },
      { _id: ID(2), reference: "wd_b", amount: 3000, user_id: ID(12), createdAt: old(30), metadata: {} },
      { _id: ID(3), reference: "wd_c", amount: 4000, user_id: ID(13), createdAt: old(90), metadata: {} },
      { _id: ID(4), reference: "wd_d", amount: 5000, user_id: ID(14), createdAt: old(30), metadata: {} },
    ];
    M.transactionModel.find.mockReturnValue(chain(rows));
    paystack.verifyTransfer.mockImplementation(async (ref: string) => ({ wd_a: { found: true, data: { status: "success" } }, wd_b: { found: true, data: { status: "failed" } }, wd_c: { found: false }, wd_d: { found: true, data: { status: "pending" } } }[ref]));
    M.transactionModel.findOneAndUpdate.mockResolvedValue({ _id: "x" });
    M.transactionModel.exists.mockResolvedValue(null);
    M.walletModel.findOneAndUpdate.mockResolvedValue({});
    const out = await payments.settlePendingWithdrawals();
    expect(out).toMatchObject({ checked: 4, paid: 1, returned: 2, waiting: 1 });
    const refunds = M.walletModel.findOneAndUpdate.mock.calls.filter((c: Array<{ $inc?: { balance?: number } }>) => c[1].$inc && (c[1].$inc.balance || 0) > 0).map((c: Array<{ $inc: { balance: number } }>) => c[1].$inc.balance);
    expect(refunds.sort()).toEqual([3000, 4000]);
  });
});

describe("Closed campaigns return money kept for work that was later rejected", () => {
  const tasks = require("../services/tasks");
  const closed = { _id: ID(21), title: "Survey", advertiser_id: ID(2), closed_at: new Date(), closed_settled_at: null, refunded_amount: 0, reward: { amount: 1161.25, amount_per_worker: 100, spent: 700, vat_rate: 7.5, fee_rate: 0.15 } };
  test("waits while any work is still open", async () => {
    M.taskModel.findById.mockReturnValue(chain(closed));
    M.taskProofModel.countDocuments.mockResolvedValue(2);
    const r = await tasks.settleClosed(ID(21));
    expect(r.waiting).toBe(2);
    expect(M.walletModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
  test("once all is decided, unpaid places (pay + fee + VAT) go back, once", async () => {
    // 10 places charged ₦1,161.25; 7 paid; 3 rejected after closing => 3 x ₦116.125 back.
    M.taskModel.findById.mockReturnValue(chain(closed));
    M.taskProofModel.countDocuments.mockResolvedValue(0);
    M.taskModel.findOneAndUpdate.mockResolvedValue(closed);
    M.walletModel.findOneAndUpdate.mockResolvedValue({ balance: 1 });
    const r = await tasks.settleClosed(ID(21));
    expect(r.refunded).toBeCloseTo(348.38, 1);
    const toEmployer = M.walletModel.findOneAndUpdate.mock.calls.find((c: Array<{ advertiser_id?: unknown }>) => c[0].advertiser_id);
    expect(toEmployer[1].$inc.balance).toBeCloseTo(348.38, 1);
    M.taskModel.findOneAndUpdate.mockResolvedValue(null); // already settled
    M.walletModel.findOneAndUpdate.mockClear();
    await tasks.settleClosed(ID(21));
    expect(M.walletModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
});
