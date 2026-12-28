/**
 * Employer billing: billing details, invoices and receipts with running
 * numbers, and wallet funding by bank transfer against an invoice.
 */
const crypto = require("crypto");
const mongoose = require("mongoose");
const { advertiserModel, transactionModel, taskModel, settingModel, walletModel, counterModel, fundingRequestModel } = require("../models");
const { AppError } = require("../middleware/error");

const r2 = (n: any) => Math.round((Number(n) || 0) * 100) / 100;
const pct = (rate: any) => `${Math.round((Number.isFinite(Number(rate)) && Number(rate) > 0 ? Number(rate) : 0.15) * 1000) / 10}%`;
const SELLER = () => ({
  name: process.env.BILLING_SELLER_NAME || "Dohperm Degree Digital Ltd (D-Degree Digital Hub), operator of DailyHustle",
  address: process.env.BILLING_SELLER_ADDRESS || "16B Akintan Street, Dideolu Estate, Ogba, Ikeja, Lagos, Nigeria",
  rc: process.env.BILLING_SELLER_RC || "RC 1794712",
  tin: process.env.BILLING_SELLER_TIN || "",
  email: process.env.BILLING_SELLER_EMAIL || "billing@dailyhustle.fun",
});

const nextNumber = async (series: string) => {
  const year = new Date().getFullYear();
  const c = await counterModel.findOneAndUpdate({ _id: `${series}-${year}` }, { $inc: { seq: 1 } }, { upsert: true, new: true });
  return `${series}-${year}-${String(c.seq).padStart(6, "0")}`;
};

const numberFor = async (t: any, series: string) => {
  if (t.metadata && t.metadata.doc_no) return t.metadata.doc_no;
  const no = await nextNumber(series);
  const set = await transactionModel.findOneAndUpdate(
    { _id: t._id, "metadata.doc_no": { $exists: false } },
    { $set: { "metadata.doc_no": no } },
    { new: true },
  );
  if (set) return no;
  const again = await transactionModel.findById(t._id).select("metadata").lean();
  return again && again.metadata && again.metadata.doc_no;
};

const TOPUP = /^TASK-TOPUP-/;
const KIND = (t: any) => {
  if (t.description === "wallet_funding" && t.type === "Credit") return { kind: "receipt", series: "RCT", title: "Wallet funding receipt" };
  if (t.type === "Debit" && TOPUP.test(t.reference || "")) return { kind: "invoice", series: "INV", title: "Top-up invoice" };
  if (t.type === "Debit" && /^Task creation/.test(t.description || "")) return { kind: "invoice", series: "INV", title: "Campaign invoice" };
  if (t.type === "Debit" && /^Bonus for work/.test(t.description || "")) return { kind: "receipt", series: "RCT", title: "Worker bonus receipt" };
  return null;
};

const DOC_QUERY = { status: "success", $or: [{ description: "wallet_funding", type: "Credit" }, { type: "Debit", description: /^(Task creation|Bonus for work)/ }, { type: "Debit", reference: TOPUP }] };

const getBilling = async (advertiser_id: any) => {
  const a = await advertiserModel.findById(advertiser_id).select("billing first_name last_name email").lean();
  if (!a) throw new AppError(404, "Account not found.");
  return { company_name: a.billing?.company_name || "", address: a.billing?.address || "", tin: a.billing?.tin || "", email: a.billing?.email || a.email || "" };
};

const updateBilling = async (advertiser_id: any, b: any = {}) => {
  const clean = {
    company_name: String(b.company_name || "").trim().slice(0, 120),
    address: String(b.address || "").trim().slice(0, 300),
    tin: String(b.tin || "").trim().slice(0, 30),
    email: String(b.email || "").trim().toLowerCase().slice(0, 120),
  };
  if (clean.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean.email)) throw new AppError(400, "Enter a valid billing email.");
  if (clean.tin && !/^[A-Za-z0-9-]{6,30}$/.test(clean.tin)) throw new AppError(400, "Enter a valid tax ID (TIN).");
  await advertiserModel.updateOne({ _id: advertiser_id }, { $set: { billing: clean } });
  return clean;
};

const listDocuments = async (advertiser_id: any, { page = 1, limit = 30 }: any = {}) => {
  const lim = Math.min(100, Math.max(1, Number(limit) || 30));
  const rows = await transactionModel
    .find({ advertiser_id, ...DOC_QUERY })
    .sort({ createdAt: -1 }).skip((Math.max(1, Number(page) || 1) - 1) * lim).limit(lim).lean();
  return rows.map((t: any) => ({ id: t._id, date: t.createdAt, ...KIND(t), amount: r2(t.amount), description: t.description, number: t.metadata && t.metadata.doc_no }));
};

