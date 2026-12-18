/**
 * Analytics for admins, employers and workers. Every figure comes from the
 * ledger (transactions, wallets) and from campaigns and submissions, never
 * from the browser.
 */
const mongoose = require("mongoose");
const { taskModel, taskProofModel, transactionModel, userModel, advertiserModel, walletModel } = require("../models");
const { asyncLibWrapper } = require("../utils/wrappers");

const DAY = 864e5;
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const pct = (a, b) => (b ? r2((a / b) * 100) : 0);
const window = (days) => {
  const d = Math.min(365, Math.max(1, Number(days) || 30));
  const end = new Date();
  const start = new Date(end.getTime() - d * DAY);
  const prevStart = new Date(start.getTime() - d * DAY);
  return { d, start, end, prevStart };
};
const dayKey = { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } };
const sumOf = async (model, match, field) => {
  const [row] = await model.aggregate([{ $match: match }, { $group: { _id: null, v: { $sum: field }, n: { $sum: 1 } } }]);
  return { v: row ? row.v : 0, n: row ? row.n : 0 };
};
const feeExpr = {
  $subtract: [
    { $ifNull: ["$reward.amount", 0] },
    { $multiply: [{ $ifNull: ["$reward.amount_per_worker", 0] }, { $ifNull: ["$slots.max", 0] }] },
  ],
};
const reviewed = (from, to) => ({
  approval_status: { $in: ["approved", "rejected"] },
  updatedAt: { $gte: from, $lt: to },
});
const reviewHoursExpr = {
  $divide: [
    { $subtract: [{ $ifNull: ["$approval_date", { $ifNull: ["$advertiser_approval_date", "$updatedAt"] }] }, { $ifNull: ["$date_submitted", "$createdAt"] }] },
    3600000,
  ],
};

