/**
 * Each employer's own bank account number (a Paystack dedicated virtual
 * account). A bank transfer into it credits that employer's wallet
 * automatically, once, with no staff recording.
 *
 * - Created only when the employer asks for it (Paystack: express consent).
 * - DailyHustle never collects BVN or ID numbers for it. If Paystack says the
 *   business category needs identity checks, creation stops with a clear
 *   message so the business can decide.
 * - A deposit that can't be tied to an employer is kept as "unmatched" and
 *   waits for Finance: one person picks the employer, a second confirms.
 * - Paystack's charge on the deposit is DailyHustle's cost, like card top-ups.
 */
const mongoose = require("mongoose");
const { advertiserModel, transactionModel, walletModel, unmatchedDepositModel } = require("../models");
const paystack = require("../thirdParty/paystack");
const { AppError } = require("../middleware/error");
const logger = require("../logger");

interface ActorInfo {
  _id?: unknown;
  first_name?: string;
  last_name?: string;
  email?: string;
}

interface DvaData {
  status?: string;
  bank?: string;
  bank_slug?: string;
  account_number?: string;
  account_name?: string;
  customer_code?: string;
  created_at?: Date;
  last_error?: string;
  last_requery_at?: Date;
}

interface PaystackDepositData {
  amount?: number;
  currency?: string;
  reference?: string;
  channel?: string;
  paid_at?: string;
  fees?: number;
  customer?: { customer_code?: string };
  authorization?: { receiver_bank_account_number?: string; sender_bank?: string; sender_name?: string };
}

const r2 = (n: unknown) => Math.round(Number(n) * 100) / 100;
const enabled = () => String(process.env.PAYSTACK_DVA_ENABLED || "").toLowerCase() === "true";
const bankSlug = () => process.env.PAYSTACK_DVA_BANK || "wema-bank";
const STUCK_MS = 5 * 60000;
const REQUERY_MS = 10 * 60000;
const who = (actor?: ActorInfo) => (actor ? [actor.first_name, actor.last_name].filter(Boolean).join(" ") || actor.email || "Staff" : "Staff");

const view = (d?: DvaData | null) => (d && d.status === "active" ? {
  status: "active", bank: d.bank, account_number: d.account_number, account_name: d.account_name, created_at: d.created_at,
} : { status: (d && d.status) || "none", ...(d && d.status === "failed" ? { problem: d.last_error } : {}) });

/** What the employer sees on their wallet page. */
const mine = async (advertiserId: unknown) => {
  const a = await advertiserModel.findById(advertiserId).select("dedicated_account").lean();
  if (!a) throw new AppError(404, "Account not found");
  return { available: enabled(), account: view(a.dedicated_account) };
};

/** Create the employer's account number, once. Safe to press twice. */
const create = async (advertiserId: unknown, actor: ActorInfo = {}) => {
  if (!enabled()) throw new AppError(400, "Account numbers aren't switched on yet. Use card or an invoice for now.");
  const a = await advertiserModel.findById(advertiserId).select("first_name last_name email phone billing dedicated_account").lean();
  if (!a) throw new AppError(404, "Account not found");
  const d: DvaData = a.dedicated_account || {};
  if (d.status === "active") return view(d);
  if (!a.email) throw new AppError(400, "Add an email address to your account first.");
  if (!a.phone) throw new AppError(400, "Add a phone number to your account first (Settings > Profile). Paystack needs it to create the account number.");
  // Only one request at a time: claim it, or let a stuck one be retried after 5 minutes.
  const claimed = await advertiserModel.findOneAndUpdate(
    { _id: advertiserId, $or: [{ "dedicated_account.status": { $in: ["none", "failed", null] } }, { dedicated_account: { $exists: false } }, { "dedicated_account.status": "creating", "dedicated_account.started_at": { $lt: new Date(Date.now() - STUCK_MS) } }] },
    { $set: { "dedicated_account.status": "creating", "dedicated_account.started_at": new Date() } },
    { new: true },
  );
  if (!claimed) throw new AppError(409, "Your account number is being created. Refresh in a minute.");
  const first = a.first_name || (a.billing && a.billing.company_name) || "DailyHustle";
  const last = a.last_name || "Employer";
  try {
    let customer = d.customer_code;
    if (!customer) {
      const c = await paystack.createCustomer({ email: a.email, first_name: first, last_name: last, phone: a.phone });
      customer = c.customer_code;
      if (!customer) throw new AppError(502, "Paystack didn't return a customer record. Try again later.");
      await advertiserModel.updateOne({ _id: advertiserId }, { $set: { "dedicated_account.customer_code": customer } });
    }
    const v = await paystack.createDedicatedAccount({ customer, preferred_bank: bankSlug(), first_name: first, last_name: last, phone: a.phone });
    if (!v.account_number) throw new AppError(502, "Paystack didn't return an account number. Try again later.");
    const set: Record<string, unknown> = {
      status: "active", bank: (v.bank && v.bank.name) || "", bank_slug: (v.bank && v.bank.slug) || bankSlug(), account_number: String(v.account_number),
      account_name: v.account_name || "", customer_code: customer, dva_id: v.id ? String(v.id) : "", created_at: new Date(), created_by_name: who(actor), last_error: "",
    };
    const out = await advertiserModel.findOneAndUpdate({ _id: advertiserId }, { $set: Object.fromEntries(Object.entries(set).map(([k, x]) => [`dedicated_account.${k}`, x])) }, { new: true }).select("dedicated_account").lean();
    return view(out.dedicated_account);
  } catch (err) {
    const e = err as { needsValidation?: boolean; providerMessage?: string; message?: string; status_code?: number };
    const problem = e.needsValidation
      ? "Paystack needs identity checks before it can create account numbers for this business. DailyHustle is sorting this out; use card or an invoice for now."
      : (e.message || "Paystack couldn't create the account number.");
    await advertiserModel.updateOne({ _id: advertiserId }, { $set: { "dedicated_account.status": "failed", "dedicated_account.last_error": problem.slice(0, 200) } });
    if (e.needsValidation) logger.error(`DVA needs customer validation (${e.providerMessage}). Business decision needed; no BVN is collected.`);
    throw new AppError(e.status_code && e.status_code < 500 ? 400 : 502, problem);
  }
};

