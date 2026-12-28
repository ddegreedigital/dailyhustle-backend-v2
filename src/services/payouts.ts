/**
 * Getting paid: bank withdrawals in a currency the worker picks, other
 * cash-out options (airtime, data, electricity, cable TV, campaign credits),
 * and the rule that no money leaves a wallet before the worker's ID is
 * approved. A withdrawal requested before then is held and sent
 * automatically when the ID is approved.
 */
const crypto = require("crypto");
const mongoose = require("mongoose");
const { userModel, walletModel, transactionModel, settingModel, advertiserModel } = require("../models");
const { AppError } = require("../middleware/error");
const { asyncLibWrapper } = require("../utils/wrappers");
const paystack = require("../thirdParty/paystack");
const bills = require("../thirdParty/bills");
const rollingJacketService = require("./rollingJacket");
const logger = require("../logger");

const DEFAULTS = {
  minimum_withdrawal: 1000,
  minimum_spend: 200,
  payout_fx: { USD: 1500, GBP: 1960, EUR: 1680, GHS: 100, KES: 11.5 }, // naira per unit
  fx_fee_pct: 1.5,
};
const LOCAL = { Nigeria: "NGN", Ghana: "GHS", Kenya: "KES" };
const PAYOUT_CURRENCIES = { Nigeria: ["NGN", "USD"], Ghana: ["GHS", "USD"], Kenya: ["KES", "USD"] };
const currenciesFor = (country) => PAYOUT_CURRENCIES[country] || ["USD", "GBP", "EUR"];
const PHONE = /^0[789][01]\d{8}$/;
const DATA_PLANS = { "500MB-1D": 200, "1.5GB-7D": 500, "3GB-30D": 1000, "10GB-30D": 3000 };

class PayoutService {
  config = asyncLibWrapper(async () => {
    const s = (await settingModel.findOne().lean()) || {};
    const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
    return {
      minimum_withdrawal: num(s.minimum_withdrawal, DEFAULTS.minimum_withdrawal),
      minimum_spend: num(s.minimum_spend, DEFAULTS.minimum_spend),
      payout_fx: { ...DEFAULTS.payout_fx, ...(s.payout_fx || {}) },
      fx_fee_pct: Number.isFinite(Number(s.fx_fee_pct)) ? Number(s.fx_fee_pct) : DEFAULTS.fx_fee_pct,
    };
  });

  /** What this worker can do: currencies, minimums, rates and which cash-out options are switched on. */
  options = asyncLibWrapper(async (userId) => {
    const user = await userModel.findById(userId).select("country kyc");
    if (!user) throw new AppError(404, "User not found");
    const cfg = await this.config();
    const jacket = await rollingJacketService.getStatus(userId);
    const country = user.country || "Nigeria";
    const canWithdrawAny = Boolean(jacket?.can_withdraw_any_amount);
    return {
      kyc_approved: Boolean(user.kyc && user.kyc.is_approved),
      currencies: currenciesFor(country),
      local_currency: LOCAL[country] || "USD",
      minimum_withdrawal: cfg.minimum_withdrawal,
      effective_minimum_withdrawal: canWithdrawAny ? cfg.minimum_spend : cfg.minimum_withdrawal,
      can_withdraw_any_amount: canWithdrawAny,
      minimum_spend: cfg.minimum_spend,
      rates: cfg.payout_fx,
      fx_fee_pct: cfg.fx_fee_pct,
      cashout: {
        credits: true,
        airtime: country === "Nigeria" && bills.enabled(),
        data: country === "Nigeria" && bills.enabled(),
        electricity: country === "Nigeria" && bills.enabled(),
        tv: country === "Nigeria" && bills.enabled(),
      },
      data_plans: DATA_PLANS,
    };
  });

  quote = (amountNgn, currency, cfg) => {
    if (currency === "NGN") return { payout_amount: amountNgn, rate: 1, fee_pct: 0 };
    const rate = cfg.payout_fx[currency];
    if (!rate) throw new AppError(400, "This currency isn't available.");
    return { payout_amount: Math.floor((amountNgn / rate) * (1 - cfg.fx_fee_pct / 100) * 100) / 100, rate, fee_pct: cfg.fx_fee_pct };
  };

