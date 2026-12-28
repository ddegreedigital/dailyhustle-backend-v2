/**
 * DailyHustle's own money inside the Admin wallet.
 *
 * The Admin wallet holds four kinds of money in one balance:
 *   - employers' campaign money not yet paid to workers (escrow),
 *   - Special Task budgets DailyHustle has promised,
 *   - VAT collected on fees and not yet paid to the tax office,
 *   - what is left: DailyHustle's own money (fees earned + its deposits,
 *     less what it has spent). This is "free".
 *
 * Everything DailyHustle pays out of its own pocket (referral rewards,
 * welcome and earning bonuses) goes through spend(): it is paid only from
 * the free part, never from escrow or VAT. If the free part is too small,
 * the reward is queued and paid in order as soon as money comes in.
 *
 * Also here:
 *   - gateway charges (Paystack card/transfer fees, transfer stamp duty) are
 *     taken off the Admin wallet as DailyHustle's cost, so the wallets keep
 *     matching what is really held at Paystack and the bank;
 *   - automatic deposits: a top-up paid through Paystack checkout, or a
 *     transfer into DailyHustle's dedicated Paystack bank account, credits
 *     the Admin wallet as soon as Paystack confirms it;
 *   - position() and statement() for the Admin wallet page.
 */
const mongoose = require("mongoose");
const crypto = require("crypto");
const { walletModel, transactionModel, platformRewardModel, platformFundingModel, taskModel } = require("../models");
const { AppError } = require("../middleware/error");
const logger = require("../logger");

interface RewardInput {
  kind: string;
  amount: number;
  user_id: unknown;
  reference: string;
  debit_description: string;
  credit_description: string;
  meta?: Record<string, unknown>;
}

interface ActorInfo {
  _id?: unknown;
  first_name?: string;
  last_name?: string;
  email?: string;
}

interface PaystackData {
  amount?: number;
  currency?: string;
  reference?: string;
  channel?: string;
  paid_at?: string;
  fees?: number;
  fee_charged?: number;
  fee?: number;
  authorization?: { sender_bank?: string };
  customer?: { email?: string };
}

interface TxDoc {
  _id?: unknown;
  reference: string;
  amount: number;
  metadata?: Record<string, unknown>;
}

