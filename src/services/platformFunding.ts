/**
 * Adding DailyHustle's own money to the platform wallet.
 *
 * The platform wallet is a number in our database. The real naira sits in
 * DailyHustle's Paystack balance (which pays workers' withdrawals) or the
 * company bank account. So adding money has two halves:
 *   1. Finance sends the money for real (bank transfer to the Paystack
 *      balance, or into the company account) and records it here with the
 *      bank reference;
 *   2. a second staff member checks the bank or Paystack statement and
 *      confirms. Only then does the platform wallet go up, with a ledger
 *      entry "platform_funding".
 * The person who recorded a deposit can't confirm it, and a bank reference
 * can't be used twice.
 */
const mongoose = require("mongoose");
const crypto = require("crypto");
const { platformFundingModel, walletModel, transactionModel } = require("../models");
const { AppError } = require("../middleware/error");

interface ActorInfo {
  _id?: unknown;
  first_name?: string;
  last_name?: string;
  name?: string;
  email?: string;
}

interface FundingBody {
  kind?: string;
  amount?: unknown;
  sent_to?: string;
  bank_reference?: unknown;
  deposited_on?: string | number | Date;
  note?: unknown;
  period?: unknown;
  via?: string;
}

interface DecideResult {
  id: string;
  status: string;
  kind?: string;
  amount?: number;
  balance?: number;
  sending?: string;
}

const MIN = 1000;
const MAX = 100000000;
const who = (a: ActorInfo = {}) => [a.first_name, a.last_name].filter(Boolean).join(" ") || a.name || a.email || "Staff";
const r2 = (n: unknown) => Math.round((Number(n) || 0) * 100) / 100;
/** A bank reference confirms one payment only: DailyHustle's own records or an employer invoice. */
const refUsed = async (ref: string) => {
  if (await platformFundingModel.findOne({ bank_reference: ref, status: { $ne: "rejected" } })) return true;
  const fr = require("../models").fundingRequestModel;
  return Boolean(fr && await fr.findOne({ status: "paid", bank_reference: ref }));
};

/** The company's own bank account for revenue paid out by Paystack (Super admin sets it; usable 24 hours later). */
const COOL_OFF_HOURS = 24;
const companyAccount = async () => {
  const st = await require("../models").settingModel.findOne().select("company_payout").lean();
  const c = st && st.company_payout;
  if (!c || !c.recipient_code) return null;
  const usable_from = new Date(new Date(c.set_at).getTime() + COOL_OFF_HOURS * 3600000);
  return { bank_name: c.bank_name, last4: c.last4, account_name: c.account_name, set_by_name: c.set_by_name, set_at: c.set_at, usable_from, usable: Date.now() >= usable_from.getTime() };
};

/** VAT paid to the tax office: recorded with the FIRS receipt, confirmed by a second person, then taken off the platform wallet. */
const recordVat = async (body: FundingBody = {}, actor: ActorInfo = {}) => {
  const amount = r2(body.amount);
  if (!(amount >= 1 && amount <= MAX)) throw new AppError(400, "Enter the VAT amount paid.");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(body.period || ""))) throw new AppError(400, "Choose the month this VAT is for.");
  const ref = String(body.bank_reference || "").trim();
  if (ref.length < 4) throw new AppError(400, "Enter the tax office payment reference or receipt number.");
  const on = new Date(body.deposited_on || "");
  if (isNaN(on.getTime()) || on.getTime() > Date.now() + 86400000 || on.getTime() < Date.now() - 400 * 86400000) throw new AppError(400, "Enter the date the VAT was paid.");
  const owed = await require("./vat").owed();
  const waiting = await platformFundingModel.aggregate([{ $match: { kind: "vat_payment", status: "waiting" } }, { $group: { _id: null, a: { $sum: "$amount" } } }]);
  const left = r2(owed - ((waiting && waiting[0] && waiting[0].a) || 0));
  if (amount > left + 1) throw new AppError(400, `That's more than the VAT still owed (₦${Math.max(0, left).toLocaleString("en-NG")} after payments waiting). Check the amount.`);
  if (await refUsed(ref)) throw new AppError(400, "This reference is already recorded.");
  return platformFundingModel.create({
    kind: "vat_payment", period: body.period, amount, sent_to: "Tax office (FIRS)", bank_reference: ref, deposited_on: on,
    note: String(body.note || "").trim().slice(0, 300), requested_by: actor._id, requested_by_name: who(actor),
  });
};

