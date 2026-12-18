const mongoose = require("mongoose");

const { ObjectId, Mixed } = mongoose.Schema.Types;

/**
 * AI data work (see utils/dataWork.js).
 * DataItem: one item workers answer in the app. Test items carry the known
 * answer in `gold`, which is never sent to workers.
 * DataWorker: one worker's standing on one task (test score, counts, pay).
 */
const answerSchema = new mongoose.Schema({
  user_id: { type: ObjectId, ref: "User", required: true },
  value: Mixed,
  ms: Number,
  at: { type: Date, default: Date.now },
  // counted: part of the item's result. too_fast: answered too quickly, not
  // counted. review: a recording waiting to be checked. rejected: failed the
  // check. void: from a worker who failed the quality check.
  state: { type: String, enum: ["counted", "too_fast", "review", "rejected", "void"], default: "counted" },
  agree: { type: Boolean, default: null },
  paid: { type: Boolean, default: false },
  amount: Number,
  reason: String,
}, { _id: false });

const itemSchema = new mongoose.Schema({
  task_id: { type: ObjectId, ref: "Task", required: true, index: true },
  idx: { type: Number, required: true },
  ref: String,
  is_gold: { type: Boolean, default: false },
  gold: { type: Mixed, select: false },
  payload: { text: String, image_url: String, audio_url: String, prompt: String },
  need: { type: Number, default: 1 }, // counted answers needed
  taken: { type: Number, default: 0 }, // answers given + items held right now
  leases: [{ _id: false, user_id: ObjectId, until: Date }],
  answers: [answerSchema],
  status: { type: String, enum: ["open", "resolved"], default: "open" },
  final: Mixed,
  agreement: Number,
  unsure: { type: Boolean, default: false },
  resolved_at: Date,
}, { timestamps: true });
itemSchema.index({ task_id: 1, is_gold: 1, status: 1, idx: 1 });
itemSchema.index({ task_id: 1, "leases.until": 1 });

const workerSchema = new mongoose.Schema({
  task_id: { type: ObjectId, ref: "Task", required: true },
  user_id: { type: ObjectId, ref: "User", required: true },
  status: { type: String, enum: ["trial", "trusted", "blocked"], default: "trial" },
  gold_answered: { type: Number, default: 0 },
  gold_correct: { type: Number, default: 0 },
  gold_seen: [ObjectId],
  paid_tests: [ObjectId],
  current_gold: { type: ObjectId, default: null },
  current_gold_at: Date,
  since_gold: { type: Number, default: 0 },
  answered: { type: Number, default: 0 },
  too_fast: { type: Number, default: 0 },
  paid_count: { type: Number, default: 0 },
  earned: { type: Number, default: 0 },
  consent_at: Date,
  last_at: Date,
}, { timestamps: true });
workerSchema.index({ task_id: 1, user_id: 1 }, { unique: true });

module.exports = {
  DataItem: mongoose.models.DataItem || mongoose.model("DataItem", itemSchema),
  DataWorker: mongoose.models.DataWorker || mongoose.model("DataWorker", workerSchema),
};
