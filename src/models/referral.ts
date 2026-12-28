const mongoose = require("mongoose");

const AutoIncrement = require("mongoose-sequence")(mongoose);

const referralModel = new mongoose.Schema(
  {
    num: {
      type: Number,
    },
    is_archived: {
      type: Boolean,
      default: false,
      required: true,
    },
    referrer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    // The reward terms when this referral was made (utils/incentives.ts).
    // Empty for older referrals: they keep the old terms (5%, no cap or end).
    terms: {
      pct: Number,
      cap: Number,
      days: Number,
      set_at: Date,
    },
    referred: {
      friend: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true,
      },
      earnings: {
        amount: {
          type: Number,
          default: 0,
        },
        currency: {
            type: String,
            default: "NGN"
        }
      },
    },
    hustle_points: {
      earned: {
        type: Number,
        default: 0,
      },
      is_rewarded: {
        type: Boolean,
        default: false,
      },
      reward_date: {
        type: Date,
      },
    },
    earnings_converted: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
  }
);

/**
 * This sets auto-increment numeric counter for the collection giving you 1, 2, 3...n
 */

referralModel.plugin(AutoIncrement, {
  id: "referral_seq",
  inc_field: "num",
});

referralModel.index({
  num: "text",
  title: "text",
  description: "text",
  user_id: "text",
  is_archived: "text",
});

module.exports = mongoose.model("referral", referralModel);
