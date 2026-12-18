const mongoose = require("mongoose");

const notificationModel = new mongoose.Schema(
  {
    admin_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
    },
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    status: {
      type: String,
      enum: ["Pending", "Started", "Ended"],
    },
    advertiser_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Advertiser",
    },
    is_read: {
      type: Boolean,
      default: false,
    },
    target_app: {
      type: Boolean,
      enum: ["User", "Advertiser"],
    },
    notification_type: {
      type: String,
      enum: ["Email", "Inapp", "Push", "SMS"],
    },
    title: {
      type: String,
      required: true,
    },
    description: {
      type: String,
      required: true,
    },
    metadata: {
      type: Object,
    },
    schedule_date: {
      from_date: {
        type: Date,
      },
      to_date: {
        type: Date,
      },
    },
  },
  {
    timestamps: true,
  },
);

notificationModel.index({
  admin_id: "text",
  user_id: "text",
  is_read: "text",
  title: "text",
  description: "text",
});

module.exports = mongoose.model("Notification", notificationModel);
