const mongoose = require("mongoose");

const notificationBroadcastModel = new mongoose.Schema(
  {
    admin_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
    },
    title: {
      type: String,
      required: true,
    },
    message: {
      type: String,
      required: true,
    },
    target_app: {
      type: [String],
      enum: ["Worker", "Employer"],
      required: true,
    },
    notification_type: {
      type: [String],
      enum: ["Email", "Inapp", "Push", "SMS"],
      required: true,
    },
    status: {
      type: String,
      enum: ["Scheduled", "Active", "Ended"],
      default: "Scheduled",
    },
    scheduling_strategy: {
      type: String,
      enum: [
        "Once",
        "Every Day",
        "Every New Week",
        "Every Monday",
        "Every Tuesday",
        "Every Wednesday",
        "Every Thursday",
        "Every Friday",
        "Every Saturday",
        "Every Sunday",
        "Every X Days",
        "Every New Month",
      ],
      required: true,
    },
    interval_days: {
      type: Number,
      min: 1,
    },
    last_sent_date: {
      type: Date,
    },
    next_send_date: {
      type: Date,
    },
    is_active: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  },
);

notificationBroadcastModel.index({
  admin_id: 1,
  status: 1,
  scheduling_strategy: 1,
  next_send_date: 1,
});

module.exports = mongoose.model(
  "NotificationBroadcast",
  notificationBroadcastModel,
);
