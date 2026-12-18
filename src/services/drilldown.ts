/**
 * Analytics drill-downs: the records behind each number on the admin
 * analytics pages. Every metric here uses the same filter as its card (see
 * services/dashboard.js), so the list always adds up to the number shown.
 *
 * GET /v1/dashboard/details?metric=<key>&period=..&from=..&to=..&page=..&limit=..
 * GET /v1/dashboard/details/csv?... (needs the export permission; audited)
 */
const moment = require("moment");
const mongoose = require("mongoose");
const { userModel, advertiserModel, taskModel, taskProofModel, transactionModel } = require("../models");
const { AppError } = require("../middleware/error");
const { resolvePeriod, LIVE_TASK, FINISHED_TASK, cancelledFilter } = require("./dashboard");
const { toCsv } = require("./exports");

const MAX_CSV = 50000;
const USER = { is_deleted: false, is_archived: false };
const EMP = { is_deleted: false, is_archived: false, role: "Advertiser" };
const KYC_WAITING = {
  "kyc.full_name": { $exists: true, $ne: null },
  "kyc.identification_number": { $exists: true, $ne: null },
  "kyc.id_src": { $exists: true, $ne: null },
  "kyc.is_approved": false,
};
const fixed = () => {
  const now = moment();
  return {
    today: now.clone().startOf("day").toDate(),
    week: now.clone().subtract(7, "days").startOf("day").toDate(),
    month: now.clone().startOf("month").toDate(),
  };
};
const ids = (a) => a.map((x) => (x instanceof mongoose.Types.ObjectId ? x : new mongoose.Types.ObjectId(String(x))));
const proofUsers = (q) => taskProofModel.distinct("user_id", { is_archived: false, ...q });
const liveEmployerIds = () => taskModel.distinct("advertiser_id", { ...LIVE_TASK });

