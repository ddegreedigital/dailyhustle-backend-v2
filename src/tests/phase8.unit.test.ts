/** VAT on top, pacing, data requests, ratings, webhooks, proof checks (no database). */
const chain = (v) => { const p = Promise.resolve(v) as Promise<unknown> & Record<string, unknown>; p.select = () => p; p.lean = () => p; p.sort = () => p; p.limit = () => p; p.populate = () => p; return p; };
jest.mock("../models", () => {
  const mk = () => ({ find: jest.fn(), findOne: jest.fn(), findById: jest.fn(), findOneAndUpdate: jest.fn(), findOneAndDelete: jest.fn(), updateOne: jest.fn(async () => ({})), updateMany: jest.fn(async () => ({})), deleteMany: jest.fn(async () => ({})), countDocuments: jest.fn(), create: jest.fn(), insertMany: jest.fn(), exists: jest.fn(), aggregate: jest.fn() });
  const names = ["userModel", "advertiserModel", "taskModel", "taskProofModel", "transactionModel", "walletModel", "dataRequestModel", "pushSubscriptionModel", "workerListModel", "membershipModel", "apiKeyModel", "ratingModel", "webhookEndpointModel", "webhookDeliveryModel", "proofImageModel", "settingModel", "messageLogModel"];
  return Object.fromEntries(names.map((n) => [n, mk()]));
});
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const M = require("../models");
const pricing = require("../utils/pricing");
const pacing = require("../services/pacing");
const privacy = require("../services/privacy");
const ratings = require("../services/ratings");
const webhooks = require("../services/webhooks");
const checks = require("../services/proofChecks");
const { isPrivate, assertPublicHttps } = require("../utils/netGuard");
const ID = (n) => `64b00000000000000000000${n}`;

beforeEach(() => { jest.clearAllMocks(); pricing.setVatPct(7.5); });

describe("VAT on top of the 15% fee", () => {
  test("quote: worker pay + 15% fee + 7.5% VAT on the fee", () => {
    const q = pricing.quote({ category: "App Download", subCategory: "Mobile App Download", perWorker: 200, workers: 50 });
    expect([q.rewards, q.fee, q.vat, q.total]).toEqual([10000, 1500, 112.5, 11612.5]);
  });
  test("refunds use the campaign's own VAT rate (0 for older campaigns)", () => {
    expect(pricing.extraSlotsCost(20, 15, 7.5)).toBe(348.38); // 300 + 45 fee + 3.38 VAT
    expect(pricing.extraSlotsCost(20, 15, 0)).toBe(345);
  });
  test("rate is set from Settings and bounded", () => {
    pricing.setVatPct(10); expect(pricing.vatPct()).toBe(10);
    pricing.setVatPct(99); expect(pricing.vatPct()).toBe(10);
  });
});

describe("campaign scheduling and pacing", () => {
  test("checks dates and the daily limit", () => {
    expect(pacing.clean(null)).toBeNull();
    expect(() => pacing.clean({ ends_at: new Date(Date.now() + 60000) }, 50)).toThrow("at least an hour");
    expect(() => pacing.clean({ starts_at: new Date(Date.now() + 5 * 86400000), ends_at: new Date(Date.now() + 2 * 86400000) }, 50)).toThrow("after the start");
    expect(() => pacing.clean({ daily_cap: 80 }, 50)).toThrow("daily limit");
    expect(pacing.clean({ daily_cap: "20" }, 50)).toMatchObject({ daily_cap: 20 });
  });
  test("not open before the start or after the end", () => {
    expect(() => pacing.assertRunning({ schedule: { starts_at: new Date(Date.now() + 86400000) } })).toThrow("opens on");
    expect(() => pacing.assertRunning({ schedule: { ends_at: new Date(Date.now() - 1000) } })).toThrow("has ended");
    expect(() => pacing.assertRunning({})).not.toThrow();
  });
  test("daily places: taken atomically, new day resets, full day refuses", async () => {
    const model = { findOneAndUpdate: jest.fn(), updateOne: jest.fn() };
    const task = { _id: ID(1), schedule: { daily_cap: 2 } };
    model.findOneAndUpdate.mockResolvedValueOnce({ ok: 1 });
    await pacing.takePlace(model, task);
    expect(model.findOneAndUpdate.mock.calls[0][0]["pace.count"]).toEqual({ $lt: 2 });
    model.findOneAndUpdate.mockResolvedValueOnce(null).mockResolvedValueOnce({ ok: 1 });
    await pacing.takePlace(model, task);
    expect(model.findOneAndUpdate.mock.calls[2][1].$set.pace.count).toBe(1);
    model.findOneAndUpdate.mockResolvedValue(null);
    await expect(pacing.takePlace(model, task)).rejects.toThrow("Come back tomorrow");
  });
});