const linesFor = (t: any, k: any, vatPct: number, task: any) => {
  let lines: any[];
  let vat: any = null;
  const tu = t.metadata && t.metadata.topup;
  if (TOPUP.test(t.reference || "")) {
    if (tu && Number(tu.workers) > 0) {
      lines = [
        { item: `Worker pay: ${tu.title || (task && task.title) || "campaign"} (${tu.workers} more workers)`, qty: tu.workers, unit: r2(tu.per), amount: r2(tu.per * tu.workers) },
        { item: `Platform fee (${pct(tu.fee_rate)})`, qty: 1, unit: r2(tu.fee), amount: r2(tu.fee) },
        ...(Number(tu.vat) > 0 ? [{ item: `VAT ${tu.vat_rate}% on platform fee`, qty: 1, unit: r2(tu.vat), amount: r2(tu.vat) }] : []),
      ];
      if (Number(tu.vat) > 0) vat = { rate: tu.vat_rate, amount: r2(tu.vat), note: "VAT is charged on the platform fee only, not on worker pay." };
    } else {
      lines = [{ item: t.description, qty: 1, unit: r2(t.amount), amount: r2(t.amount) }];
    }
  } else if (k.kind === "invoice" && t.task_id) {
    const per = task?.reward?.amount_per_worker || 0;
    const n = task?.slots?.max || 0;
    const rewards = r2(per * n);
    const label = `Worker pay: ${task?.title || "campaign"} (${task?.category || ""} · ${task?.sub_category || ""})`;
    if (task?.reward && Number.isFinite(task.reward.vat) && Number.isFinite(task.reward.fee)) {
      const rate = task.reward.vat_rate ?? vatPct;
      vat = { rate, amount: r2(task.reward.vat), note: "VAT is charged on the platform fee only, not on worker pay." };
      lines = [
        { item: label, qty: n, unit: per, amount: rewards },
        { item: `Platform fee (${pct(task.reward.fee_rate)}${task.bundle_id && Number(task.reward.fee_rate) < 0.15 ? ", bundle rate" : ""})`, qty: 1, unit: r2(task.reward.fee), amount: r2(task.reward.fee) },
        { item: `VAT ${rate}% on platform fee`, qty: 1, unit: r2(task.reward.vat), amount: r2(task.reward.vat) },
      ];
    } else {
      const fee = r2(t.amount - rewards);
      const vatAmt = r2((fee * vatPct) / (100 + vatPct));
      vat = { rate: vatPct, amount: vatAmt, note: "VAT is included in the platform fee." };
      lines = [
        { item: label, qty: n, unit: per, amount: rewards },
        { item: "Platform fee (excluding VAT)", qty: 1, unit: r2(fee - vatAmt), amount: r2(fee - vatAmt) },
        { item: `VAT ${vatPct}% on platform fee`, qty: 1, unit: vatAmt, amount: vatAmt },
      ];
    }
  } else {
    lines = [{ item: k.title === "Wallet funding receipt" ? `Wallet funding${t.metadata && t.metadata.channel ? ` (${t.metadata.channel})` : ""}` : t.description, qty: 1, unit: r2(t.amount), amount: r2(t.amount) }];
  }
  return { lines, vat };
};

const getDocument = async (advertiser_id: any, id: any) => {
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Document not found.");
  const t = await transactionModel.findOne({ _id: id, advertiser_id, status: "success" }).lean();
  const k = t && KIND(t);
  if (!k) throw new AppError(404, "Document not found.");
  const number = await numberFor(t, k.series);
  const [buyer, setting] = await Promise.all([getBilling(advertiser_id), settingModel.findOne().select("vat_pct").lean()]);
  const vatPct = setting && Number.isFinite(setting.vat_pct) ? setting.vat_pct : 7.5;
  const task = k.kind === "invoice" && t.task_id ? await taskModel.findById(t.task_id).select("title category sub_category reward slots bundle_id").lean() : null;
  const { lines, vat } = linesFor(t, k, vatPct, task);
  return {
    kind: k.kind, title: k.title, number, date: t.createdAt, reference: t.reference,
    seller: SELLER(), buyer, lines, vat, total: r2(t.amount), currency: t.currency || "NGN",
    status: "Paid",
  };
};

