/**
 * 24 Dec 2026 (round 3): incentives that pay for themselves, employer
 * withdrawals, two-person manual payouts, bills float and commission.
 */
const chain = (v: unknown) => {
  const p = Promise.resolve(v) as Promise<unknown> & Record<string, () => unknown>;
  p.session = () => p; p.select = () => p; p.lean = () => p; p.sort = () => p; p.limit = () => p; p.populate = () => p;
  return p;
};
jest.mock("../models", () => {
  const mk = () => ({
    findById: jest.fn(), findOne: jest.fn(), find: jest.fn(), findOneAndUpdate: jest.fn(), findByIdAndUpdate: jest.fn(),
    updateOne: jest.fn(async () => ({})), countDocuments: jest.fn(async () => 0), create: jest.fn(async (d: unknown) => d), exists: jest.fn(async () => null), aggregate: jest.fn(async () => []),
  });
  return { userModel: mk(), advertiserModel: mk(), walletModel: mk(), transactionModel: mk(), settingModel: mk(), referralModel: mk(), referralCodeModel: mk(), taskProofModel: mk(), taskModel: mk(), platformRewardModel: mk(), platformFundingModel: mk(), bonusModel: mk() };
});
jest.mock("mongoose", () => {
  const actual = jest.requireActual("mongoose");
  return Object.assign({}, actual, { startSession: jest.fn(async () => ({ withTransaction: async (fn: () => Promise<unknown>) => fn(), endSession: async () => {} })) });
});
jest.mock("../thirdParty/paystack", () => ({ verifyAccountNumber: jest.fn(), createTransferRecipient: jest.fn(), initiateTransfer: jest.fn() }));
jest.mock("../services/notifications", () => ({ notify: jest.fn() }));
jest.mock("../services/ledger", () => ({ owed: jest.fn(async () => ({ employer: 0, special: 0 })), range: () => ({ start: new Date(0), end: new Date() }) }));
jest.mock("../services/vat", () => ({ owed: jest.fn(async () => 0) }));
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const M = require("../models");
const paystack = require("../thirdParty/paystack");
const inc = require("../utils/incentives");
const mongoose = require("mongoose");
const ID = (n: number) => new mongoose.Types.ObjectId(String(n).padStart(24, "0"));
beforeEach(() => { jest.clearAllMocks(); inc.reset(); M.transactionModel.create.mockImplementation(async (d: unknown) => d); });

describe("Referral rewards follow the terms the referral was made under", () => {
  const referrals = require("../services/referrals");
  const pm = require("../services/platformMoney");
  beforeEach(() => { jest.spyOn(pm, "spend").mockResolvedValue({ status: "paid" }); M.userModel.findById.mockResolvedValue({ _id: ID(1), first_name: "A" }); });
  afterEach(() => jest.restoreAllMocks());
  test("older referrals keep 5% with no cap", async () => {
    M.referralModel.findOne.mockResolvedValue({ _id: ID(9), referrer: ID(1), createdAt: new Date("2025-01-01"), referred: { earnings: { amount: 99999 } } });
    await referrals.awardReferralPoints(ID(2), { category: "Social", rewardAmount: 1000, source: "p1" });
    expect(pm.spend.mock.calls[0][0].amount).toBe(50);
  });
  test("new referrals: 2%, up to the cap per friend, only for the days set", async () => {
    M.referralModel.findOne.mockResolvedValue({ _id: ID(9), referrer: ID(1), createdAt: new Date(), terms: { pct: 2, cap: 2000, days: 90 }, referred: { earnings: { amount: 1990 } } });
    await referrals.awardReferralPoints(ID(2), { category: "Social", rewardAmount: 1000, source: "p2" });
    expect(pm.spend.mock.calls[0][0].amount).toBe(10);
    pm.spend.mockClear();
    M.referralModel.findOne.mockResolvedValue({ _id: ID(9), referrer: ID(1), createdAt: new Date(Date.now() - 91 * 86400000), terms: { pct: 2, cap: 2000, days: 90 }, referred: { earnings: { amount: 0 } } });
    expect(await referrals.awardReferralPoints(ID(2), { category: "Social", rewardAmount: 1000, source: "p3" })).toBeNull();
    expect(pm.spend).not.toHaveBeenCalled();
  });
});

describe("Welcome bonus and the monthly incentive budget", () => {
  const pm = require("../services/platformMoney");
  afterEach(() => jest.restoreAllMocks());
  test("paid once when the worker reaches the mark with an approved ID; not at sign-up, not without ID, not when the budget is full", async () => {
    M.taskProofModel.countDocuments.mockResolvedValue(3);
    M.walletModel.findOne.mockReturnValue(chain({ balance: 1000000 }));
    M.walletModel.findOneAndUpdate.mockResolvedValue({ balance: 1 });
    M.userModel.findById.mockReturnValue(chain({ kyc: { is_approved: false } }));
    expect((await pm.maybeWelcome(ID(1))).status).toBe("needs_id");
    M.userModel.findById.mockReturnValue(chain({ kyc: { is_approved: true }, first_name: "Ada" }));
    M.taskModel.aggregate.mockResolvedValue([{ fee: 1000, n: 2 }]);
    const spent = (a: number) => M.transactionModel.aggregate.mockImplementation(async (pipe: Array<{ $group?: { _id: unknown } }>) => (pipe[1] && pipe[1].$group && pipe[1].$group._id === null ? [{ a }] : []));
    spent(250);
    expect((await pm.maybeWelcome(ID(1))).status).toBe("budget_full");
    spent(50);
    await pm.maybeWelcome(ID(1));
    const rows = M.transactionModel.create.mock.calls.find((c: Array<unknown>) => Array.isArray(c[0]))[0];
    expect(rows[1]).toMatchObject({ reference: `WELCOME_${ID(1)}_CREDIT`, amount: 100, description: "Welcome bonus" });
    M.taskProofModel.countDocuments.mockResolvedValue(40);
    expect((await pm.maybeWelcome(ID(1))).status).toBe("not_yet");
  });
});