class AnalyticsService {
  /** Admin: platform health for the last N days, with the previous N days to compare. */
  adminOverview = asyncLibWrapper(async ({ days }) => {
    const w = window(days);
    const period = async (from, to) => {
      const paid = { is_admin_created: { $ne: true }, createdAt: { $gte: from, $lt: to } };
      const gmv = await sumOf(taskModel, paid, "$reward.amount");
      const fees = await sumOf(taskModel, paid, feeExpr);
      const earned = await sumOf(transactionModel, { user_id: { $ne: null }, type: "Credit", status: "success", description: "task_reward_received", createdAt: { $gte: from, $lt: to } }, "$amount");
      const wd = await sumOf(transactionModel, { user_id: { $ne: null }, type: "Debit", description: "wallet_withdrawal", status: "success", createdAt: { $gte: from, $lt: to } }, "$amount");
      const wdFailed = await transactionModel.countDocuments({ user_id: { $ne: null }, type: "Debit", description: "wallet_withdrawal", status: "failed", createdAt: { $gte: from, $lt: to } });
      const active = await taskProofModel.distinct("user_id", { updatedAt: { $gte: from, $lt: to } });
      const signups = await userModel.countDocuments({ createdAt: { $gte: from, $lt: to } });
      const newEmployers = await advertiserModel.countDocuments({ createdAt: { $gte: from, $lt: to } });
      const [rev] = await taskProofModel.aggregate([
        { $match: reviewed(from, to) },
        { $group: { _id: null, n: { $sum: 1 }, ok: { $sum: { $cond: [{ $eq: ["$approval_status", "approved"] }, 1, 0] } }, hours: { $avg: reviewHoursExpr } } },
      ]);
      const submissions = await taskProofModel.countDocuments({ submission_progress: "UPLOADED_PROOF", createdAt: { $gte: from, $lt: to } });
      const expired = await taskProofModel.countDocuments({ approval_status: "expired", updatedAt: { $gte: from, $lt: to } });
      return {
        gmv: r2(gmv.v),
        campaigns: gmv.n,
        revenue: r2(fees.v),
        take_rate: pct(fees.v, gmv.v),
        worker_earnings: r2(earned.v),
        withdrawals: r2(wd.v),
        withdrawal_failure_rate: pct(wdFailed, wd.n + wdFailed),
        active_workers: active.length,
        signups,
        new_employers: newEmployers,
        submissions,
        approval_rate: rev ? pct(rev.ok, rev.n) : 0,
        avg_review_hours: rev ? r2(rev.hours) : 0,
        expired_starts: expired,
      };
    };
    const current = await period(w.start, w.end);
    const previous = await period(w.prevStart, w.start);

    const series = async (model, match, field) =>
      model.aggregate([{ $match: match }, { $group: { _id: dayKey, v: { $sum: field } } }, { $sort: { _id: 1 } }]);
    const daily = {
      gmv: await series(taskModel, { is_admin_created: { $ne: true }, createdAt: { $gte: w.start } }, "$reward.amount"),
      worker_earnings: await series(transactionModel, { user_id: { $ne: null }, type: "Credit", status: "success", description: "task_reward_received", createdAt: { $gte: w.start } }, "$amount"),
      submissions: await series(taskProofModel, { submission_progress: "UPLOADED_PROOF", createdAt: { $gte: w.start } }, 1),
      signups: await series(userModel, { createdAt: { $gte: w.start } }, 1),
    };

    // Supply and demand right now: open slots against workers active this week.
    const [open] = await taskModel.aggregate([
      { $match: { is_archived: false, admin_approval_status: "approved", closed_at: null, completion_status: "Active" } },
      { $group: { _id: null, offered: { $sum: "$slots.max" }, taken: { $sum: "$slots.used" } } },
    ]);
    const activeWeek = (await taskProofModel.distinct("user_id", { updatedAt: { $gte: new Date(Date.now() - 7 * DAY) } })).length;

    const byCategory = await taskProofModel.aggregate([
      { $match: { createdAt: { $gte: w.start } } },
      { $lookup: { from: "tasks", localField: "task_id", foreignField: "_id", as: "t" } },
      { $unwind: "$t" },
      { $group: {
        _id: "$t.category",
        submissions: { $sum: { $cond: [{ $eq: ["$submission_progress", "UPLOADED_PROOF"] }, 1, 0] } },
        approved: { $sum: { $cond: [{ $eq: ["$approval_status", "approved"] }, 1, 0] } },
        rejected: { $sum: { $cond: [{ $eq: ["$approval_status", "rejected"] }, 1, 0] } },
        paid: { $sum: { $cond: [{ $eq: ["$approval_status", "approved"] }, "$t.reward.amount_per_worker", 0] } },
      } },
      { $sort: { submissions: -1 } },
    ]);

    const workersByCountry = await userModel.aggregate([
      { $group: { _id: { $ifNull: ["$country", "Nigeria"] }, workers: { $sum: 1 } } },
      { $sort: { workers: -1 } },
    ]);

    // Worker journey: signed up → started a task → approved → withdrew (cohort of this window).
    const cohort = await userModel.find({ createdAt: { $gte: w.start } }).select("_id").lean();
    const ids = cohort.map((u) => u._id);
    const started = ids.length ? (await taskProofModel.distinct("user_id", { user_id: { $in: ids } })).length : 0;
    const approved = ids.length ? (await taskProofModel.distinct("user_id", { user_id: { $in: ids }, approval_status: "approved" })).length : 0;
    const withdrew = ids.length ? (await transactionModel.distinct("user_id", { user_id: { $in: ids }, description: "wallet_withdrawal", status: "success" })).length : 0;

    // Money check: what the platform owes workers and employers.
    const owed = await walletModel.aggregate([
      { $match: { account: { $in: ["User", "Advertiser"] } } },
      { $group: { _id: "$account", total: { $sum: "$balance" } } },
    ]);
    const admin = await walletModel.findOne({ account: "Admin" }).select("balance").lean();

    return {
      days: w.d,
      current,
      previous,
      daily,
      supply_demand: {
        open_slots: open ? open.offered - open.taken : 0,
        fill_rate: open ? pct(open.taken, open.offered) : 0,
        active_workers_7d: activeWeek,
      },
      by_category: byCategory.map((c) => ({
        category: c._id,
        submissions: c.submissions,
        approval_rate: pct(c.approved, c.approved + c.rejected),
        paid_to_workers: r2(c.paid),
      })),
      workers_by_country: workersByCountry.map((c) => ({ country: c._id, workers: c.workers })),
      funnel: { signed_up: ids.length, started_a_task: started, first_approval: approved, first_withdrawal: withdrew },
      money: {
        owed_to_workers: r2((owed.find((o) => o._id === "User") || {}).total),
        owed_to_employers: r2((owed.find((o) => o._id === "Advertiser") || {}).total),
        platform_wallet: r2(admin ? admin.balance : 0),
      },
    };
  });

