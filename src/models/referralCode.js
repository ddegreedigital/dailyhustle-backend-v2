const mongoose = require("mongoose");

const AutoIncrement = require("mongoose-sequence")(mongoose);

const referralCodeModel = new mongoose.Schema(
  {
    is_archived: {
      type: Boolean,
      default: false,
      required: true,
    },
    status: {
      type: Boolean,
      default: true,
      required: true,
    },
    target: {
      type: Number,
      required: true,
    },
    code: {
      type: String,
      required: true,
    },
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
  },
  {
    timestamps: true,
  },
);

/**
 * This sets auto-increment numeric counter for the collection giving you 1, 2, 3...n
 */

referralCodeModel.plugin(AutoIncrement, {
  id: "referralCode_seq",
  inc_field: "num",
});

referralCodeModel.index({
  num: "text",
  title: "text",
  description: "text",
  user_id: "text",
  is_archived: "text",
});

module.exports = mongoose.model("referralCode", referralCodeModel);
