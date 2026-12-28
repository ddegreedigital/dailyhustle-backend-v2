/**
 * DailyHustle's own money in the Admin wallet (services/platformMoney.ts):
 *  - rewards and bonuses come only from the free part, never escrow or VAT
 *  - if the free part is too low they are queued, then paid in order
 *  - Paystack charges and stamp duty come off the Admin wallet once
 *  - automatic deposits: Paystack top-up and the dedicated bank account
 *  - revenue can only be taken out of the free part
 *  - the earning bonus only accepts DailyHustle's options, once per worker
 */
const chain = (value: unknown) => {
  const p = Promise.resolve(value) as Promise<unknown> & Record<string, () => unknown>;
  p.session = () => p; p.sort = () => p; p.select = () => p; p.lean = () => p; p.limit = () => p; p.populate = () => p;
  return p;
};
jest.mock("../models", () => {
  const mk = () => ({
    findById: jest.fn(), findOne: jest.fn(), find: jest.fn(), findOneAndUpdate: jest.fn(), findByIdAndUpdate: jest.fn(),
    updateOne: jest.fn(async () => ({})), countDocuments: jest.fn(async () => 0), create: jest.fn(async (d: unknown) => d),
    exists: jest.fn(async () => null), aggregate: jest.fn(async () => []),
  });
  return {
    taskModel: mk(), taskProofModel: mk(), userModel: mk(), walletModel: mk(), transactionModel: mk(), bonusModel: mk(),
    settingModel: mk(), platformFundingModel: mk(), platformRewardModel: mk(), validationModel: mk(), referralModel: mk(),
  };
});
jest.mock("mongoose", () => {
  const actual = jest.requireActual("mongoose");
  return Object.assign({}, actual, { startSession: jest.fn(async () => ({ withTransaction: async (fn: () => Promise<unknown>) => fn(), endSession: async () => {} })) });
});
jest.mock("../services/ledger", () => ({ owed: jest.fn(async () => ({ employer: 0, special: 0, employer_campaigns: 0, special_tasks: 0 })), range: () => ({ start: new Date(0), end: new Date() }) }));
jest.mock("../services/vat", () => ({ owed: jest.fn(async () => 0) }));
jest.mock("../thirdParty/paystack", () => ({ initializeTransaction: jest.fn(async () => ({ data: { authorization_url: "https://pay", access_code: "x" } })), verifyTransaction: jest.fn() }));
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const M = require("../models");
const ledger = require("../services/ledger");
const vat = require("../services/vat");
const pm = require("../services/platformMoney");
const mongoose = require("mongoose");
const ID = (n: number) => new mongoose.Types.ObjectId(String(n).padStart(24, "0"));

let adminBalance: number;
beforeEach(() => {
  jest.clearAllMocks();
  adminBalance = 0;
  ledger.owed.mockResolvedValue({ employer: 0, special: 0, employer_campaigns: 0, special_tasks: 0 });
  vat.owed.mockResolvedValue(0);
  M.walletModel.findOne.mockImplementation(() => chain({ balance: adminBalance }));
  M.walletModel.findOneAndUpdate.mockImplementation(async (filter: { account?: string; balance?: { $gte?: number } }, update: { $inc: { balance: number } }) => {
    if (filter.account === "Admin") {
      const need = filter.balance && filter.balance.$gte;
      if (typeof need !== "undefined" && adminBalance < need) return null;
      adminBalance += update.$inc.balance;
      return { balance: adminBalance };
    }
    return { balance: 1 };
  });
  M.platformRewardModel.aggregate.mockResolvedValue([]);
  M.platformRewardModel.exists.mockResolvedValue(null);
  M.transactionModel.exists.mockResolvedValue(null);
  M.transactionModel.create.mockImplementation(async (d: unknown) => d);
  M.platformRewardModel.create.mockImplementation(async (d: unknown) => d);
});

