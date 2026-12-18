const mongoose = require("mongoose");

const { ObjectId } = mongoose.Schema.Types;

/**
 * One worker's entry on a creative brief (see utils/creative.js). Files live
 * in private storage: `key` is the clean original (only for the employer,
 * after they choose and pay), `preview_key` the watermarked copy.
 */
const fileSchema = new mongoose.Schema({ key: String, preview_key: String, mime: String, size: Number, seconds: Number, watermarked: Boolean }, { _id: false });

const entrySchema = new mongoose.Schema({
  task_id: { type: ObjectId, ref: "Task", required: true },
  user_id: { type: ObjectId, ref: "User", required: true },
  n: Number, // entry number on the brief, shown to the employer
  kind: String,
  file: fileSchema,
  text: String,
  // submitted -> shortlisted -> chosen; or not_chosen when the brief closes;
  // withdrawn by the worker; removed by staff.
  status: { type: String, enum: ["submitted", "shortlisted", "chosen", "not_chosen", "withdrawn", "removed"], default: "submitted" },
  consent: { own_work: Boolean, rights: Boolean, not_ai: Boolean, share: Boolean, at: Date },
  chosen_at: Date,
  amount: Number, // paid when chosen (or a share of a guaranteed fee)
  shared_pay: { type: Boolean, default: false },
  revision: {
    requested_at: Date,
    note: String,
    due_at: Date,
    delivered_at: Date,
    file: fileSchema,
    text: String,
  },
  delete_after: Date,
  files_deleted: { type: Boolean, default: false },
  // Ever shortlisted by the employer (kept after the brief closes; counts on the worker's profile).
  shortlisted_at: Date,
  // A fingerprint of the original file or text, kept after deletion as evidence.
  fingerprint: String,
  // Not chosen: the worker keeps it in a private or public portfolio (no deletion date), or deletes it.
  keep: { type: String, enum: ["private", "public", null], default: null },
  late_pick: { type: Boolean, default: false }, // bought after the brief closed
  misuse: [{
    _id: false,
    at: Date,
    note: String,
    link: String,
    status: { type: String, enum: ["open", "confirmed", "dismissed"], default: "open" },
    decided_at: Date,
    decided_by: ObjectId,
    decision_note: String,
    charged: Number,
  }],
}, { timestamps: true });
entrySchema.index({ task_id: 1, user_id: 1 }, { unique: true });
entrySchema.index({ task_id: 1, status: 1, n: 1 });
entrySchema.index({ delete_after: 1, files_deleted: 1 });
entrySchema.index({ user_id: 1, keep: 1 });
entrySchema.index({ "misuse.status": 1 });

module.exports = { CreativeEntry: mongoose.models.CreativeEntry || mongoose.model("CreativeEntry", entrySchema) };
