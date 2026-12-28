/**
 * One worker, everything staff need: who they are, what they have earned,
 * been paid, are owed and have waiting, and every job with its money.
 *
 * NDPA: identity numbers, addresses, ID images, passwords and full bank or
 * card numbers are never returned here (KYC review has its own screen).
 *
 * Job states, as staff read them:
 *   started    - taken, proof not sent yet (still within the time limit)
 *   waiting    - proof sent, waiting for review
 *   resubmit   - sent back to fix
 *   approved   - approved and paid
 *   held       - approved, payout held for a new worker on a Special Task
 *   rejected   - rejected (with reason)
 *   expired    - time ran out / given up
 */
const mongoose = require("mongoose");
const { userModel, walletModel, transactionModel, taskProofModel } = require("../models");
const { AppError } = require("../middleware/error");

const r2 = (n: unknown) => Math.round((Number(n) || 0) * 100) / 100;
const oid = (id: unknown) => {
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Worker not found.");
  return new mongoose.Types.ObjectId(String(id));
};

const STATE = {
  $switch: {
    branches: [
      { case: { $eq: ["$payout_held", true] }, then: "held" },
      { case: { $eq: ["$approval_status", "approved"] }, then: "approved" },
      { case: { $eq: ["$approval_status", "rejected"] }, then: "rejected" },
      { case: { $eq: ["$approval_status", "resubmit"] }, then: "resubmit" },
      { case: { $or: [{ $eq: ["$approval_status", "expired"] }, { $ne: [{ $ifNull: ["$given_up_at", null] }, null] }] }, then: "expired" },
      { case: { $eq: ["$submission_progress", "UPLOADED_PROOF"] }, then: "waiting" },
    ],
    default: "started",
  },
};

const EARN: Record<string, string> = {
  task_reward_received: "Task pay",
  referral_reward_received: "Referral rewards",
  task_link_referral_reward_received: "Task link referrals",
  "Bonus transferred to wallet": "Bonuses",
  "Welcome bonus": "Welcome bonus",
};

interface JobAgg {
  _id: string;
  n: number;
  value: number;
  appealed: number;
}

