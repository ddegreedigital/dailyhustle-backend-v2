const mongoose = require("mongoose");

/** A saved check of DailyHustle's balances against Paystack and the bank (services/reconcile.ts). */
const reconciliationSchema = new mongoose.Schema({
  owed: {
    workers: Number, employers: Number, platform: Number, withdrawals_waiting: Number, total: Number,
  },
  held: { paystack: Number, paystack_source: String, bank: Number, bank_as_of: Date, total: Number },
  difference: Number, // held - owed; below 0 means money is missing
  status: { type: String, enum: ["matches", "short", "over"] },
  note: { type: String, maxlength: 300 },
  by: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
  by_name: String,
}, { timestamps: true });

module.exports = mongoose.model("Reconciliation", reconciliationSchema);
