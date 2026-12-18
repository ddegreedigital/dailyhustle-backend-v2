const mongoose = require("mongoose");

/**
 * Tracks a worker's progress towards the "rolling jacket".
 *
 * Every approved task submission is one roll. Rolls must be consecutive: a
 * rejected submission breaks the streak and sends `current_rolls` back to 0.
 * When the streak reaches the configured target the jacket is "hit" and
 * `is_unlocked` is set, which lets the worker make ONE withdrawal below the
 * platform minimum. That withdrawal consumes the unlock and resets the streak,
 * so the worker has to roll again for the next one.
 */
const rollingJacketModel = new mongoose.Schema(
  {
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
      index: true,
    },
    // Length of the current unbroken run of approved submissions.
    current_rolls: {
      type: Number,
      default: 0,
    },
    // Target that was in force when the jacket was hit, kept so the worker
    // still sees the deal they earned if an admin later changes the setting.
    target_at_unlock: {
      type: Number,
    },
    // True between hitting the target and spending the unlock on a withdrawal.
    is_unlocked: {
      type: Boolean,
      default: false,
    },
    unlocked_at: {
      type: Date,
    },
    last_roll_at: {
      type: Date,
    },
    // Longest streak ever reached, for display on the worker dashboard.
    best_streak: {
      type: Number,
      default: 0,
    },
    // How many times the worker has hit the jacket in total.
    jackets_hit: {
      type: Number,
      default: 0,
    },
    // How many unlocks have actually been spent on a withdrawal.
    jackets_used: {
      type: Number,
      default: 0,
    },
  },
  {
    timestamps: true,
  },
);

module.exports = mongoose.model("RollingJacket", rollingJacketModel);
