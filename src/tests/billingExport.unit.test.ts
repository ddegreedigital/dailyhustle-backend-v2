/**
 * Invoices and receipts: top-ups get invoices with their breakdown, and the
 * export gives every document in a range with pay, fee, VAT and total.
 */
const q = (value: any) => { const p: any = Promise.resolve(value); p.sort = () => p; p.limit = () => p; p.populate = () => p; p.skip = () => p; p.select = () => p; p.lean = () => p; return p; };
jest.mock("../models", () => ({
  advertiserModel: { findById: jest.fn() },
  transactionModel: { find: jest.fn(), findOne: jest.fn(), findOneAndUpdate: jest.fn(), findById: jest.fn() },
  taskModel: { find: jest.fn(), findById: jest.fn() },
  settingModel: { findOne: jest.fn() },
  walletModel: {}, counterModel: { findOneAndUpdate: jest.fn() }, fundingRequestModel: {},
}));
const M = require("../models");
const billing = require("../services/billing");

const ADV = "64b000000000000000000001";
const topup = { _id: "64b0000000000000000000a1", type: "Debit", status: "success", amount: 2875, currency: "NGN", reference: "TASK-TOPUP-t1-1", createdAt: new Date("2026-12-20"),
  description: "Topped up with 25 workers: Follow Nectar", task_id: "t1", metadata: { doc_no: "INV-2026-000010", topup: { workers: 25, per: 100, fee: 375, vat: 28.13, vat_rate: 7.5, title: "Follow Nectar" } } };
const funding = { _id: "64b0000000000000000000a2", type: "Credit", status: "success", amount: 50000, reference: "PSK-1", description: "wallet_funding", createdAt: new Date("2026-12-18"), metadata: { doc_no: "RCT-2026-000004", channel: "card" } };
const campaign = { _id: "64b0000000000000000000a3", type: "Debit", status: "success", amount: 2300, reference: "TASK-1", description: "Task creation: Review", task_id: "t2", createdAt: new Date("2026-12-19"), metadata: { doc_no: "INV-2026-000009" } };

beforeEach(() => {
  jest.clearAllMocks();
  M.settingModel.findOne.mockReturnValue(q({ vat_pct: 7.5 }));
  M.advertiserModel.findById.mockReturnValue(q({ billing: { company_name: "Nectar Foods Ltd" }, email: "ife@nectar.example" }));
  M.taskModel.find.mockReturnValue(q([{ _id: "t2", title: "Review Mama Put", category: "Review", sub_category: "Google Review", reward: { amount_per_worker: 100, fee: 300, vat: 22.5, vat_rate: 7.5 }, slots: { max: 20 } }]));
  M.taskModel.findById.mockReturnValue(q(null));
});

test("a top-up has its own invoice with the added workers, fee and VAT", async () => {
  M.transactionModel.findOne.mockReturnValue(q(topup));
  const d = await billing.getDocument(ADV, topup._id);
  expect(d).toMatchObject({ kind: "invoice", title: "Top-up invoice", number: "INV-2026-000010", total: 2875 });
  expect(d.lines.map((l) => [l.qty, l.amount])).toEqual([[25, 2500], [1, 375], [1, 28.13]]);
  expect(d.vat).toMatchObject({ rate: 7.5, amount: 28.13 });
});

test("top-ups are listed with the other invoices and receipts", async () => {
  M.transactionModel.find.mockReturnValue(q([topup, funding]));
  const list = await billing.listDocuments(ADV, {});
  const query = M.transactionModel.find.mock.calls[0][0];
  expect(query.$or.some((c) => c.reference && c.reference.test("TASK-TOPUP-x-1"))).toBe(true);
  expect(list.map((x) => x.title)).toEqual(["Top-up invoice", "Wallet funding receipt"]);
});

test("export: every document in the range with pay, fee, VAT and total; only invoices when asked", async () => {
  M.transactionModel.find.mockReturnValue(q([funding, campaign, topup]));
  const all = await billing.exportRows({ advertiser_id: ADV, from: "2026-12-01", to: "2026-12-31" });
  expect(all.rows.map((r) => [r.number, r.document, r.worker_pay, r.platform_fee, r.vat, r.total])).toEqual([
    ["RCT-2026-000004", "Wallet funding receipt", 0, 0, 0, 50000],
    ["INV-2026-000009", "Campaign invoice", 2000, 300, 22.5, 2300],
    ["INV-2026-000010", "Top-up invoice", 2500, 375, 28.13, 2875],
  ]);
  const q0 = M.transactionModel.find.mock.calls[0][0];
  expect(q0.advertiser_id).toBe(ADV);
  M.transactionModel.find.mockReturnValue(q([funding, campaign, topup]));
  const inv = await billing.exportRows({ advertiser_id: ADV, kind: "invoice" });
  expect(inv.rows.every((r) => r.kind === "invoice")).toBe(true);
});

test("spreadsheet: opens in Excel (UTF-8 mark), has headings, and formulas can't run", async () => {
  M.transactionModel.find.mockReturnValue(q([{ ...campaign, description: "Task creation: =HYPERLINK(\"x\")" }]));
  M.taskModel.find.mockReturnValue(q([]));
  const out = await billing.exportCsv({ advertiser_id: ADV, from: "2026-12-01", to: "2026-12-31", kind: "invoice" });
  expect(out.filename).toBe("dailyhustle-invoices-2026-12-01-to-2026-12-31.csv");
  expect(out.csv.charCodeAt(0)).toBe(0xfeff);
  expect(out.csv.split("\n")[0]).toBe("\uFEFFDate,Number,Document,Details,Reference,Worker pay,Platform fee,VAT,Total,Currency,Status");
  expect(out.csv).not.toMatch(/,=HYPERLINK/);
});

test("staff export covers every employer and names each one", async () => {
  M.transactionModel.find.mockReturnValue(q([{ ...funding, advertiser_id: { first_name: "Ife", email: "ife@nectar.example", billing: { company_name: "Nectar Foods Ltd" } } }]));
  const out = await billing.exportCsv({ from: "2026-12-01", to: "2026-12-31" });
  expect(M.transactionModel.find.mock.calls[0][0].advertiser_id).toBeUndefined();
  expect(out.csv).toContain("Employer,Employer email");
  expect(out.csv).toContain("Nectar Foods Ltd,ife@nectar.example");
});
