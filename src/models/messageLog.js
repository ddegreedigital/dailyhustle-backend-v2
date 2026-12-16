const mongoose = require("mongoose");

/**
 * Every email, SMS and push alert the platform tried to send, and whether it
 * went. Addresses are stored masked. Kept 90 days, then deleted (NDPA: no
 * longer than needed).
 */
const messageLogModel = new mongoose.Schema(
  {
    channel: { type: String, enum: ["email", "sms", "push"], required: true },
    template: { type: String, maxlength: 80 },
    to: { type: String, maxlength: 120 },
    owner_id: { type: mongoose.Schema.Types.ObjectId },
    status: { type: String, enum: ["sent", "failed", "skipped"], required: true },
    error: { type: String, maxlength: 300 },
  },
  { timestamps: true },
);
messageLogModel.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 86400 });
messageLogModel.index({ channel: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model("MessageLog", messageLogModel);