  /** Employer: what their money bought, for one workspace. */
  employerOverview = asyncLibWrapper(async ({ advertiser_id, days }) => {
    const w = window(days);
    const tasks = await taskModel
      .find({ advertiser_id: oid(advertiser_id), createdAt: { $gte: w.start } })
      .select("title category reward slots refunded_amount createdAt closed_at admin_approval_status")
      .lean();
    const allTaskIds = (await taskModel.find({ advertiser_id: oid(advertiser_id) }).select("_id").lean()).map((t) => t._id);
    const rows = await taskProofModel.aggregate([
      { $match: { task_id: { $in: allTaskIds }, updatedAt: { $gte: w.start } } },
      { $group: {
        _id: "$task_id",
        started: { $sum: 1 },
        submitted: { $sum: { $cond: [{ $eq: ["$submission_progress", "UPLOADED_PROOF"] }, 1, 0] } },
        approved: { $sum: { $cond: [{ $eq: ["$approval_status", "approved"] }, 1, 0] } },
        rejected: { $sum: { $cond: [{ $eq: ["$approval_status", "rejected"] }, 1, 0] } },
        hours: { $avg: { $cond: [{ $in: ["$approval_status", ["approved", "rejected"]] }, reviewHoursExpr, null] } },
      } },
    ]);
    const byTask = new Map(rows.map((r) => [String(r._id), r]));
    const spent = await sumOf(transactionModel, { advertiser_id: oid(advertiser_id), type: "Debit", status: "success", is_task: true, createdAt: { $gte: w.start } }, "$amount");
    const totals = rows.reduce((a, r) => ({ started: a.started + r.started, submitted: a.submitted + r.submitted, approved: a.approved + r.approved, rejected: a.rejected + r.rejected }), { started: 0, submitted: 0, approved: 0, rejected: 0 });
    const hrs = rows.filter((r) => r.hours !== null);
    const allTasks = await taskModel.find({ _id: { $in: [...byTask.keys()].map(oid) } }).select("title category reward slots").lean();
    return {
      days: w.d,
      spent: r2(spent.v),
      campaigns_posted: tasks.length,
      funnel: totals,
      approval_rate: pct(totals.approved, totals.approved + totals.rejected),
      cost_per_approved: totals.approved ? r2(spent.v / totals.approved) : 0,
      avg_review_hours: hrs.length ? r2(hrs.reduce((a, r) => a + r.hours, 0) / hrs.length) : 0,
      campaigns: allTasks.map((t) => {
        const r = (byTask.get(String(t._id)) || {}) as { submitted?: number; approved?: number; rejected?: number; hours?: number };
        return {
          task_id: t._id,
          title: t.title,
          category: t.category,
          slots: t.slots && t.slots.max,
          filled: t.slots && t.slots.used,
          submitted: r.submitted || 0,
          approved: r.approved || 0,
          rejected: r.rejected || 0,
          avg_review_hours: r.hours ? r2(r.hours) : 0,
        };
      }),
    };
  });

  /** Worker: earnings over time, by work type, and approval rate. */
  workerInsights = asyncLibWrapper(async ({ user_id, days }) => {
    const w = window(days);
    const uid = oid(user_id);
    const daily = await transactionModel.aggregate([
      { $match: { user_id: uid, type: "Credit", status: "success", createdAt: { $gte: w.start } } },
      { $group: { _id: dayKey, v: { $sum: "$amount" } } },
      { $sort: { _id: 1 } },
    ]);
    const byType = await taskProofModel.aggregate([
      { $match: { user_id: uid, approval_status: "approved", updatedAt: { $gte: w.start } } },
      { $lookup: { from: "tasks", localField: "task_id", foreignField: "_id", as: "t" } },
      { $unwind: "$t" },
      { $group: { _id: "$t.category", tasks: { $sum: 1 }, earned: { $sum: "$t.reward.amount_per_worker" } } },
      { $sort: { earned: -1 } },
    ]);
    const [rate] = await taskProofModel.aggregate([
      { $match: { user_id: uid, approval_status: { $in: ["approved", "rejected"] } } },
      { $group: { _id: null, n: { $sum: 1 }, ok: { $sum: { $cond: [{ $eq: ["$approval_status", "approved"] }, 1, 0] } } } },
    ]);
    return {
      days: w.d,
      earned: r2(daily.reduce((a, d) => a + d.v, 0)),
      daily,
      by_type: byType.map((b) => ({ category: b._id, tasks: b.tasks, earned: r2(b.earned) })),
      approval_rate: rate ? pct(rate.ok, rate.n) : null,
      reviewed: rate ? rate.n : 0,
      level: require("./trust").levelOf(rate ? rate.ok : 0, rate ? pct(rate.ok, rate.n) : null),
    };
  });
}

module.exports = new AnalyticsService();
