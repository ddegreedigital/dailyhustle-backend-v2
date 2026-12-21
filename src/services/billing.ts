/**
 * Employer billing: billing details, invoices and receipts with running
 * numbers, and wallet funding by bank transfer against an invoice.
 *
 * Campaign invoices show worker pay, the 15% platform fee and VAT charged on
 * top of the fee (rate from Settings). Campaigns created before this change
 * had VAT inside the fee and are shown that way.
 */
const crypto = require("crypto");
const mongoose = require("mongoose");
const { advertiserModel, transactionModel, taskModel, settingModel, walletModel, counterModel, fundingRequestModel } = require("../models");
const { AppError } = require("../middleware/error");

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const SELLER = () => ({
  name: process.env.BILLING_SELLER_NAME || "Dohperm Degree Digital Ltd (D-Degree Digital Hub), operator of DailyHustle",
  address: process.env.BILLING_SELLER_ADDRESS || "16B Akintan Street, Dideolu Estate, Ogba, Ikeja, Lagos, Nigeria",
  rc: process.env.BILLING_SELLER_RC || "RC 1794712",
  tin: process.env.BILLING_SELLER_TIN || "",
  email: process.env.BILLING_SELLER_EMAIL || "billing@dailyhustle.fun",
});

const nextNumber = async (series) => {
  const year = new Date().getFullYear();
  const c = await counterModel.findOneAndUpdate({ _id: `${series}-${year}` }, { $inc: { seq: 1 } }, { upsert: true, new: true });
  return `${series}-${year}-${String(c.seq).padStart(6, "0")}`;
};

/** Give a transaction its document number once; later calls return the same one. */
const numberFor = async (t, series) => {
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

const KIND = (t) => {
  if (t.description === "wallet_funding" && t.type === "Credit") return { kind: "receipt", series: "RCT", title: "Wallet funding receipt" };
  if (t.type === "Debit" && /^Task creation/.test(t.description || "")) return { kind: "invoice", series: "INV", title: "Campaign invoice" };
  if (t.type === "Debit" && /^Bonus for work/.test(t.description || "")) return { kind: "receipt", series: "RCT", title: "Worker bonus receipt" };
  return null;
};

const getBilling = async (advertiser_id) => {
  const a = await advertiserModel.findById(advertiser_id).select("billing first_name last_name email").lean();
  if (!a) throw new AppError(404, "Account not found.");
  return { company_name: a.billing?.company_name || "", address: a.billing?.address || "", tin: a.billing?.tin || "", email: a.billing?.email || a.email || "" };
};

const updateBilling = async (advertiser_id, b: { company_name?: unknown; address?: unknown; tin?: unknown; email?: unknown } = {}) => {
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

const listDocuments = async (advertiser_id, { page = 1, limit = 30 } = {}) => {
  const lim = Math.min(100, Math.max(1, Number(limit) || 30));
  const rows = await transactionModel
    .find({ advertiser_id, status: "success", $or: [{ description: "wallet_funding", type: "Credit" }, { type: "Debit", description: /^(Task creation|Bonus for work)/ }] })
    .sort({ createdAt: -1 }).skip((Math.max(1, Number(page) || 1) - 1) * lim).limit(lim).lean();
  return rows.map((t) => ({ id: t._id, date: t.createdAt, ...KIND(t), amount: r2(t.amount), description: t.description, number: t.metadata && t.metadata.doc_no }));
};

const getDocument = async (advertiser_id, id) => {
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Document not found.");
  const t = await transactionModel.findOne({ _id: id, advertiser_id, status: "success" }).lean();
  const k = t && KIND(t);
  if (!k) throw new AppError(404, "Document not found.");
  const number = await numberFor(t, k.series);
  const [buyer, setting] = await Promise.all([getBilling(advertiser_id), settingModel.findOne().select("vat_pct").lean()]);
  const vatPct = setting && Number.isFinite(setting.vat_pct) ? setting.vat_pct : 7.5;
  let lines;
  let vat = null;
  if (k.kind === "invoice" && t.task_id) {
    const task = await taskModel.findById(t.task_id).select("title category sub_category reward slots").lean();
    const per = task?.reward?.amount_per_worker || 0;
    const n = task?.slots?.max || 0;
    const rewards = r2(per * n);
    const label = `Worker pay: ${task?.title || "campaign"} (${task?.category || ""} · ${task?.sub_category || ""})`;
    if (task?.reward && Number.isFinite(task.reward.vat) && Number.isFinite(task.reward.fee)) {
      // VAT added on top of the platform fee (campaigns from backend v12).
      const rate = task.reward.vat_rate ?? vatPct;
      vat = { rate, amount: r2(task.reward.vat), note: "VAT is charged on the platform fee only, not on worker pay." };
      lines = [
        { item: label, qty: n, unit: per, amount: rewards },
        { item: "Platform fee (15%)", qty: 1, unit: r2(task.reward.fee), amount: r2(task.reward.fee) },
        { item: `VAT ${rate}% on platform fee`, qty: 1, unit: r2(task.reward.vat), amount: r2(task.reward.vat) },
      ];
    } else {
      // Older campaigns: VAT was included inside the fee.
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
  return {
    kind: k.kind, title: k.title, number, date: t.createdAt, reference: t.reference,
    seller: SELLER(), buyer, lines, vat, total: r2(t.amount), currency: t.currency || "NGN",
    status: "Paid",
  };
};

/* ---------- Funding by bank transfer ---------- */

const MIN_TRANSFER = 50000;
const MAX_TRANSFER = 100000000;

const requestTransfer = async (advertiser_id, { amount }) => {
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

const myTransfers = async (advertiser_id) => {
  const [rows, setting] = await Promise.all([
    fundingRequestModel.find({ advertiser_id }).sort({ createdAt: -1 }).limit(50).lean(),
    settingModel.findOne().select("funding_bank").lean(),
  ]);
  return { rows, bank: setting && setting.funding_bank };
};

const cancelTransfer = async (advertiser_id, id) => {
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Invoice not found.");
  const d = await fundingRequestModel.findOneAndUpdate({ _id: id, advertiser_id, status: "awaiting_payment" }, { $set: { status: "cancelled" } }, { new: true });
  if (!d) throw new AppError(400, "This invoice can't be cancelled.");
  return d;
};

/* Admin (Finance) */
const allTransfers = async ({ status = "awaiting_payment" } = {}) => fundingRequestModel
  .find(["awaiting_payment", "paid", "cancelled"].includes(status) ? { status } : {})
  .sort({ createdAt: 1 }).limit(200).populate("advertiser_id", "first_name last_name email billing.company_name").lean();

/** Finance confirms the money arrived. Credits the wallet exactly once. */
const confirmTransfer = async ({ id, bank_reference, note }, admin) => {
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Not found.");
  const ref = String(bank_reference || "").trim();
  if (ref.length < 4) throw new AppError(400, "Enter the bank's reference for this payment.");
  const session = await mongoose.startSession();
  let out;
  try {
    await session.withTransaction(async () => {
      const d = await fundingRequestModel.findOneAndUpdate(
        { _id: id, status: "awaiting_payment" },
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
        metadata: { channel: "bank transfer (invoice)", bank_reference: ref, invoice_no: d.invoice_no, confirmed_by: String(admin._id) },
      }], { session });
      out = d;
    });
  } finally {
    await session.endSession();
  }
  return out;
};

module.exports = { getBilling, updateBilling, listDocuments, getDocument, requestTransfer, myTransfers, cancelTransfer, allTransfers, confirmTransfer, MIN_TRANSFER };