/**
 * DailyHustle takes earned money out of the Admin wallet: Finance transfers it
 * from the Paystack balance to the company account and records it; a second
 * person confirms against the statement. It can never be more than the free
 * part (fees earned and deposits, after everything the wallet owes).
 */
const recordRevenue = async (body: FundingBody = {}, actor: ActorInfo = {}) => {
  const amount = r2(body.amount);
  if (!(amount >= MIN && amount <= MAX)) throw new AppError(400, `Enter an amount from ₦${MIN.toLocaleString("en-NG")} to ₦${MAX.toLocaleString("en-NG")}.`);
  const viaPaystack = body.via === "paystack";
  if (viaPaystack) {
    const acct = await companyAccount();
    if (!acct) throw new AppError(400, "Set the company bank account on the Admin wallet page first.");
    if (!acct.usable) throw new AppError(400, `The company bank account was changed recently. For safety it can be used from ${new Date(acct.usable_from).toLocaleString("en-NG")}.`);
  }
  const ref = viaPaystack ? `PAYSTACK-${Date.now()}-${crypto.randomBytes(3).toString("hex")}` : String(body.bank_reference || "").trim();
  if (ref.length < 4) throw new AppError(400, "Enter the Paystack or bank reference for the transfer.");
  const on = viaPaystack ? new Date() : new Date(body.deposited_on || "");
  if (isNaN(on.getTime()) || on.getTime() > Date.now() + 86400000 || on.getTime() < Date.now() - 90 * 86400000) throw new AppError(400, "Enter the date the money was moved (within the last 90 days).");
  const pos = await require("./platformMoney").position();
  const waiting = await platformFundingModel.aggregate([{ $match: { kind: "revenue_transfer", status: "waiting" } }, { $group: { _id: null, a: { $sum: "$amount" } } }]);
  const left = r2(pos.free - ((waiting && waiting[0] && waiting[0].a) || 0));
  if (amount > left) throw new AppError(400, `Only ₦${Math.max(0, left).toLocaleString("en-NG")} is DailyHustle's to take out now; the rest is held for campaigns, Special Tasks, VAT and queued rewards.`);
  if (await refUsed(ref)) throw new AppError(400, "This reference is already recorded.");
  return platformFundingModel.create({
    kind: "revenue_transfer", via: viaPaystack ? "paystack" : "recorded", amount, sent_to: "Company bank account", bank_reference: ref, deposited_on: on,
    note: String(body.note || "").trim().slice(0, 300), requested_by: actor._id, requested_by_name: who(actor),
  });
};

const record = async (body: FundingBody = {}, actor: ActorInfo = {}) => {
  if (body.kind === "vat_payment") return recordVat(body, actor);
  if (body.kind === "revenue_transfer") return recordRevenue(body, actor);
  const amount = r2(body.amount);
  if (!(amount >= MIN && amount <= MAX)) throw new AppError(400, `Enter an amount from ₦${MIN.toLocaleString("en-NG")} to ₦${MAX.toLocaleString("en-NG")}.`);
  if (!body.sent_to || !["Paystack balance", "Company bank account"].includes(body.sent_to)) throw new AppError(400, "Say where the money was sent.");
  const ref = String(body.bank_reference || "").trim();
  if (ref.length < 4) throw new AppError(400, "Enter the bank or Paystack reference for the deposit.");
  const on = new Date(body.deposited_on || "");
  if (isNaN(on.getTime()) || on.getTime() > Date.now() + 86400000 || on.getTime() < Date.now() - 90 * 86400000) throw new AppError(400, "Enter the date the money was sent (within the last 90 days).");
  if (await refUsed(ref)) throw new AppError(400, "This reference is already recorded. Each deposit is recorded once.");
  const doc = await platformFundingModel.create({
    amount, sent_to: body.sent_to, bank_reference: ref, deposited_on: on, note: String(body.note || "").trim().slice(0, 300),
    requested_by: actor._id, requested_by_name: who(actor),
  });
  return doc;
};

