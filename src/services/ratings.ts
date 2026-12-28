/**
 * Two-way ratings. After a submission is decided, the worker can rate the
 * employer and the employer can rate the worker (1-5 stars, once each).
 * Workers see an employer's record before starting a task: average stars,
 * how often they approve, and how fast they review.
 */
const mongoose = require("mongoose");
const { ratingModel, taskProofModel, taskModel } = require("../models");
const { AppError } = require("../middleware/error");

const WORKER_TAGS = ["Clear instructions", "Fair review", "Fast review", "Unclear instructions", "Unfair rejection", "Slow review"];
const EMPLOYER_TAGS = ["Followed the steps", "Great proof", "Fast", "Missed steps", "Poor proof"];
const r1 = (n) => Math.round(n * 10) / 10;
const oid = (v) => new mongoose.Types.ObjectId(String(v));

const decided = (p) => ["approved", "rejected"].includes(p.approval_status);

const rateEmployer = async ({ user_id, proof_id, stars, tags }) => {
  if (!mongoose.isValidObjectId(proof_id)) throw new AppError(404, "Submission not found.");
  const s = Number(stars);
  if (!Number.isInteger(s) || s < 1 || s > 5) throw new AppError(400, "Choose 1 to 5 stars.");
  const p = await taskProofModel.findById(proof_id).select("user_id task_id approval_status").lean();
  if (!p || String(p.user_id) !== String(user_id)) throw new AppError(404, "Submission not found.");
  if (!decided(p)) throw new AppError(400, "You can rate the employer once your work has been reviewed.");
  const t = await taskModel.findById(p.task_id).select("advertiser_id").lean();
  if (!t || !t.advertiser_id) throw new AppError(400, "This task can't be rated.");
  try {
    return await ratingModel.create({ direction: "worker_to_employer", proof_id, task_id: p.task_id, worker_id: user_id, advertiser_id: t.advertiser_id, stars: s, tags: (tags || []).filter((x) => WORKER_TAGS.includes(x)).slice(0, 3) });
  } catch (e) {
    if (e && e.code === 11000) throw new AppError(400, "You've already rated this.");
    throw e;
  }
};

const rateWorker = async ({ advertiser_id, proof_id, stars, tags }) => {
  if (!mongoose.isValidObjectId(proof_id)) throw new AppError(404, "Submission not found.");
  const s = Number(stars);
  if (!Number.isInteger(s) || s < 1 || s > 5) throw new AppError(400, "Choose 1 to 5 stars.");
  const p = await taskProofModel.findById(proof_id).select("user_id task_id approval_status").lean();
  if (!p) throw new AppError(404, "Submission not found.");
  const t = await taskModel.findById(p.task_id).select("advertiser_id").lean();
  if (!t || String(t.advertiser_id) !== String(advertiser_id)) throw new AppError(404, "Submission not found.");
  if (!decided(p)) throw new AppError(400, "Approve or reject the work first.");
  try {
    return await ratingModel.create({ direction: "employer_to_worker", proof_id, task_id: p.task_id, worker_id: p.user_id, advertiser_id, stars: s, tags: (tags || []).filter((x) => EMPLOYER_TAGS.includes(x)).slice(0, 3) });
  } catch (e) {
    if (e && e.code === 11000) throw new AppError(400, "You've already rated this.");
    throw e;
  }
};

const cache = new Map(); // advertiser id -> { at, data }
const TTL = 30 * 60000;

/** What a worker sees about an employer before starting. */
const employerRecord = async (advertiser_id) => {
  const key = String(advertiser_id);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.data;
  const id = oid(advertiser_id);
  const [stars] = await ratingModel.aggregate([
    { $match: { advertiser_id: id, direction: "worker_to_employer" } },
    { $group: { _id: null, avg: { $avg: "$stars" }, n: { $sum: 1 } } },
  ]);
  const taskIds = await taskModel.find({ advertiser_id: id }).distinct("_id");
  const [rev] = taskIds.length ? await taskProofModel.aggregate([
    { $match: { task_id: { $in: taskIds }, approval_status: { $in: ["approved", "rejected"] }, date_submitted: { $ne: null }, advertiser_approval_date: { $ne: null } } },
    { $group: { _id: null, n: { $sum: 1 }, ok: { $sum: { $cond: [{ $eq: ["$approval_status", "approved"] }, 1, 0] } }, hrs: { $avg: { $divide: [{ $subtract: ["$advertiser_approval_date", "$date_submitted"] }, 3600000] } } } },
  ]) : [];
  const data = {
    stars: stars && stars.n >= 3 ? r1(stars.avg) : null,
    ratings: stars ? stars.n : 0,
    approval_rate: rev && rev.n >= 5 ? Math.round((rev.ok / rev.n) * 100) : null,
    avg_review_hours: rev && rev.n >= 5 ? r1(rev.hrs) : null,
    reviewed: rev ? rev.n : 0,
    new_employer: !rev || rev.n < 5,
  };
  cache.set(key, { at: Date.now(), data });
  if (cache.size > 20000) cache.clear();
  return data;
};

/** Average stars employers gave each worker: Map(userId -> { stars, n }). */
const workerAverages = async (userIds) => {
  const ids = [...new Set((userIds || []).map(String))].filter((x) => mongoose.isValidObjectId(x)).map(oid);
  if (!ids.length) return new Map();
  const rows = await ratingModel.aggregate([
    { $match: { worker_id: { $in: ids }, direction: "employer_to_worker" } },
    { $group: { _id: "$worker_id", avg: { $avg: "$stars" }, n: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), { stars: r1(r.avg), n: r.n }]));
};

/** For staff: what workers said about an employer in the last 90 days (tag counts and low ratings), no worker names. */
const recentForEmployer = async (advertiser_id) => {
  const since = new Date(Date.now() - 90 * 86400000);
  const match = { advertiser_id: oid(advertiser_id), direction: "worker_to_employer", createdAt: { $gte: since } };
  const [row] = await ratingModel.aggregate([
    { $match: match },
    { $group: { _id: null, n: { $sum: 1 }, low: { $sum: { $cond: [{ $lte: ["$stars", 2] }, 1, 0] } }, avg: { $avg: "$stars" } } },
  ]);
  const tags = await ratingModel.aggregate([
    { $match: match }, { $unwind: "$tags" }, { $group: { _id: "$tags", n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 10 },
  ]);
  return { days: 90, ratings: row ? row.n : 0, low: row ? row.low : 0, stars: row && row.n ? r1(row.avg) : null, tags: tags.map((t) => ({ tag: t._id, n: t.n })) };
};

module.exports = { rateEmployer, rateWorker, employerRecord, workerAverages, recentForEmployer, WORKER_TAGS, EMPLOYER_TAGS };
