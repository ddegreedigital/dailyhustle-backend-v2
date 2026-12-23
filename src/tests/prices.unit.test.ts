const chain = (v: any) => { const p: any = Promise.resolve(v); p.select = () => p; p.lean = () => p; p.populate = () => p; return p; };
jest.mock("../models", () => ({
  catalogEntryModel: { find: jest.fn(), findOneAndUpdate: jest.fn(), deleteOne: jest.fn() },
  settingModel: { findOne: jest.fn(), findOneAndUpdate: jest.fn() },
}));
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
const M = require("../models");
const catalog = require("../services/platformCatalog");
const pricing = require("../utils/pricing");
const admin = { _id: "a1", first_name: "Ada", last_name: "Bello" };

beforeEach(() => {
  jest.clearAllMocks();
  M.catalogEntryModel.find.mockReturnValue(chain([]));
  M.catalogEntryModel.findOneAndUpdate.mockResolvedValue({ category: "Instagram" });
  M.settingModel.findOne.mockReturnValue(chain({ fee_history: [] }));
  M.settingModel.findOneAndUpdate.mockResolvedValue({});
  pricing.setOverrides({}); pricing.setBundleFeeRates(0.12, 0.1);
});

test("a price change is logged with who, what and from-to", async () => {
  const types = pricing.catalogView().find((c) => c.category === "Instagram").types.map((t) => ({ ...t }));
  const before = types[0].min;
  types[0].min = before + 10;
  await catalog.save({ category: "Instagram", active: true, types, note: "Q1 review" }, admin);
  const upd = M.catalogEntryModel.findOneAndUpdate.mock.calls[0][1];
  const h = upd.$push.history.$each[0];
  expect(h).toMatchObject({ by_name: "Ada Bello", note: "Q1 review" });
  expect(h.changes).toEqual([{ name: types[0].name, from: before, to: before + 10, was_on: true, now_on: true }]);
  expect(upd.$push.history.$slice).toBe(50);
});
test("nothing changed: no history entry", async () => {
  const types = pricing.catalogView().find((c) => c.category === "Instagram").types;
  await catalog.save({ category: "Instagram", active: true, types }, admin);
  expect(M.catalogEntryModel.findOneAndUpdate.mock.calls[0][1].$push).toBeUndefined();
});
test("bulk changes group by campaign type and leave other task types alone", async () => {
  const ig = pricing.catalogView().find((c) => c.category === "Instagram").types;
  const r = await catalog.saveMany({ changes: [{ category: "Instagram", name: ig[0].name, min: 999 }, { category: "Tiktok", name: pricing.catalogView().find((c) => c.category === "Tiktok").types[0].name, active: false }] }, admin);
  expect(r.saved).toEqual(["Instagram", "Tiktok"]);
  const saved = M.catalogEntryModel.findOneAndUpdate.mock.calls[0][1].$set.types;
  expect(saved.find((t) => t.name === ig[0].name).min).toBe(999);
  expect(saved.find((t) => t.name === ig[1].name).min).toBe(ig[1].min);
  await expect(catalog.saveMany({ changes: [{ category: "Nope", name: "x", min: 1 }] }, admin)).rejects.toThrow("Unknown campaign type");
});
test("fees: VAT 0-25%, bundle rates within the normal fee, 3+ never above 2", async () => {
  await expect(catalog.saveFees({ vat_pct: 30 }, admin)).rejects.toThrow("between 0% and 25%");
  await expect(catalog.saveFees({ bundle_fee_2: 0.2 }, admin)).rejects.toThrow("between 0% and 15%");
  await expect(catalog.saveFees({ bundle_fee_2: 0.09 }, admin)).rejects.toThrow("can't be higher than the fee for 2");
  await catalog.saveFees({ bundle_fee_2: 0.13, bundle_fee_3: 0.11 }, admin);
  const upd = M.settingModel.findOneAndUpdate.mock.calls[0][1];
  expect(upd.$set).toEqual({ bundle_fee_2: 0.13, bundle_fee_3: 0.11 });
  expect(upd.$push.fee_history.$each.map((x) => x.field)).toEqual(["Bundle fee, 2 campaigns", "Bundle fee, 3 or more"]);
});