const list = async () => {
  const waiting = await platformFundingModel.find({ status: "waiting" }).sort({ createdAt: -1 }).limit(100).lean();
  const recent = await platformFundingModel.find({ status: { $ne: "waiting" } }).sort({ decided_at: -1 }).limit(30).lean();
  return { waiting, recent };
};

const sendRevenue = async (fundingId: unknown) => {
  const paystack = require("../thirdParty/paystack");
  const t = await transactionModel.findOne({ reference: `rev_out_${fundingId}`, status: "pending" });
  if (!t) return "missing";
  const st = await require("../models").settingModel.findOne().select("company_payout").lean();
  const code = st && st.company_payout && st.company_payout.recipient_code;
  const giveBack = async (why: string) => {
    const f = await transactionModel.findOneAndUpdate({ _id: t._id, status: "pending" }, { $set: { status: "failed", "metadata.gateway_response": why } });
    if (f) {
      await walletModel.findOneAndUpdate({ account: "Admin" }, { $inc: { balance: t.amount } });
      await platformFundingModel.updateOne({ _id: fundingId }, { $set: { status: "rejected", reason: `Paystack didn't send it: ${why}` } });
    }
  };
  if (!code) { await giveBack("No company bank account set."); return "failed"; }
  try {
    const tr = await paystack.initiateTransfer(t.amount, code, "DailyHustle revenue to company account", t.reference);
    if (!tr || !tr.status) { await giveBack((tr && tr.message) || "Paystack refused the transfer."); return "failed"; }
    await transactionModel.updateOne({ _id: t._id }, { $set: { "metadata.transfer_code": tr.data.transfer_code, "metadata.paystack_reference": tr.data.reference } });
    return "sent";
  } catch (err) {
    const e = err as { definite?: boolean; message?: string };
    if (e && e.definite) { await giveBack(e.message || "Paystack refused the transfer."); return "failed"; }
    await transactionModel.updateOne({ _id: t._id }, { $set: { "metadata.unconfirmed": true } });
    return "checking";
  }
};

