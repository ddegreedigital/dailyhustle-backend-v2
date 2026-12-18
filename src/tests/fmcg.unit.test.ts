/* FMCG jobs: rules (tobacco, infant formula, alcohol, FCCPC, adverts), proof, outlet location checks, results and the location purge. */
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
jest.mock("../models", () => {
  const { memoryModel } = require("./helpers/memoryModel");
  return { taskModel: memoryModel(), taskProofModel: memoryModel() };
});
const M = require("../models");
const F = require("../utils/fmcg");
const political = require("../utils/political");
const svc = require("../services/fmcg");

const BASE = { brand: "Nectar Foods", product_type: "beverages", products: ["Mango Fresh 1L", "Mango Fresh 50cl"], confirmed: true };
const NOW = Date.parse("2026-12-17T10:00:00Z");
const reading = (lat, lng, acc = 20, at = NOW) => `${lat},${lng},${acc},${at}`;

describe("FMCG rules", () => {
  test("cleans a shelf check with optional target areas", () => {
    const f = F.cleanFmcg({ ...BASE, areas: [{ name: "Ikeja", lat: 6.6018, lng: 3.3515, radius_km: 5 }] }, "Shelf Check");
    expect(f).toMatchObject({ template: "fmcg", type: "Shelf Check", group: "audit", brand: "Nectar Foods", product_type: "beverages", areas: [{ name: "Ikeja", radius_km: 5 }] });
    expect(F.cleanFmcg(BASE, "Price Check").areas).toEqual([]);
  });
  test("refuses tobacco and nicotine (National Tobacco Control Act)", () => {
    expect(() => F.cleanFmcg({ ...BASE, products: ["Menthol cigarettes 20s"] }, "Shelf Check")).toThrow("Tobacco Control Act");
    expect(() => F.cleanFmcg({ ...BASE, brand: "CloudVape" , products: ["Vape pen"] }, "Price Check")).toThrow("Tobacco");
  });
  test("infant formula: store audits only (Breast-Milk Substitutes Act); alcohol: audits and surveys", () => {
    const baby = { ...BASE, product_type: "baby_food", products: ["Infant formula 400g"] };
    expect(F.cleanFmcg(baby, "Shelf Check").type).toBe("Shelf Check");
    expect(() => F.cleanFmcg({ ...baby, questions: [{ question: "How does it taste?", options: ["Good", "Bad"] }] }, "Taste & Rate")).toThrow("Breast-Milk Substitutes");
    const beer = { ...BASE, product_type: "alcohol", products: ["Lager 60cl"] };
    expect(F.cleanFmcg({ ...beer, questions: [{ question: "Where do you buy it?", options: ["Bar", "Shop"] }] }, "Consumer Survey").type).toBe("Consumer Survey");
    expect(() => F.cleanFmcg({ ...beer, ad_approved: true }, "Recipe & Usage Post")).toThrow("store audits and consumer surveys only");
  });
  test("Buy & Earn needs an FCCPC approval number; posts need ad approval", () => {
    expect(() => F.cleanFmcg(BASE, "Buy & Earn")).toThrow("FCCPC");
    expect(F.cleanFmcg({ ...BASE, fccpc_approval: "FCCPC/SP/2026/123" }, "Buy & Earn").fccpc_approval).toBe("FCCPC/SP/2026/123");
    expect(() => F.cleanFmcg(BASE, "Recipe & Usage Post")).toThrow("ARCON");
    expect(() => F.cleanFmcg({ ...BASE, confirmed: false }, "Shelf Check")).toThrow("statement");
  });
  test("surveys: questions become choice fields", () => {
    const f = F.cleanFmcg({ ...BASE, questions: [{ question: "How do you rate the taste?", options: ["Great", "Okay", "Poor"] }] }, "Taste & Rate");
    const p = F.proofFor("Taste & Rate", f);
    expect(p.map((x) => x.type)).toEqual(["choice", "shot", "check"]);
    expect(() => F.cleanFmcg({ ...BASE, questions: [] }, "Consumer Survey")).toThrow("1 to 10");
  });
  test("outlet location: fresh and accurate; inside a target area if set; pin rounded to ~100 m", () => {
    const anywhere = F.checkOutlet([], reading(6.60183, 3.35151), NOW);
    expect(anywhere).toMatchObject({ ok: true, area: "Any area", km: null, outlet: { lat: 6.602, lng: 3.352 } });
    expect(F.checkOutlet([], reading(6.6, 3.35, 900), NOW).ok).toBe(false);
    expect(F.checkOutlet([], reading(6.6, 3.35, 20, NOW - 60 * 60e3), NOW).ok).toBe(false);
    const areas = [{ name: "Ikeja", lat: 6.6018, lng: 3.3515, radius_km: 3 }];
    expect(F.checkOutlet(areas, reading(6.61, 3.36), NOW)).toMatchObject({ ok: true, area: "Ikeja" });
    expect(F.checkOutlet(areas, reading(9.07, 7.4), NOW).ok).toBe(false);
  });
  test("employers see the area and the rounded pin, never the exact reading", () => {
    const rows = political.forEmployer({ category: "FMCG" }, [{ src: { outlet: "Shoprite" }, location: { lat: 6.60183, lng: 3.35151, accuracy_m: 12, area: "Ikeja", km: 0.3, outlet: { lat: 6.602, lng: 3.352 } } }]);
    expect(rows[0].location).toEqual({ area: "Ikeja", km: 0.3, outlet: { lat: 6.602, lng: 3.352 } });
    expect(rows[0].src.outlet).toBe("Shoprite");
  });
});