/** "I've paid but it isn't showing": ask Paystack to re-check, at most every 10 minutes. */
const requery = async (advertiserId: unknown) => {
  const a = await advertiserModel.findById(advertiserId).select("dedicated_account").lean();
  const d: DvaData = (a && a.dedicated_account) || {};
  if (d.status !== "active") throw new AppError(400, "You don't have an account number yet.");
  const last = d.last_requery_at ? new Date(d.last_requery_at).getTime() : 0;
  if (Date.now() - last < REQUERY_MS) throw new AppError(429, "We checked a few minutes ago. Transfers usually show within minutes; try again shortly.");
  await advertiserModel.updateOne({ _id: advertiserId }, { $set: { "dedicated_account.last_requery_at": new Date() } });
  await paystack.requeryDedicatedAccount({ account_number: d.account_number, provider_slug: d.bank_slug || bankSlug() });
  return { asked: true };
};

/** Is this Paystack charge a transfer into an employer's dedicated account? */
const isEmployerDeposit = (data: PaystackDepositData = {}) => data.channel === "dedicated_nuban";

/** Credit an employer's wallet for a dedicated-account deposit, once. */
const _credit = async ({ advertiserId, amount, paystackRef, meta }: { advertiserId: unknown; amount: number; paystackRef: string; meta: Record<string, unknown> }) => {
  const reference = `DVA-${paystackRef}`;
  const session = await mongoose.startSession();
  let credited = false;
  try {
    await session.withTransaction(async () => {
      if (await transactionModel.findOne({ reference }).session(session)) return;
      await transactionModel.create([{
        reference, amount, type: "Credit", description: "wallet_funding", advertiser_id: advertiserId, status: "success",
        metadata: { channel: "dedicated_nuban", automatic: true, paystack_reference: paystackRef, ...meta },
      }], { session });
      await walletModel.findOneAndUpdate(
        { advertiser_id: advertiserId, account: "Advertiser" },
        { $inc: { balance: amount }, $setOnInsert: { account: "Advertiser" } },
        { session, upsert: true },
      );
      credited = true;
    });
  } catch (err) {
    const e = err as { code?: number };
    if (e && e.code === 11000) return false;
    throw err;
  } finally {
    await session.endSession();
  }
  return credited ? reference : false;
};

