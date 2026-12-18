const moment = require("moment");
const {
  userModel,
  advertiserModel,
  taskModel,
  taskProofModel,
  transactionModel,
} = require("../models");
const { asyncLibWrapper } = require("../utils/wrappers");
const { AppError } = require("../middleware/error");

// Platform fee taken on worker rewards, mirrors the 15% fee applied when an
// admin-created special task is priced (see Tasks.jsx handleSubmitTask on the
// admin frontend). There is no persisted "platform_fee"/"total_amount" field
// on the Task document today, so revenue is derived from this same rate.
const PLATFORM_FEE_RATE = 0.15;

// A campaign workers can take now.
const LIVE_TASK = { is_archived: false, status: true, completion_status: "Active", admin_approval_status: "approved" };
// A campaign that ran to the end: all places taken or closed by the employer,
// and not rejected by staff. (completion_status "Completed" alone also covers
// staff rejections, which are counted as cancelled instead.)
const FINISHED_TASK = { is_archived: false, completion_status: "Completed", admin_approval_status: { $ne: "rejected" } };
// Cancelled: rejected by staff after being submitted, or closed early by the
// employer with places still open.
const cancelledFilter = (dateMatch) => ({
  is_archived: false,
  $or: [
    { admin_approval_status: "rejected", updatedAt: dateMatch },
    { closed_at: dateMatch, $expr: { $lt: ["$slots.used", "$slots.max"] } },
  ],
});

/**
 * Resolves a named period (or explicit custom range) into a concrete
 * {from, to} Date range. `to` always defaults to "now" so a period like
 * "today" behaves as "since midnight, up to this instant".
 */
const resolvePeriod = ({ period, from, to }: { period?: string; from?: string | Date; to?: string | Date }) => {
  const now = moment();

  if (period === "custom") {
    if (!from || !to) {
      throw new AppError(
        400,
        "from and to are required when period is custom",
      );
    }
    const start = moment(from).startOf("day");
    const end = moment(to).endOf("day");
    if (!start.isValid() || !end.isValid()) {
      throw new AppError(400, "from/to must be valid dates");
    }
    if (start.isAfter(end)) {
      throw new AppError(400, "from must be before to");
    }
    return { from: start.toDate(), to: end.toDate(), label: "custom" };
  }

  switch (period) {
    case "today":
      return { from: now.clone().startOf("day").toDate(), to: now.toDate(), label: "today" };
    case "90d":
      return { from: now.clone().subtract(90, "days").startOf("day").toDate(), to: now.toDate(), label: "90d" };
    case "year":
      return { from: now.clone().startOf("year").toDate(), to: now.toDate(), label: "year" };
    case "30d":
      return { from: now.clone().subtract(30, "days").startOf("day").toDate(), to: now.toDate(), label: "30d" };
    case "7d":
    default:
      return { from: now.clone().subtract(7, "days").startOf("day").toDate(), to: now.toDate(), label: "7d" };
  }
};