  /**
   * Request a withdrawal. Verified workers paid in naira go straight to
   * Paystack. Anything else is recorded for release: held until the ID is
   * approved, or queued for Finance when it needs a manual payout (USD, GBP,
   * EUR, GHS, KES).
   */
  request = asyncLibWrapper(async ({ userId, amount, account_id, currency, payee }, userService) => {
    amount = Math.round(Number(amount) * 100) / 100;
    if (!(amount > 0)) throw new AppError(400, "Enter an amount.");
    const user = await userModel.findById(userId);
    if (!user) throw new AppError(404, "User not found");
    const cfg = await this.config();
    const country = user.country || "Nigeria";
    const cur = currency || LOCAL[country] || "USD";
    if (!currenciesFor(country).includes(cur)) throw new AppError(400, `Payouts in ${cur} aren't available in ${country}.`);
    const verified = Boolean(user.kyc && user.kyc.is_approved);

    const jacket = await rollingJacketService.getStatus(userId);
    const below = amount < cfg.minimum_withdrawal;
    if (below && !(jacket.can_withdraw_any_amount && amount >= cfg.minimum_spend)) {
      throw new AppError(400, `The minimum withdrawal is NGN ${cfg.minimum_withdrawal.toLocaleString()}. For smaller amounts use airtime, data, bills or campaign credits from NGN ${cfg.minimum_spend.toLocaleString()}.`);
    }

    // Verified and in naira: the existing Paystack flow (atomic debit, transfer, refund on failure).
    if (verified && cur === "NGN") return userService.withdrawal({ amount, ...(account_id && { account_id }) }, userId);

    // Where the money goes.
    let destination;
    if (cur === "NGN") {
      const acct = account_id ? user.bank_accounts?.find((a) => String(a._id) === String(account_id)) : user.bank_accounts?.find((a) => a.is_default);
      if (!acct) throw new AppError(404, "Add a bank account first.");
      if (!acct.recipient_code) throw new AppError(400, "Bank account not configured for transfers");
      destination = { account_id: String(acct._id), account_name: acct.account_name, bank_name: acct.bank_name };
    } else {
      const p = String(payee || "").trim();
      if (!(/^\S+@\S+\.\S+$/.test(p) || /^\d{10}$/.test(p))) throw new AppError(400, "Enter a Payoneer or PayPal email, or a 10-digit domiciliary account number.");
      destination = { payee: p };
    }

    const q = this.quote(amount, cur, cfg);
    const reference = `wd_${userId}_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`.toLowerCase();
    const txnDoc = {
      reference,
      amount,
      type: "Debit",
      description: "wallet_withdrawal",
      user_id: userId,
      status: verified ? "pending" : "held_kyc",
      metadata: { currency: cur, ...q, ...destination, manual: cur !== "NGN", requested_at: new Date() },
    };

    const hasSessionSupport =
      mongoose.connection?.readyState === 1 ||
      Boolean(mongoose.startSession?._isMockFunction);

    let txn;
    if (hasSessionSupport) {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          const debited = await walletModel.findOneAndUpdate(
            { user_id: userId, balance: { $gte: amount } },
            { $inc: { balance: -amount } },
            { new: true, session },
          );
          if (!debited) throw new AppError(400, "Insufficient wallet balance");
          const created = await transactionModel.create([txnDoc], { session });
          txn = Array.isArray(created) ? created[0] : created;
        });
      } finally {
        await session.endSession();
      }
    } else {
      const debited = await walletModel.findOneAndUpdate(
        { user_id: userId, balance: { $gte: amount } },
        { $inc: { balance: -amount } },
        { new: true },
      );
      if (!debited) throw new AppError(400, "Insufficient wallet balance");
      txn = await transactionModel.create(txnDoc);
    }
    if (below && jacket.can_withdraw_any_amount) await rollingJacketService.consumeUnlock(userId);
    return {
      transaction_id: txn._id,
      status: txn.status,
      held_for_kyc: !verified,
      amount,
      currency: cur,
      payout_amount: q.payout_amount,
      message: verified
        ? "Withdrawal requested. Finance sends it and you'll be told when it's paid."
        : "Your money is set aside. It's sent as soon as your ID is approved.",
    };
  });

  /** Send every held withdrawal once the ID is approved. Each is claimed atomically, so it's sent once. */
  releaseHeld = asyncLibWrapper(async (userId) => {
    const held = await transactionModel.find({ user_id: userId, status: "held_kyc" });
    let released = 0;
    for (const t of held) {
      const claimed = await transactionModel.findOneAndUpdate({ _id: t._id, status: "held_kyc" }, { $set: { status: "pending", "metadata.released_at": new Date() } }, { new: true });
      if (!claimed) continue;
      released++;
      if (claimed.metadata && claimed.metadata.currency === "NGN") {
        const user = await userModel.findById(userId);
        const acct = user && user.bank_accounts && user.bank_accounts.find((a) => String(a._id) === String(claimed.metadata.account_id));
        try {
          if (!acct || !acct.recipient_code) throw new Error("Bank account no longer available");
          const tr = await paystack.initiateTransfer(claimed.amount, acct.recipient_code, "Wallet withdrawal", claimed.reference);
          if (!tr || !tr.status) throw new Error((tr && tr.message) || "Transfer failed");
          await transactionModel.updateOne({ _id: claimed._id }, { $set: { "metadata.paystack_reference": tr.data.reference, "metadata.transfer_code": tr.data.transfer_code } });
        } catch (err) {
          logger.error(err);
          const e = err as { definite?: boolean; message?: string };
          if (e && e.definite === false) {
            // Paystack didn't answer clearly: it may have sent the money. The
            // 15-minute check asks Paystack and settles it; no refund now.
            await transactionModel.updateOne({ _id: claimed._id }, { $set: { "metadata.unconfirmed": true, "metadata.gateway_response": "Sent to Paystack; waiting for its answer." } });
          } else {
            const failed = await transactionModel.findOneAndUpdate({ _id: claimed._id, status: "pending" }, { $set: { status: "failed", "metadata.gateway_response": e.message } });
            if (failed) await walletModel.updateOne({ user_id: userId }, { $inc: { balance: claimed.amount } });
          }
        }
      }
    }
    return { released };
  });

  /** The worker changes their mind before the ID is approved. */
  cancelHeld = asyncLibWrapper(async (userId, txnId) => {
    if (!mongoose.isValidObjectId(txnId)) throw new AppError(404, "Withdrawal not found.");
    const t = await transactionModel.findOneAndUpdate({ _id: txnId, user_id: userId, status: "held_kyc" }, { $set: { status: "cancelled", "metadata.cancelled_at": new Date() } });
    if (!t) throw new AppError(404, "There's no held withdrawal to cancel.");
    await walletModel.updateOne({ user_id: userId }, { $inc: { balance: t.amount } });
    return { cancelled: true, amount: t.amount };
  });

  /** Airtime, data, electricity, cable TV or campaign credits, from the minimum spend upwards. */
  cashout = asyncLibWrapper(async (userId, p) => {
    const user = await userModel.findById(userId);
    if (!user) throw new AppError(404, "User not found");
    if (!(user.kyc && user.kyc.is_approved)) throw new AppError(403, "Verify your ID first. Money can't leave your wallet until your ID is approved.");
    const cfg = await this.config();
    const kind = p.kind;
    let amount = Math.round(Number(p.amount) * 100) / 100;
    // Data bundles and TV packages: the price is the provider's own, looked up
    // here, never the amount or code the app sends (a cheap price with a big
    // plan's code would make DailyHustle pay the difference).
    let plan: { code: string; name: string; amount: number } | null = null;
    if (kind === "data" || kind === "tv") {
      if (!bills.enabled()) throw new AppError(503, "Airtime, data and bill payments aren't switched on yet.");
      const code = String(p.variation_code || p.package_code || "");
      const list = (await bills.variations(kind, p.provider).catch(() => [])) as Array<{ code: string; name: string; amount: number }>;
      plan = list.find((v) => v.code === code) || null;
      if (!plan) throw new AppError(400, `Choose a ${kind === "data" ? "bundle" : "package"} from the list.`);
      amount = plan.amount;
    }
    if (!["airtime", "data", "electricity", "tv", "credits"].includes(kind)) throw new AppError(400, "Choose an option.");
    if (!(amount >= cfg.minimum_spend)) throw new AppError(400, `The smallest amount is NGN ${cfg.minimum_spend.toLocaleString()}.`);
    if (["airtime", "data", "tv"].includes(kind) && !PHONE.test(String(p.phone || "").replace(/\s/g, ""))) throw new AppError(400, "Enter an 11-digit Nigerian mobile number.");
    if (kind === "electricity" && !/^\d{11,13}$/.test(String(p.meter || ""))) throw new AppError(400, "Enter the 11 to 13-digit meter number.");
    if (kind === "tv" && !/^\d{10,11}$/.test(String(p.smartcard || ""))) throw new AppError(400, "Enter the 10 or 11-digit smartcard or IUC number.");
    if (kind !== "credits" && !bills.enabled()) throw new AppError(503, "Airtime, data and bill payments aren't switched on yet.");

    let advertiser = null;
    if (kind === "credits") {
      advertiser = await advertiserModel.findOne({ email: String(user.email).toLowerCase() });
      if (!advertiser) throw new AppError(400, "Create an employer account with the same email first, then move credits to it.");
    }

    const rand = Math.random().toString(36).slice(2, 8);
    const reference = `co_${userId}_${Date.now()}_${rand}`.toLowerCase();

    if (kind === "credits") {
      const mongoose = require("mongoose");
      const session = await mongoose.startSession();
      session.startTransaction();
      try {
        const debitedInTx = await walletModel.findOneAndUpdate(
          { user_id: userId, balance: { $gte: amount } },
          { $inc: { balance: -amount } },
          { new: true, session }
        );
        if (!debitedInTx) throw new AppError(400, "Not enough in your wallet.");
        await walletModel.findOneAndUpdate(
          { advertiser_id: advertiser._id },
          { $inc: { balance: amount }, $setOnInsert: { account: "Advertiser" } },
          { upsert: true, session }
        );
        await transactionModel.create(
          [{ reference, amount, type: "Debit", description: "campaign_credits", user_id: userId, status: "success", metadata: { advertiser_id: advertiser._id } }],
          { session }
        );
        await transactionModel.create(
          [{ reference: reference + "_in", amount, type: "Credit", description: "campaign_credits", advertiser_id: advertiser._id, status: "success", metadata: { from_user: userId } }],
          { session }
        );
        await session.commitTransaction();
      } catch (err) {
        if (session.inTransaction()) await session.abortTransaction();
        throw err;
      } finally {
        session.endSession();
      }
      return { kind, amount, status: "success", message: "Credits added to your employer wallet." };
    }

    // The provider is paid from DailyHustle's prepaid float there. If the float
    // is low, stop before taking the worker's money (Finance is alerted).
    if (kind !== "credits") {
      const minFloat = Number(process.env.BILLS_MIN_FLOAT || 20000);
      const fl = await bills.balance().catch(() => null);
      if (fl !== null && fl < amount + minFloat) {
        logger.error(`Bills float low: ₦${fl}. Top up the VTpass wallet.`);
        throw new AppError(503, "Airtime, data and bills are briefly unavailable. Try again later; your wallet wasn't charged.");
      }
    }

    const debited = await walletModel.findOneAndUpdate({ user_id: userId, balance: { $gte: amount } }, { $inc: { balance: -amount } }, { new: true });
    if (!debited) throw new AppError(400, "Not enough in your wallet.");

    const requestId = bills.requestId();
    const txn = await transactionModel.create({ reference, amount, type: "Debit", description: `cashout_${kind}`, user_id: userId, status: "pending", metadata: { kind, provider: p.provider, phone: p.phone, meter: p.meter, smartcard: p.smartcard, plan: plan && plan.name, variation_code: plan && plan.code, request_id: requestId } });
    const giveBack = async (why: string) => {
      const flipped = await transactionModel.findOneAndUpdate({ _id: txn._id, status: "pending" }, { $set: { status: "failed", "metadata.gateway_response": why } });
      if (flipped) await walletModel.updateOne({ user_id: userId }, { $inc: { balance: amount } });
    };
    try {
      const out = await bills.pay({ kind, provider: p.provider, amount, phone: String(p.phone || "").replace(/\s/g, ""), billersCode: p.meter || p.smartcard, variationCode: plan && plan.code, requestId });
      if (!out.ok) { await giveBack(out.message || "The provider refused the payment."); throw new AppError(502, "That payment didn't go through, so your wallet wasn't charged. Try again later."); }
      if (out.pending) {
        await transactionModel.updateOne({ _id: txn._id }, { $set: { "metadata.unconfirmed": true, "metadata.provider_reference": out.provider_reference } });
        return { kind, amount, status: "pending", message: "The provider is still processing it. If it doesn't go through, your money comes back automatically." };
      }
      await transactionModel.updateOne({ _id: txn._id, status: "pending" }, { $set: { status: "success", "metadata.provider_reference": out.provider_reference, "metadata.token": out.token, "metadata.commission": out.commission } });
      await this.recordCommission(txn, out.commission);
      return { kind, amount, status: "success", token: out.token, message: kind === "electricity" ? "Paid. Your token is on its way by SMS." : "Done." };
    } catch (err) {
      if (err instanceof AppError) throw err;
      logger.error(err);
      const e = err as { unknown?: boolean; message?: string };
      if (e && e.unknown) {
        // No clear answer: the provider may have delivered it. Check later, don't refund now.
        await transactionModel.updateOne({ _id: txn._id }, { $set: { "metadata.unconfirmed": true, "metadata.gateway_response": e.message } });
        return { kind, amount, status: "pending", message: "We're checking with the provider. If it didn't go through, your money comes back automatically." };
      }
      await giveBack(e.message || "Payment failed");
      throw new AppError(502, "That payment didn't go through, so your wallet wasn't charged. Try again later.");
    }
  });

  /** The provider's commission stays in the float as DailyHustle's revenue: recorded once, into the Admin wallet. */
  recordCommission = async (txn: { _id: unknown; reference: string }, commission: unknown) => {
    const c = Math.round(Number(commission) * 100) / 100;
    if (!(c > 0)) return;
    try {
      await transactionModel.create({ reference: `BILLS-COMM-${txn._id}`, amount: c, type: "Credit", status: "success", description: "bills_commission", ledger_bucket: "revenue", metadata: { cashout: txn.reference } });
      await walletModel.findOneAndUpdate({ account: "Admin" }, { $inc: { balance: c } });
    } catch (err) {
      const e = err as { code?: number };
      if (!(e && e.code === 11000)) logger.error(err);
    }
  };

  /** Plans for data or TV, with the provider's prices. */
  plans = asyncLibWrapper(async ({ kind, provider }) => {
    if (!["data", "tv"].includes(kind)) throw new AppError(400, "Choose data or TV.");
    if (!bills.enabled()) return [];
    return bills.variations(kind, provider).catch(() => { throw new AppError(502, "Couldn't load the plans. Try again."); });
  });

  /**
   * Every 15 minutes: ask the provider about airtime, data and bills still
   * pending after 5 minutes. Delivered: mark done. Failed or unknown to the
   * provider: give the money back once. Still processing: check again later.
   */
  settlePendingCashouts = asyncLibWrapper(async ({ limit = 100 } = {}) => {
    if (!bills.enabled()) return { checked: 0 };
    const rows = await transactionModel.find({ description: /^cashout_(airtime|data|electricity|tv)$/, status: "pending", createdAt: { $lt: new Date(Date.now() - 5 * 60000) } }).sort({ createdAt: 1 }).limit(limit);
    const out = { checked: 0, done: 0, returned: 0, waiting: 0 };
    for (const t of rows || []) {
      const rid = t.metadata && t.metadata.request_id;
      if (!rid) continue;
      out.checked += 1;
      let r;
      try { r = await bills.requery(rid); } catch (e) { logger.error(e); out.waiting += 1; continue; }
      if (r.done) {
        await transactionModel.updateOne({ _id: t._id, status: "pending" }, { $set: { status: "success", "metadata.provider_reference": r.provider_reference, "metadata.token": r.token } });
        if (r.commission) await this.recordCommission(t, r.commission);
        out.done += 1;
      } else if (r.failed) {
        const flipped = await transactionModel.findOneAndUpdate({ _id: t._id, status: "pending" }, { $set: { status: "failed", "metadata.gateway_response": r.not_found ? "The provider has no record of it, so it never went through." : `Provider: ${r.status || "failed"}` } });
        if (flipped) await walletModel.updateOne({ user_id: t.user_id }, { $inc: { balance: t.amount } });
        out.returned += 1;
      } else out.waiting += 1;
    }
    return out;
  });
}

module.exports = new PayoutService();
module.exports.currenciesFor = currenciesFor;
module.exports.DEFAULTS = DEFAULTS;