const r2 = (n: unknown) => Math.round((Number(n) || 0) * 100) / 100;
const NO_FUNDS = "PLATFORM_NO_FUNDS";
const naira = (x: unknown) => `₦${Number(x || 0).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

/** Paystack Nigeria transfer charge plus the ₦50 stamp duty on transfers of ₦10,000 or more (from 18 Feb 2026). */
const transferCharge = (amount: unknown) => {
  const a = Number(amount) || 0;
  const fee = a <= 5000 ? Number(process.env.PAYSTACK_TRANSFER_FEE_SMALL || 10)
    : a <= 50000 ? Number(process.env.PAYSTACK_TRANSFER_FEE_MEDIUM || 25)
      : Number(process.env.PAYSTACK_TRANSFER_FEE_LARGE || 50);
  const duty = a >= 10000 ? Number(process.env.TRANSFER_STAMP_DUTY || 50) : 0;
  return { fee, duty, total: fee + duty };
};

const queuedTotal = async () => {
  const q = await platformRewardModel.aggregate([{ $match: { status: "queued" } }, { $group: { _id: null, a: { $sum: "$amount" }, n: { $sum: 1 } } }]);
  return { amount: r2(q && q[0] && q[0].a), count: (q && q[0] && q[0].n) || 0 };
};

/** Where the Admin wallet's money is promised, and what is DailyHustle's to spend. */
const position = async () => {
  const [wallet, o, vatOwed, queued] = await Promise.all([
    walletModel.findOne({ account: "Admin" }).select("balance").lean(),
    require("./ledger").owed(),
    require("./vat").owed(),
    queuedTotal(),
  ]);
  const balance = r2(wallet && wallet.balance);
  const committed = r2(o.employer + o.special + vatOwed);
  return {
    balance,
    employer_owed: r2(o.employer), employer_campaigns: o.employer_campaigns,
    special_owed: r2(o.special), special_tasks: o.special_tasks,
    vat_owed: r2(vatOwed),
    queued_rewards: queued.amount, queued_count: queued.count,
    committed,
    free: r2(balance - committed - queued.amount),
  };
};

/** Pay one reward from the free part, in one database transaction. Throws NO_FUNDS if it doesn't fit. */
const payOne = async (r: RewardInput, rewardId?: unknown) => {
  const pos = await position();
  // The reward at the head of the queue only has to leave escrow, Special
  // Tasks and VAT untouched; a new reward also waits for everything queued.
  const need = r2(pos.committed + (rewardId ? 0 : pos.queued_rewards) + r.amount);
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      if (rewardId) {
        const claimed = await platformRewardModel.findOneAndUpdate({ _id: rewardId, status: "queued" }, { $set: { status: "paid", paid_at: new Date() } }, { session, new: true });
        if (!claimed) throw new Error("ALREADY");
      }
      const admin = await walletModel.findOneAndUpdate({ account: "Admin", balance: { $gte: need } }, { $inc: { balance: -r.amount } }, { session, new: true });
      if (!admin) throw new Error(NO_FUNDS);
      const w = await walletModel.findOneAndUpdate({ user_id: r.user_id, account: "User" }, { $inc: { balance: r.amount } }, { session, new: true });
      if (!w) throw new AppError(404, "Worker wallet not found.");
      await transactionModel.create([
        { reference: `${r.reference}_DEBIT`, amount: r.amount, type: "Debit", status: "success", description: r.debit_description, ledger_bucket: "platform", is_referral: /referral/.test(r.kind), metadata: { kind: r.kind, paid_from: "DailyHustle's own money", ...(r.meta || {}) } },
        { reference: `${r.reference}_CREDIT`, amount: r.amount, type: "Credit", status: "success", description: r.credit_description, user_id: r.user_id, is_referral: /referral/.test(r.kind), metadata: { kind: r.kind, ...(r.meta || {}) } },
      ], { session, ordered: true });
    });
  } finally {
    await session.endSession();
  }
};

/**
 * Pay a reward or bonus to a worker from DailyHustle's own money, or queue it.
 * Safe to call twice with the same reference: it pays once.
 */
const spend = async ({ kind, amount, user_id, reference, debit, credit, meta = {} }: {
  kind: string; amount: number; user_id: unknown; reference: string; debit: string; credit: string; meta?: Record<string, unknown>;
}): Promise<{ status: "paid" | "queued" | "exists" | "skipped" }> => {
  const a = r2(amount);
  if (!(a > 0) || !user_id || !reference) return { status: "skipped" };
  if (await platformRewardModel.exists({ reference })) return { status: "exists" };
  if (await transactionModel.exists({ reference: `${reference}_CREDIT` })) return { status: "exists" };
  const r: RewardInput = { kind, amount: a, user_id, reference, debit_description: debit, credit_description: credit, meta };
  // Rewards are paid in order: while anything is queued, new ones wait behind it.
  const waiting = await platformRewardModel.exists({ status: "queued" });
  if (!waiting) {
    try {
      await payOne(r);
      return { status: "paid" };
    } catch (err) {
      const e = err as { code?: number; message?: string };
      if (e && e.code === 11000) return { status: "exists" };
      if (!(e && e.message === NO_FUNDS)) throw err;
    }
  }
  try {
    await platformRewardModel.create(r);
  } catch (err) {
    const e = err as { code?: number };
    if (e && e.code === 11000) return { status: "exists" };
    throw err;
  }
  logger.warn(`Platform reward queued (${kind}, ${naira(a)}): DailyHustle's own money in the Admin wallet is too low.`);
  return { status: "queued" };
};

