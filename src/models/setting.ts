const mongoose = require("mongoose");

const settingModel = new mongoose.Schema(
  {
    worker_signup_bonus: {
      type: Number,
      required: true,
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
