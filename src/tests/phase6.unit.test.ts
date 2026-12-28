/** Phase 6 (no database): wallet funding safety, invoices, bank-transfer funding, API keys, bundles. */
const chain = (v) => { const p = Promise.resolve(v) as Promise<unknown> & Record<string, unknown>; p.select = () => p; p.lean = () => p; p.sort = () => p; p.skip = () => p; p.limit = () => p; p.populate = () => p; p.session = () => p; return p; };
jest.mock("../models", () => {
  const mk = () => ({ find: jest.fn(), findOne: jest.fn(), findById: jest.fn(), findOneAndUpdate: jest.fn(), findByIdAndUpdate: jest.fn(), updateOne: jest.fn(() => chain({})), countDocuments: jest.fn(), create: jest.fn() });
  return { userModel: mk(), advertiserModel: mk(), transactionModel: mk(), walletModel: mk(), taskModel: mk(), taskProofModel: mk(), settingModel: mk(), counterModel: mk(), fundingRequestModel: mk(), apiKeyModel: mk(), adminModel: mk(), platformFundingModel: { findOne: jest.fn(() => chain(null)) } };
});
jest.mock("../thirdParty/paystack", () => ({ initializeTransaction: jest.fn(), verifyTransaction: jest.fn() }));
jest.mock("../services/referrals", () => ({}));
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const mongoose = require("mongoose");
const M = require("../models");
const payments = require("../services/payments");
const billing = require("../services/billing");
const apiKeys = require("../services/apiKeys");
const bundles = require("../services/bundles");
const ID = (n) => `64b00000000000000000000${n}`;

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(mongoose, "startSession").mockResolvedValue({ withTransaction: async (fn) => fn(), endSession: async () => null });
});