describe("FMCG results and purge", () => {
  beforeEach(() => { M.taskModel.rows.splice(0); M.taskProofModel.rows.splice(0); });
  test("shelf check summary: outlets, stock and price rows", async () => {
    const t = M.taskModel.insert({ advertiser_id: "emp1", category: "FMCG", sub_category: "Shelf Check", fmcg: F.cleanFmcg(BASE, "Shelf Check") });
    const add = (o, s, st = "approved") => M.taskProofModel.insert({ task_id: t._id, submission_progress: "UPLOADED_PROOF", approval_status: st, src: { outlet: o, in_stock: s, price: "₦1,200" }, location: { area: "Any area", outlet: { lat: 6.6, lng: 3.35 } } });
    add("Shoprite Ikeja", "All of them"); add("Mama Nkechi shop", "None"); add("Justrite", "Some of them", "pending"); add("Old", "None", "rejected");
    const r = await svc.results(t._id, { type: "advertiser", _id: "emp1" });
    expect(r.rows.length).toBe(3);
    expect(r.summary).toMatchObject({ outlets: 3, in_stock_pct: 67, fully_stocked_pct: 33 });
    await expect(svc.results(t._id, { type: "advertiser", _id: "emp2" })).rejects.toThrow("not found");
  });
  test("survey totals show from 5 answers", async () => {
    const f = F.cleanFmcg({ ...BASE, questions: [{ question: "Where do you buy juice?", options: ["Supermarket", "Kiosk"] }] }, "Consumer Survey");
    const t = M.taskModel.insert({ advertiser_id: "emp1", category: "FMCG", sub_category: "Consumer Survey", fmcg: f });
    for (let i = 0; i < 4; i++) M.taskProofModel.insert({ task_id: t._id, submission_progress: "UPLOADED_PROOF", approval_status: "approved", src: { q1: i % 2 ? "Kiosk" : "Supermarket" } });
    let r = await svc.results(t._id, { type: "advertiser", _id: "emp1" });
    expect(r.shown).toBe(false);
    expect(r.questions[0].options[0].count).toBeNull();
    M.taskProofModel.insert({ task_id: t._id, submission_progress: "UPLOADED_PROOF", approval_status: "approved", src: { q1: "Kiosk" } });
    r = await svc.results(t._id, { type: "admin", _id: "s1" });
    expect(r.questions[0].options).toEqual([{ option: "Supermarket", count: 2, pct: 40 }, { option: "Kiosk", count: 3, pct: 60 }]);
  });
  test("exact readings are deleted 30 days after review; area and pin stay", async () => {
    const t = M.taskModel.insert({ category: "FMCG", fmcg: { template: "fmcg" } });
    const old = M.taskProofModel.insert({ task_id: t._id, approval_status: "approved", updatedAt: new Date(NOW - 31 * 864e5), location: { lat: 6.6, lng: 3.35, accuracy_m: 9, area: "Ikeja", outlet: { lat: 6.6, lng: 3.35 } } });
    M.taskProofModel.insert({ task_id: t._id, approval_status: "approved", updatedAt: new Date(NOW - 2 * 864e5), location: { lat: 6.6, lng: 3.35, accuracy_m: 9 } });
    await svc.tick(new Date(NOW));
    const a = M.taskProofModel.rows.find((r) => r._id === old._id);
    expect(a.location.lat).toBeUndefined();
    expect(a.location.outlet).toEqual({ lat: 6.6, lng: 3.35 });
    expect(M.taskProofModel.rows[1].location.lat).toBe(6.6);
  });
});