/** A transfer into an employer's account number: credit them, or keep it for Finance to match. */
const employerDeposit = async (data: PaystackDepositData = {}) => {
  const amount = r2(Number(data.amount) / 100);
  if (!(amount > 0) || String(data.currency || "NGN").toUpperCase() !== "NGN" || !data.reference) return { credited: false };
  const auth = data.authorization || {};
  const code = data.customer && data.customer.customer_code;
  const acct = String(auth.receiver_bank_account_number || "");
  const or: Array<Record<string, string>> = [];
  if (code) or.push({ "dedicated_account.customer_code": code });
  if (acct) or.push({ "dedicated_account.account_number": acct });
  const emp = or.length ? await advertiserModel.findOne({ $or: or, "dedicated_account.status": "active" }).select("_id").lean() : null;
  if (!emp) {
    try {
      await unmatchedDepositModel.create({
        paystack_reference: data.reference, amount, customer_code: code || "", account_number_last4: acct.slice(-4),
        sender_bank: String(auth.sender_bank || "").slice(0, 80), sender_name: String(auth.sender_name || "").slice(0, 120),
        paid_at: data.paid_at ? new Date(data.paid_at) : new Date(),
      });
      logger.error(`Dedicated account deposit ${data.reference} (NGN ${amount}) has no matching employer. Waiting for Finance.`);
      // Paystack has already taken its charge, whoever the money belongs to.
      await require("./platformMoney").chargeGateway({ source: `UNMATCHED-${data.reference}`, amount: (Number(data.fees) || 0) / 100, what: "Paystack charge on an unmatched account-number deposit" });
    } catch (err) {
      const e = err as { code?: number };
      if (!(e && e.code === 11000)) throw err;
    }
    return { credited: false, unmatched: true };
  }
  const ref = await _credit({ advertiserId: emp._id, amount, paystackRef: data.reference, meta: { sender_bank: String(auth.sender_bank || "").slice(0, 80) } });
  if (ref) await require("./platformMoney").chargeGateway({ source: ref, amount: (Number(data.fees) || 0) / 100, what: "Paystack charge on employer account-number deposit" });
  return { credited: Boolean(ref) };
};

/** Finance: deposits waiting to be matched. */
const unmatched = async ({ status = "open" } = {}) => unmatchedDepositModel.find(status === "all" ? {} : { status }).sort({ createdAt: -1 }).limit(200).populate("first_check.advertiser_id", "first_name last_name email billing.company_name").lean();

/** Finance, step 1: pick the employer. Step 2 (another person): confirm, and the wallet is credited. */
const matchUnmatched = async ({ id, advertiser_id, confirm }: { id: unknown; advertiser_id?: unknown; confirm?: boolean }, actor?: ActorInfo) => {
  if (!actor || !actor._id) throw new AppError(401, "Sign in again.");
  const cur = await unmatchedDepositModel.findById(id).lean();
  if (!cur || cur.status !== "open") throw new AppError(400, "This deposit isn't waiting any more. Refresh the list.");
  if (!confirm) {
    if (!advertiser_id || !mongoose.isValidObjectId(advertiser_id)) throw new AppError(400, "Pick the employer this money belongs to.");
    if (!(await advertiserModel.exists({ _id: advertiser_id }))) throw new AppError(404, "Employer not found.");
    const r = await unmatchedDepositModel.findOneAndUpdate(
      { _id: id, status: "open", "first_check.by": null },
      { $set: { first_check: { by: actor._id, by_name: who(actor), at: new Date(), advertiser_id } } },
      { new: true },
    );
    if (!r) throw new AppError(409, "Someone has already picked an employer for this. Refresh the list.");
    return { ...r.toObject(), needs_second: true };
  }
  const fc = cur.first_check || {};
  if (!fc.by) throw new AppError(400, "Pick the employer first.");
  if (String(fc.by) === String(actor._id)) throw new AppError(403, "You picked the employer, so another staff member must confirm it.");
  const claimed = await unmatchedDepositModel.findOneAndUpdate(
    { _id: id, status: "open", "first_check.by": { $ne: actor._id } },
    { $set: { status: "credited", advertiser_id: fc.advertiser_id, resolved_by: actor._id, resolved_by_name: who(actor), resolved_at: new Date() }, $unset: { sender_name: 1 } },
    { new: true },
  );
  if (!claimed) throw new AppError(409, "This deposit isn't waiting any more. Refresh the list.");
  try {
    await _credit({ advertiserId: fc.advertiser_id, amount: cur.amount, paystackRef: cur.paystack_reference, meta: { matched_by: who(actor), first_check_by: fc.by_name } });
  } catch (e) {
    await unmatchedDepositModel.updateOne({ _id: id }, { $set: { status: "open" }, $unset: { resolved_by: 1, resolved_by_name: 1, resolved_at: 1, advertiser_id: 1 } });
    throw e;
  }
  return claimed;
};

/** Finance: the money was sent back to the sender outside DailyHustle. No wallet changes. */
const markReturned = async ({ id, note }: { id: unknown; note?: unknown }, actor?: ActorInfo) => {
  const n = String(note || "").trim();
  if (n.length < 5) throw new AppError(400, "Say how it was returned (for example the Paystack refund reference).");
  const r = await unmatchedDepositModel.findOneAndUpdate(
    { _id: id, status: "open" },
    { $set: { status: "returned", note: n.slice(0, 300), resolved_by: actor && actor._id, resolved_by_name: who(actor), resolved_at: new Date() }, $unset: { sender_name: 1 } },
    { new: true },
  );
  if (!r) throw new AppError(400, "This deposit isn't waiting any more. Refresh the list.");
  return r;
};

module.exports = { enabled, mine, create, requery, isEmployerDeposit, employerDeposit, unmatched, matchUnmatched, markReturned };