describe("wallet funding", () => {
  const tx = { _id: "t1", reference: "DH_1", amount: 5000, advertiser_id: ID(1) };
  test("credits once, even if verify and the webhook arrive together", async () => {
    M.transactionModel.findOneAndUpdate.mockResolvedValueOnce({ _id: "t1" }).mockResolvedValueOnce(null);
    M.walletModel.findOne.mockReturnValue(chain({ _id: "w1", balance: 0 }));
    M.walletModel.findByIdAndUpdate.mockResolvedValue({});
    const a = await payments._processSuccessfulPayment(tx, { amount: 500000, currency: "NGN", reference: "DH_1" });
    const b = await payments._processSuccessfulPayment(tx, { amount: 500000, currency: "NGN", reference: "DH_1" });
    expect([a, b]).toEqual([true, false]);
    expect(M.walletModel.findByIdAndUpdate).toHaveBeenCalledTimes(1);
  });
  test("an underpayment or wrong currency is not credited", async () => {
    expect(await payments._processSuccessfulPayment(tx, { amount: 100000, currency: "NGN" })).toBe(false);
    expect(await payments._processSuccessfulPayment(tx, { amount: 500000, currency: "USD" })).toBe(false);
    expect(M.walletModel.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(M.transactionModel.findOneAndUpdate.mock.calls[0][1].status).toBe("failed");
  });
  test("funding no longer adds the same money to the platform wallet", async () => {
    M.transactionModel.findOneAndUpdate.mockResolvedValue({ _id: "t1" });
    M.walletModel.findOne.mockReturnValue(chain({ _id: "w1" }));
    M.walletModel.findByIdAndUpdate.mockResolvedValue({});
    await payments._processSuccessfulPayment(tx, { amount: 500000, currency: "NGN" });
    const accounts = M.walletModel.findOne.mock.calls.map((c) => c[0].account);
    expect(accounts).not.toContain("Admin");
  });
});

describe("invoices", () => {
  test("campaign invoice: worker pay + fee, VAT inside the fee, number given once", async () => {
    M.transactionModel.findOne.mockReturnValue(chain({ _id: ID(5), advertiser_id: ID(1), type: "Debit", status: "success", description: "Task creation: Follow", amount: 1150, task_id: ID(6), createdAt: new Date(), metadata: {} }));
    M.counterModel.findOneAndUpdate.mockResolvedValue({ seq: 42 });
    M.transactionModel.findOneAndUpdate.mockResolvedValue({ ok: 1 });
    M.advertiserModel.findById.mockReturnValue(chain({ email: "a@b.co", billing: { company_name: "Nectar Ltd", tin: "12345678-0001" } }));
    M.settingModel.findOne.mockReturnValue(chain({ vat_pct: 7.5 }));
    M.taskModel.findById.mockReturnValue(chain({ title: "Follow", reward: { amount_per_worker: 20 }, slots: { max: 50 } }));
    const d = await billing.getDocument(ID(1), ID(5));
    expect(d.number).toMatch(/^INV-\d{4}-000042$/);
    expect(d.lines[0].amount).toBe(1000);
    expect(d.vat.amount).toBe(10.47);
    expect(d.lines[1].amount + d.lines[2].amount).toBeCloseTo(150, 2);
    expect(d.total).toBe(1150);
    expect(d.buyer.company_name).toBe("Nectar Ltd");
  });
  test("someone else's document is not found", async () => {
    M.transactionModel.findOne.mockReturnValue(chain(null));
    await expect(billing.getDocument(ID(2), ID(5))).rejects.toThrow("not found");
  });
});

describe("bank-transfer funding", () => {
  test("limits and set-up", async () => {
    await expect(billing.requestTransfer(ID(1), { amount: 1000 })).rejects.toThrow("from ₦50,000");
    M.settingModel.findOne.mockReturnValue(chain({ funding_bank: { account_number: "" } }));
    await expect(billing.requestTransfer(ID(1), { amount: 100000 })).rejects.toThrow("isn't set up");
  });
  test("Finance confirmation credits exactly once", async () => {
    M.fundingRequestModel.findOne.mockReturnValue(chain(null));
    M.fundingRequestModel.findById.mockReturnValue(chain({ _id: ID(7), status: "awaiting_payment", amount: 150000 }));
    M.settingModel.findOne.mockReturnValue(chain({}));
    M.fundingRequestModel.findOneAndUpdate.mockResolvedValueOnce({ _id: "f1", advertiser_id: ID(1), amount: 150000, reference: "DHT-1", invoice_no: "PRO-2026-000001" }).mockResolvedValueOnce(null);
    M.walletModel.findOneAndUpdate.mockResolvedValue({});
    M.transactionModel.create.mockResolvedValue([{}]);
    await billing.confirmTransfer({ id: ID(7), bank_reference: "GTB-998877" }, { _id: ID(9) });
    await expect(billing.confirmTransfer({ id: ID(7), bank_reference: "GTB-998877" }, { _id: ID(9) })).rejects.toThrow("isn't waiting");
    expect(M.walletModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(M.walletModel.findOneAndUpdate.mock.calls[0][1].$inc.balance).toBe(150000);
  });

  test("a large transfer needs two staff, and the first can't confirm it", async () => {
    M.walletModel.findOneAndUpdate.mockClear();
    M.fundingRequestModel.findOne.mockReturnValue(chain(null));
    M.settingModel.findOne.mockReturnValue(chain({ funding_second_check_over: 200000 }));
    M.fundingRequestModel.findById.mockReturnValue(chain({ _id: ID(8), status: "awaiting_payment", amount: 500000 }));
    M.fundingRequestModel.findOneAndUpdate.mockResolvedValueOnce({ toObject: () => ({ _id: ID(8) }) });
    const first = await billing.confirmTransfer({ id: ID(8), bank_reference: "GTB-1" }, { _id: ID(9), first_name: "Ada" });
    expect(first.needs_second).toBe(true);
    expect(M.walletModel.findOneAndUpdate).not.toHaveBeenCalled();
    M.fundingRequestModel.findById.mockReturnValue(chain({ _id: ID(8), status: "awaiting_payment", amount: 500000, first_check: { by: ID(9), bank_reference: "GTB-1" } }));
    await expect(billing.confirmTransfer({ id: ID(8), bank_reference: "GTB-1" }, { _id: ID(9) })).rejects.toThrow("another staff member");
    await expect(billing.confirmTransfer({ id: ID(8), bank_reference: "GTB-2" }, { _id: ID(10) })).rejects.toThrow("both must match");
    M.fundingRequestModel.findOneAndUpdate.mockResolvedValueOnce({ _id: ID(8), advertiser_id: ID(1), amount: 500000, reference: "DHT-8" });
    M.walletModel.findOneAndUpdate.mockResolvedValue({});
    M.transactionModel.create.mockResolvedValue([{}]);
    await billing.confirmTransfer({ id: ID(8), bank_reference: "GTB-1" }, { _id: ID(10) });
    expect(M.walletModel.findOneAndUpdate.mock.calls[0][1].$inc.balance).toBe(500000);
  });

  test("one bank reference can't confirm two payments", async () => {
    M.fundingRequestModel.findOne.mockReturnValue(chain({ _id: ID(3) }));
    await expect(billing.confirmTransfer({ id: ID(7), bank_reference: "GTB-998877" }, { _id: ID(9) })).rejects.toThrow("already been used");
  });
});

describe("API keys", () => {
  test("shown once, stored hashed", async () => {
    M.apiKeyModel.countDocuments.mockResolvedValue(0);
    M.apiKeyModel.create.mockResolvedValue({});
    const r = await apiKeys.create(ID(1), { name: "Shop", scopes: ["campaigns:read", "bogus"] }, ID(1));
    expect(r.key).toMatch(/^dh_live_[a-f0-9]{40}$/);
    const saved = M.apiKeyModel.create.mock.calls[0][0];
    expect(saved.hash).toBe(apiKeys.hash(r.key));
    expect(JSON.stringify(saved)).not.toContain(r.key);
    expect(saved.scopes).toEqual(["campaigns:read"]);
  });
  test("bad or revoked keys are refused", async () => {
    await expect(apiKeys.authenticate("nope")).rejects.toThrow("valid API key");
    M.apiKeyModel.findOne.mockReturnValue(chain(null));
    await expect(apiKeys.authenticate(`dh_live_${"a".repeat(40)}`)).rejects.toThrow("not valid or was revoked");
  });
});

describe("bundles", () => {
  const item = (cat, type, per, n) => ({ title: `${cat} ${type}`, category: cat, sub_category: type, reward: { amount_per_worker: per }, slots: { max: n } });
  test("price checks and wallet check before anything is charged", async () => {
    const svc = { create: jest.fn() };
    await expect(bundles.launch({ advertiser_id: ID(1), items: [item("App Download", "Mobile App Download", 150, 10)] }, {}, null, svc)).rejects.toThrow("at least 2");
    await expect(bundles.launch({ advertiser_id: ID(1), items: [item("App Download", "Mobile App Download", 10, 10), item("App Download", "Mobile App Download", 150, 10)] }, {}, null, svc)).rejects.toThrow("Campaign 1");
    M.walletModel.findOne.mockReturnValue(chain({ balance: 100 }));
    // ₦2,500 of worker pay at the 12% bundle fee (₦2,903.13 at the normal 15%).
    await expect(bundles.launch({ advertiser_id: ID(1), items: [item("App Download", "Mobile App Download", 150, 10), item("App Download", "Mobile Web Sign-Up", 100, 10)] }, {}, null, svc)).rejects.toThrow("costs ₦2,822.5");
    expect(svc.create).not.toHaveBeenCalled();
  });
  test("creates each campaign with a shared bundle id", async () => {
    M.walletModel.findOne.mockReturnValue(chain({ balance: 10000 }));
    const svc = { create: jest.fn(async (p) => ({ _id: p.title })) };
    const r = await bundles.launch({ advertiser_id: ID(1), items: [item("App Download", "Mobile App Download", 150, 10), item("App Download", "Mobile Web Sign-Up", 100, 10)] }, {}, null, svc);
    expect(r.created).toHaveLength(2);
    expect(new Set(svc.create.mock.calls.map((c) => c[0].bundle_id)).size).toBe(1);
  });
});
