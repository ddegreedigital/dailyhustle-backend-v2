/**
 * Getting paid (no database): ID before any payout, held withdrawals released
 * once on approval, the N1,000 and N200 minimums, payout currencies by
 * country with the Finance rate and fee, and cash-out options.
 */
const chain = (v) => { const p = Promise.resolve(v) as Promise<unknown> & Record<string, unknown>; p.select = () => p; p.lean = () => p; return p; };
jest.mock("mongoose", () => {
  const actual = jest.requireActual("mongoose");
  const session = {
    startTransaction: jest.fn(),
    commitTransaction: jest.fn(async () => undefined),
    abortTransaction: jest.fn(async () => undefined),
    endSession: jest.fn(),
    inTransaction: jest.fn(() => true),
    withTransaction: jest.fn(async (fn) => fn()),
  };
  return { ...actual, startSession: jest.fn(async () => session) };
});
jest.mock("../models", () => {
  const mk = () => ({ findById: jest.fn(), findOne: jest.fn(), find: jest.fn(), findOneAndUpdate: jest.fn(), updateOne: jest.fn(), create: jest.fn() });
  return { userModel: mk(), walletModel: mk(), transactionModel: mk(), settingModel: mk(), advertiserModel: mk() };
});
jest.mock("../thirdParty/paystack", () => ({ initiateTransfer: jest.fn() }));
jest.mock("../thirdParty/bills", () => ({ enabled: jest.fn(() => true), pay: jest.fn(), requery: jest.fn(), variations: jest.fn(async () => []), requestId: () => "RID-1", balance: jest.fn(async () => 1000000) }));
jest.mock("../services/rollingJacket", () => ({ getStatus: jest.fn(async () => ({ can_withdraw_any_amount: false })), consumeUnlock: jest.fn() }));
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const M = require("../models");
const paystack = require("../thirdParty/paystack");
const bills = require("../thirdParty/bills");
const jacket = require("../services/rollingJacket");
const payouts = require("../services/payouts");

const U = "64b0000000000000000000a1";
const user = (over = {}) => ({ _id: U, email: "ada@x.com", country: "Nigeria", kyc: { is_approved: true }, bank_accounts: [{ _id: "b1", is_default: true, recipient_code: "RCP_1", account_name: "Ada", bank_name: "GTB" }], ...over });
const userService = { withdrawal: jest.fn(async (p) => ({ paystack: true, ...p })) };

beforeEach(() => {
  jest.clearAllMocks();
  M.settingModel.findOne.mockReturnValue(chain(null));
  M.walletModel.findOneAndUpdate.mockResolvedValue({ balance: 0 });
  M.transactionModel.create.mockImplementation(async (d) => ({ _id: "t1", ...d }));
});

describe("minimums", () => {
  test("bank withdrawals start at N1,000", async () => {
    M.userModel.findById.mockResolvedValue(user());
    await expect(payouts.request({ userId: U, amount: 800 }, userService)).rejects.toThrow("minimum withdrawal is NGN 1,000");
    await payouts.request({ userId: U, amount: 1000 }, userService);
    expect(userService.withdrawal).toHaveBeenCalledWith({ amount: 1000 }, U);
  });
  test("the rolling jacket allows smaller amounts but not below N200", async () => {
    jacket.getStatus.mockResolvedValue({ can_withdraw_any_amount: true });
    M.userModel.findById.mockResolvedValue(user());
    await expect(payouts.request({ userId: U, amount: 150 }, userService)).rejects.toThrow("minimum");
    await payouts.request({ userId: U, amount: 300 }, userService);
    expect(userService.withdrawal).toHaveBeenCalled();
  });
});

describe("ID before payout", () => {
  test("an unverified worker's withdrawal is held, not sent", async () => {
    M.userModel.findById.mockResolvedValue(user({ kyc: { is_approved: false } }));
    const r = await payouts.request({ userId: U, amount: 2000 }, userService);
    expect(r.held_for_kyc).toBe(true);
    const created = M.transactionModel.create.mock.calls[0][0];
    expect((Array.isArray(created) ? created[0] : created).status).toBe("held_kyc");
    expect(paystack.initiateTransfer).not.toHaveBeenCalled();
    expect(userService.withdrawal).not.toHaveBeenCalled();
  });
  test("held withdrawals are sent once when the ID is approved", async () => {
    M.transactionModel.find.mockResolvedValue([{ _id: "t1" }, { _id: "t2" }]);
    M.transactionModel.findOneAndUpdate
      .mockResolvedValueOnce({ _id: "t1", amount: 2000, reference: "wd_1", metadata: { currency: "NGN", account_id: "b1" } })
      .mockResolvedValueOnce(null);
    M.userModel.findById.mockResolvedValue(user());
    paystack.initiateTransfer.mockResolvedValue({ status: true, data: { reference: "r", transfer_code: "TRF" } });
    const r = await payouts.releaseHeld(U);
    expect(r.released).toBe(1);
    expect(paystack.initiateTransfer).toHaveBeenCalledTimes(1);
    expect(paystack.initiateTransfer).toHaveBeenCalledWith(2000, "RCP_1", "Wallet withdrawal", "wd_1");
  });
  test("a failed release refunds the wallet", async () => {
    M.transactionModel.find.mockResolvedValue([{ _id: "t1" }]);
    M.transactionModel.findOneAndUpdate.mockResolvedValueOnce({ _id: "t1", amount: 2000, reference: "wd_1", metadata: { currency: "NGN", account_id: "b1" } }).mockResolvedValueOnce({ _id: "t1" });
    M.userModel.findById.mockResolvedValue(user());
    paystack.initiateTransfer.mockRejectedValue(new Error("down"));
    await payouts.releaseHeld(U);
    expect(M.walletModel.updateOne).toHaveBeenCalledWith({ user_id: U }, { $inc: { balance: 2000 } });
  });
  test("cash-out options need an approved ID too", async () => {
    M.userModel.findById.mockResolvedValue(user({ kyc: { is_approved: false } }));
    await expect(payouts.cashout(U, { kind: "airtime", amount: 500, phone: "08031234567", provider: "MTN" })).rejects.toThrow("Verify your ID");
  });
});

