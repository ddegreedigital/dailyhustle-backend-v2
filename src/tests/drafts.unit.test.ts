/* Drafts: continue where you stopped, without keeping anything sensitive. */
const store = [];
jest.mock("../models", () => ({ draftModel: require("../models/draft") }));
jest.mock("../models/draft", () => {
  const m = {
    DAYS: 30,
    findOneAndUpdate: jest.fn((q, u) => {
      let d = store.find((x) => x.owner_type === q.owner_type && String(x.owner_id) === String(q.owner_id) && x.kind === q.kind && x.key === q.key);
      if (!d) { d = { ...q }; store.push(d); }
      Object.assign(d, u.$set, { updatedAt: new Date() });
      return { lean: async () => ({ ...d }) };
    }),
    find: jest.fn((q) => ({ sort: () => ({ limit: () => ({ select: () => ({ lean: async () => store.filter((x) => x.owner_type === q.owner_type && String(x.owner_id) === String(q.owner_id) && (!q.kind || x.kind === q.kind)) }) }) }) })),
    deleteOne: jest.fn(async (q) => { const i = store.findIndex((x) => x.owner_type === q.owner_type && String(x.owner_id) === String(q.owner_id) && x.kind === q.kind && x.key === q.key); if (i >= 0) store.splice(i, 1); return { deletedCount: i >= 0 ? 1 : 0 }; }),
    deleteMany: jest.fn(async () => ({})),
  };
  return m;
});
const drafts = require("../services/drafts");

describe("drafts", () => {
  test("save, list (own only) and discard", async () => {
    await drafts.save("advertiser", "a1", { kind: "campaign.new", title: "Review Nectar", step: 2, data: { title: "Review Nectar", workers: 12 } });
    await drafts.save("advertiser", "a2", { kind: "campaign.new", data: { title: "Someone else" } });
    const mine = await drafts.list("advertiser", "a1");
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ kind: "campaign.new", step: 2, data: { title: "Review Nectar", workers: 12 } });
    expect((await drafts.remove("advertiser", "a1", "campaign.new")).deleted).toBe(1);
    expect(await drafts.list("advertiser", "a1")).toHaveLength(0);
  });
  test("passwords, codes, card and bank numbers, BVN and NIN are never kept", () => {
    const out = drafts.clean({ title: "x", password: "p", otp: "123456", card_number: "4084", cvv: "408", account_number: "0123456789", bvn: "222", nin: "111", pin: "1234", api_key: "k", identification_number: "A123", passport_no: "B1", kyc: { x: 1 }, pass_pct: 80, licence_no: "MFB-1", nested: { token: "t", note: "keep" }, $where: "1", "a.b": 1 });
    expect(out).toEqual({ title: "x", pass_pct: 80, licence_no: "MFB-1", nested: { note: "keep" } });
  });
  test("unknown kinds and oversized drafts are refused", async () => {
    await expect(drafts.save("user", "u1", { kind: "../etc", data: {} })).rejects.toThrow("Unknown draft kind");
    await expect(drafts.save("user", "u1", { kind: "proof", data: { list: Array.from({ length: 30 }, () => "x".repeat(10000)) } })).rejects.toThrow("too large");
  });
});
