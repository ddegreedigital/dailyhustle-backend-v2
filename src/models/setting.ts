const mongoose = require("mongoose");

const settingModel = new mongoose.Schema(
  {
    worker_signup_bonus: {
      type: Number,
      required: true,
    },
    // DailyHustle's company bank account for revenue paid out by Paystack (last 4 digits only).
    company_payout: {
      bank_name: String, bank_code: String, last4: String, account_name: String, recipient_code: String,
      set_by: { type: mongoose.Schema.Types.ObjectId }, set_by_name: String, set_at: Date,
    },
    // Employer bank transfers from this amount need a second staff member to confirm.
    funding_second_check_over: { type: Number, default: 200000 },
    // Worker incentives (utils/incentives.ts); null = the built-in default.
    referral_pct: { type: Number, default: null },
    referral_days: { type: Number, default: null },
    referral_cap: { type: Number, default: null },
    link_reward: { type: Number, default: null },
    welcome_bonus: { type: Number, default: null },
    welcome_after: { type: Number, default: null },
    promo_cap_pct: { type: Number, default: null },
    bonus_tiers: [{ _id: false, amount: Number, pct: Number }],
    // Payout hold on employer campaigns: a worker's first N approved payouts wait hold_days.
    hold_campaigns_first: { type: Number, default: null },
    // Earning bonus ("pop a balloon"): the worker picks one target; once their
    // approved earnings reach it, DailyHustle pays them this percentage of it
    // from its own money. The options are set here, never by the worker's app.
    worker_earning_bonus_enabled: { type: Boolean, default: true },
    worker_earning_bonus_options: {
      type: [{ _id: false, amount: Number, percentage: Number }],
      default: () => [{ amount: 1000, percentage: 1 }, { amount: 3000, percentage: 3 }, { amount: 5000, percentage: 5 }, { amount: 10000, percentage: 10 }],
    },
    // Smallest amount a worker may normally withdraw. A worker who has hit the
    // rolling jacket target may withdraw below this once (see rollingJacket).
    minimum_withdrawal: {
      type: Number,
      default: 1000,
    },
    // Smallest amount for airtime, data, bills and campaign credits.
    minimum_spend: {
      type: Number,
      default: 200,
    },
    // Naira per unit of each payout currency, set by Finance.
    payout_fx: {
      USD: { type: Number, default: 1500 },
      GBP: { type: Number, default: 1960 },
      EUR: { type: Number, default: 1680 },
      GHS: { type: Number, default: 100 },
      KES: { type: Number, default: 11.5 },
    },
    // Days an employer has to review a submission. After that it is approved
    // and paid automatically, so workers are never left waiting.
    review_deadline_days: {
      type: Number,
      default: 3,
    },
    // Let Claude check that the username a worker typed shows in their
    // screenshot (flags only; uses the Anthropic API).
    ai_proof_check: {
      type: Boolean,
      default: false,
    },
    // VAT charged on top of the platform fee, in percent.
    vat_pct: {
      type: Number,
      default: 7.5,
    },
    // Bundle saving: platform fee for 2 campaigns, and for 3 or more (never above the normal fee).
    bundle_fee_2: { type: Number, default: null },
    bundle_fee_3: { type: Number, default: null },
    // Special Tasks paid by DailyHustle (utils/spendRules.ts).
    second_approval_over: { type: Number, default: null },
    hold_first: { type: Number, default: null },
    hold_days: { type: Number, default: null },
    fast_entries: { type: Number, default: null },
    // Fee changes made on the Prices page, newest first (the last 50).
    fee_history: [{ at: Date, by_name: String, field: String, from: Number, to: Number, _id: false }],
    // Bank account employers pay into for invoice (bank transfer) funding.
    funding_bank: {
      bank_name: { type: String, default: "" },
      account_name: { type: String, default: "" },
      account_number: { type: String, default: "" },
    },
    // Conversion fee taken off non-naira payouts, in percent.
    fx_fee_pct: {
      type: Number,
      default: 1.5,
    },
    rolling_jacket: {
      is_enabled: {
        type: Boolean,
        default: true,
      },
      // Consecutive approved submissions needed to unlock a below-minimum
      // withdrawal. A rejection before reaching it resets the streak to 0.
      target_rolls: {
        type: Number,
        default: 10,
      },
    },
  },
  {
    timestamps: true,
  },
);

settingModel.index({
  title: "text",
  description: "text",
  user_id: "text",
  is_archived: "text",
});

module.exports = mongoose.model("setting", settingModel);