describe("payout currency", () => {
  test("a Nigerian worker can be paid in USD at the Finance rate less the fee", async () => {
    M.userModel.findById.mockResolvedValue(user());
    const r = await payouts.request({ userId: U, amount: 15000, currency: "USD", payee: "ada@payoneer.com" }, userService);
    expect(r.payout_amount).toBe(9.85);
    const created = M.transactionModel.create.mock.calls[0][0];
    expect((Array.isArray(created) ? created[0] : created).metadata).toMatchObject({ currency: "USD", rate: 1500, fee_pct: 1.5, manual: true, payee: "ada@payoneer.com" });
  });
  test("currencies follow the worker's country", async () => {
    M.userModel.findById.mockResolvedValue(user({ country: "Ghana" }));
    await expect(payouts.request({ userId: U, amount: 2000, currency: "NGN" }, userService)).rejects.toThrow("aren't available in Ghana");
    expect(payouts.currenciesFor("Kenya")).toEqual(["KES", "USD"]);
    expect(payouts.currenciesFor("Rwanda")).toEqual(["USD", "GBP", "EUR"]);
  });
});

describe("cash-out options", () => {
  test("airtime from N200, refunded if the provider fails", async () => {
    M.userModel.findById.mockResolvedValue(user());
    await expect(payouts.cashout(U, { kind: "airtime", amount: 150, phone: "08031234567", provider: "MTN" })).rejects.toThrow("smallest amount");
    bills.pay.mockResolvedValue({ ok: false, message: "fail" });
    M.transactionModel.findOneAndUpdate.mockResolvedValue({ _id: "c0" });
    await expect(payouts.cashout(U, { kind: "airtime", amount: 200, phone: "08031234567", provider: "MTN" })).rejects.toThrow("wasn't charged");
    expect(M.walletModel.updateOne).toHaveBeenCalledWith({ user_id: U }, { $inc: { balance: 200 } });
  });
  test("no answer from the provider is not refunded at once; it's checked with the provider later", async () => {
    M.userModel.findById.mockResolvedValue(user());
    M.walletModel.updateOne.mockClear();
    const e = new Error("No answer from the provider") as Error & { unknown?: boolean };
    e.unknown = true;
    bills.pay.mockRejectedValue(e);
    const out = await payouts.cashout(U, { kind: "airtime", amount: 500, phone: "08031234567", provider: "MTN" });
    expect(out.status).toBe("pending");
    expect(M.walletModel.updateOne).not.toHaveBeenCalled();
    // Later the provider says it never went through: money back once.
    M.transactionModel.find.mockReturnValue({ sort: () => ({ limit: async () => [{ _id: "c1", user_id: U, amount: 500, metadata: { request_id: "RID-1" } }] }) });
    bills.requery.mockResolvedValue({ failed: true, not_found: true });
    M.transactionModel.findOneAndUpdate.mockResolvedValue({ _id: "c1" });
    const r = await payouts.settlePendingCashouts();
    expect(r.returned).toBe(1);
    expect(M.walletModel.updateOne).toHaveBeenCalledWith({ user_id: U }, { $inc: { balance: 500 } });
  });
  test("data bundles cost the provider's price, not what the app sends", async () => {
    M.userModel.findById.mockResolvedValue(user());
    bills.variations.mockResolvedValue([{ code: "mtn-10gb", name: "10GB 30 days", amount: 3000 }, { code: "mtn-500mb", name: "500MB", amount: 200 }]);
    bills.pay.mockResolvedValue({ ok: true, provider_reference: "V1" });
    M.walletModel.findOneAndUpdate.mockClear();
    M.walletModel.findOneAndUpdate.mockResolvedValue({ balance: 1 });
    await payouts.cashout(U, { kind: "data", amount: 200, variation_code: "mtn-10gb", phone: "08031234567", provider: "MTN" });
    expect(M.walletModel.findOneAndUpdate.mock.calls[0][1].$inc.balance).toBe(-3000);
    await expect(payouts.cashout(U, { kind: "data", variation_code: "made-up", phone: "08031234567", provider: "MTN" })).rejects.toThrow("from the list");
  });
  test("bills are refused until the provider is switched on", async () => {
    bills.enabled.mockReturnValueOnce(false);
    M.userModel.findById.mockResolvedValue(user());
    await expect(payouts.cashout(U, { kind: "tv", amount: 1900, smartcard: "1234567890", provider: "GOtv" })).rejects.toThrow("aren't switched on");
  });
  test("credits move to the employer account with the same email", async () => {
    M.userModel.findById.mockResolvedValue(user());
    M.advertiserModel.findOne.mockResolvedValue({ _id: "adv1" });
    const r = await payouts.cashout(U, { kind: "credits", amount: 500 });
    expect(r.status).toBe("success");
    expect(M.walletModel.findOneAndUpdate).toHaveBeenCalledWith(
      { advertiser_id: "adv1" },
      { $inc: { balance: 500 }, $setOnInsert: { account: "Advertiser" } },
      expect.objectContaining({ upsert: true, session: expect.anything() })
    );
  });
});