const summary = async (id: unknown) => {
  const _id = oid(id);
  const user = await userModel.findById(_id).select("first_name last_name username email phone country status account_status is_deleted my_referral_code referrer hustle_points preferred_job_categories createdAt kyc.status kyc.is_approved kyc.date_approved kyc.rejection_reason photo admin_hold suspension").lean();
  if (!user) throw new AppError(404, "Worker not found.");
  const wallet = await walletModel.findOne({ user_id: _id }).select("balance").lean();
  const tx = await transactionModel.aggregate([
    { $match: { user_id: _id } },
    { $group: { _id: { d: "$description", t: "$type", s: "$status" }, n: { $sum: 1 }, a: { $sum: "$amount" } } },
  ]);
  const earned: Record<string, number> = {};
  let earnedTotal = 0;
  const out: Record<string, number> = { withdrawn: 0, withdrawn_n: 0, airtime_data: 0, to_campaigns: 0, waiting: 0, waiting_n: 0, held_kyc: 0, held_kyc_n: 0, failed: 0, failed_n: 0 };
  for (const g of tx || []) {
    const { d, t, s } = g._id;
    if (t === "Credit" && s === "success") {
      const label = EARN[d] || (/bonus/i.test(d) ? "Bonuses" : /referral/i.test(d) ? "Referral rewards" : "Other credits");
      earned[label] = r2((earned[label] || 0) + g.a); earnedTotal += g.a;
    }
    if (t === "Debit") {
      const wd = /withdraw/i.test(d);
      const cash = /^cashout_/.test(d);
      if (s === "success" && wd) { out.withdrawn += g.a; out.withdrawn_n += g.n; }
      if (s === "success" && cash) out.airtime_data += g.a;
      if (s === "success" && d === "campaign_credits") out.to_campaigns += g.a;
      if ((wd || cash) && s === "pending") { out.waiting += g.a; out.waiting_n += g.n; }
      if ((wd || cash) && s === "held_kyc") { out.held_kyc += g.a; out.held_kyc_n += g.n; }
      if ((wd || cash) && ["failed", "cancelled"].includes(s)) { out.failed += g.a; out.failed_n += g.n; }
    }
  }
  for (const k of Object.keys(out)) out[k] = r2(out[k]);
  const jobsAgg = (await taskProofModel.aggregate([
    { $match: { user_id: _id, is_archived: { $ne: true } } },
    { $lookup: { from: "tasks", localField: "task_id", foreignField: "_id", as: "t", pipeline: [{ $project: { "reward.amount_per_worker": 1 } }] } },
    { $project: { state: STATE, pay: { $ifNull: [{ $first: "$t.reward.amount_per_worker" }, 0] }, appealed: { $in: [{ $ifNull: ["$appeal.status", "none"] }, ["open", "upheld", "overturned"]] } } },
    { $group: { _id: "$state", n: { $sum: 1 }, value: { $sum: "$pay" }, appealed: { $sum: { $cond: ["$appealed", 1, 0] } } } },
  ])) as JobAgg[];
  const by: Record<string, { n: number; value: number; appealed: number }> = Object.fromEntries((jobsAgg || []).map((j) => [j._id, { n: j.n, value: r2(j.value), appealed: j.appealed }]));
  const get = (k: string) => by[k] || { n: 0, value: 0, appealed: 0 };
  const decided = get("approved").n + get("held").n + get("rejected").n;
  return {
    worker: {
      id: String(user._id), name: [user.first_name, user.last_name].filter(Boolean).join(" ") || user.username || user.email,
      username: user.username, email: user.email, phone: user.phone, country: user.country, photo: user.photo,
      active: user.status !== false && user.account_status !== "SUSPENDED" && !user.is_deleted, account_status: user.account_status,
      state: require("./accountControl").stateOf(user),
      hold_reason: (user.status === false ? (user.suspension && user.suspension.reason) : (user.admin_hold && user.admin_hold.state === "paused" && user.admin_hold.reason)) || null,
      joined: user.createdAt, referral_code: user.my_referral_code, referred: Boolean(user.referrer), hustle_points: user.hustle_points || 0,
      interests: user.preferred_job_categories || [],
      kyc: { status: (user.kyc && user.kyc.status) || (user.kyc && user.kyc.is_approved ? "approved" : "not started"), approved_on: user.kyc && user.kyc.date_approved, reason: user.kyc && user.kyc.rejection_reason },
    },
    money: {
      wallet: r2((wallet && wallet.balance) || 0),
      earned_total: r2(earnedTotal), earned,
      paid_out: r2(out.withdrawn + out.airtime_data), withdrawn: out.withdrawn, withdrawn_n: out.withdrawn_n, airtime_data: out.airtime_data, to_campaigns: out.to_campaigns,
      withdrawals_waiting: out.waiting, withdrawals_waiting_n: out.waiting_n, withdrawals_held_kyc: out.held_kyc, withdrawals_held_kyc_n: out.held_kyc_n,
      withdrawals_failed: out.failed, withdrawals_failed_n: out.failed_n,
      held_payouts: get("held").value, held_payouts_n: get("held").n,
      waiting_review: get("waiting").value, waiting_review_n: get("waiting").n,
      to_fix: get("resubmit").value, to_fix_n: get("resubmit").n,
    },
    jobs: {
      total: Object.values(by).reduce((a, j) => a + j.n, 0),
      started: get("started").n, waiting: get("waiting").n, resubmit: get("resubmit").n, approved: get("approved").n, held: get("held").n, rejected: get("rejected").n, expired: get("expired").n,
      approval_rate: decided ? Math.round(((get("approved").n + get("held").n) / decided) * 100) : null,
      appeals: Object.values(by).reduce((a, j) => a + j.appealed, 0),
    },
  };
};