const MAX_EXPORT = 5000;
const exportRows = async ({ advertiser_id, from, to, kind }: any = {}) => {
  const { range } = require("./ledger");
  const { start, end } = range({ from, to });
  const q: Record<string, any> = { ...DOC_QUERY, createdAt: { $gte: start, $lte: end }, ...(advertiser_id && { advertiser_id }) };
  let txs = await transactionModel.find(q).sort({ createdAt: 1 }).limit(MAX_EXPORT + 1)
    .populate(advertiser_id ? "" : { path: "advertiser_id", select: "first_name last_name email billing.company_name" }).lean();
  if (txs.length > MAX_EXPORT) throw new AppError(400, `More than ${MAX_EXPORT.toLocaleString()} documents. Choose a shorter date range.`);
  if (kind === "invoice" || kind === "receipt") txs = txs.filter((t: any) => KIND(t) && KIND(t)!.kind === kind);
  const setting = await settingModel.findOne().select("vat_pct").lean();
  const vatPct = setting && Number.isFinite(setting.vat_pct) ? setting.vat_pct : 7.5;
  const ids = [...new Set(txs.filter((t: any) => t.task_id).map((t: any) => String(t.task_id)))];
  const tasks = new Map<string, any>((ids.length ? await taskModel.find({ _id: { $in: ids } }).select("title category sub_category reward slots bundle_id").lean() : []).map((x: any) => [String(x._id), x]));
  const rows: any[] = [];
  for (const t of txs) {
    const k = KIND(t); if (!k) continue;
    const number = await numberFor(t, k.series);
    const { lines, vat } = linesFor(t, k, vatPct, k.kind === "invoice" && t.task_id ? tasks.get(String(t.task_id)) || null : null);
    const pay = r2(lines.filter((l) => /^Worker pay/.test(l.item)).reduce((a, l) => a + l.amount, 0));
    const fee = r2(lines.filter((l) => /^Platform fee/.test(l.item)).reduce((a, l) => a + l.amount, 0));
    const a = !advertiser_id && t.advertiser_id && typeof t.advertiser_id === "object" ? t.advertiser_id : null;
    rows.push({
      date: t.createdAt, number, document: k.title, kind: k.kind, reference: t.reference,
      details: lines.length === 1 ? lines[0].item : (lines[0] && lines[0].item) || t.description,
      worker_pay: pay, platform_fee: fee, vat: vat ? r2(vat.amount) : 0, total: r2(t.amount), currency: t.currency || "NGN", status: "Paid",
      ...(a && { employer: (a.billing && a.billing.company_name) || [a.first_name, a.last_name].filter(Boolean).join(" ") || a.email, employer_email: a.email }),
    });
  }
  return { rows, from: start, to: end, seller: SELLER() };
};
const EXPORT_COLS = (withEmployer: boolean) => [
  ["Date", (r: any) => r.date], ["Number", (r: any) => r.number], ["Document", (r: any) => r.document],
  ...(withEmployer ? [["Employer", (r: any) => r.employer], ["Employer email", (r: any) => r.employer_email]] : []),
  ["Details", (r: any) => r.details], ["Reference", (r: any) => r.reference], ["Worker pay", (r: any) => r.worker_pay], ["Platform fee", (r: any) => r.platform_fee],
  ["VAT", (r: any) => r.vat], ["Total", (r: any) => r.total], ["Currency", (r: any) => r.currency], ["Status", (r: any) => r.status],
];
const exportCsv = async (opts: any = {}) => {
  const { toCsv } = require("./exports");
  const out = await exportRows(opts);
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const what = opts.kind === "invoice" ? "invoices" : opts.kind === "receipt" ? "receipts" : "invoices-and-receipts";
  return { filename: `dailyhustle-${what}-${day(out.from)}-to-${day(out.to)}.csv`, csv: "\uFEFF" + toCsv(EXPORT_COLS(!opts.advertiser_id), out.rows), count: out.rows.length };
};

const MIN_TRANSFER = 50000;
const MAX_TRANSFER = 100000000;

