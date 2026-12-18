const mongoose = require("mongoose");

const { ObjectId } = mongoose.Schema.Types;

/**
 * One creator's job on a UGC campaign (see utils/ugc.js), from application to
 * acceptance. Files live in private storage: `key` is the clean original (the
 * employer gets it only after accepting and paying), `preview_key` the
 * watermarked copy they review before that.
 */
const fileSchema = new mongoose.Schema({ key: String, preview_key: String, mime: String, size: Number, seconds: Number, name: String }, { _id: false });

const ugcJobSchema = new mongoose.Schema({
  task_id: { type: ObjectId, ref: "Task", required: true },
  user_id: { type: ObjectId, ref: "User", required: true },
  n: Number, // application number, shown to the employer
  status: { type: String, default: "applied" },
  pitch: String,
  portfolio: [String],
  consent: { honest: Boolean, rights: Boolean, deadline: Boolean, disclose: Boolean, at: Date },
  applied_at: Date,
  hired_at: Date,
  declined_at: Date,
  decline_note: String,
  stage_at: Date, // when the current status started (drives the automatic steps)
  due_at: Date, // delivery deadline
  late: { type: Boolean, default: false },
  product: {
    address: String, // only while needed; deleted ADDRESS_KEEP_DAYS after the job ends
    phone: String,
    address_at: Date,
    shipped_at: Date,
    tracking: String,
    received_at: Date,
    receipt: fileSchema,
    receipt_amount: Number,
    reimbursed: Number,
  },
  concept: { text: String, at: Date, decision: String, note: String, decided_at: Date, auto: Boolean },
  drafts: [{ _id: false, files: [fileSchema], note: String, at: Date, decision: String, feedback: String, decided_at: Date, auto: Boolean }],
  revisions_used: { type: Number, default: 0 },
  final: { files: [fileSchema], caption: String, raw_link: String, post_link: String, at: Date },
  accepted_at: Date,
  auto_accepted: { type: Boolean, default: false },
  paid: { type: Number, default: 0 },
  licence: { use: String, territory: String, term: String, starts: Date, ends: Date, text: String },
  dispute: { reason: String, at: Date, decision: String, amount: Number, note: String, decided_at: Date, decided_by: ObjectId },
  ended_at: Date, // when the job reached a finished status
  end_note: String,
  files_deleted: { type: Boolean, default: false },
  history: [{ _id: false, at: Date, by: String, what: String }],
}, { timestamps: true });
ugcJobSchema.index({ task_id: 1, user_id: 1 }, { unique: true });
ugcJobSchema.index({ task_id: 1, status: 1 });
ugcJobSchema.index({ status: 1, stage_at: 1 });
ugcJobSchema.index({ user_id: 1, status: 1 });

module.exports = { UgcJob: mongoose.model("UgcJob", ugcJobSchema) };
