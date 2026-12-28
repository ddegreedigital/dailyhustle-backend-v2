const mongoose = require("mongoose");

const taskModel = new mongoose.Schema(
  {
    is_archived: {
      type: Boolean,
      default: false,
      required: true,
    },
    title: {
      type: String,
      required: true,
    },
    advertiser_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Advertiser",
      required: true,
    },
    description: {
      type: String,
      required: true,
    },
    status: {
      type: Boolean,
      default: true,
    },
    completion_status: {
      type: String,
      enum: ["Active", "Completed"],
      default: "Active",
    },
    category: {
      type: String,
      required: true,
    },
    sub_category: {
      type: String,
      required: true,
    },
    instructions: {
      type: String,
      required: true,
    },
    country: {
      type: String,
      required: true,
    },
    review_type: {
      type: String,
      enum: ["Closed", "Open"],
    },
    closed_review_options: {
      type: [String],
    },
    reward: {
      currency: {
        type: String,
        default: "NGN",
      },
      amount: {
        type: Number,
      },
      amount_per_worker: {
        type: Number,
      },
      spent: {
        type: Number,
      },
      // Platform fee and the VAT added on top of it, as charged at creation.
      fee: { type: Number },
      vat: { type: Number },
      vat_rate: { type: Number },
      // The fee rate charged: 0.15 normally, lower for campaigns bought in a bundle.
      fee_rate: { type: Number },
    },
    slots: {
      max: {
        type: Number,
      },
      used: {
        type: Number,
        default: 0,
      },
      submissions: {
        type: Number,
        default: 0,
      },
    },
    is_screenshot_required: {
      type: Boolean,
      required: true,
    },
    approval: {
      num_days: {
        type: Number,
      },
      mode: {
        type: String,
        enum: ["Self", "Platform", "Auto"],
      },
    },
    // Steps, proof fields, review mode, hold, time limit, repeat rule and
    // requirements for this campaign. Built by src/utils/workflows.js.
    // Who can see and start the campaign: everyone, or only workers on the
    // employer's favourites list.
    // Questions a worker must answer correctly before starting (set by the
    // employer). The right answers are kept apart and never sent to workers.
    screening: {
      questions: [{ q: { type: String, maxlength: 200 }, options: [{ type: String, maxlength: 120 }], _id: false }],
      pass_pct: { type: Number, default: 100 },
    },
    screening_key: { type: [Number], select: false },
    // When the campaign runs and how fast: workers can't start before
    // starts_at or after ends_at, and at most daily_cap start per day (Lagos).
    schedule: {
      starts_at: { type: Date, default: null },
      ends_at: { type: Date, default: null },
      daily_cap: { type: Number, default: null },
    },
    pace: { day: { type: String }, count: { type: Number, default: 0 } },
    // Campaigns bought together in one bundle share this id.
    bundle_id: { type: String, index: true },
    audience: {
      type: String,
      enum: ["all", "favourites"],
      default: "all",
    },
    workflow: {
      type: mongoose.Schema.Types.Mixed,
    },
    // Requests an employer made for exceptions to the default rules: repeat
    // submissions by the same worker, and the same email, phone, account or
    // username used more than once. Only Special Tasks have these by default.
    exceptions: {
      repeat: { type: String, enum: ["none", "pending", "approved", "declined"], default: "none" },
      reuse: { type: String, enum: ["none", "pending", "approved", "declined"], default: "none" },
    },
    // Countries whose workers can see and do this task. Empty means the
    // single legacy "country" field applies; "All" opens it everywhere.
    countries: {
      type: [String],
      default: [],
    },
    attachment: {
      type: [String],
    },
    task_site: {
      type: String,
    },
    // Paused by staff ("account": with the employer's account; "campaign":
    // this campaign alone). Only staff can lift it.
    admin_pause: {
      by: { type: String, enum: ["account", "campaign"] },
      reason: { type: String, maxlength: 500 },
      at: { type: Date },
      admin_id: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
    },
    // Several links in one task (2 to 10); task_site is the first. Each
    // worker sends one screenshot per link.
    links: {
      type: [{ _id: false, url: { type: String, maxlength: 2000 }, label: { type: String, maxlength: 80 } }],
      default: [],
    },
    min_duration: {
      type: String,
      required: true,
      enum: [
        "Less than 1 minute",
        "1-5 minutes",
        "5-10 minutes",
        "10-30 minutes",
        "30-60 minutes",
        "More than 1 hour",
      ],
    },
    complexity_rating: {
      type: String,
      enum: ["Easy", "Medium", "Hard", "Very Hard"],
    },
    admin_approval_status: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
    },
    is_admin_created: {
      type: Boolean,
      default: false,
    },
    admin_rejection_reason: {
      type: String,
    },
    // Set when the employer closes the campaign and gets unused budget back.
    closed_at: {
      type: Date,
      default: null,
    },
    // Money returned to the employer: a rejected campaign, or unused slots
    // when the campaign is closed. Recorded so a refund can never run twice.
    refunded_amount: {
      type: Number,
      default: 0,
    },
    // Set when a closed campaign's last open submission was decided and the
    // money kept for it (if not paid) went back to the employer. Cleared on reopen.
    closed_settled_at: { type: Date, default: null },
    // Political Campaign (utils/political.js): election, the "Paid for by"
    // line, target areas for location proof, poll questions, legal window.
    political: {
      template: { type: String, default: null },
      type: String,
      election: { name: String, date: Date },
      sponsor: String,
      civic: Boolean,
      areas: [{ _id: false, name: String, lat: Number, lng: Number, radius_km: Number }],
      poll: { questions: [{ _id: false, key: String, question: String, options: [String] }] },
      opens_at: Date,
      cutoff_at: Date,
      closed_at_cutoff: Date,
    },
    // Creative briefs: pick the best entries, pay only for those (utils/creative.js).
    // FMCG jobs (utils/fmcg.js): store audits, retailer work, consumer tasks.
    fmcg: {
      template: { type: String, default: null },
      type: String,
      group: String,
      brand: String,
      product_type: String,
      products: [String],
      areas: [{ _id: false, name: String, lat: Number, lng: Number, radius_km: Number }],
      questions: [{ _id: false, key: String, question: String, options: [String] }],
      fccpc_approval: String,
      ad_approved: Boolean,
    },
    // UGC Creation (utils/ugc.js): creators are hired, not entered.
    ugc: {
      template: { type: String, default: null },
      format: String,
      seconds: Number,
      photos: Number,
      ratio: String,
      style: String,
      product: { name: String, about: String, link: String },
      brief: String,
      messages: [String],
      must_show: String,
      must_avoid: String,
      script_mode: String,
      script: String,
      references: [String],
      handling: String,
      reimburse_cap: Number,
      rights: { use: String, term: String, territory: String },
      raw_footage: Boolean,
      creator_post: Boolean,
      revisions: Number,
      apply_days: Number,
      deliver_days: Number,
      requirements: { languages: [String], location: String, niche: String, on_camera: Boolean, portfolio: Boolean },
      applications: { type: Number, default: 0 },
      apply_until: Date,
      hold: { per: Number, total: Number, used: { type: Number, default: 0 }, refunded: { type: Number, default: 0 } },
      settled_at: Date,
    },
    creative: {
      template: { type: String, default: null },
      kind: String,
      brief: String,
      script: String,
      language: String,
      voice: { gender: String, age: String, accent: String, tone: String, pace: String },
      target_seconds: Number,
      usage: { media: [String], term: String },
      max_entries: Number,
      deadline_days: Number,
      review_days: Number,
      guaranteed: Boolean,
      revision: Boolean,
      confidential: Boolean,
      content_confirmed: Boolean,
      entries: { type: Number, default: 0 },
      deadline_at: Date,
      review_until: Date,
      settled_at: Date,
    },
    // AI data work: workers answer items in the app (see utils/dataWork.js).
    data: {
      template: { type: String, default: null },
      kind: String,
      question: String,
      labels: [String],
      language: String,
      overlap: Number,
      gold_every: Number,
      min_accuracy: Number,
      min_seconds: Number,
      max_per_worker: Number,
      consent_confirmed: Boolean,
      items_total: { type: Number, default: 0 },
      tests_total: { type: Number, default: 0 },
      // counted real answers and test answers given, for the test budget
      counts: { real: { type: Number, default: 0 }, test: { type: Number, default: 0 } },
    },
    // "Bank account opening" special tasks: the bank, its sign-up link and
    // referral code. Entries are paid once the bank's report confirms them.
    bank: {
      template: { type: String, default: null },
      provider_type: { type: String, default: "Bank" },
      bank_name: String,
      link: String,
      referral_code: String,
      min_deposit: { type: Number, default: 0 },
      keep_days: { type: Number, default: 0 },
      schedule: { type: String, enum: ["after_report", "monthly"], default: "after_report" },
      payout_days: { type: Number, default: 7 },
      // What workers are paid for, each at most once per entry.
      milestones: [{ _id: false, key: String, rule: String, label: String, amount: Number }],
      note: String,
      last_match_at: Date,
      // Employer campaigns (Account Opening category)
      by_employer: { type: Boolean, default: false },
      licence_type: String,
      licence_no: String,
      authorised: Boolean,
      self_onboarding: Boolean,
      // Money for entries is held until the provider's last report, then the
      // unused part is returned (see services/tasks.js settleAccountOpening).
      kept_entries: { type: Number, default: null },
      settled_at: Date,
    },
    // Bundles: the step number (0 = first). A later step opens only after the
    // worker finishes the one before.
    bundle_step: { type: Number, default: null },
    bundle_name: { type: String, default: null }, // the product or brand the bundle is for
    // "own_account": the worker's own account must be confirmed on the
    // Account Opening step before this step opens (so reviews come from customers).
    bundle_rule: { type: String, default: null },
    // Special Tasks paid by DailyHustle: a second staff member approves big
    // budgets before the task goes live (services/tasks.ts decideSpend).
    spend_approval: {
      status: { type: String, enum: ["not_needed", "waiting", "approved", "rejected"] },
      budget: Number,
      over: Number,
      requested_by: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
      requested_by_name: String,
      requested_at: Date,
      decided_by: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
      decided_by_name: String,
      decided_at: Date,
      reason: String,
      // Sent again after a rejection: the earlier reason and a note on what changed.
      resubmitted: Boolean,
      previous_reason: String,
      note: { type: String, maxlength: 500 },
    },
    // When the employer last added workers (top-up), if ever.
    last_topped_up_at: { type: Date, default: null },
    // Business accounts (utils/businessAccounts.ts): the business's own email accounts.
    business: { type: mongoose.Schema.Types.Mixed, default: null },
    // Special Tasks (utils/specialTask.ts): entry fields and limits.
    special: { type: mongoose.Schema.Types.Mixed, default: null },
    // The fee rate charged: 0.15 normally, lower for campaigns bought in a bundle.
    fee_rate: { type: Number },
    // How many times workers opened this task (for the admin analytics).
    views: {
      type: Number,
      default: 0,
    },
  },
  {
    timestamps: true,
  }
);

taskModel.index({
  title: "text",
  description: "text",
});

module.exports = mongoose.model("Task", taskModel);
