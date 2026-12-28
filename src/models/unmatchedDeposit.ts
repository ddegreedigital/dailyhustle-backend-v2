const mongoose = require("mongoose");

/**
 * A bank transfer that reached DailyHustle's Paystack account (a dedicated
 * account) but couldn't be tied to an employer. It waits for Finance: one
 * person picks the employer, a second person confirms, and only then is the
 * wallet credited. The sender's name is kept only while it's open, to help
 * matching, and is cleared once it's resolved.
 */
const unmatchedDepositSchema = new mongoose.Schema({
  paystack_reference: { type: String, required: true, unique: true },
  amount: { type: Number, required: true },
  account_number_last4: { type: String, maxlength: 4 },
  customer_code: { type: String, maxlength: 60 },
  sender_bank: { type: String, maxlength: 80 },
  sender_name: { type: String, maxlength: 120 },
  paid_at: Date,
  status: { type: String, enum: ["open", "credited", "returned"], default: "open", index: true },
  first_check: {
    by: { type: mongoose.Schema.Types.ObjectId, ref: "Admin", default: null },
    by_name: String,
    at: Date,
    advertiser_id: { type: mongoose.Schema.Types.ObjectId, ref: "Advertiser" },
  },
  advertiser_id: { type: mongoose.Schema.Types.ObjectId, ref: "Advertiser" },
  resolved_by: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
  resolved_by_name: String,
  resolved_at: Date,
  note: { type: String, maxlength: 300 },
}, { timestamps: true });

module.exports = mongoose.model("UnmatchedDeposit", unmatchedDepositSchema);