/** Pay queued rewards oldest first until the free part runs out. */
const payQueued = async ({ limit = 500 } = {}) => {
  const rows = (await platformRewardModel.find({ status: "queued" }).sort({ createdAt: 1 }).limit(limit).lean()) as Array<RewardInput & { _id: unknown }>;
  let paid = 0;
  let amount = 0;
  for (const r of rows || []) {
    try {
      await payOne(r, r._id);
      paid += 1; amount = r2(amount + r.amount);
    } catch (err) {
      const e = err as { message?: string };
      if (e && e.message === "ALREADY") continue;
      if (e && e.message === NO_FUNDS) break;
      logger.error(`Queued reward ${r.reference} not paid: ${e && e.message}`);
      break;
    }
  }
  const left = await queuedTotal();
  return { paid, amount, left: left.count, left_amount: left.amount };
};

const listQueued = async () => platformRewardModel.find({ status: "queued" }).sort({ createdAt: 1 }).limit(200).populate("user_id", "first_name last_name username").lean();

/** Staff can cancel a queued reward that shouldn't be paid (for example fraud found later). */
const cancelQueued = async ({ id, reason }: { id: unknown; reason?: unknown }, actor: ActorInfo = {}) => {
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Reward not found.");
  const why = String(reason || "").trim().slice(0, 300);
  if (why.length < 5) throw new AppError(400, "Say why this reward won't be paid.");
  const who = [actor.first_name, actor.last_name].filter(Boolean).join(" ") || actor.email || "Staff";
  const r = await platformRewardModel.findOneAndUpdate({ _id: id, status: "queued" }, { $set: { status: "cancelled", cancel_reason: why, cancelled_by_name: who } }, { new: true });
  if (!r) throw new AppError(400, "This reward isn't waiting any more.");
  return { id: String(r._id), status: r.status };
};

/**
 * A charge Paystack has already taken from DailyHustle's balance (card fee,
 * transfer fee, stamp duty). It is DailyHustle's cost, so it comes off the
 * Admin wallet with no balance check: the money has already left. Once per source.
 */
const chargeGateway = async ({ source, amount, what, meta = {} }: { source: string; amount: number; what: string; meta?: Record<string, unknown> }) => {
  const a = r2(amount);
  if (!(a > 0) || !source) return null;
  const reference = `GATEWAY-${source}`;
  if (await transactionModel.exists({ reference })) return null;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      await transactionModel.create([{ reference, amount: a, type: "Debit", status: "success", description: "gateway_fee", ledger_bucket: "gateway", metadata: { what, source_reference: source, ...meta } }], { session });
      await walletModel.findOneAndUpdate({ account: "Admin" }, { $inc: { balance: -a } }, { session });
    });
    return { reference, amount: a };
  } catch (err) {
    const e = err as { code?: number; message?: string };
    if (e && e.code === 11000) return null;
    logger.error(`Gateway charge ${reference} not recorded: ${e && e.message}`);
    return null;
  } finally {
    await session.endSession();
  }
};

/** Charge for a withdrawal Paystack has paid out: Paystack's own figure when it sends one, else the published bands. */
const chargeWithdrawal = async (transaction: TxDoc, data: PaystackData = {}) => {
  const reported = Number(data.fee_charged ?? data.fee);
  const band = transferCharge(transaction.amount);
  const fee = reported > 0 ? reported / 100 : band.fee;
  return chargeGateway({ source: transaction.reference, amount: fee + band.duty, what: "Withdrawal transfer charge", meta: { transfer_fee: fee, stamp_duty: band.duty, withdrawal: transaction.amount } });
};