const decide = async ({ id, decision, reason }: { id: unknown; decision?: string; reason?: unknown }, actor: ActorInfo = {}): Promise<DecideResult> => {
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Deposit not found.");
  if (!decision || !["confirmed", "rejected"].includes(decision)) throw new AppError(400, "Choose confirm or reject.");
  const why = String(reason || "").trim().slice(0, 300);
  if (decision === "rejected" && why.length < 5) throw new AppError(400, "Say why, for example the money isn't on the statement.");
  const doc = await platformFundingModel.findById(id).lean();
  if (!doc || doc.status !== "waiting") throw new AppError(400, "This deposit isn't waiting for confirmation.");
  if (String(doc.requested_by) === String(actor._id)) throw new AppError(403, `You recorded this ${doc.kind === "vat_payment" ? "VAT payment" : doc.kind === "revenue_transfer" ? "revenue transfer" : "deposit"}, so another staff member must confirm it against the statement.`);
  const reference = doc.kind === "vat_payment" ? `VAT-PAID-${doc._id}` : doc.kind === "revenue_transfer" ? `REVENUE-OUT-${doc._id}` : `PLATFORM-FUND-${doc._id}`;
  const set = { status: decision, decided_by: actor._id, decided_by_name: who(actor), decided_at: new Date(), reason: why || null, ...(decision === "confirmed" && { reference }) };
  if (decision === "rejected") {
    const r = await platformFundingModel.findOneAndUpdate({ _id: id, status: "waiting", requested_by: { $ne: actor._id } }, { $set: set }, { new: true });
    if (!r) throw new AppError(409, "Someone else has just decided this deposit. Refresh the list.");
    return { id: String(r._id), status: r.status };
  }
  // A revenue transfer may only leave the free part: keep everything the wallet owes.
  let guard = 0;
  if (doc.kind === "revenue_transfer") { const p = await require("./platformMoney").position(); guard = r2(p.committed + p.queued_rewards); }
  const session = await mongoose.startSession();
  try {
    let out: DecideResult | null = null;
    await session.withTransaction(async () => {
      const r = await platformFundingModel.findOneAndUpdate({ _id: id, status: "waiting", requested_by: { $ne: actor._id } }, { $set: set }, { new: true, session });
      if (!r) throw new AppError(409, "Someone else has just decided this deposit. Refresh the list.");
      const vat = r.kind === "vat_payment";
      const out_ = r.kind === "revenue_transfer";
      const w = vat
        ? await walletModel.findOneAndUpdate({ account: "Admin", balance: { $gte: r.amount } }, { $inc: { balance: -r.amount } }, { new: true, session })
        : out_
          ? await walletModel.findOneAndUpdate({ account: "Admin", balance: { $gte: r2(guard + r.amount) } }, { $inc: { balance: -r.amount } }, { new: true, session })
          : await walletModel.findOneAndUpdate({ account: "Admin" }, { $inc: { balance: r.amount } }, { new: true, session });
      if (!w) throw new AppError(vat || out_ ? 400 : 500, vat ? "DailyHustle's wallet holds less than this VAT payment. Run a reconciliation on the Ledger page." : out_ ? "DailyHustle's free money is now less than this transfer. Check the Admin wallet page." : "DailyHustle's wallet was not found.");
      const sendNow = out_ && r.via === "paystack";
      await transactionModel.create([{
        reference: sendNow ? `rev_out_${r._id}` : vat ? `VAT-PAID-${r._id}` : out_ ? `REVENUE-OUT-${r._id}` : reference, amount: r.amount, currency: "NGN", type: vat || out_ ? "Debit" : "Credit", status: sendNow ? "pending" : "success", description: vat ? "vat_remittance" : out_ ? "revenue_transfer" : "platform_funding",
        ledger_bucket: vat ? "vat" : out_ ? "revenue" : "platform",
        metadata: { period: r.period, sent_to: r.sent_to, bank_reference: r.bank_reference, deposited_on: r.deposited_on, recorded_by: r.requested_by_name, confirmed_by: r.decided_by_name, note: r.note, funding_id: String(r._id), via: r.via },
      }], { session });
      out = { id: String(r._id), status: "confirmed", kind: r.kind || "deposit", amount: r.amount, balance: w.balance };
    });
    const decided = out as DecideResult | null;
    // New money in: pay any rewards that were waiting for it.
    if (decided && decided.kind === "deposit") await require("./platformMoney").payQueued().catch(() => null);
    // Revenue sent by Paystack to the company account, now that two people agreed.
    if (decided && decided.kind === "revenue_transfer" && doc.via === "paystack") decided.sending = await sendRevenue(id);
    return decided || { id: String(id), status: "confirmed" };
  } finally {
    await session.endSession();
  }
};

const setCompanyAccount = async ({ account_number, bank_code, bank_name }: { account_number?: unknown; bank_code?: unknown; bank_name?: unknown }, actor: ActorInfo = {}) => {
  const paystack = require("../thirdParty/paystack");
  const num = String(account_number || "").replace(/\D/g, "");
  if (!/^\d{10}$/.test(num)) throw new AppError(400, "Enter the 10-digit account number.");
  if (!bank_code) throw new AppError(400, "Choose the bank.");
  const v = await paystack.verifyAccountNumber(num, String(bank_code));
  const name = v && v.data && v.data.account_name;
  if (!name) throw new AppError(400, "The bank couldn't confirm this account.");
  const rc = await paystack.createTransferRecipient(name, num, String(bank_code));
  const code = rc && rc.data && rc.data.recipient_code;
  if (!code) throw new AppError(502, "Paystack couldn't save this account. Try again.");
  const company_payout = { bank_name: String(bank_name || "").slice(0, 80), bank_code: String(bank_code), last4: num.slice(-4), account_name: name, recipient_code: code, set_by: actor._id, set_by_name: who(actor), set_at: new Date() };
  await require("../models").settingModel.findOneAndUpdate({}, { $set: { company_payout } }, { upsert: true });
  return companyAccount();
};

module.exports = { record, recordVat, recordRevenue, list, decide, companyAccount, setCompanyAccount, sendRevenue, MIN, MAX };