class DashboardService {
  /**
   * Tier 1 "must have" KPIs for the main admin dashboard.
   *
   * Terminology mapping used here (this platform's domain model doesn't
   * literally have "jobs"/"applications"/"matches" as distinct entities):
   *  - Jobs/Gigs        -> Task documents
   *  - Applications     -> TaskProof documents (a worker's submission)
   *  - Successful Match -> TaskProof with approval_status: "approved" (the
   *    worker/advertiser-level acceptance that unlocks payment - this is the
   *    same definition the existing getTasksByCategory analytics uses, and
   *    covers the real data far better than the separate admin_approval_status
   *    / is_approved fields, which only 19 of 329 approved proofs ever reach
   *    in production - most tasks never get a distinct admin review pass).
   *  - "Active" worker/employer (period-scoped) -> submitted a proof / posted
   *    a task within the period, since there is no login/session tracking
   *    on the User/Advertiser models to measure activity more directly.
   *
   * total_workers/total_employers are period-scoped (workers/employers
   * created within the selected window), not all-time counts - selecting
   * "Last 7 Days" answers "how many did we get this week", matching how
   * every other card on this dashboard reacts to the period filter.
   */
  getTier1Stats = asyncLibWrapper(async (params = {}) => {
    const { from, to, label } = resolvePeriod(params);
    const dateMatch = { $gte: from, $lte: to };

    const [
      totalWorkers,
      totalEmployers,
      activeWorkerIds,
      activeEmployerIds,
      activeJobs,
      jobsInProgress,
      completedJobs,
      totalApplications,
      successfulMatches,
      earningsAgg,
      pendingPaymentsAgg,
      allTimeWorkers,
      allTimeEmployers,
      liveCampaignEmployerIds,
      heldForIdAgg,
      openAppeals,
    ] = await Promise.all([
      userModel.countDocuments({ is_deleted: false, is_archived: false, createdAt: dateMatch }),
      advertiserModel.countDocuments({
        is_deleted: false,
        is_archived: false,
        role: "Advertiser",
        createdAt: dateMatch,
      }),
      taskProofModel.distinct("user_id", {
        is_archived: false,
        createdAt: dateMatch,
      }),
      taskModel.distinct("advertiser_id", {
        is_archived: false,
        createdAt: dateMatch,
      }),
      taskModel.countDocuments({
        status: true,
        completion_status: "Active",
        admin_approval_status: "approved",
        is_archived: false,
      }),
      taskModel.countDocuments({
        status: true,
        completion_status: "Active",
        admin_approval_status: "approved",
        is_archived: false,
        "slots.used": { $gt: 0 },
      }),
      taskModel.countDocuments({ ...FINISHED_TASK, updatedAt: dateMatch }),
      taskProofModel.countDocuments({
        is_archived: false,
        createdAt: dateMatch,
      }),
      taskProofModel.countDocuments({
        approval_status: "approved",
        is_archived: false,
        updatedAt: dateMatch,
      }),
      taskProofModel.aggregate([
        {
          $match: {
            approval_status: "approved",
            is_archived: false,
            updatedAt: dateMatch,
          },
        },
        {
          $lookup: {
            from: "tasks",
            localField: "task_id",
            foreignField: "_id",
            as: "task",
          },
        },
        { $unwind: "$task" },
        {
          $group: {
            _id: null,
            total_worker_earnings: { $sum: "$task.reward.amount_per_worker" },
          },
        },
      ]),
      transactionModel.aggregate([
        {
          $match: {
            type: "Debit",
            description: "wallet_withdrawal",
            status: "pending",
          },
        },
        {
          $group: {
            _id: null,
            count: { $sum: 1 },
            amount: { $sum: "$amount" },
          },
        },
      ]),
      userModel.countDocuments({ is_deleted: false, is_archived: false }),
      advertiserModel.countDocuments({ is_deleted: false, is_archived: false, role: "Advertiser" }),
      taskModel.distinct("advertiser_id", { ...LIVE_TASK }),
      transactionModel.aggregate([
        { $match: { type: "Debit", description: "wallet_withdrawal", status: "held_kyc" } },
        { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: "$amount" } } },
      ]),
      taskProofModel.countDocuments({ "appeal.status": "open" }),
    ]);

    const totalWorkerEarnings = earningsAgg[0]?.total_worker_earnings || 0;
    const platformRevenue = totalWorkerEarnings * PLATFORM_FEE_RATE;
    const pendingPayments = pendingPaymentsAgg[0] || { count: 0, amount: 0 };

    const activeEmployers = new Set([...activeEmployerIds, ...liveCampaignEmployerIds].map(String)).size;
    const heldForId = heldForIdAgg[0] || { count: 0, amount: 0 };

