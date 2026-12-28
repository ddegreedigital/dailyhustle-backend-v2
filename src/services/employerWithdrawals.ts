/**
 * Employers take unused money out of their wallet to their business bank account.
 *
 * Rules (anti-fraud and anti-money-laundering, and so DailyHustle doesn't lose
 * the card fee it paid when the money came in):
 * - Owner only (workspace permission wallet.withdraw).
 * - The bank account is checked with Paystack; its name should match the
 *   company or owner name. Only the last 4 digits and Paystack's recipient
 *   code are kept (NDPA data minimisation).
 * - Money paid in during the last 7 days can't be taken out yet, so the
 *   wallet can't be used to pass money through.
 * - Processing fee: 1.5% (up to ₦2,000) for the card or transfer charge
 *   DailyHustle paid when the money came in, plus Paystack's transfer charge
 *   and stamp duty. Shown before the employer confirms; taken only if the
 *   money is sent.
 * - Sent at once through Paystack when the name matches, it's not the first
 *   withdrawal and it's under the second-check amount. Otherwise Finance
 *   checks and approves it first.
 * - Money waiting or being sent can't be spent; a refused or failed
 *   withdrawal goes back to the wallet in full.
 */
const mongoose = require("mongoose");
const crypto = require("crypto");
const { advertiserModel, walletModel, transactionModel, settingModel } = require("../models");
const { AppError } = require("../middleware/error");
const paystack = require("../thirdParty/paystack");
const logger = require("../logger");

interface FeeBreakdown {
  in_fee: number;
  transfer: number;
  stamp_duty: number;
  total: number;
}

interface EwdTxDoc {
  _id: unknown;
  reference: string;
  amount: number;
  status: string;
  advertiser_id: unknown;
  createdAt?: Date;
  metadata?: {
    fee?: FeeBreakdown;
    net?: number;
    gateway_response?: string;
    needs_approval?: boolean;
    transfer_code?: string;
    unconfirmed?: boolean;
    approved_by?: string;
  };
}

interface ActorInfo {
  actor_id?: unknown;
  _id?: unknown;
  first_name?: string;
  last_name?: string;
  email?: string;
}

const r2 = (n: unknown) => Math.round((Number(n) || 0) * 100) / 100;
const MIN = 1000;
const HOLD_DAYS = 7;
const STOP_WORDS = ["ltd", "limited", "plc", "the", "and", "enterprises", "enterprise", "nig", "nigeria", "global", "ventures"];
const norm = (s: unknown) => String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length >= 3 && !STOP_WORDS.includes(w));
const nameMatches = (bankName: unknown, names: Array<string | null | undefined>) => {
  const b = new Set(norm(bankName));
  return names.filter(Boolean).some((n) => {
    const t = norm(n);
    return t.length && t.filter((w) => b.has(w)).length >= Math.min(2, t.length);
  });
};

/** Processing fee for taking `amount` out. */
const feeFor = (amount: unknown): FeeBreakdown => {
  const a = Number(amount) || 0;
  const inFee = Math.min(2000, r2(a * 0.015));
  const out = require("./platformMoney").transferCharge(a);
  return { in_fee: inFee, transfer: out.fee, stamp_duty: out.duty, total: r2(inFee + out.total) };
};

/** How much can be taken out now. */
const available = async (advertiserId: unknown) => {
  const w = await walletModel.findOne({ advertiser_id: advertiserId, account: "Advertiser" }).select("balance").lean();
  const since = new Date(Date.now() - HOLD_DAYS * 86400000);
  const recent = await transactionModel.aggregate([
    { $match: { advertiser_id: new mongoose.Types.ObjectId(String(advertiserId)), type: "Credit", status: "success", description: { $in: ["wallet_funding", "campaign_credits"] }, createdAt: { $gte: since } } },
    { $group: { _id: null, a: { $sum: "$amount" } } },
  ]);
  const balance = r2(w && w.balance);
  const locked = r2(recent && recent[0] && recent[0].a);
  return { balance, recent_funding: locked, available: r2(Math.max(0, balance - locked)), hold_days: HOLD_DAYS };
};

const summary = async (advertiserId: unknown) => {
  const [a, adv, rows] = await Promise.all([
    available(advertiserId),
    advertiserModel.findById(advertiserId).select("payout_account").lean(),
    transactionModel.find({ advertiser_id: advertiserId, description: "employer_withdrawal" }).sort({ createdAt: -1 }).limit(30).lean(),
  ]);
  const pa = adv && adv.payout_account;
  return {
    ...a, min: MIN,
    account: pa && pa.recipient_code ? { bank_name: pa.bank_name, last4: pa.last4, account_name: pa.account_name, name_match: pa.name_match } : null,
    withdrawals: ((rows || []) as EwdTxDoc[]).map((t) => ({ id: t._id, amount: t.amount, fee: (t.metadata && t.metadata.fee && t.metadata.fee.total) || 0, sent: (t.metadata && t.metadata.net) || 0, status: t.status, reason: t.metadata && t.metadata.gateway_response, at: t.createdAt })),
  };
};

