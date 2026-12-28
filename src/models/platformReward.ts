const mongoose = require("mongoose");

/**
 * A reward or bonus DailyHustle owes a worker but couldn't pay yet because
 * its own money (the free part of the Admin wallet) was too low. Paid in
 * order, oldest first, as soon as DailyHustle adds money (services/platformMoney.ts).
 * Never paid out of employers' campaign money or VAT.
 */
const platformRewardSchema = new mongoose.Schema({
  kind: { type: String, enum: ["referral", "task_link_referral", "welcome_bonus", "earning_bonus"], required: true, index: true },
  amount: { type: Number, required: true, min: 0.01 },
  user_id: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  reference: { type: String, required: true, unique: true },
  debit_description: { type: String, required: true },
  credit_description: { type: String, required: true },
  meta: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
  status: { type: String, enum: ["queued", "paid", "cancelled"], default: "queued", index: true },
  paid_at: Date,
  cancelled_by_name: String,
  cancel_reason: String,
}, { timestamps: true });

module.exports = mongoose.model("PlatformReward", platformRewardSchema);
