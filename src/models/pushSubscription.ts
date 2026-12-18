const mongoose = require("mongoose");

/**
 * A phone or browser that asked for push alerts. One person can have
 * several (phone and laptop). Removed when the push service says it's gone.
 */
const pushSubscriptionModel = new mongoose.Schema(
  {
    owner_id: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    owner_type: { type: String, enum: ["User", "Advertiser", "Admin"], required: true },
    endpoint: { type: String, required: true, unique: true, maxlength: 1000 },
    keys: {
      p256dh: { type: String, required: true, maxlength: 200 },
      auth: { type: String, required: true, maxlength: 100 },
    },
    app: { type: String, enum: ["worker", "employer", "admin"], default: "worker" },
    last_ok: { type: Date },
  },
  { timestamps: true },
);

module.exports = mongoose.model("PushSubscription", pushSubscriptionModel);
