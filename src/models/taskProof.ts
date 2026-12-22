const mongoose = require("mongoose");

const taskProofModel = new mongoose.Schema(
  {
    // Political location proof: exact reading for staff only; employers see
    // the area and distance. Deleted LOCATION_KEEP_DAYS after review.
    location: {
      lat: Number,
      lng: Number,
      accuracy_m: Number,
      outlet: { lat: Number, lng: Number }, // FMCG: the shop, rounded to about 100 m (what employers see)
      at: Date,
      area: String,
      km: Number,
    },
    is_archived: {
      type: Boolean,
      default: false,
      required: true,
    },
    src: {
      type: mongoose.Schema.Types.Mixed,
    },
    task_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Task",
      required: true,
    },
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    // Set while a review (approve/reject/resubmit) is being processed, so two
    // reviews of the same submission at the same moment can't both pay out.
    review_lock: {
      type: Date,
      default: null,
    },
    // A worker may appeal a rejection once, to DailyHustle staff.
    appeal: {
      status: { type: String, enum: ["none", "open", "upheld", "overturned"], default: "none" },
      reason: { type: String },
      filed_at: { type: Date },
      decided_at: { type: Date },
      decided_by: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
      note: { type: String },
    },
    // AI check that the username in the proof shows in the screenshot.
    ai_check: {
      status: { type: String, enum: ["none", "queued", "done", "skipped"], default: "none" },
      seen: { type: Boolean },
      note: { type: String, maxlength: 200 },
    },
    // Approved because the employer didn't review in time.
    auto_approved_overdue: { type: Boolean, default: false },
    // Extra money the employer gave this worker after approval.
    bonus_total: { type: Number, default: 0 },
    approval_status: {
      type: String,
      // "expired": the worker started but did not finish within the time
      // limit, so the slot went back to other workers.
      enum: ["pending", "approved", "rejected", "resubmit", "expired"],
      default: "pending",
    },
    advertiser_approval_status: {
      type: String,
      enum: ["pending", "approved", "rejected", "resubmit"],
      default: "pending",
    },
    advertiser_approval_date: {
      type: Date,
    },
    admin_approval_status: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
    },
    admin_approval_date: {
      type: Date,
    },
    advertiser_rejection_reason: {
      type: String,
    },
    admin_rejection_reason: {
      type: String,
    },
    is_approved: {
      //final approval status
      type: Boolean,
      default: false,
    },
    approval_date: {
      type: Date,
    },
    account_name: {
      type: String,
    },
    account_number: {
      type: String,
    },
    amount_deposited: {
      type: Number,
    },
    submission_progress: {
      type: String,
      enum: ["STARTED", "UPLOADED_PROOF"],
      default: "STARTED",
    },
    date_submitted: {
      type: Date,
    },
    // Deadline to send proof, from the campaign workflow's time limit.
    expires_at: {
      type: Date,
      default: null,
    },
    // Closed review text locked to this worker's entry (recycled only if expired).
    closed_review_option: {
      type: String,
      default: null,
    },
    // Normalised emails, phones, accounts and usernames in this proof, so the
    // same one can't be used twice on a task.
    identifiers: {
      type: [String],
      default: [],
    },
    // Account opening: when the provider's report confirmed this entry.
    bank_confirmed_at: {
      type: Date,
      default: null,
    },
    // Account opening: milestones paid for this entry, e.g.
    // { opened_funded: { amount, paid_at, month }, card: {...} }.
    milestones: {
      type: mongoose.Schema.Types.Mixed,
    },
    // Automatic review picked this one for a person to check.
    spot_check: {
      type: Boolean,
      default: false,
    },
    // Worker whose shared special-task link this submission came through.
    referred_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    // Set once the referred_by worker has been paid for this submission.
    referral_rewarded: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
  }
);

taskProofModel.index({
  title: "text",
  user_id: "text",
  is_archived: "text",
});

module.exports = mongoose.model("TaskProof", taskProofModel);