/** Start a top-up of the Admin wallet through Paystack checkout. Credited automatically when Paystack confirms. */
const startTopup = async ({ amount, callback_url }: { amount: number; callback_url?: string }, actor: ActorInfo = {}) => {
  const a = r2(amount);
  if (!(a >= 1000 && a <= 100000000)) throw new AppError(400, "Enter an amount from ₦1,000 to ₦100,000,000.");
  if (!actor.email) throw new AppError(400, "Your staff account has no email for the Paystack receipt.");
  const reference = `PLATFORM-TOPUP-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  const who = [actor.first_name, actor.last_name].filter(Boolean).join(" ") || actor.email;
  await transactionModel.create({ reference, amount: a, type: "Credit", status: "pending", description: "platform_topup", ledger_bucket: "platform", metadata: { started_by: actor._id, started_by_name: who } });
  const paystack = require("../thirdParty/paystack");
  const p = await paystack.initializeTransaction(actor.email, a, reference, callback_url, ["card", "bank_transfer", "bank", "ussd"]);
  return { reference, amount: a, authorization_url: p.data.authorization_url, access_code: p.data.access_code };
};

/** Paystack says a top-up was paid: credit the Admin wallet once, record the deposit, take the fee, pay queued rewards. */
const topupPaid = async (transaction: TxDoc, data: PaystackData = {}) => {
  const paid = Number(data.amount) / 100;
  const currency = String(data.currency || "NGN").toUpperCase();
  if (!(paid + 0.01 >= Number(transaction.amount)) || currency !== "NGN") {
    await transactionModel.findOneAndUpdate({ _id: transaction._id, status: "pending" }, { status: "failed", "metadata.gateway_response": `Paid ${currency} ${paid}, expected NGN ${transaction.amount}. Not credited.` });
    return false;
  }
  const session = await mongoose.startSession();
  let credited = false;
  try {
    await session.withTransaction(async () => {
      const claimed = await transactionModel.findOneAndUpdate(
        { _id: transaction._id, status: "pending" },
        { $set: { status: "success", "metadata.paystack_reference": data.reference, "metadata.channel": data.channel, "metadata.paid_at": data.paid_at ? new Date(data.paid_at) : new Date(), "metadata.fees": (Number(data.fees) || 0) / 100 } },
        { session, new: true },
      );
      if (!claimed) return;
      await walletModel.findOneAndUpdate({ account: "Admin" }, { $inc: { balance: transaction.amount } }, { session, upsert: true });
      const m = transaction.metadata || {};
      await platformFundingModel.create([{
        kind: "deposit", automatic: true, channel: data.channel || "checkout", amount: transaction.amount, sent_to: "Paystack checkout",
        bank_reference: data.reference || transaction.reference, deposited_on: new Date(), note: "Paid through Paystack checkout; confirmed by Paystack.",
        status: "confirmed", requested_by: m.started_by, requested_by_name: m.started_by_name, decided_by_name: "Paystack (automatic)", decided_at: new Date(), reference: transaction.reference,
      }], { session });
      credited = true;
    });
  } finally {
    await session.endSession();
  }
  if (credited) {
    await chargeGateway({ source: transaction.reference, amount: (Number(data.fees) || 0) / 100, what: "Paystack charge on Admin wallet top-up" });
    await payQueued().catch((e: unknown) => logger.error(e));
  }
  return credited;
};

/** The dedicated Paystack bank account set up for DailyHustle, if any (from settings in the environment). */
const dedicatedAccount = () => {
  const number = process.env.PLATFORM_DVA_ACCOUNT_NUMBER;
  if (!number || !process.env.PLATFORM_TREASURY_EMAIL) return null;
  return { bank: process.env.PLATFORM_DVA_BANK || "", account_number: number, account_name: process.env.PLATFORM_DVA_ACCOUNT_NAME || "DailyHustle" };
};

/** Is this Paystack charge a transfer into DailyHustle's own dedicated account? */
const isTreasuryDeposit = (data: PaystackData = {}) => {
  const email = String(process.env.PLATFORM_TREASURY_EMAIL || "").trim().toLowerCase();
  return Boolean(email) && data.channel === "dedicated_nuban" && String((data.customer && data.customer.email) || "").trim().toLowerCase() === email;
};

/** Money paid into DailyHustle's dedicated account: credit the Admin wallet once, automatically. */
const treasuryDeposit = async (data: PaystackData = {}) => {
  const amount = r2(Number(data.amount) / 100);
  if (!(amount > 0) || String(data.currency || "NGN").toUpperCase() !== "NGN" || !data.reference) return false;
  const reference = `PLATFORM-DVA-${data.reference}`;
  const session = await mongoose.startSession();
  let credited = false;
  try {
    await session.withTransaction(async () => {
      if (await platformFundingModel.findOne({ bank_reference: data.reference }).session(session)) return;
      const auth = data.authorization || {};
      await platformFundingModel.create([{
        kind: "deposit", automatic: true, channel: "dedicated_nuban", amount, sent_to: "Dedicated bank account", bank_reference: data.reference,
        deposited_on: data.paid_at ? new Date(data.paid_at) : new Date(),
        note: `Bank transfer into DailyHustle's dedicated account${auth.sender_bank ? ` from ${auth.sender_bank}` : ""}; confirmed by Paystack.`,
        status: "confirmed", requested_by_name: "Paystack (automatic)", decided_by_name: "Paystack (automatic)", decided_at: new Date(), reference,
      }], { session });
      await transactionModel.create([{ reference, amount, type: "Credit", status: "success", description: "platform_funding", ledger_bucket: "platform", metadata: { automatic: true, channel: "dedicated_nuban", paystack_reference: data.reference } }], { session });
      await walletModel.findOneAndUpdate({ account: "Admin" }, { $inc: { balance: amount } }, { session, upsert: true });
      credited = true;
    });
  } catch (err) {
    const e = err as { code?: number };
    if (e && e.code === 11000) return false;
    throw err;
  } finally {
    await session.endSession();
  }
  if (credited) {
    await chargeGateway({ source: reference, amount: (Number(data.fees) || 0) / 100, what: "Paystack charge on dedicated account deposit" });
    await payQueued().catch((e: unknown) => logger.error(e));
  }
  return credited;
};

