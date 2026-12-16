const mongoose = require("mongoose");

const transactionModel = new mongoose.Schema(
  {
    reference: {
      type: String,
      required: true,
      unique: true,
    },
    amount: {
      type: Number,
      required: true,
    },
    currency: {
      type: String,
      default: "NGN",
    },
    status: {
      type: String,
      // held_kyc: a withdrawal set aside until the worker's ID is approved.
      enum: ["pending", "success", "failed", "held_kyc", "cancelled"],
      default: "pending",
    },
    type: {
      type: String,
      enum: ["Credit", "Debit"],
      required: true,
    },
    description: {
      type: String,
      required: true,
    },
    advertiser_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Advertiser",
    },
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    is_task: {
      type: Boolean,
      default: false,
    },
    task_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Task",
    },
    // Free-form details: Paystack fees, channel and references; payout
    // currency, rate, payee and bank account; transfer codes; invoice
    // numbers. It was a fixed shape before, which made Mongoose silently drop
    // every other field (so held withdrawals lost their bank account).
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
    },
  },
  {
    timestamps: true,
  }
);

transactionModel.index({
  reference: "text",
  status: "text",
  type: "text",
  advertiser_id: "text",
});

module.exports = mongoose.model("Transaction", transactionModel);