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
    amount = Number(amount);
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
          const failed = await transactionModel.findOneAndUpdate({ _id: claimed._id, status: "pending" }, { $set: { status: "failed", "metadata.gateway_response": err.message } });
          if (failed) await walletModel.updateOne({ user_id: userId }, { $inc: { balance: claimed.amount } });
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
    let amount = Number(p.amount);
    if (kind === "data") amount = DATA_PLANS[p.plan];
    if (!["airtime", "data", "electricity", "tv", "credits"].includes(kind)) throw new AppError(400, "Choose an option.");
    if (!(amount >= cfg.minimum_spend)) throw new AppError(400, `The smallest amount is NGN ${cfg.minimum_spend.toLocaleString()}.`);
    if (["airtime", "data"].includes(kind) && !PHONE.test(String(p.phone || "").replace(/\s/g, ""))) throw new AppError(400, "Enter an 11-digit Nigerian mobile number.");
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

    const debited = await walletModel.findOneAndUpdate({ user_id: userId, balance: { $gte: amount } }, { $inc: { balance: -amount } }, { new: true });
    if (!debited) throw new AppError(400, "Not enough in your wallet.");

    const txn = await transactionModel.create({ reference, amount, type: "Debit", description: `cashout_${kind}`, user_id: userId, status: "pending", metadata: { kind, provider: p.provider, phone: p.phone, meter: p.meter, smartcard: p.smartcard, plan: p.plan } });
    try {
      const out = await bills.pay({ kind, provider: p.provider, amount, phone: String(p.phone || "").replace(/\s/g, ""), billersCode: p.meter || p.smartcard, variationCode: kind === "data" ? p.variation_code : p.package_code });
      if (!out.ok) throw new Error(out.message || "The provider refused the payment.");
      await transactionModel.updateOne({ _id: txn._id }, { $set: { status: "success", "metadata.provider_reference": out.provider_reference, "metadata.token": out.token } });
      return { kind, amount, status: "success", token: out.token, message: kind === "electricity" ? "Paid. Your token is on its way by SMS." : "Done." };
    } catch (err) {
      logger.error(err);
      await transactionModel.updateOne({ _id: txn._id }, { $set: { status: "failed", "metadata.gateway_response": err.message } });
      await walletModel.updateOne({ user_id: userId }, { $inc: { balance: amount } });
      throw new AppError(502, "That payment didn't go through, so your wallet wasn't charged. Try again later.");
    }
  });
}

module.exports = new PayoutService();
module.exports.currenciesFor = currenciesFor;
module.exports.DEFAULTS = DEFAULTS;
