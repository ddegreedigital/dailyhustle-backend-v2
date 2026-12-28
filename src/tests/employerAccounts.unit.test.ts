/**
 * 25 Dec 2026: each employer's own account number (Paystack dedicated
 * account). Transfers credit the wallet automatically, once; unknown ones
 * wait for two Finance staff; no BVN is ever collected.
 */
const chain = (v: unknown) => {
  const p = Promise.resolve(v) as Promise<unknown> & Record<string, () => unknown>;
  p.session = () => p; p.select = () => p; p.lean = () => p; p.sort = () => p; p.limit = () => p; p.populate = () => p;
  return p;
};
jest.mock("../models", () => {
  const mk = () => ({
    findById: jest.fn(), findOne: jest.fn(), find: jest.fn(), findOneAndUpdate: jest.fn(), updateOne: jest.fn(async () => ({})),
    create: jest.fn(async (d: unknown) => d), exists: jest.fn(async () => true),
  });
  return { advertiserModel: mk(), transactionModel: mk(), walletModel: mk(), unmatchedDepositModel: mk(), platformFundingModel: mk() };
});
jest.mock("mongoose", () => {
  const actual = jest.requireActual("mongoose");
  return Object.assign({}, actual, { startSession: jest.fn(async () => ({ withTransaction: async (fn: () => Promise<unknown>) => fn(), endSession: async () => {} })) });
});
jest.mock("../thirdParty/paystack", () => ({ createCustomer: jest.fn(), createDedicatedAccount: jest.fn(), requeryDedicatedAccount: jest.fn(async () => ({ status: true })), verifyTransaction: jest.fn() }));
jest.mock("../services/platformMoney", () => ({ chargeGateway: jest.fn(async () => null), isTreasuryDeposit: jest.fn(() => false), treasuryDeposit: jest.fn() }));
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const M = require("../models");
const paystack = require("../thirdParty/paystack");
const pm = require("../services/platformMoney");
const ea = require("../services/employerAccounts");
const mongoose = require("mongoose");
const ID = (n: number) => new mongoose.Types.ObjectId(String(n).padStart(24, "0"));

beforeEach(() => {
  jest.clearAllMocks();
  process.env.PAYSTACK_DVA_ENABLED = "true";
  process.env.PAYSTACK_DVA_BANK = "test-bank";
  M.transactionModel.findOne.mockReturnValue(chain(null));
});