describe("Rewards and bonuses come only from DailyHustle's own money", () => {
  test("paid when the free part covers it", async () => {
    adminBalance = 10000;
    ledger.owed.mockResolvedValue({ employer: 6000, special: 1000, employer_campaigns: 1, special_tasks: 1 });
    vat.owed.mockResolvedValue(500);
    const out = await pm.spend({ kind: "referral", amount: 100, user_id: ID(1), reference: "R1", debit: "referral_reward_payment", credit: "referral_reward_received" });
    expect(out.status).toBe("paid");
    expect(adminBalance).toBe(9900);
    const guard = M.walletModel.findOneAndUpdate.mock.calls.find((c: Array<{ account?: string }>) => c[0].account === "Admin")[0].balance.$gte;
    expect(guard).toBe(7600);
    const rows = M.transactionModel.create.mock.calls[0][0];
    expect(rows[0]).toMatchObject({ type: "Debit", ledger_bucket: "platform", reference: "R1_DEBIT" });
    expect(rows[1]).toMatchObject({ type: "Credit", reference: "R1_CREDIT" });
  });

  test("queued, not taken from employers' money, when the free part is too low", async () => {
    adminBalance = 7000;
    ledger.owed.mockResolvedValue({ employer: 7000, special: 0, employer_campaigns: 1, special_tasks: 0 });
    const out = await pm.spend({ kind: "earning_bonus", amount: 300, user_id: ID(2), reference: "B1", debit: "Bonus credited", credit: "Bonus transferred to wallet" });
    expect(out.status).toBe("queued");
    expect(adminBalance).toBe(7000);
    expect(M.platformRewardModel.create).toHaveBeenCalledWith(expect.objectContaining({ kind: "earning_bonus", amount: 300, reference: "B1" }));
  });

  test("waits behind rewards already queued, so they're paid in order", async () => {
    adminBalance = 50000;
    M.platformRewardModel.exists.mockImplementation(async (q: { status?: string }) => (q.status === "queued" ? { _id: ID(9) } : null));
    const out = await pm.spend({ kind: "referral", amount: 50, user_id: ID(3), reference: "R2", debit: "d", credit: "c" });
    expect(out.status).toBe("queued");
    expect(adminBalance).toBe(50000);
  });

  test("the same reward is never paid twice", async () => {
    adminBalance = 50000;
    M.transactionModel.exists.mockResolvedValue({ _id: ID(5) });
    expect((await pm.spend({ kind: "referral", amount: 50, user_id: ID(3), reference: "R3", debit: "d", credit: "c" })).status).toBe("exists");
    expect(adminBalance).toBe(50000);
  });

  test("queued rewards are paid oldest first and stop when money runs out", async () => {
    adminBalance = 250;
    const q = [
      { _id: ID(11), kind: "referral", amount: 100, user_id: ID(1), reference: "Q1", debit_description: "d", credit_description: "c" },
      { _id: ID(12), kind: "referral", amount: 100, user_id: ID(1), reference: "Q2", debit_description: "d", credit_description: "c" },
      { _id: ID(13), kind: "referral", amount: 100, user_id: ID(1), reference: "Q3", debit_description: "d", credit_description: "c" },
    ];
    M.platformRewardModel.find.mockReturnValue(chain(q));
    const paid = new Set<string>();
    M.platformRewardModel.aggregate.mockImplementation(async () => { const left = q.filter((r) => !paid.has(String(r._id))); return left.length ? [{ a: left.length * 100, n: left.length }] : []; });
    M.platformRewardModel.findOneAndUpdate.mockImplementation(async (f: { _id: unknown }) => { if (paid.has(String(f._id))) return null; paid.add(String(f._id)); return { _id: f._id }; });
    const out = await pm.payQueued();
    expect(out.paid).toBe(2);
    expect(adminBalance).toBe(50);
  });

  test("free = balance minus escrow, Special Tasks, VAT and queued rewards", async () => {
    adminBalance = 20000;
    ledger.owed.mockResolvedValue({ employer: 8000, special: 2000, employer_campaigns: 2, special_tasks: 1 });
    vat.owed.mockResolvedValue(1000);
    M.platformRewardModel.aggregate.mockResolvedValue([{ a: 500, n: 3 }]);
    const p = await pm.position();
    expect(p).toMatchObject({ balance: 20000, committed: 11000, queued_rewards: 500, queued_count: 3, free: 8500 });
  });
});

describe("Paystack charges are recorded as DailyHustle's cost", () => {
  test("transfer bands and stamp duty", () => {
    expect(pm.transferCharge(5000).total).toBe(10);
    expect(pm.transferCharge(9000).total).toBe(25);
    expect(pm.transferCharge(10000).total).toBe(75);
    expect(pm.transferCharge(80000).total).toBe(100);
  });

  test("a withdrawal's charge comes off the Admin wallet once", async () => {
    adminBalance = 1000;
    await pm.chargeWithdrawal({ reference: "WD1", amount: 20000 }, {});
    expect(adminBalance).toBe(925);
    M.transactionModel.exists.mockResolvedValue({ _id: ID(1) });
    await pm.chargeWithdrawal({ reference: "WD1", amount: 20000 }, {});
    expect(adminBalance).toBe(925);
    expect(M.transactionModel.create.mock.calls[0][0][0]).toMatchObject({ reference: "GATEWAY-WD1", description: "gateway_fee", ledger_bucket: "gateway" });
  });

  test("uses Paystack's own fee figure when it sends one", async () => {
    adminBalance = 1000;
    await pm.chargeWithdrawal({ reference: "WD2", amount: 3000 }, { fee_charged: 1000 });
    expect(adminBalance).toBe(990);
  });
});

