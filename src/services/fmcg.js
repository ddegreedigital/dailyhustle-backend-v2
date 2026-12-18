/**
 * FMCG jobs (utils/fmcg.js): results for the employer and staff, and the
 * hourly purge of exact location readings 30 days after review (the outlet
 * pin, rounded to about 100 m, and the area stay).
 */
const mongoose = require("mongoose");
const { taskModel, taskProofModel } = require("../models");
const { AppError } = require("../middleware/error");
const rules = require("../utils/fmcg");

const DAY = 864e5;

module.exports = {
  results: async (taskId, actor) => {
    if (!mongoose.isValidObjectId(taskId)) throw new AppError(404, "Campaign not found.");
    const task = await taskModel.findById(taskId).select("advertiser_id category sub_category fmcg").lean();
    if (!task || !rules.isFmcg(task.category) || !task.fmcg) throw new AppError(404, "This isn't an FMCG job.");
    if (actor.type !== "admin" && String(task.advertiser_id) !== String(actor._id)) throw new AppError(404, "Campaign not found.");
    const rows = await taskProofModel
      .find({ task_id: task._id, submission_progress: "UPLOADED_PROOF", approval_status: { $in: ["pending", "approved"] } })
      .select("src location approval_status date_submitted createdAt")
      .sort({ date_submitted: -1 })
      .lean();
    return { brand: task.fmcg.brand, products: task.fmcg.products, ...rules.results(task.fmcg, task.sub_category, rows) };
  },

  tick: async (now = new Date()) => {
    const tasks = await taskModel.find({ category: rules.CATEGORY, "fmcg.template": rules.KEY }).select("_id").lean();
    if (!tasks.length) return { purged: 0 };
    const r = await taskProofModel.updateMany(
      {
        task_id: { $in: tasks.map((t) => t._id) },
        approval_status: { $in: ["approved", "rejected", "expired"] },
        updatedAt: { $lte: new Date(now.getTime() - rules.LOCATION_KEEP_DAYS * DAY) },
        "location.lat": { $ne: null },
      },
      { $unset: { "location.lat": 1, "location.lng": 1, "location.accuracy_m": 1 } },
    );
    return { purged: r.modifiedCount || 0 };
  },
};
