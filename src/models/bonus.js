const mongoose = require("mongoose");

const bonusModel = new mongoose.Schema(
  {
    amount: {
      type: Number,
      required: true,
    },
    percentage: {
      type: Number,
      required: true,
    },
    amount_claimed: {
      type: Number,
      required: true,
      default: 0,
    },
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    is_transferred_to_wallet: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
  },
);

bonusModel.index({
  title: "text",
  description: "text",
  user_id: "text",
  is_archived: "text",
});

module.exports = mongoose.model("bonus", bonusModel);