/** Check and save the business bank account. The full account number is not kept. */
const setAccount = async (advertiserId: unknown, { account_number, bank_code, bank_name }: { account_number?: unknown; bank_code?: unknown; bank_name?: unknown }) => {
  const num = String(account_number || "").replace(/\D/g, "");
  if (!/^\d{10}$/.test(num)) throw new AppError(400, "Enter the 10-digit account number.");
  if (!bank_code) throw new AppError(400, "Choose the bank.");
  const v = await paystack.verifyAccountNumber(num, String(bank_code));
  const accountName = v && v.data && v.data.account_name;
  if (!accountName) throw new AppError(400, "The bank couldn't confirm this account. Check the number and bank.");
  const adv = await advertiserModel.findById(advertiserId).select("first_name last_name company_name billing").lean();
  if (!adv) throw new AppError(404, "Employer not found.");
  const match = nameMatches(accountName, [adv.company_name, adv.billing && adv.billing.company_name, [adv.first_name, adv.last_name].filter(Boolean).join(" ")]);
  const rc = await paystack.createTransferRecipient(accountName, num, String(bank_code));
  const code = rc && rc.data && rc.data.recipient_code;
  if (!code) throw new AppError(502, "Paystack couldn't save this account. Try again.");
  const payout_account = { bank_name: String(bank_name || "").slice(0, 80), bank_code: String(bank_code), last4: num.slice(-4), account_name: accountName, recipient_code: code, name_match: match, verified_at: new Date() };
  await advertiserModel.updateOne({ _id: advertiserId }, { $set: { payout_account } });
  return { bank_name: payout_account.bank_name, last4: payout_account.last4, account_name: accountName, name_match: match };
};

const send = async (t: EwdTxDoc, recipient: string) => {
  try {
    const tr = await paystack.initiateTransfer(t.metadata && t.metadata.net, recipient, "DailyHustle wallet withdrawal", t.reference);
    if (!tr || !tr.status) throw Object.assign(new AppError(400, (tr && tr.message) || "Paystack refused the transfer."), { definite: true });
    await transactionModel.updateOne({ _id: t._id }, { $set: { "metadata.transfer_code": tr.data.transfer_code, "metadata.paystack_reference": tr.data.reference, "metadata.sent_at": new Date() } });
    return "sent";
  } catch (err) {
    const e = err as { definite?: boolean; message?: string };
    if (e && e.definite) {
      const flipped = await transactionModel.findOneAndUpdate({ _id: t._id, status: "pending" }, { $set: { status: "failed", "metadata.gateway_response": e.message } });
      if (flipped) await walletModel.updateOne({ advertiser_id: t.advertiser_id, account: "Advertiser" }, { $inc: { balance: t.amount } });
      throw err;
    }
    await transactionModel.updateOne({ _id: t._id }, { $set: { "metadata.unconfirmed": true, "metadata.sent_at": new Date(), "metadata.gateway_response": "Sent to Paystack; waiting for its answer." } });
    return "unconfirmed";
  }
};

/** Employer asks to take money out. */
const request = async (advertiserId: unknown, { amount }: { amount?: unknown }, actor: ActorInfo = {}) => {
  const a = r2(amount);
  if (!(a >= MIN)) throw new AppError(400, `The smallest withdrawal is ₦${MIN.toLocaleString("en-NG")}.`);
  const adv = await advertiserModel.findById(advertiserId).select("payout_account account_status").lean();
  const pa = adv && adv.payout_account;
  if (!pa || !pa.recipient_code) throw new AppError(400, "Add and check your business bank account first.");
  const av = await available(advertiserId);
  if (a > av.available) {
    throw new AppError(400, av.recent_funding > 0 && a <= av.balance
      ? `₦${av.recent_funding.toLocaleString("en-NG")} was paid in during the last ${HOLD_DAYS} days and can't be taken out yet. You can take out up to ₦${av.available.toLocaleString("en-NG")} now.`
      : `You can take out up to ₦${av.available.toLocaleString("en-NG")}.`);
  }
  const fee = feeFor(a);
  const net = r2(a - fee.total);
  if (!(net > 0)) throw new AppError(400, "The amount is too small after the processing fee.");
  const debited = await walletModel.findOneAndUpdate({ advertiser_id: advertiserId, account: "Advertiser", balance: { $gte: a } }, { $inc: { balance: -a } }, { new: true });
  if (!debited) throw new AppError(400, "Not enough in your wallet.");
  const st = await settingModel.findOne().select("funding_second_check_over").lean();
  const over = Number.isFinite(Number(st && st.funding_second_check_over)) ? Number(st.funding_second_check_over) : 200000;
  const before = await transactionModel.countDocuments({ advertiser_id: advertiserId, description: "employer_withdrawal", status: "success" });
  const why: string[] = [];
  if (!pa.name_match) why.push("the bank account name doesn't match the company");
  if (!before) why.push("it's the first withdrawal");
  if (a >= over) why.push(`it's ₦${over.toLocaleString("en-NG")} or more`);
  const t = await transactionModel.create({
    reference: `ewd_${String(advertiserId).slice(-8)}_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`.toLowerCase(),
    amount: a, type: "Debit", description: "employer_withdrawal", advertiser_id: advertiserId, status: "pending",
    metadata: { fee, net, bank_name: pa.bank_name, last4: pa.last4, account_name: pa.account_name, requested_by: String(actor.actor_id || actor._id || ""), needs_approval: why.length > 0, approval_reasons: why },
  });
  if (why.length) return { status: "waiting_approval", amount: a, fee: fee.total, net, message: `Finance checks this first because ${why.join(", ")}. The money is set aside and comes back in full if it's not approved.` };
  const r = await send(t, pa.recipient_code);
  return { status: r === "sent" ? "sending" : "checking", amount: a, fee: fee.total, net, message: r === "sent" ? `₦${net.toLocaleString("en-NG")} is on its way to your bank.` : "Sent to Paystack. We'll confirm it shortly; if it doesn't go through, the money comes back in full." };
};