describe("Creating an employer's account number", () => {
  const adv = { _id: ID(5), first_name: "Ifeoma", last_name: "Nwankwo", email: "ife@nectar.ng", phone: "08030000000", dedicated_account: { status: "none" } };
  test("switched off: refused with a clear message", async () => {
    process.env.PAYSTACK_DVA_ENABLED = "false";
    await expect(ea.create(ID(5))).rejects.toThrow("aren't switched on");
  });
  test("needs a phone number first", async () => {
    M.advertiserModel.findById.mockReturnValue(chain({ ...adv, phone: "" }));
    await expect(ea.create(ID(5))).rejects.toThrow("phone number");
    expect(paystack.createCustomer).not.toHaveBeenCalled();
  });
  test("creates the Paystack customer, then the account, and shows it", async () => {
    M.advertiserModel.findById.mockReturnValue(chain(adv));
    M.advertiserModel.findOneAndUpdate
      .mockResolvedValueOnce({ _id: ID(5) })
      .mockReturnValueOnce(chain({ dedicated_account: { status: "active", bank: "Test Bank", account_number: "1234567890", account_name: "DAILYHUSTLE/IFEOMA NWANKWO", created_at: new Date() } }));
    paystack.createCustomer.mockResolvedValue({ customer_code: "CUS_abc" });
    paystack.createDedicatedAccount.mockResolvedValue({ id: 77, bank: { name: "Test Bank", slug: "test-bank" }, account_number: "1234567890", account_name: "DAILYHUSTLE/IFEOMA NWANKWO" });
    const v = await ea.create(ID(5), { first_name: "Ifeoma" });
    expect(paystack.createDedicatedAccount).toHaveBeenCalledWith(expect.objectContaining({ customer: "CUS_abc", preferred_bank: "test-bank" }));
    expect(v).toMatchObject({ status: "active", account_number: "1234567890" });
    const sent = JSON.stringify([paystack.createCustomer.mock.calls, paystack.createDedicatedAccount.mock.calls]);
    expect(sent).not.toMatch(/bvn|nin|identification/i);
  });
  test("pressing twice doesn't create two accounts", async () => {
    M.advertiserModel.findById.mockReturnValue(chain({ ...adv, dedicated_account: { status: "creating", started_at: new Date() } }));
    M.advertiserModel.findOneAndUpdate.mockResolvedValueOnce(null);
    await expect(ea.create(ID(5))).rejects.toThrow("being created");
    expect(paystack.createCustomer).not.toHaveBeenCalled();
  });
  test("Paystack asks for identity checks: stops, saves a plain reason, collects nothing", async () => {
    M.advertiserModel.findById.mockReturnValue(chain(adv));
    M.advertiserModel.findOneAndUpdate.mockResolvedValueOnce({ _id: ID(5) });
    paystack.createCustomer.mockResolvedValue({ customer_code: "CUS_abc" });
    const e = new Error("Customer validation required") as Error & { needsValidation?: boolean; status_code?: number };
    e.needsValidation = true;
    e.status_code = 400;
    paystack.createDedicatedAccount.mockRejectedValue(e);
    await expect(ea.create(ID(5))).rejects.toThrow("identity checks");
    const failed = M.advertiserModel.updateOne.mock.calls.find((c: Array<{ $set: Record<string, string> }>) => c[1].$set["dedicated_account.status"] === "failed");
    expect(failed).toBeTruthy();
  });
});