/**
 * What DailyHustle earned and spent in a period, from the ledger:
 * fees earned on employer campaigns (net of refunds), its own spending by kind,
 * gateway charges, deposits and revenue taken out.
 */
const statement = async (q: Record<string, unknown> = {}) => {
  const { start, end } = require("./ledger").range(q);
  const pricing = require("../utils/pricing");
  const fees = await taskModel.aggregate([
    { $match: { is_admin_created: { $ne: true }, createdAt: { $gte: start, $lte: end }, "reward.amount": { $gt: 0 } } },
    { $project: {
      net: { $max: [0, { $subtract: [{ $ifNull: ["$reward.amount", 0] }, { $ifNull: ["$refunded_amount", 0] }] }] },
      fr: { $ifNull: ["$reward.fee_rate", pricing.PLATFORM_FEE_RATE] },
      vr: { $divide: [{ $ifNull: ["$reward.vat_rate", 0] }, 100] },
    } },
    { $group: { _id: null, fee: { $sum: { $divide: [{ $multiply: ["$net", "$fr"] }, { $add: [1, { $multiply: ["$fr", { $add: [1, "$vr"] }] }] }] } }, n: { $sum: 1 } } },
  ]);
  const legacy: Record<string, string> = { referral_reward_payment: "referral", task_link_referral_reward_payment: "task_link_referral" };
  const moves = await transactionModel.aggregate([
    { $match: { createdAt: { $gte: start, $lte: end }, status: "success", $or: [{ ledger_bucket: { $in: ["platform", "gateway", "revenue", "vat"] } }, { description: { $in: Object.keys(legacy) } }] } },
    { $group: { _id: { b: "$ledger_bucket", d: "$description", t: "$type", k: "$metadata.kind" }, a: { $sum: "$amount" }, n: { $sum: 1 } } },
  ]);
  const spent: Record<string, number> = {};
  let gateway = 0;
  let deposits = 0;
  let revenueOut = 0;
  let vatPaid = 0;
  for (const m of moves || []) {
    const { b, d, t, k } = m._id;
    if (b === "gateway") gateway += m.a;
    else if (d === "platform_funding" || d === "platform_topup") deposits += m.a;
    else if (d === "revenue_transfer") revenueOut += m.a;
    else if (d === "vat_remittance") vatPaid += m.a;
    else if (t === "Debit" && (b === "platform" || legacy[d])) { const key = k || legacy[d] || d; spent[key] = r2((spent[key] || 0) + m.a); }
  }
  const feeEarned = r2(fees && fees[0] && fees[0].fee);
  const spentTotal = r2(Object.values(spent).reduce((x, y) => x + y, 0));
  return {
    from: start, to: end,
    fees_earned: feeEarned, campaigns: (fees && fees[0] && fees[0].n) || 0,
    spent, spent_total: spentTotal,
    gateway_charges: r2(gateway),
    net_earnings: r2(feeEarned - spentTotal - gateway),
    deposits: r2(deposits), revenue_taken_out: r2(revenueOut), vat_paid: r2(vatPaid),
  };
};