describe("Employer withdrawals", () => {
  const ew = require("../services/employerWithdrawals");
  const adv = { _id: ID(5), company_name: "Nectar Foods Ltd", first_name: "Ifeoma", last_name: "Nwankwo" };
  test("the processing fee covers what DailyHustle paid to take the money in and send it out", () => {
    expect(ew.feeFor(100000)).toMatchObject({ in_fee: 1500, transfer: 50, stamp_duty: 50, total: 1600 });
    expect(ew.feeFor(500000).in_fee).toBe(2000);
  });
  test("the bank account is checked; only the last 4 digits are kept; name match decided", async () => {
    paystack.verifyAccountNumber.mockResolvedValue({ data: { account_name: "NECTAR FOODS LIMITED" } });
    paystack.createTransferRecipient.mockResolvedValue({ data: { recipient_code: "RCP_1" } });
    M.advertiserModel.findById.mockReturnValue(chain(adv));
    const r = await ew.setAccount(ID(5), { account_number: "0123456789", bank_code: "058", bank_name: "GTBank" });
    expect(r).toMatchObject({ last4: "6789", name_match: true });
    const saved = M.advertiserModel.updateOne.mock.calls[0][1].$set.payout_account;
    expect(JSON.stringify(saved)).not.toContain("0123456789");
  });
  test("money paid in during the last 7 days can't be taken out yet", async () => {
    M.advertiserModel.findById.mockReturnValue(chain({ payout_account: { recipient_code: "RCP_1", name_match: true } }));
    M.walletModel.findOne.mockReturnValue(chain({ balance: 100000 }));
    M.transactionModel.aggregate.mockResolvedValue([{ a: 80000 }]);
    await expect(ew.request(ID(5), { amount: 50000 })).rejects.toThrow("last 7 days");
  });
  test("first withdrawal or a name mismatch waits for Finance; the money is set aside, not sent", async () => {
    M.advertiserModel.findById.mockReturnValue(chain({ payout_account: { recipient_code: "RCP_1", name_match: false } }));
    M.walletModel.findOne.mockReturnValue(chain({ balance: 100000 }));
    M.transactionModel.aggregate.mockResolvedValue([]);
    M.walletModel.findOneAndUpdate.mockResolvedValue({ balance: 50000 });
    M.settingModel.findOne.mockReturnValue(chain({}));
    M.transactionModel.countDocuments.mockResolvedValue(0);
    const r = await ew.request(ID(5), { amount: 50000 });
    expect(r.status).toBe("waiting_approval");
    expect(paystack.initiateTransfer).not.toHaveBeenCalled();
    expect(M.transactionModel.create.mock.calls[0][0].metadata).toMatchObject({ needs_approval: true, net: 50000 - ew.feeFor(50000).total });
  });
  test("a matched account after a first withdrawal goes straight to Paystack for the amount less the fee", async () => {
    M.advertiserModel.findById.mockReturnValue(chain({ payout_account: { recipient_code: "RCP_1", name_match: true } }));
    M.walletModel.findOne.mockReturnValue(chain({ balance: 100000 }));
    M.transactionModel.aggregate.mockResolvedValue([]);
    M.walletModel.findOneAndUpdate.mockResolvedValue({ balance: 50000 });
    M.settingModel.findOne.mockReturnValue(chain({}));
    M.transactionModel.countDocuments.mockResolvedValue(2);
    paystack.initiateTransfer.mockResolvedValue({ status: true, data: { transfer_code: "TRF", reference: "r" } });
    const r = await ew.request(ID(5), { amount: 50000 });
    expect(r.status).toBe("sending");
    expect(paystack.initiateTransfer.mock.calls[0][0]).toBe(50000 - ew.feeFor(50000).total);
  });
});

describe("Manual payouts need two people", () => {
  const users = require("../services/users");
  test("first records the reference, the same person can't confirm, a different one confirms with the same reference", async () => {
    M.transactionModel.findOne.mockReturnValue(chain({ _id: ID(7), status: "pending", description: "wallet_withdrawal", metadata: { manual: true } }));
    M.transactionModel.findOneAndUpdate.mockResolvedValueOnce({ _id: ID(7) });
    const first = await users.completeWithdrawal({ transaction_id: ID(7), status: "success", payout_reference: "PAYONEER-77" }, { _id: ID(1), first_name: "Ada" });
    expect(first.needs_second).toBe(true);
    M.transactionModel.findOne.mockReturnValue(chain({ _id: ID(7), status: "pending", description: "wallet_withdrawal", metadata: { manual: true, paid_check: { by: String(ID(1)), payout_reference: "PAYONEER-77" } } }));
    await expect(users.completeWithdrawal({ transaction_id: ID(7), status: "success", payout_reference: "PAYONEER-77" }, { _id: ID(1) })).rejects.toThrow("another staff member");
    await expect(users.completeWithdrawal({ transaction_id: ID(7), status: "success", payout_reference: "XX-12" }, { _id: ID(2) })).rejects.toThrow("both must match");
    M.transactionModel.findOneAndUpdate.mockResolvedValueOnce({ _id: ID(7), user_id: ID(3), amount: 100, metadata: { manual: true } });
    const ok = await users.completeWithdrawal({ transaction_id: ID(7), status: "success", payout_reference: "PAYONEER-77" }, { _id: ID(2) });
    expect(ok.message).toMatch(/success/);
  });
});