describe("Money arriving in an employer's account number", () => {
  const data = (over: Record<string, unknown> = {}) => ({ reference: "PSK_1", amount: 7500000, currency: "NGN", channel: "dedicated_nuban", fees: 30000, customer: { customer_code: "CUS_abc" }, authorization: { receiver_bank_account_number: "1234567890", sender_bank: "GTBank", sender_name: "NECTAR FOODS" }, ...over });
  test("credits that employer's wallet in full, once, and books Paystack's charge as DailyHustle's cost", async () => {
    M.advertiserModel.findOne.mockReturnValue(chain({ _id: ID(5) }));
    const r = await ea.employerDeposit(data());
    expect(r.credited).toBe(true);
    const tx = M.transactionModel.create.mock.calls[0][0][0];
    expect(tx).toMatchObject({ reference: "DVA-PSK_1", amount: 75000, description: "wallet_funding", type: "Credit", status: "success" });
    expect(M.walletModel.findOneAndUpdate.mock.calls[0][1]).toMatchObject({ $inc: { balance: 75000 } });
    expect(pm.chargeGateway).toHaveBeenCalledWith(expect.objectContaining({ source: "DVA-PSK_1", amount: 300 }));
    M.transactionModel.create.mockClear(); M.walletModel.findOneAndUpdate.mockClear();
    M.transactionModel.findOne.mockReturnValue(chain({ reference: "DVA-PSK_1" }));
    expect((await ea.employerDeposit(data())).credited).toBe(false);
    expect(M.walletModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
  test("no employer matches: kept for Finance, nobody credited, charge still booked", async () => {
    M.advertiserModel.findOne.mockReturnValue(chain(null));
    const r = await ea.employerDeposit(data());
    expect(r).toMatchObject({ credited: false, unmatched: true });
    expect(M.unmatchedDepositModel.create).toHaveBeenCalledWith(expect.objectContaining({ paystack_reference: "PSK_1", amount: 75000, account_number_last4: "7890" }));
    expect(M.walletModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(pm.chargeGateway).toHaveBeenCalledWith(expect.objectContaining({ source: "UNMATCHED-PSK_1" }));
  });
  test("other currencies and empty amounts are ignored", async () => {
    expect((await ea.employerDeposit(data({ currency: "USD" }))).credited).toBe(false);
    expect((await ea.employerDeposit(data({ amount: 0 }))).credited).toBe(false);
    expect(M.transactionModel.create).not.toHaveBeenCalled();
  });
  test("the webhook sends dedicated-account transfers here (after Paystack confirms them)", async () => {
    const payments = require("../services/payments");
    paystack.verifyTransaction.mockResolvedValue({ status: true, data: { status: "success", ...data() } });
    M.transactionModel.findOne.mockResolvedValueOnce(null);
    const spy = jest.spyOn(ea, "employerDeposit").mockResolvedValue({ credited: true });
    process.env.NODE_ENV = "test";
    await payments.handleWebhook({ event: "charge.success", data: data() }, "x");
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("Finance matches an unknown deposit: two people", () => {
  const A = { _id: ID(1), first_name: "Ada" };
  const B = { _id: ID(2), first_name: "Bayo" };
  test("one picks the employer, the same person can't confirm, a second person confirms and the wallet is credited", async () => {
    M.unmatchedDepositModel.findById.mockReturnValue(chain({ _id: ID(9), status: "open", amount: 75000, paystack_reference: "PSK_2", first_check: {} }));
    M.unmatchedDepositModel.findOneAndUpdate.mockResolvedValueOnce({ toObject: () => ({ status: "open" }) });
    expect((await ea.matchUnmatched({ id: ID(9), advertiser_id: String(ID(5)) }, A)).needs_second).toBe(true);
    M.unmatchedDepositModel.findById.mockReturnValue(chain({ _id: ID(9), status: "open", amount: 75000, paystack_reference: "PSK_2", first_check: { by: ID(1), by_name: "Ada", advertiser_id: ID(5) } }));
    await expect(ea.matchUnmatched({ id: ID(9), confirm: true }, A)).rejects.toThrow("another staff member");
    expect(M.walletModel.findOneAndUpdate).not.toHaveBeenCalled();
    M.unmatchedDepositModel.findOneAndUpdate.mockResolvedValueOnce({ status: "credited" });
    await ea.matchUnmatched({ id: ID(9), confirm: true }, B);
    expect(M.walletModel.findOneAndUpdate.mock.calls[0][0]).toMatchObject({ advertiser_id: ID(5) });
    expect(M.transactionModel.create.mock.calls[0][0][0]).toMatchObject({ reference: "DVA-PSK_2", amount: 75000 });
  });
  test("marking as returned needs a note and moves no money", async () => {
    await expect(ea.markReturned({ id: ID(9), note: "" }, A)).rejects.toThrow("how it was returned");
    M.unmatchedDepositModel.findOneAndUpdate.mockResolvedValueOnce({ status: "returned" });
    await ea.markReturned({ id: ID(9), note: "Refunded by Paystack, ref RF123" }, A);
    expect(M.walletModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe("Re-check button", () => {
  test("asks Paystack at most every 10 minutes", async () => {
    M.advertiserModel.findById.mockReturnValue(chain({ dedicated_account: { status: "active", account_number: "1234567890", bank_slug: "test-bank", last_requery_at: new Date() } }));
    await expect(ea.requery(ID(5))).rejects.toThrow("few minutes ago");
    M.advertiserModel.findById.mockReturnValue(chain({ dedicated_account: { status: "active", account_number: "1234567890", bank_slug: "test-bank" } }));
    await ea.requery(ID(5));
    expect(paystack.requeryDedicatedAccount).toHaveBeenCalledWith({ account_number: "1234567890", provider_slug: "test-bank" });
  });
});