const STATES = ["started", "waiting", "resubmit", "approved", "held", "rejected", "expired"];
interface JobsQuery {
  page?: string;
  limit?: string;
  state?: string;
  category?: string;
  search?: string;
  from?: string;
  to?: string;
  sort?: string;
  type?: string;
  status?: string;
}

const jobs = async (id: unknown, q: JobsQuery = {}) => {
  const _id = oid(id);
  const page = Math.max(1, parseInt(q.page || "", 10) || 1);
  const limit = Math.min(100, Math.max(5, parseInt(q.limit || "", 10) || 20));
  const match: Record<string, unknown> = {};
  if (q.state && STATES.includes(q.state)) match.state = q.state;
  if (q.category) match["task.category"] = String(q.category);
  if (q.search) match["task.title"] = { $regex: String(q.search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").slice(0, 80), $options: "i" };
  const from = q.from ? new Date(q.from) : null;
  const to = q.to ? new Date(new Date(q.to).getTime() + 86400000) : null;
  const dm: Record<string, Date> = {};
  if (from && !isNaN(from.getTime())) dm.$gte = from;
  if (to && !isNaN(to.getTime())) dm.$lt = to;
  const sorts: Record<string, Record<string, 1 | -1>> = { newest: { createdAt: -1 }, oldest: { createdAt: 1 }, pay: { pay: -1, createdAt: -1 } };
  const rows = await taskProofModel.aggregate([
    { $match: { user_id: _id, is_archived: { $ne: true }, ...(Object.keys(dm).length && { createdAt: dm }) } },
    { $lookup: { from: "tasks", localField: "task_id", foreignField: "_id", as: "task", pipeline: [{ $project: { title: 1, category: 1, sub_category: 1, "reward.amount_per_worker": 1, advertiser_id: 1, is_admin_created: 1 } }] } },
    { $unwind: { path: "$task", preserveNullAndEmptyArrays: true } },
    { $lookup: { from: "advertisers", localField: "task.advertiser_id", foreignField: "_id", as: "adv", pipeline: [{ $project: { company_name: 1, first_name: 1, last_name: 1 } }] } },
    { $addFields: { state: STATE, pay: { $ifNull: ["$task.reward.amount_per_worker", 0] } } },
    { $match: match },
    { $sort: (q.sort && sorts[q.sort]) || sorts.newest },
    { $facet: {
      rows: [{ $skip: (page - 1) * limit }, { $limit: limit }, { $project: {
        task_id: 1, state: 1, pay: 1, createdAt: 1, date_submitted: 1, approval_date: 1, advertiser_approval_date: 1, entry_no: 1, payout_release_at: 1,
        reason: { $ifNull: ["$advertiser_rejection_reason", "$admin_rejection_reason"] }, appeal: { $cond: [{ $eq: [{ $ifNull: ["$appeal.status", "none"] }, "none"] }, null, "$appeal.status"] },
        title: "$task.title", category: "$task.category", sub_category: "$task.sub_category", special: "$task.is_admin_created",
        employer: { $ifNull: [{ $first: "$adv.company_name" }, { $first: "$adv.first_name" }] },
      } }],
      total: [{ $count: "n" }],
      value: [{ $group: { _id: null, v: { $sum: "$pay" } } }],
      cats: [{ $group: { _id: "$task.category" } }, { $sort: { _id: 1 } }],
    } },
  ]);
  const f = (rows && rows[0]) || {};
  return {
    rows: f.rows || [],
    total: (f.total && f.total[0] && f.total[0].n) || 0,
    value: r2((f.value && f.value[0] && f.value[0].v) || 0),
    categories: (f.cats || []).map((c: { _id?: string }) => c._id).filter(Boolean),
    page,
    limit,
  };
};

const LABELS: Record<string, string> = {
  task_reward_received: "Task pay",
  wallet_withdrawal: "Withdrawal to bank",
  referral_reward_received: "Referral reward",
  task_link_referral_reward_received: "Task link referral",
  "Bonus transferred to wallet": "Bonus",
  "Welcome bonus": "Welcome bonus",
  campaign_credits: "Moved to an employer account",
  cashout_airtime: "Airtime",
  cashout_data: "Data",
};

const money = async (id: unknown, q: JobsQuery = {}) => {
  const _id = oid(id);
  const page = Math.max(1, parseInt(q.page || "", 10) || 1);
  const limit = Math.min(100, Math.max(5, parseInt(q.limit || "", 10) || 20));
  const m: Record<string, unknown> = { user_id: _id };
  if (q.type && ["Credit", "Debit"].includes(q.type)) m.type = q.type;
  if (q.status && ["pending", "success", "failed", "held_kyc", "cancelled"].includes(q.status)) m.status = q.status;
  const [rows, total] = await Promise.all([
    transactionModel.find(m).select("reference amount type status description createdAt task_id metadata.bank metadata.account_last4 metadata.reason").sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    transactionModel.countDocuments(m),
  ]);
  return { rows: (rows || []).map((t: { description: string }) => ({ ...t, label: LABELS[t.description] || t.description })), total, page, limit };
};

/**
 * One submission for staff: the proof (every link's screenshot), its state,
 * reasons, appeal and payout hold. No identity numbers.
 */
async function submission(id: unknown) {
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Submission not found.");
  const p = await taskProofModel.findById(id)
    .select("task_id user_id src link_proofs approval_status submission_progress advertiser_rejection_reason admin_rejection_reason appeal payout_held payout_release_at payout_stopped flags spot_check auto_approved_overdue bonus_total date_submitted expires_at given_up_at createdAt updatedAt entry_no")
    .populate("task_id", "title category sub_category reward.amount_per_worker advertiser_id is_admin_created links task_site")
    .populate("user_id", "first_name last_name username")
    .lean();
  if (!p) throw new AppError(404, "Submission not found.");
  const t = p.task_id || {};
  const u = p.user_id || {};
  let employer: string | null = null;
  if (t.advertiser_id) {
    const { advertiserModel } = require("../models");
    const a = await advertiserModel.findById(t.advertiser_id).select("first_name last_name business_name company_name").lean();
    employer = a ? (a.business_name || a.company_name || [a.first_name, a.last_name].filter(Boolean).join(" ")) : null;
  }
  const state = p.approval_status === "expired" || p.given_up_at ? "expired"
    : p.approval_status === "approved" ? (p.payout_held ? "held" : "approved")
      : p.approval_status === "rejected" ? "rejected"
        : p.approval_status === "resubmit" ? "resubmit"
          : p.submission_progress === "UPLOADED_PROOF" ? "waiting" : "started";
  return {
    _id: p._id, state, entry_no: p.entry_no,
    task: { _id: t._id, title: t.title, category: t.category, sub_category: t.sub_category, pay: t.reward && t.reward.amount_per_worker, special: Boolean(t.is_admin_created), links: t.links || [], task_site: t.task_site },
    worker: { _id: u._id, name: [u.first_name, u.last_name].filter(Boolean).join(" "), username: u.username },
    employer: employer || (t.is_admin_created ? "DailyHustle (Special Task)" : null),
    src: p.src, link_proofs: p.link_proofs || [],
    reason: p.advertiser_rejection_reason || p.admin_rejection_reason || null,
    appeal: p.appeal && p.appeal.status !== "none" ? p.appeal : null,
    payout: { held: Boolean(p.payout_held), release_at: p.payout_release_at || null, stopped: p.payout_stopped && p.payout_stopped.at ? p.payout_stopped : null },
    flags: p.flags || [], spot_check: Boolean(p.spot_check), auto_approved_overdue: Boolean(p.auto_approved_overdue), bonus_total: p.bonus_total || 0,
    sent_at: p.date_submitted || null, started_at: p.createdAt, updated_at: p.updatedAt, expires_at: p.expires_at || null,
  };
}

module.exports = { summary, jobs, money, STATES, submission };
