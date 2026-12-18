const mongoose = require("mongoose");

/** A worker's result on a campaign's screening questions. */
const screeningResultModel = new mongoose.Schema(
  {
    task_id: { type: mongoose.Schema.Types.ObjectId, ref: "Task", required: true },
    user_id: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    attempts: { type: Number, default: 0 },
    score: { type: Number, default: 0 },
    passed: { type: Boolean, default: false },
  },
  { timestamps: true },
);
screeningResultModel.index({ task_id: 1, user_id: 1 }, { unique: true });

module.exports = mongoose.model("ScreeningResult", screeningResultModel);