/* Each metric: a label, a kind of record, and how to find them (d = period dates, f = fixed windows). */
const M = {
  // ----- workers
  all_workers: { label: "All workers", kind: "worker", q: () => USER },
  new_workers: { usesPeriod: true, label: "New workers in period", kind: "worker", q: (d) => ({ ...USER, createdAt: d }) },
  new_workers_today: { label: "New workers today", kind: "worker", q: (d, f) => ({ ...USER, createdAt: { $gte: f.today } }) },
  new_workers_week: { label: "New workers this week", kind: "worker", q: (d, f) => ({ ...USER, createdAt: { $gte: f.week } }) },
  new_workers_month: { label: "New workers this month", kind: "worker", q: (d, f) => ({ ...USER, createdAt: { $gte: f.month } }) },
  complete_profiles: { label: "Workers with complete profiles", kind: "worker", q: () => ({ ...USER, account_status: "ACTIVE" }) },
  incomplete_profiles: { label: "Workers with incomplete profiles", kind: "worker", q: () => ({ ...USER, account_status: "INCOMPLETE" }) },
  verified_workers: { label: "Workers with an approved ID", kind: "worker", q: () => ({ ...USER, "kyc.is_approved": true }) },
  workers_awaiting_id: { label: "Workers waiting for an ID check", kind: "worker", q: () => ({ ...USER, ...KYC_WAITING, "kyc.DOB": { $exists: true, $ne: null } }) },
  active_workers: { usesPeriod: true, label: "Workers active in period", kind: "worker", q: async (d) => ({ ...USER, _id: { $in: ids(await proofUsers({ createdAt: d })) } }) },
  active_today: { label: "Workers active today", kind: "worker", q: async (d, f) => ({ ...USER, _id: { $in: ids(await proofUsers({ createdAt: { $gte: f.today } })) } }) },
  active_week: { label: "Workers active this week", kind: "worker", q: async (d, f) => ({ ...USER, _id: { $in: ids(await proofUsers({ createdAt: { $gte: f.week } })) } }) },
  active_month: { label: "Workers active this month", kind: "worker", q: async (d, f) => ({ ...USER, _id: { $in: ids(await proofUsers({ createdAt: { $gte: f.month } })) } }) },
  inactive_workers: { label: "Inactive workers (nothing this month)", kind: "worker", q: async (d, f) => ({ ...USER, _id: { $nin: ids(await proofUsers({ createdAt: { $gte: f.month } })) } }) },
  working_now: {
    label: "Working on a task now", kind: "worker",
    q: async () => ({ ...USER, _id: { $in: ids(await proofUsers({ approval_status: { $in: ["pending", "resubmit"] }, submission_progress: "STARTED", $or: [{ expires_at: null }, { expires_at: { $gt: new Date() } }] })) } }),
  },
  waiting_review: { label: "Workers waiting for review", kind: "worker", q: async () => ({ ...USER, _id: { $in: ids(await proofUsers({ approval_status: { $in: ["pending", "resubmit"] }, submission_progress: "UPLOADED_PROOF" })) } }) },
  workers_earned: { label: "Workers who have earned", kind: "worker", q: async () => ({ ...USER, _id: { $in: ids(await proofUsers({ approval_status: "approved" })) } }) },
  workers_paid: { usesPeriod: true, label: "Workers paid in period", kind: "worker", q: async (d) => ({ ...USER, _id: { $in: ids(await proofUsers({ approval_status: "approved", updatedAt: d })) } }) },

  // ----- employers
  all_employers: { label: "All employers", kind: "employer", q: () => EMP },
  new_employers: { usesPeriod: true, label: "New employers in period", kind: "employer", q: (d) => ({ ...EMP, createdAt: d }) },
  new_employers_today: { label: "New employers today", kind: "employer", q: (d, f) => ({ ...EMP, createdAt: { $gte: f.today } }) },
  new_employers_week: { label: "New employers this week", kind: "employer", q: (d, f) => ({ ...EMP, createdAt: { $gte: f.week } }) },
  new_employers_month: { label: "New employers this month", kind: "employer", q: (d, f) => ({ ...EMP, createdAt: { $gte: f.month } }) },
  active_employers: {
    label: "Active employers (live campaign or posted this month)", kind: "employer",
    q: async (d, f) => ({ ...EMP, _id: { $in: ids([...new Set([...(await taskModel.distinct("advertiser_id", { is_archived: false, createdAt: { $gte: f.month } })), ...(await liveEmployerIds())].map(String))]) } }),
  },
  active_employers_period: {
    usesPeriod: true, label: "Active employers (posted in period or live campaign)", kind: "employer",
    q: async (d) => ({ ...EMP, _id: { $in: ids([...new Set([...(await taskModel.distinct("advertiser_id", { is_archived: false, createdAt: d })), ...(await liveEmployerIds())].map(String))]) } }),
  },
  inactive_employers: {
    label: "Inactive employers", kind: "employer",
    q: async (d, f) => ({ ...EMP, _id: { $nin: ids([...new Set([...(await taskModel.distinct("advertiser_id", { is_archived: false, createdAt: { $gte: f.month } })), ...(await liveEmployerIds())].map(String))]) } }),
  },
  verified_employers: { label: "Verified employers", kind: "employer", q: () => ({ ...EMP, "kyc.is_approved": true }) },
  employers_awaiting_id: { label: "Employers waiting for verification", kind: "employer", q: () => ({ ...EMP, ...KYC_WAITING }) },
  repeat_employers: {
    label: "Repeat employers (more than one campaign)", kind: "employer",
    q: async () => {
      const g = await taskModel.aggregate([{ $match: { is_archived: false } }, { $group: { _id: "$advertiser_id", n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }]);
      return { ...EMP, _id: { $in: g.map((x) => x._id) } };
    },
  },

  // ----- campaigns
  campaigns_posted: { usesPeriod: true, label: "Campaigns posted in period", kind: "task", q: (d) => ({ is_archived: false, createdAt: d }) },
  awaiting_approval: { label: "Campaigns waiting for approval", kind: "task", q: () => ({ is_archived: false, admin_approval_status: "pending" }) },
  live_campaigns: { label: "Live campaigns", kind: "task", q: () => LIVE_TASK },
  live_with_workers: { label: "Live campaigns with workers", kind: "task", q: () => ({ ...LIVE_TASK, "slots.used": { $gt: 0 } }) },
  all_places_taken: { label: "Campaigns with all places taken", kind: "task", q: () => ({ is_archived: false, $expr: { $and: [{ $gt: ["$slots.max", 0] }, { $gte: ["$slots.used", "$slots.max"] }] } }) },
  finished_campaigns: { usesPeriod: true, label: "Campaigns finished in period", kind: "task", q: (d) => ({ ...FINISHED_TASK, updatedAt: d }) },
  cancelled_campaigns: { usesPeriod: true, label: "Campaigns cancelled in period", kind: "task", q: (d) => cancelledFilter(d) },
  category: { label: "Campaigns in category", kind: "task", needs: "value", q: (d, f, v) => ({ is_archived: false, category: v === "Uncategorized" ? { $in: [null, ""] } : v }) },
  country: { label: "Campaigns in country", kind: "task", needs: "value", q: (d, f, v) => ({ is_archived: false, country: v === "Unknown" ? { $in: [null, ""] } : v }) },
  duration: { label: "Campaigns by task duration", kind: "task", needs: "value", q: (d, f, v) => ({ is_archived: false, min_duration: v === "Unspecified" ? { $in: [null, ""] } : v }) },

  // ----- submissions
  tasks_started: { usesPeriod: true, label: "Tasks started in period", kind: "submission", q: (d) => ({ is_archived: false, createdAt: d }) },
  proofs_sent: { usesPeriod: true, label: "Proofs sent in period", kind: "submission", q: (d) => ({ is_archived: false, submission_progress: "UPLOADED_PROOF", updatedAt: d }) },
  approved_submissions: { usesPeriod: true, label: "Approved submissions in period", kind: "submission", q: (d) => ({ is_archived: false, approval_status: "approved", updatedAt: d }) },

  // ----- money
  withdrawals_to_send: { label: "Withdrawals to send", kind: "withdrawal", q: () => ({ type: "Debit", description: "wallet_withdrawal", status: "pending" }) },
  held_for_id: { label: "Withdrawals held for an ID check", kind: "withdrawal", q: () => ({ type: "Debit", description: "wallet_withdrawal", status: "held_kyc" }) },
};

const name = (r) => [r.first_name, r.last_name].filter(Boolean).join(" ") || r.username || r.email || "—";
const day = (x) => (x ? new Date(x).toISOString() : null);

/* How each kind is listed: what to load and the row it becomes. */
const KINDS = {
  worker: {
    model: () => userModel, sort: { createdAt: -1 },
    select: "first_name last_name username email country status account_status kyc.is_approved createdAt",
    row: (r, x) => ({ id: String(r._id), name: name(r), username: r.username || "", email: r.email || "", country: r.country || "", joined: day(r.createdAt), last_active: x.last[String(r._id)] || null, id_check: r.kyc && r.kyc.is_approved ? "Approved" : "Not approved", status: r.status === false ? "Suspended" : "Active", link: `/users/${r._id}` }),
    cols: [["Name", (r) => r.name], ["Username", (r) => r.username], ["Email", (r) => r.email], ["Country", (r) => r.country], ["Joined", (r) => r.joined], ["Last active", (r) => r.last_active], ["ID check", (r) => r.id_check], ["Status", (r) => r.status]],
    extra: async (rows) => {
      if (!rows.length) return { last: {} };
      const g = await taskProofModel.aggregate([{ $match: { user_id: { $in: rows.map((r) => r._id) } } }, { $group: { _id: "$user_id", at: { $max: "$createdAt" } } }]);
      return { last: Object.fromEntries(g.map((x) => [String(x._id), day(x.at)])) };
    },
  },
  employer: {
    model: () => advertiserModel, sort: { createdAt: -1 },
    select: "first_name last_name username email company_name billing.company_name status createdAt",
    row: (r, x) => ({ id: String(r._id), name: (r.billing && r.billing.company_name) || r.company_name || name(r), contact: name(r), email: r.email || "", joined: day(r.createdAt), campaigns: x.n[String(r._id)] || 0, live: x.live[String(r._id)] || 0, last_campaign: x.last[String(r._id)] || null, status: r.status === false ? "Suspended" : "Active", link: `/advertisers/${r._id}` }),
    cols: [["Company", (r) => r.name], ["Contact", (r) => r.contact], ["Email", (r) => r.email], ["Joined", (r) => r.joined], ["Campaigns", (r) => r.campaigns], ["Live now", (r) => r.live], ["Last campaign", (r) => r.last_campaign], ["Status", (r) => r.status]],
    extra: async (rows) => {
      if (!rows.length) return { n: {}, live: {}, last: {} };
      const g = await taskModel.aggregate([
        { $match: { is_archived: false, advertiser_id: { $in: rows.map((r) => r._id) } } },
        { $group: { _id: "$advertiser_id", n: { $sum: 1 }, last: { $max: "$createdAt" }, live: { $sum: { $cond: [{ $and: [{ $eq: ["$status", true] }, { $eq: ["$completion_status", "Active"] }, { $eq: ["$admin_approval_status", "approved"] }] }, 1, 0] } } } },
      ]);
      const by = (k) => Object.fromEntries(g.map((x) => [String(x._id), k === "last" ? day(x.last) : x[k]]));
      return { n: by("n"), live: by("live"), last: by("last") };
    },
  },
  task: {
    model: () => taskModel, sort: { createdAt: -1 },
    select: "title category sub_category country advertiser_id reward.amount_per_worker slots admin_approval_status completion_status status closed_at createdAt",
    row: (r, x) => ({
      id: String(r._id), title: r.title || "—", type: [r.category, r.sub_category].filter(Boolean).join(" · "), employer: x.emp[String(r.advertiser_id)] || "DailyHustle", country: r.country || "",
      pay: r.reward ? r.reward.amount_per_worker : null, places: r.slots ? `${r.slots.used || 0} / ${r.slots.max || 0}` : "",
      state: r.admin_approval_status === "rejected" ? "Rejected" : r.admin_approval_status === "pending" ? "Waiting for approval" : r.closed_at ? "Closed" : r.completion_status === "Completed" ? "All places taken" : r.status ? "Live" : "Paused",
      created: day(r.createdAt), closed: day(r.closed_at), link: `/tasks/${r._id}`,
    }),
    cols: [["Campaign", (r) => r.title], ["Type", (r) => r.type], ["Employer", (r) => r.employer], ["Country", (r) => r.country], ["Pay per worker", (r) => r.pay], ["Places taken", (r) => r.places], ["State", (r) => r.state], ["Created", (r) => r.created], ["Closed", (r) => r.closed]],
    extra: async (rows) => {
      const a = [...new Set(rows.map((r) => r.advertiser_id).filter(Boolean).map(String))];
      if (!a.length) return { emp: {} };
      const es = await advertiserModel.find({ _id: { $in: ids(a) } }).select("first_name last_name company_name billing.company_name email").lean();
      return { emp: Object.fromEntries(es.map((e) => [String(e._id), (e.billing && e.billing.company_name) || e.company_name || name(e)])) };
    },
  },
  submission: {
    model: () => taskProofModel, sort: { updatedAt: -1 },
    select: "task_id user_id approval_status submission_progress createdAt updatedAt",
    row: (r, x) => ({ id: String(r._id), worker: x.u[String(r.user_id)] || "—", campaign: x.t[String(r.task_id)] || "—", progress: r.submission_progress === "UPLOADED_PROOF" ? "Proof sent" : "Started", decision: ({ approved: "Approved", rejected: "Rejected", resubmit: "Redo asked", expired: "Time ran out" })[r.approval_status] || "Waiting", started: day(r.createdAt), updated: day(r.updatedAt), link: `/submissions/${r._id}` }),
    cols: [["Worker", (r) => r.worker], ["Campaign", (r) => r.campaign], ["Progress", (r) => r.progress], ["Decision", (r) => r.decision], ["Started", (r) => r.started], ["Last change", (r) => r.updated]],
    extra: async (rows) => {
      const us = [...new Set(rows.map((r) => String(r.user_id)))], ts = [...new Set(rows.map((r) => String(r.task_id)))];
      const [u, t] = await Promise.all([
        us.length ? userModel.find({ _id: { $in: ids(us) } }).select("first_name last_name username email").lean() : [],
        ts.length ? taskModel.find({ _id: { $in: ids(ts) } }).select("title").lean() : [],
      ]);
      return { u: Object.fromEntries(u.map((x) => [String(x._id), name(x)])), t: Object.fromEntries(t.map((x) => [String(x._id), x.title])) };
    },
  },
  withdrawal: {
    model: () => transactionModel, sort: { createdAt: -1 },
    select: "reference amount status user_id metadata.currency metadata.payout_amount createdAt",
    row: (r, x) => ({ id: String(r._id), worker: x.u[String(r.user_id)] || "—", worker_id: String(r.user_id || ""), amount: r.amount, currency: (r.metadata && r.metadata.currency) || "NGN", status: r.status === "held_kyc" ? "Held for ID check" : r.status === "pending" ? "To send" : r.status, requested: day(r.createdAt), reference: r.reference, link: r.status === "held_kyc" ? "/kyc" : "/withdrawals" }),
    cols: [["Worker", (r) => r.worker], ["Amount (₦)", (r) => r.amount], ["Paid in", (r) => r.currency], ["Status", (r) => r.status], ["Requested", (r) => r.requested], ["Reference", (r) => r.reference]],
    extra: async (rows) => {
      const us = [...new Set(rows.map((r) => String(r.user_id)).filter(Boolean))];
      const u = us.length ? await userModel.find({ _id: { $in: ids(us) } }).select("first_name last_name username email").lean() : [];
      return { u: Object.fromEntries(u.map((x) => [String(x._id), name(x)])) };
    },
  },
};

const query = async ({ metric, value, ...params }: { metric?: string; value?: string; [key: string]: unknown }) => {
  const m = M[metric];
  if (!m) throw new AppError(400, "Unknown analytics list.");
  if (m.needs === "value" && !value) throw new AppError(400, "Choose which one to list.");
  const p = resolvePeriod(params);
  const filter = await m.q({ $gte: p.from, $lte: p.to }, fixed(), value);
  return { m, k: KINDS[m.kind], filter, period: { label: p.label, from: p.from, to: p.to } };
};

const list = async (params: { metric?: string; value?: string; limit?: string | number; page?: string | number; period?: string; from?: string; to?: string; [key: string]: unknown } = {}) => {
  const { m, k, filter, period } = await query(params);
  const limit = Math.min(Math.max(parseInt(String(params.limit), 10) || 25, 1), 100);
  const page = Math.max(parseInt(String(params.page), 10) || 1, 1);
  const [total, docs] = await Promise.all([
    k.model().countDocuments(filter),
    k.model().find(filter).select(k.select).sort(k.sort).skip((page - 1) * limit).limit(limit).lean(),
  ]);
  const x = await k.extra(docs);
  return {
    metric: params.metric, label: m.needs ? `${m.label}: ${params.value}` : m.label, kind: m.kind, period, uses_period: Boolean(m.usesPeriod),
    total, page, pages: Math.max(Math.ceil(total / limit), 1), limit,
    columns: k.cols.map(([h]) => h), rows: docs.map((r) => k.row(r, x)),
  };
};

const csv = async (params: { metric?: string; value?: string; period?: string; from?: string; to?: string; [key: string]: unknown } = {}) => {
  const { m, k, filter } = await query(params);
  const docs = await k.model().find(filter).select(k.select).sort(k.sort).limit(MAX_CSV + 1).lean();
  if (docs.length > MAX_CSV) throw new AppError(400, `More than ${MAX_CSV.toLocaleString()} rows. Choose a shorter date range.`);
  const x = await k.extra(docs);
  const rows = docs.map((r) => k.row(r, x));
  const slug = `${params.metric}${params.value ? "-" + String(params.value).toLowerCase().replace(/[^a-z0-9]+/g, "-") : ""}`;
  return { filename: `dailyhustle-${slug}-${new Date().toISOString().slice(0, 10)}.csv`, csv: toCsv(k.cols, rows), count: rows.length, label: m.label };
};

module.exports = { list, csv, METRICS: Object.keys(M) };
