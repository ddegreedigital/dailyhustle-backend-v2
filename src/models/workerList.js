const mongoose = require("mongoose");

/**
 * An employer's own lists of workers: favourites (can be the only people who
 * see a campaign) and blocked (never see or start the employer's campaigns).
 */
const workerListModel = new mongoose.Schema(
  {
    advertiser_id: { type: mongoose.Schema.Types.ObjectId, ref: "Advertiser", required: true },
    user_id: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    list: { type: String, enum: ["favourite", "blocked"], required: true },
    note: { type: String, maxlength: 200 },
  },
  { timestamps: true },
);

workerListModel.index({ advertiser_id: 1, user_id: 1 }, { unique: true });
workerListModel.index({ user_id: 1, list: 1 });

module.exports = mongoose.model("WorkerList", workerListModel);
