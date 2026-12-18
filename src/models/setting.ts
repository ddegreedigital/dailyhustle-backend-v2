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