/**
 * The monthly incentive budget: promo_cap_pct% of the fees earned in the last
 * 30 days, less what referral rewards and bonuses used in that time. Welcome
 * and new earning bonuses stop when it's used up; promised rewards still pay.
 */
const PROMO_KINDS = ["referral", "task_link_referral", "welcome_bonus", "earning_bonus"];
const promoBudget = async () => {
  const pct = Number(require("../utils/incentives").get().promo_cap_pct) || 0;
  const now = new Date();
  const from = new Date(now.getTime() - 30 * 86400000);
  const st = await statement({ from: from.toISOString(), to: now.toISOString() });
  const spentQ = await transactionModel.aggregate([
    { $match: { createdAt: { $gte: from }, status: "success", type: "Debit", $or: [{ ledger_bucket: "platform", "metadata.kind": { $in: PROMO_KINDS } }, { description: { $in: ["referral_reward_payment", "task_link_referral_reward_payment"] }, ledger_bucket: { $exists: false } }] } },
    { $group: { _id: null, a: { $sum: "$amount" } } },
  ]);
  const spent = r2(spentQ && spentQ[0] && spentQ[0].a);
  const cap = pct > 0 ? r2(st.fees_earned * pct / 100) : null;
  return { cap_pct: pct, fees_30d: st.fees_earned, cap, spent, room: cap === null ? null : r2(cap - spent), open: cap === null || cap - spent > 0 };
};

/**
 * Welcome bonus: once, when a worker reaches welcome_after approved tasks with
 * an approved ID, if the month's incentive budget has room. Safe to call on
 * every payout: the reference makes it pay once.
 */
const maybeWelcome = async (userId: unknown) => {
  const inc = require("../utils/incentives").get();
  const amount = Number(inc.welcome_bonus) || 0;
  if (!(amount > 0) || !userId) return { status: "off" };
  const { taskProofModel: tp, userModel: um } = require("../models");
  const n = await tp.countDocuments({ user_id: userId, approval_status: "approved" });
  // Only when they reach the mark (not workers who passed it long ago).
  if (n < inc.welcome_after || n > inc.welcome_after + 10) return { status: "not_yet" };
  const u = await um.findById(userId).select("kyc first_name last_name type account_status").lean();
  if (!u || !(u.kyc && u.kyc.is_approved)) return { status: "needs_id" };
  const reference = `WELCOME_${userId}`;
  if (await transactionModel.exists({ reference: `${reference}_CREDIT` })) return { status: "exists" };
  const b = await promoBudget();
  if (!b.open) return { status: "budget_full" };
  return spend({ kind: "welcome_bonus", amount, user_id: userId, reference, debit: `Welcome bonus for ${[u.first_name, u.last_name].filter(Boolean).join(" ") || "worker"}`, credit: "Welcome bonus" });
};

module.exports = {
  promoBudget, maybeWelcome, PROMO_KINDS,
  position, spend, payQueued, listQueued, cancelQueued,
  chargeGateway, chargeWithdrawal, transferCharge,
  startTopup, topupPaid, dedicatedAccount, isTreasuryDeposit, treasuryDeposit,
  statement, NO_FUNDS,
};