/** Finance: withdrawals waiting for a check. */
const waiting = async () => transactionModel.find({ description: "employer_withdrawal", status: "pending", "metadata.needs_approval": true, "metadata.transfer_code": { $exists: false }, "metadata.unconfirmed": { $ne: true } })
  .sort({ createdAt: 1 }).limit(200).populate("advertiser_id", "company_name first_name last_name email billing.company_name").lean();

/** Finance approves (sends) or refuses (money back in full). */
const decide = async ({ id, decision, reason }: { id: unknown; decision?: string; reason?: unknown }, admin: ActorInfo = {}) => {
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Not found.");
  const t = (await transactionModel.findOne({ _id: id, description: "employer_withdrawal", status: "pending" })) as EwdTxDoc | null;
  if (!t || !(t.metadata && t.metadata.needs_approval) || (t.metadata && (t.metadata.transfer_code || t.metadata.approved_by))) throw new AppError(400, "This withdrawal isn't waiting for a check.");
  const who = [admin.first_name, admin.last_name].filter(Boolean).join(" ") || admin.email || "Staff";
  if (decision === "rejected") {
    const why = String(reason || "").trim();
    if (why.length < 5) throw new AppError(400, "Say why, so the employer knows.");
    const flipped = await transactionModel.findOneAndUpdate({ _id: id, status: "pending" }, { $set: { status: "failed", "metadata.gateway_response": `Not approved: ${why.slice(0, 200)}`, "metadata.decided_by": who } });
    if (flipped) await walletModel.updateOne({ advertiser_id: t.advertiser_id, account: "Advertiser" }, { $inc: { balance: t.amount } });
    return { status: "refused" };
  }
  if (decision !== "approved") throw new AppError(400, "Choose approve or refuse.");
  const claimed = await transactionModel.findOneAndUpdate({ _id: id, status: "pending", "metadata.approved_by": { $exists: false } }, { $set: { "metadata.approved_by": who, "metadata.approved_at": new Date() } }, { new: true });
  if (!claimed) throw new AppError(409, "Someone has just decided this. Refresh.");
  const adv = await advertiserModel.findById(t.advertiser_id).select("payout_account").lean();
  if (!adv || !adv.payout_account || !adv.payout_account.recipient_code) throw new AppError(400, "The employer has no checked bank account.");
  const r = await send(claimed, adv.payout_account.recipient_code);
  return { status: r === "sent" ? "sending" : "checking" };
};

/** Paid: the processing fee becomes DailyHustle's, and Paystack's charge is recorded. */
const onPaid = async (t: EwdTxDoc, data: Record<string, unknown> = {}) => {
  const fee = (t.metadata && t.metadata.fee) || { in_fee: 0, transfer: 0, stamp_duty: 0, total: 0 };
  const keep = r2(fee.total);
  if (keep > 0) {
    const ref = `EWD-FEE-${t._id}`;
    if (!(await transactionModel.exists({ reference: ref }))) {
      try {
        await transactionModel.create({ reference: ref, amount: keep, type: "Credit", status: "success", description: "withdrawal_fee", ledger_bucket: "revenue", metadata: { from: "employer_withdrawal", withdrawal: t.reference } });
        await walletModel.findOneAndUpdate({ account: "Admin" }, { $inc: { balance: keep } });
      } catch (err) {
        const e = err as { code?: number };
        if (!(e && e.code === 11000)) logger.error(err);
      }
    }
  }
  await require("./platformMoney").chargeWithdrawal({ reference: t.reference, amount: (t.metadata && t.metadata.net) || t.amount }, data);
};

module.exports = { feeFor, available, summary, setAccount, request, waiting, decide, onPaid, nameMatches, MIN, HOLD_DAYS };