    return {
      period: { label, from, to },
      // total_* are new sign-ups in the period; all_time_* are everyone.
      total_workers: totalWorkers,
      all_time_workers: allTimeWorkers,
      active_workers: activeWorkerIds.length,
      total_employers: totalEmployers,
      all_time_employers: allTimeEmployers,
      // Posted a campaign in the period, or has a live campaign now.
      active_employers: activeEmployers,
      active_jobs: activeJobs,
      total_applications: totalApplications,
      successful_matches: successfulMatches,
      jobs_in_progress: jobsInProgress,
      completed_jobs: completedJobs,
      total_worker_earnings: totalWorkerEarnings,
      platform_revenue: platformRevenue,
      pending_payments: {
        count: pendingPayments.count,
        amount: pendingPayments.amount,
      },
      // Withdrawals set aside until the worker's ID is approved.
      held_for_id: { count: heldForId.count, amount: heldForId.amount },
      // Disputes are appeals against rejected work that staff haven't decided.
      open_disputes: { available: true, count: openAppeals },
    };
  });

  /**
   * Worker Analytics ("Section B" of the metrics spec).
   *
   * Registration and Activity's today/week/month figures are always fixed
   * (since-midnight / rolling-7-day / calendar-month), matching how the
   * spec lists them side by side rather than behind one filter. The
   * `period` param (same today|7d|30d|90d|year|custom as the main
   * dashboard) instead scopes the funnel-style activity figures (jobs
   * applied/won/completed), which the spec doesn't give fixed windows.
   *
   * Two metrics have no backing data anywhere in this codebase and are
   * surfaced as unavailable rather than invented: "skills added" (there is
   * no skills field, only `preferred_job_categories`, which is a different
   * concept) and "CV/portfolio" (no such field exists at all). "Jobs
   * viewed" is likewise unavailable - there's no page-view tracking model.
   *
   * `registration.total_workers` is period-scoped (added within the
   * selected window), matching the main dashboard. Snapshot/state metrics
   * (profile completion %, verification, inactive workers) still use the
   * true all-time headcount internally, since "percent complete of workers
   * added this week" isn't the number anyone means by "profile completion".
   */
  getWorkerAnalytics = asyncLibWrapper(async (params = {}) => {
    const { from, to, label } = resolvePeriod(params);
    const dateMatch = { $gte: from, $lte: to };

    const now = moment();
    const todayStart = now.clone().startOf("day").toDate();
    const weekStart = now.clone().subtract(7, "days").startOf("day").toDate();
    const monthStart = now.clone().startOf("month").toDate();
    // Growth rate compares two equal-length rolling 30-day windows rather
    // than "this calendar month vs last calendar month" - the latter pits a
    // partial current month against a full prior one and produces wildly
    // misleading percentages (seen while testing: a near-empty prior window
    // turned a normal week of signups into a 7400% "growth rate").
    const rolling30Start = now.clone().subtract(30, "days").startOf("day").toDate();
    const prevRolling30Start = now.clone().subtract(60, "days").startOf("day").toDate();

    const activeUserFilter = { is_deleted: false, is_archived: false };
    const kycAwaitingFilter = {
      "kyc.full_name": { $exists: true, $ne: null },
      "kyc.DOB": { $exists: true, $ne: null },
      "kyc.identification_number": { $exists: true, $ne: null },
      "kyc.id_src": { $exists: true, $ne: null },
      "kyc.is_approved": false,
    };

    const [
      allTimeTotalWorkers,
      periodNewWorkers,
      newToday,
      newThisWeek,
      newThisMonth,
      newRolling30,
      newPrevRolling30,
      completeProfiles,
      incompleteProfiles,
      verifiedWorkers,
      awaitingVerification,
      activeTodayIds,
      activeThisWeekIds,
      activeThisMonthIds,
      jobsAppliedFor,
      jobsWon,
      jobsCompleted,
      workersCurrentlyWorkingIds,
      workersWhoHaveEarnedIds,
      awaitingReviewIds,
      viewsAgg,
    ] = await Promise.all([
      userModel.countDocuments(activeUserFilter),
      userModel.countDocuments({ ...activeUserFilter, createdAt: dateMatch }),
      userModel.countDocuments({ ...activeUserFilter, createdAt: { $gte: todayStart } }),
      userModel.countDocuments({ ...activeUserFilter, createdAt: { $gte: weekStart } }),
      userModel.countDocuments({ ...activeUserFilter, createdAt: { $gte: monthStart } }),
      userModel.countDocuments({ ...activeUserFilter, createdAt: { $gte: rolling30Start } }),
      userModel.countDocuments({ ...activeUserFilter, createdAt: { $gte: prevRolling30Start, $lt: rolling30Start } }),
      userModel.countDocuments({ ...activeUserFilter, account_status: "ACTIVE" }),
      userModel.countDocuments({ ...activeUserFilter, account_status: "INCOMPLETE" }),
      userModel.countDocuments({ ...activeUserFilter, "kyc.is_approved": true }),
      userModel.countDocuments({ ...activeUserFilter, ...kycAwaitingFilter }),
      taskProofModel.distinct("user_id", { is_archived: false, createdAt: { $gte: todayStart } }),
      taskProofModel.distinct("user_id", { is_archived: false, createdAt: { $gte: weekStart } }),
      taskProofModel.distinct("user_id", { is_archived: false, createdAt: { $gte: monthStart } }),
      // Started a task in the period.
      taskProofModel.countDocuments({ is_archived: false, createdAt: dateMatch }),
      // Sent proof in the period.
      taskProofModel.countDocuments({ is_archived: false, submission_progress: "UPLOADED_PROOF", updatedAt: dateMatch }),
      // Approved (and so paid) in the period. The old query used the admin-only
      // is_approved flag, which most approvals never set, so it showed 0.
      taskProofModel.countDocuments({ approval_status: "approved", is_archived: false, updatedAt: dateMatch }),
      // Working now: started, proof not yet sent, time limit not passed.
      // (The old query also counted stale starts that were never released.)
      taskProofModel.distinct("user_id", {
        is_archived: false,
        approval_status: { $in: ["pending", "resubmit"] },
        submission_progress: "STARTED",
        $or: [{ expires_at: null }, { expires_at: { $gt: new Date() } }],
      }),
      taskProofModel.distinct("user_id", {
        is_archived: false,
        approval_status: "approved",
      }),
      taskProofModel.distinct("user_id", {
        is_archived: false,
        approval_status: { $in: ["pending", "resubmit"] },
        submission_progress: "UPLOADED_PROOF",
      }),
      taskModel.aggregate([{ $match: { is_archived: false } }, { $group: { _id: null, views: { $sum: "$views" } } }]),
    ]);

    const growthRate = newPrevRolling30 > 0
      ? ((newRolling30 - newPrevRolling30) / newPrevRolling30) * 100
      : null;

    return {
      period: { label, from, to },
      registration: {
        // New sign-ups in the selected window; all_time_workers is everyone.
        total_workers: periodNewWorkers,
        all_time_workers: allTimeTotalWorkers,
        new_today: newToday,
        new_this_week: newThisWeek,
        new_this_month: newThisMonth,
        growth_rate_pct: growthRate === null ? null : Number(growthRate.toFixed(1)),
      },
      profile: {
        complete_profiles: completeProfiles,
        incomplete_profiles: incompleteProfiles,
        profile_completion_pct: allTimeTotalWorkers > 0
          ? Number(((completeProfiles / allTimeTotalWorkers) * 100).toFixed(1))
          : 0,
        verified_workers: verifiedWorkers,
        awaiting_verification: awaitingVerification,
        // No distinct skills or CV/portfolio fields exist on the User model.
        with_skills_added: { available: false, count: null },
        with_cv_portfolio: { available: false, count: null },
      },
      activity: {
        active_today: activeTodayIds.length,
        active_this_week: activeThisWeekIds.length,
        active_this_month: activeThisMonthIds.length,
        inactive_workers: Math.max(allTimeTotalWorkers - activeThisMonthIds.length, 0),
        // Task views are counted from now on (all time, not by period).
        jobs_viewed: { available: true, count: viewsAgg[0]?.views || 0, all_time: true },
        jobs_applied_for: jobsAppliedFor, // tasks started
        jobs_won: jobsWon, // proofs sent
        jobs_completed: jobsCompleted, // approved and paid
        workers_currently_working: workersCurrentlyWorkingIds.length,
        workers_awaiting_review: awaitingReviewIds.length,
        workers_who_have_earned: workersWhoHaveEarnedIds.length,
      },
    };
  });

  /**
   * Job/Gig Analytics ("Section D" of the metrics spec).
   *
   * The Task model doesn't have several statuses the spec lists: no draft
   * state (a task is created already submitted for approval), no "expired"
   * or "cancelled" status distinct from the plain active/inactive `status`
   * flag, and no timestamp marking exactly when a task's slots filled up
   * (so "average time to fill" can't be computed). Likewise there's no
   * industry, granular location (only `country`), skill, remote/onsite, or
   * short-term/long-term field on Task or Advertiser - those categories are
   * surfaced as unavailable rather than guessed at. `min_duration` is a
   * genuine field, but it describes how long a single task takes to
   * perform, not a job-listing duration classification, so it's shown
   * separately under its own label instead of being relabelled
   * "short-term/long-term".
   *
   * `status.total_jobs` is period-scoped (created within the selected
   * window), matching the main dashboard and the other analytics pages -
   * everything else in `status`/`performance` besides Completed Jobs is a
   * current, always-live snapshot (a job doesn't stop being "active" just
   * because it was posted before the selected window).
   */
  getJobAnalytics = asyncLibWrapper(async (params = {}) => {
    const { from, to, label } = resolvePeriod(params);
    const dateMatch = { $gte: from, $lte: to };
    const baseFilter = { is_archived: false };

    const [
      totalJobs,
      jobsAwaitingApproval,
      activeJobs,
      filledJobs,
      jobsInProgress,
      completedJobs,
      submissionsInPeriod,
      byCategory,
      byCountry,
      byMinDuration,
      cancelledJobs,
    ] = await Promise.all([
      taskModel.countDocuments({ ...baseFilter, createdAt: dateMatch }),
      taskModel.countDocuments({ ...baseFilter, admin_approval_status: "pending" }),
      taskModel.countDocuments({
        ...baseFilter,
        status: true,
        completion_status: "Active",
        admin_approval_status: "approved",
      }),
      taskModel.countDocuments({
        ...baseFilter,
        $expr: { $and: [{ $gt: ["$slots.max", 0] }, { $gte: ["$slots.used", "$slots.max"] }] },
      }),
      taskModel.countDocuments({
        ...baseFilter,
        status: true,
        completion_status: "Active",
        admin_approval_status: "approved",
        "slots.used": { $gt: 0 },
      }),
      taskModel.countDocuments({
        ...baseFilter,
        completion_status: "Completed",
        updatedAt: dateMatch,
      }),
      taskProofModel.countDocuments({ is_archived: false, createdAt: dateMatch }),
      taskModel.aggregate([
        { $match: baseFilter },
        { $group: { _id: "$category", count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      taskModel.aggregate([
        { $match: baseFilter },
        { $group: { _id: "$country", count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      taskModel.aggregate([
        { $match: baseFilter },
        { $group: { _id: "$min_duration", count: { $sum: 1 } } },
        { $sort: { count: -1 } },
      ]),
      taskModel.countDocuments(cancelledFilter(dateMatch)),
    ]);

    const avgApplicationsPerActiveJob = activeJobs > 0
      ? Number((submissionsInPeriod / activeJobs).toFixed(1))
      : 0;

    return {
      period: { label, from, to },
      status: {
        total_jobs: totalJobs,
        draft_jobs: { available: false, count: null },
        jobs_awaiting_approval: jobsAwaitingApproval,
        active_jobs: activeJobs,
        filled_jobs: filledJobs,
        jobs_in_progress: jobsInProgress,
        completed_jobs: completedJobs,
        expired_jobs: { available: false, count: null },
        cancelled_jobs: cancelledJobs,
      },
      performance: {
        avg_applications_per_active_job: avgApplicationsPerActiveJob,
        avg_time_to_fill: { available: false, value: null },
        jobs_successfully_filled: filledJobs,
        jobs_completed: completedJobs,
        jobs_cancelled: cancelledJobs,
        jobs_expired_without_hire: { available: false, count: null },
      },
      breakdown: {
        by_category: byCategory.map((c) => ({ label: c._id || "Uncategorized", count: c.count })),
        by_country: byCountry.map((c) => ({ label: c._id || "Unknown", count: c.count })),
        by_min_duration: byMinDuration.map((c) => ({ label: c._id || "Unspecified", count: c.count })),
        by_industry: { available: false },
        by_skill: { available: false },
        by_work_mode: { available: false }, // remote/onsite/hybrid
      },
    };
  });

  /**
   * Employer Analytics ("Section C" of the metrics spec).
   *
   * "Workers hired" has no distinct hiring step in this platform's model -
   * a worker submits a proof and it's approved or not, there's no separate
   * offer/hire stage - so it's defined as the count of distinct workers
   * whose submission was approved (approval_status: "approved") in the
   * period, consistent with how "Successful Matches" is defined on the
   * main dashboard. "Repeat employers" is a lifetime trait (posted more
   * than one task ever), so unlike the rest of this section it is not
   * scoped to the period filter.
   *
   * `registration.total_employers` is period-scoped (added within the
   * selected window), matching the main dashboard. Inactive Employers still
   * uses the true all-time headcount internally, since that's a snapshot
   * metric, not a "how many happened in this window" one.
   */
  getEmployerAnalytics = asyncLibWrapper(async (params = {}) => {
    const { from, to, label } = resolvePeriod(params);
    const dateMatch = { $gte: from, $lte: to };

    const now = moment();
    const todayStart = now.clone().startOf("day").toDate();
    const weekStart = now.clone().subtract(7, "days").startOf("day").toDate();
    const monthStart = now.clone().startOf("month").toDate();

    const baseAdvertiserFilter = {
      is_deleted: false,
      is_archived: false,
      role: "Advertiser",
    };
    const kycAwaitingFilter = {
      "kyc.full_name": { $exists: true, $ne: null },
      "kyc.identification_number": { $exists: true, $ne: null },
      "kyc.id_src": { $exists: true, $ne: null },
      "kyc.is_approved": false,
    };

    const [
      allTimeTotalEmployers,
      periodNewEmployers,
      newToday,
      newThisWeek,
      newThisMonth,
      verifiedEmployers,
      awaitingVerification,
      activeThisMonthIds,
      jobsPosted,
      activeJobs,
      filledJobs,
      jobsCompleted,
      applicationsReceived,
      workersHiredIds,
      employersByTaskCount,
      liveCampaignEmployerIds,
      cancelledJobs,
    ] = await Promise.all([
      advertiserModel.countDocuments(baseAdvertiserFilter),
      advertiserModel.countDocuments({ ...baseAdvertiserFilter, createdAt: dateMatch }),
      advertiserModel.countDocuments({ ...baseAdvertiserFilter, createdAt: { $gte: todayStart } }),
      advertiserModel.countDocuments({ ...baseAdvertiserFilter, createdAt: { $gte: weekStart } }),
      advertiserModel.countDocuments({ ...baseAdvertiserFilter, createdAt: { $gte: monthStart } }),
      advertiserModel.countDocuments({ ...baseAdvertiserFilter, "kyc.is_approved": true }),
      advertiserModel.countDocuments({ ...baseAdvertiserFilter, ...kycAwaitingFilter }),
      taskModel.distinct("advertiser_id", { is_archived: false, createdAt: { $gte: monthStart } }),
      taskModel.countDocuments({ is_archived: false, createdAt: dateMatch }),
      taskModel.countDocuments({
        is_archived: false,
        status: true,
        completion_status: "Active",
        admin_approval_status: "approved",
      }),
      taskModel.countDocuments({
        is_archived: false,
        $expr: { $and: [{ $gt: ["$slots.max", 0] }, { $gte: ["$slots.used", "$slots.max"] }] },
      }),
      taskModel.countDocuments({ ...FINISHED_TASK, updatedAt: dateMatch }),
      taskProofModel.countDocuments({ is_archived: false, createdAt: dateMatch }),
      taskProofModel.distinct("user_id", {
        is_archived: false,
        approval_status: "approved",
        updatedAt: dateMatch,
      }),
      taskModel.aggregate([
        { $match: { is_archived: false } },
        { $group: { _id: "$advertiser_id", count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } },
        { $count: "repeat_employers" },
      ]),
      taskModel.distinct("advertiser_id", { ...LIVE_TASK }),
      taskModel.countDocuments(cancelledFilter(dateMatch)),
    ]);

    const repeatEmployers = employersByTaskCount[0]?.repeat_employers || 0;
    // Active: posted a campaign this month or has a live campaign now.
    const activeIds = new Set([...activeThisMonthIds, ...liveCampaignEmployerIds].map(String));

    return {
      period: { label, from, to },
      registration: {
        // Period-scoped: employers added in the selected window, not the
        // all-time headcount (still used internally below for
        // inactive-employer math, a snapshot metric, not a "this window" one).
        total_employers: periodNewEmployers,
        all_time_employers: allTimeTotalEmployers,
        new_today: newToday,
        new_this_week: newThisWeek,
        new_this_month: newThisMonth,
        active_employers: activeIds.size,
        verified_employers: verifiedEmployers,
        awaiting_verification: awaitingVerification,
        inactive_employers: Math.max(allTimeTotalEmployers - activeIds.size, 0),
      },
      activity: {
        jobs_posted: jobsPosted,
        active_jobs: activeJobs,
        jobs_filled: filledJobs,
        jobs_completed: jobsCompleted,
        jobs_cancelled: cancelledJobs,
        applications_received: applicationsReceived,
        workers_hired: workersHiredIds.length,
        repeat_employers: repeatEmployers,
      },
    };
  });
}

module.exports = new DashboardService();
// Shared with the analytics drill-down lists so each list matches its card.
module.exports.resolvePeriod = resolvePeriod;
module.exports.LIVE_TASK = LIVE_TASK;
module.exports.FINISHED_TASK = FINISHED_TASK;
module.exports.cancelledFilter = cancelledFilter;
