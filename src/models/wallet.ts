const mongoose = require("mongoose");

const walletModel = new mongoose.Schema(
  {
    balance: {
      type: Number,
      default: 0,
    },
    currency: {
      type: String,
      default: "NGN",
    },
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    advertiser_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Advertiser",
    },
    account: {
      type: String,
      enum: ["User", "Advertiser", "Admin"],
      required: true
    },
    admin_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Admin",
    },
    status: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  }
);

walletModel.index({
  num: "text",
  title: "text",
  description: "text",
  user_id: "text",
  is_archived: "text",
});

module.exports = mongoose.model("wallet", walletModel);
