const mongoose = require("mongoose");

/**
 * Money DailyHustle itself puts into the platform wallet (for Special Tasks,
 * bonuses, refunds). One staff member records the deposit; another confirms
 * it before the wallet goes up (services/platformFunding.ts).
 */
const platformFundingSchema = new mongoose.Schema({
  // deposit: DailyHustle adds money (wallet goes up).
  // vat_payment: VAT paid to the tax office (wallet goes down).
  // revenue_transfer: DailyHustle takes its earned fee income out to the company account (wallet goes down).
  kind: { type: String, enum: ["deposit", "vat_payment", "revenue_transfer"], default: "deposit", index: true },
  // automatic: confirmed by Paystack itself (card/checkout or the dedicated bank account), no second person needed.
  automatic: { type: Boolean, default: false },
  // revenue_transfer only: "paystack" = sent by Paystack to the company account on the second approval.
  via: { type: String, enum: ["recorded", "paystack"], default: "recorded" },
  channel: String,
  period: { type: String }, // VAT month paid for, YYYY-MM
  amount: { type: Number, required: true },
  sent_to: { type: String, enum: ["Paystack balance", "Company bank account", "Tax office (FIRS)", "Paystack checkout", "Dedicated bank account"], required: true },
  bank_reference: { type: String, required: true, trim: true, maxlength: 80 },
  deposited_on: { type: Date, required: true },
  note: { type: String, default: "", maxlength: 300 },
  status: { type: String, enum: ["waiting", "confirmed", "rejected"], default: "waiting", index: true },
  requested_by: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" }, // empty for automatic deposits
  requested_by_name: String,
  decided_by: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
  decided_by_name: String,
  decided_at: Date,
  reason: String,
  reference: String, // the ledger transaction made on confirmation
}, { timestamps: true });

module.exports = mongoose.model("PlatformFunding", platformFundingSchema);