describe("Automatic deposits", () => {
  test("a Paystack top-up credits the Admin wallet with no second person, and its fee is recorded", async () => {
    adminBalance = 0;
    M.transactionModel.findOneAndUpdate.mockResolvedValueOnce({ _id: ID(20) });
    M.platformRewardModel.find.mockReturnValue(chain([]));
    const ok = await pm.topupPaid({ _id: ID(20), reference: "PLATFORM-TOPUP-1", amount: 50000, metadata: { started_by: ID(7), started_by_name: "Ada" } }, { amount: 5000000, currency: "NGN", reference: "PS1", channel: "card", fees: 85000 });
    expect(ok).toBe(true);
    expect(adminBalance).toBe(50000 - 850);
    expect(M.platformFundingModel.create.mock.calls[0][0][0]).toMatchObject({ automatic: true, status: "confirmed", sent_to: "Paystack checkout", amount: 50000 });
  });

  test("a top-up paid for less than asked is not credited", async () => {
    M.transactionModel.findOneAndUpdate.mockResolvedValue({});
    const ok = await pm.topupPaid({ _id: ID(21), reference: "T2", amount: 50000 }, { amount: 100000, currency: "NGN" });
    expect(ok).toBe(false);
    expect(adminBalance).toBe(0);
  });

  test("only transfers into DailyHustle's own dedicated account count", () => {
    process.env.PLATFORM_TREASURY_EMAIL = "treasury@dailyhustle.fun";
    expect(pm.isTreasuryDeposit({ channel: "dedicated_nuban", customer: { email: "Treasury@DailyHustle.fun" } })).toBe(true);
    expect(pm.isTreasuryDeposit({ channel: "card", customer: { email: "treasury@dailyhustle.fun" } })).toBe(false);
    expect(pm.isTreasuryDeposit({ channel: "dedicated_nuban", customer: { email: "someone@else.com" } })).toBe(false);
    delete process.env.PLATFORM_TREASURY_EMAIL;
    expect(pm.isTreasuryDeposit({ channel: "dedicated_nuban", customer: { email: "" } })).toBe(false);
  });

  test("a dedicated-account deposit is credited once", async () => {
    M.platformRewardModel.find.mockReturnValue(chain([]));
    M.platformFundingModel.findOne.mockReturnValueOnce(chain(null));
    await pm.treasuryDeposit({ amount: 2000000, currency: "NGN", reference: "DVA1", fees: 30000 });
    expect(adminBalance).toBe(20000 - 300);
    M.platformFundingModel.findOne.mockReturnValueOnce(chain({ _id: ID(1) }));
    await pm.treasuryDeposit({ amount: 2000000, currency: "NGN", reference: "DVA1", fees: 30000 });
    expect(adminBalance).toBe(19700);
  });
});

describe("Taking revenue out", () => {
  test("can't take out more than the free part", async () => {
    adminBalance = 10000;
    ledger.owed.mockResolvedValue({ employer: 9000, special: 0, employer_campaigns: 1, special_tasks: 0 });
    M.platformFundingModel.aggregate.mockResolvedValue([]);
    const pf = require("../services/platformFunding");
    await expect(pf.record({ kind: "revenue_transfer", amount: 5000, bank_reference: "TRF-1", deposited_on: new Date() }, { _id: ID(1) })).rejects.toThrow(/Only ₦1,000/);
  });
});

describe("Earning bonus can't be made up by the app", () => {
  const auths = require("../services/auths");
  beforeEach(() => {
    M.userModel.findById.mockResolvedValue({ _id: ID(1), account_status: "ACTIVE" });
    M.settingModel.findOne.mockResolvedValue({});
    require("../utils/incentives").set({ bonus_tiers: [{ amount: 1000, pct: 1 }, { amount: 10000, pct: 10 }], promo_cap_pct: 0 });
    M.bonusModel.exists.mockResolvedValue(null);
    M.bonusModel.create.mockImplementation(async (d: Record<string, unknown>) => ({ ...d, _id: ID(30) }));
  });
  test("an option DailyHustle didn't set is refused", async () => {
    await expect(auths.claimBonus({ user_id: String(ID(1)), amount: 1, percentage: 1000000 })).rejects.toThrow(/isn't on offer/);
    expect(M.bonusModel.create).not.toHaveBeenCalled();
  });
  test("a real option is accepted once", async () => {
    await auths.claimBonus({ user_id: String(ID(1)), amount: 10000, percentage: 10 });
    expect(M.bonusModel.create).toHaveBeenCalledWith(expect.objectContaining({ amount: 10000, percentage: 10 }));
    M.bonusModel.exists.mockResolvedValue({ _id: ID(30) });
    await expect(auths.claimBonus({ user_id: String(ID(1)), amount: 1000, percentage: 1 })).rejects.toThrow(/already picked/);
  });
});