const requestTransfer = async (advertiser_id: any, { amount }: any) => {
  const amt = r2(amount);
  if (!(amt >= MIN_TRANSFER && amt <= MAX_TRANSFER)) throw new AppError(400, `Bank transfer funding is from ₦${MIN_TRANSFER.toLocaleString()} to ₦${MAX_TRANSFER.toLocaleString()}. For less, pay by card, transfer or USSD on the Wallet page.`);
  const setting = await settingModel.findOne().select("funding_bank").lean();
  const bank = setting && setting.funding_bank;
  if (!bank || !bank.account_number) throw new AppError(503, "Bank transfer funding isn't set up yet. Pay by card, transfer or USSD on the Wallet page.");
  const open = await fundingRequestModel.countDocuments({ advertiser_id, status: "awaiting_payment" });
  if (open >= 5) throw new AppError(400, "You have 5 bank transfer invoices waiting. Pay or cancel one first.");
  const reference = `DHT-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const doc = await fundingRequestModel.create({ advertiser_id, amount: amt, reference, invoice_no: await nextNumber("PRO") });
  return { ...doc.toObject(), bank };
};

const myTransfers = async (advertiser_id: any) => {
  const [rows, setting] = await Promise.all([
    fundingRequestModel.find({ advertiser_id }).sort({ createdAt: -1 }).limit(50).lean(),
    settingModel.findOne().select("funding_bank").lean(),
  ]);
  return { rows, bank: setting && setting.funding_bank };
};

const cancelTransfer = async (advertiser_id: any, id: any) => {
  const d = await fundingRequestModel.findOneAndUpdate({ _id: id, advertiser_id, status: "awaiting_payment" }, { $set: { status: "cancelled" } }, { new: true });
  if (!d) throw new AppError(400, "This invoice can't be cancelled.");
  return d;
};

const allTransfers = async ({ status = "awaiting_payment" }: any = {}) => fundingRequestModel
  .find(["awaiting_payment", "paid", "cancelled"].includes(status) ? { status } : {})
  .sort({ createdAt: 1 }).limit(200).populate("advertiser_id", "first_name last_name email billing.company_name").lean();

/**
 * Finance confirms the money arrived. Credits the wallet exactly once.
 * - A bank reference can confirm one payment only (across employer invoices
 *   and DailyHustle's own deposits), so one real transfer can't credit twice.
 * - From the second-check amount upwards (settings.funding_second_check_over,
 *   default ₦200,000) two staff are needed: the first records the check, a
 *   different person confirms with the same bank reference.
 */
const confirmTransfer = async ({ id, bank_reference, note }: { id: unknown; bank_reference?: unknown; note?: unknown }, admin: { _id?: unknown; first_name?: string; last_name?: string; email?: string }) => {
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Not found.");
  const ref = String(bank_reference || "").trim();
  if (ref.length < 4) throw new AppError(400, "Enter the bank's reference for this payment.");
  const who = [admin.first_name, admin.last_name].filter(Boolean).join(" ") || admin.email || "Staff";
  const used = await fundingRequestModel.findOne({ _id: { $ne: id }, status: "paid", bank_reference: ref }).select("_id").lean();
  const usedPlat = await require("../models").platformFundingModel.findOne({ bank_reference: ref, status: { $ne: "rejected" } }).select("_id").lean();
  if (used || usedPlat) throw new AppError(400, "This bank reference has already been used to confirm another payment. Check the statement.");
  const current = await fundingRequestModel.findById(id).lean();
  if (!current || current.status !== "awaiting_payment") throw new AppError(400, "This invoice isn't waiting for payment.");
  const setting = await settingModel.findOne().select("funding_second_check_over").lean();
  const limit = Number(setting && setting.funding_second_check_over);
  const over = Number.isFinite(limit) && limit >= 0 ? limit : 200000;
  if (current.amount >= over) {
    const fc = current.first_check || {};
    if (!fc.by) {
      const r = await fundingRequestModel.findOneAndUpdate(
        { _id: id, status: "awaiting_payment", "first_check.by": null },
        { $set: { first_check: { by: admin._id, by_name: who, at: new Date(), bank_reference: ref.slice(0, 120) } } },
        { new: true },
      );
      if (!r) throw new AppError(409, "Someone has just checked this. Refresh the list.");
      return { ...r.toObject(), needs_second: true };
    }
    if (String(fc.by) === String(admin._id)) throw new AppError(403, "You did the first check, so another staff member must confirm it.");
    if (String(fc.bank_reference || "").toLowerCase() !== ref.toLowerCase()) throw new AppError(400, `The first check used bank reference ${fc.bank_reference}. Check the statement; both must match.`);
  }
  const session = await mongoose.startSession();
  let out: unknown;
  try {
    await session.withTransaction(async () => {
      const d = await fundingRequestModel.findOneAndUpdate(
        { _id: id, status: "awaiting_payment", ...(current.amount >= over ? { "first_check.by": { $ne: admin._id } } : {}) },
        { $set: { status: "paid", paid_at: new Date(), confirmed_by: admin._id, bank_reference: ref.slice(0, 120), note: String(note || "").slice(0, 300) } },
        { session, new: true },
      );
      if (!d) throw new AppError(400, "This invoice isn't waiting for payment.");
      await walletModel.findOneAndUpdate(
        { advertiser_id: d.advertiser_id, account: "Advertiser" },
        { $inc: { balance: d.amount }, $setOnInsert: { account: "Advertiser" } },
        { session, upsert: true, new: true },
      );
      await transactionModel.create([{
        reference: d.reference, amount: d.amount, type: "Credit", description: "wallet_funding", advertiser_id: d.advertiser_id, status: "success",
        metadata: { channel: "bank transfer (invoice)", bank_reference: ref, invoice_no: d.invoice_no, confirmed_by: String(admin._id), first_check_by: d.first_check && d.first_check.by_name },
      }], { session });
      out = d;
    });
  } finally {
    await session.endSession();
  }
  return out;
};

module.exports = { getBilling, updateBilling, listDocuments, getDocument, exportRows, exportCsv, requestTransfer, myTransfers, cancelTransfer, allTransfers, confirmTransfer, MIN_TRANSFER };