describe("data requests", () => {
  test("deletion/correction requests need a kind and, for corrections, details", async () => {
    await expect(privacy.request({ _id: ID(1), type: "User" }, { kind: "everything" })).rejects.toThrow("Choose");
    await expect(privacy.request({ _id: ID(1), type: "User" }, { kind: "correction", details: "x" })).rejects.toThrow("what to correct");
    M.dataRequestModel.findOne.mockReturnValue(chain(null));
    M.dataRequestModel.create.mockImplementation(async (d) => d);
    const r = await privacy.request({ _id: ID(1), type: "User" }, { kind: "deletion" });
    expect(new Date(r.due_at).getTime() - Date.now()).toBeGreaterThan(29 * 86400000);
  });
  test("an account with money or open work can't be deleted yet", async () => {
    M.walletModel.findOne.mockReturnValue(chain({ balance: 500 }));
    M.transactionModel.exists.mockResolvedValue(null);
    M.taskProofModel.exists.mockResolvedValue({ _id: 1 });
    const b = await privacy.blockers("User", ID(1));
    expect(b.join(" ")).toMatch(/still in the wallet.*waiting for review/);
  });
  test("deletion blanks identity and proof contents", async () => {
    await privacy.anonymise("User", ID(1));
    const set = M.userModel.updateOne.mock.calls[0][1].$set;
    expect(set.email).toMatch(/@deleted\.invalid$/);
    expect(set.bank_accounts).toEqual([]);
    expect(M.taskProofModel.updateMany.mock.calls[0][1].$set.src).toEqual({ deleted: true });
    expect(M.pushSubscriptionModel.deleteMany).toHaveBeenCalled();
  });
});

describe("ratings", () => {
  test("worker rates the employer once, after a decision, on their own work", async () => {
    await expect(ratings.rateEmployer({ user_id: ID(9), proof_id: ID(5), stars: 6 })).rejects.toThrow("1 to 5");
    M.taskProofModel.findById.mockReturnValue(chain({ user_id: ID(8), approval_status: "approved" }));
    await expect(ratings.rateEmployer({ user_id: ID(9), proof_id: ID(5), stars: 4 })).rejects.toThrow("not found");
    M.taskProofModel.findById.mockReturnValue(chain({ user_id: ID(9), task_id: ID(6), approval_status: "pending" }));
    await expect(ratings.rateEmployer({ user_id: ID(9), proof_id: ID(5), stars: 4 })).rejects.toThrow("once your work has been reviewed");
    M.taskProofModel.findById.mockReturnValue(chain({ user_id: ID(9), task_id: ID(6), approval_status: "approved" }));
    M.taskModel.findById.mockReturnValue(chain({ advertiser_id: ID(1) }));
    M.ratingModel.create.mockRejectedValueOnce({ code: 11000 });
    await expect(ratings.rateEmployer({ user_id: ID(9), proof_id: ID(5), stars: 4 })).rejects.toThrow("already rated");
  });
  test("an employer's record needs enough history before it shows numbers", async () => {
    M.ratingModel.aggregate.mockResolvedValue([{ avg: 4.333, n: 6 }]);
    M.taskModel.find.mockReturnValue({ distinct: async () => [ID(6)] });
    M.taskProofModel.aggregate.mockResolvedValue([{ n: 3, ok: 3, hrs: 2 }]);
    const r = await ratings.employerRecord(ID(7));
    expect(r).toMatchObject({ stars: 4.3, ratings: 6, approval_rate: null, new_employer: true });
  });
});

describe("webhooks", () => {
  test("only public https addresses", async () => {
    await expect(assertPublicHttps("http://example.com/hook")).rejects.toThrow("https");
    await expect(assertPublicHttps("https://127.0.0.1/hook")).rejects.toThrow("internet");
    await expect(assertPublicHttps("https://localhost/hook")).rejects.toThrow("internet");
    expect(isPrivate("10.1.2.3")).toBe(true);
    expect(isPrivate("169.254.169.254")).toBe(true);
    expect(isPrivate("8.8.8.8")).toBe(false);
  });
  test("signature is HMAC-SHA256 of timestamp.body", () => {
    const crypto = require("crypto");
    expect(webhooks.sign("whsec_x", 1700000000, "{}")).toBe(crypto.createHmac("sha256", "whsec_x").update("1700000000.{}").digest("hex"));
  });
  test("a failed delivery is retried later, then given up", async () => {
    M.webhookDeliveryModel.findOneAndUpdate.mockResolvedValueOnce({ _id: "d1", endpoint_id: "e1", event: "test", payload: {}, attempts: 0 }).mockResolvedValueOnce(null);
    M.webhookEndpointModel.findById.mockReturnValue(chain({ _id: "e1", url: "http://not-https.example", secret: "s", active: true }));
    M.webhookEndpointModel.findOneAndUpdate.mockResolvedValue({ failures_in_row: 1 });
    const r = await webhooks.deliverDue({ limit: 5 });
    expect(r.failed).toBe(1);
    const set = M.webhookDeliveryModel.updateOne.mock.calls[0][1].$set;
    expect(set.status).toBe("pending");
    expect(set.next_at.getTime()).toBeGreaterThan(Date.now() + 50000);
  });
});

