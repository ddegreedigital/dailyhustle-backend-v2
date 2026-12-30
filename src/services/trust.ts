/**
 * Trust between workers and employers.
 *
 * - Review deadline: an employer has a set number of days to review a
 *   submission; after that it is approved and paid automatically.
 * - Appeals: a worker may appeal a rejection once, within 7 days, to
 *   DailyHustle staff, who uphold it or overturn it (the worker is paid).
 * - Worker lists: an employer's favourites (campaigns can be shown to them
 *   only) and blocked workers (never see the employer's campaigns).
 * - Bonuses: an employer can add extra pay to approved work.
 * - Worker levels from approved work and approval rate.
 */
const mongoose = require("mongoose");
const {
  taskModel, taskProofModel, walletModel, transactionModel, settingModel, workerListModel, creativeEntryModel,
} = require("../models");
const { AppError } = require("../middleware/error");
const { SUBMITTED_PROOF_OR } = require("../utils/submittedProof");
const logger = require("../logger");

const APPEAL_DAYS = 7;
const BONUS_MIN = 50;
const BONUS_MAX_PER_SUBMISSION = 50000;
const DEFAULT_DEADLINE = 3;

// Push alert, fire and forget (loaded lazily; never breaks the action).
const pushAlert = (ownerId, msg) => {
  try { Promise.resolve(require("./push").send(ownerId, msg)).catch((e) => logger.error(e)); } catch (err) { logger.error(err); }
};

const r2 = (n) => Math.round(n * 100) / 100;

/* ---------------- Review deadline ---------------- */

const deadlineDays = async () => {
  try {
    const s = await settingModel.findOne().select("review_deadline_days").lean();
    const d = Number(s && s.review_deadline_days);
    return d >= 1 && d <= 14 ? d : DEFAULT_DEADLINE;
  } catch (err) {
    logger.error(err);
    return DEFAULT_DEADLINE;
  }
};

/** Days this campaign's employer has to review. */
const deadlineFor = (task, platformDays) => {
  const own = Number(task && task.approval && task.approval.num_days);
  return own >= 1 && own <= 14 ? own : platformDays;
};

/**
 * Approve and pay submissions the employer didn't review in time.
 * DailyHustle-reviewed campaigns ("Platform") are left to staff.
 * @param {object} taskProofService passed in to avoid a require cycle
 */
const autoApproveOverdue = async (taskProofService, { now = new Date() } = {}) => {
  const platformDays = await deadlineDays();
  const oldest = new Date(now.getTime() - 1 * 86400000);
  const proofs = await taskProofModel
    .find({
      approval_status: "pending",
      review_lock: null,
      $and: [
        { $or: SUBMITTED_PROOF_OR },
        { $or: [{ date_submitted: { $lte: oldest } }, { date_submitted: null, updatedAt: { $lte: oldest } }] },
      ],
    })
    .select("_id task_id date_submitted updatedAt")
    .limit(2000);
  if (!proofs.length) return { approved: 0, failed: [] };
  const ids = [...new Set(proofs.map((p) => String(p.task_id)))];
  const tasks = await taskModel.find({ _id: { $in: ids } }).select("_id approval workflow is_archived bank");
  const byId = new Map<string, { is_archived?: boolean; workflow?: { review?: string }; bank?: { template?: string } }>(tasks.map((t) => [String(t._id), t]));
  let approved = 0;
  const failed = [];
  for (const p of proofs) {
    const task = byId.get(String(p.task_id));
    if (!task || task.is_archived) continue;
    if (task.workflow && task.workflow.review === "Platform") continue;
    if (task.bank && task.bank.template === "bank_account") continue; // paid from the provider's report
    const sent = p.date_submitted || p.updatedAt;
    const due = new Date(new Date(sent).getTime() + deadlineFor(task, platformDays) * 86400000);
    if (due > now) continue;
    try {
      await taskProofService.update({ id: p._id, approval_status: "approved", user: { type: "system" } });
      await taskProofModel.updateOne({ _id: p._id }, { $set: { auto_approved_overdue: true } });
      approved++;
    } catch (err) {
      logger.error(err);
      failed.push(p._id);
    }
  }
  return { approved, failed };
};

/* ---------------- Appeals ---------------- */

const fileAppeal = async ({ user_id, id, reason }) => {
  const text = String(reason || "").trim();
  if (text.length < 15) throw new AppError(400, "Explain in a sentence or two why the rejection was wrong.");
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Submission not found.");
  const doc = await taskProofModel.findById(id);
  if (!doc || String(doc.user_id) !== String(user_id)) throw new AppError(404, "Submission not found.");
  if (doc.approval_status !== "rejected") throw new AppError(400, "Only rejected work can be appealed.");
  if (doc.appeal && doc.appeal.status && doc.appeal.status !== "none") throw new AppError(400, "You've already appealed this.");
  const when = doc.advertiser_approval_date || doc.updatedAt;
  if (when && Date.now() - new Date(when).getTime() > APPEAL_DAYS * 86400000) {
    throw new AppError(400, `Appeals must be made within ${APPEAL_DAYS} days of the rejection.`);
  }
  const task = await taskModel.findById(doc.task_id).select("closed_at");
  if (task && task.closed_at) throw new AppError(400, "This campaign has closed and its money was settled, so it can't be appealed.");
  const updated = await taskProofModel.findOneAndUpdate(
    { _id: doc._id, approval_status: "rejected", "appeal.status": { $in: [null, "none"] } },
    { $set: { appeal: { status: "open", reason: text.slice(0, 1000), filed_at: new Date() } } },
    { new: true },
  );
  if (!updated) throw new AppError(400, "You've already appealed this.");
  return updated;
};

const listAppeals = async ({ status = "open", page = 1, limit = 30 } = {}) => {
  const want = ["open", "upheld", "overturned"].includes(status) ? status : "open";
  const lim = Math.min(100, Math.max(1, Number(limit) || 30));
  const skip = (Math.max(1, Number(page) || 1) - 1) * lim;
  const rows = await taskProofModel
    .find({ "appeal.status": want })
    .sort({ "appeal.filed_at": 1 })
    .skip(skip)
    .limit(lim)
    .populate("task_id", "title category reward.amount_per_worker advertiser_id")
    .populate("user_id", "first_name last_name username")
    .lean();
  return rows.map((r) => ({
    id: r._id,
    task: r.task_id,
    worker: r.user_id,
    proof: r.src,
    rejection_reason: r.advertiser_rejection_reason,
    appeal: r.appeal,
  }));
};

const decideAppeal = async ({ id, decision, note, admin_id }, paymentService) => {
  if (!["uphold", "overturn"].includes(decision)) throw new AppError(400, "Choose uphold or overturn.");
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Appeal not found.");
  const claimed = await taskProofModel.findOneAndUpdate(
    { _id: id, "appeal.status": "open", approval_status: "rejected", review_lock: null },
    { $set: { review_lock: new Date() } },
    { new: true },
  );
  if (!claimed) throw new AppError(400, "This appeal isn't open.");
  const base = { "appeal.decided_at": new Date(), "appeal.decided_by": admin_id, "appeal.note": String(note || "").slice(0, 500), review_lock: null };
  try {
    if (decision === "overturn") {
      await paymentService.processTaskPayout(claimed);
      pushAlert(claimed.user_id, { title: "Appeal won: you've been paid", body: "DailyHustle reviewed your proof and overturned the rejection.", url: "/dashboard/tasks", tag: "appeal" });
      return await taskProofModel.findByIdAndUpdate(id, {
        $set: { ...base, "appeal.status": "overturned", approval_status: "approved", is_approved: true, approval_date: new Date() },
      }, { new: true });
    }
    pushAlert(claimed.user_id, { title: "Appeal decided", body: "DailyHustle checked your proof. The rejection stands.", url: "/dashboard/tasks", tag: "appeal" });
    return await taskProofModel.findByIdAndUpdate(id, { $set: { ...base, "appeal.status": "upheld" } }, { new: true });
  } catch (err) {
    await taskProofModel.updateOne({ _id: id }, { $set: { review_lock: null } });
    throw err;
  }
};

/* ---------------- Worker lists ---------------- */

const LISTS = ["favourite", "blocked"];

/** Has this worker ever sent work to this employer's campaigns? */
const workedFor = async (advertiser_id, user_id) => {
  const taskIds = await taskModel.find({ advertiser_id }).distinct("_id");
  if (!taskIds.length) return false;
  if (await taskProofModel.exists({ user_id, task_id: { $in: taskIds } })) return true;
  // Entering one of the employer's creative briefs counts too.
  return Boolean(await creativeEntryModel.exists({ user_id, task_id: { $in: taskIds } }));
};

const listWorkers = async ({ advertiser_id, list }) => {
  const q: Record<string, unknown> = { advertiser_id };
  if (LISTS.includes(list)) q.list = list;
  const rows = await workerListModel.find(q).sort({ createdAt: -1 }).populate("user_id", "first_name last_name username country").lean();
  // Only names: workers' emails and phone numbers stay private (NDPA).
  return rows.map((r) => ({ id: r._id, list: r.list, note: r.note, worker: r.user_id, added: r.createdAt }));
};

const setWorker = async ({ advertiser_id, user_id, list, note }) => {
  if (!LISTS.includes(list)) throw new AppError(400, "Choose favourite or blocked.");
  if (!mongoose.isValidObjectId(user_id)) throw new AppError(404, "Worker not found.");
  if (!(await workedFor(advertiser_id, user_id))) throw new AppError(404, "You can only list workers who have done your tasks.");
  return workerListModel.findOneAndUpdate(
    { advertiser_id, user_id },
    { $set: { list, note: String(note || "").slice(0, 200) } },
    { upsert: true, new: true },
  );
};

const removeWorker = async ({ advertiser_id, user_id }) => {
  await workerListModel.deleteOne({ advertiser_id, user_id });
  return { removed: true };
};

/** Throws if this worker may not start this campaign. */
const assertCanWork = async (task, user_id) => {
  const row = await workerListModel.findOne({ advertiser_id: task.advertiser_id, user_id }).select("list").lean();
  if (row && row.list === "blocked") throw new AppError(403, "This task isn't available to you.");
  if (task.audience === "favourites" && !(row && row.list === "favourite")) {
    throw new AppError(403, "This task is only for the employer's chosen workers.");
  }
};

/** Filter for the worker's task list: hide blocked and favourites-only campaigns. */
const visibilityFilter = async (user_id) => {
  const rows = await workerListModel.find({ user_id }).select("advertiser_id list").lean();
  const blockedBy = rows.filter((r) => r.list === "blocked").map((r) => r.advertiser_id);
  const favouriteOf = rows.filter((r) => r.list === "favourite").map((r) => r.advertiser_id);
  // Political jobs only for workers who turned them on (NDPA: political leaning is sensitive).
  let politicalOk = false;
  try {
    const u = await require("../models").userModel.findById(user_id).select("political_consent").lean();
    politicalOk = Boolean(u && u.political_consent && u.political_consent.on);
  } catch (err) { logger.error(err); }
  return {
    ...(blockedBy.length && { advertiser_id: { $nin: blockedBy } }),
    // $nor (not "category") so a worker's own category filter still works.
    ...(!politicalOk && { $nor: [{ category: "Political Campaign" }] }),
    $or: [{ audience: { $ne: "favourites" } }, { advertiser_id: { $in: favouriteOf } }],
  };
};

/* ---------------- Bonuses ---------------- */

const giveBonus = async ({ advertiser_id, id, amount, note }) => {
  const amt = r2(Number(amount));
  if (!(amt >= BONUS_MIN)) throw new AppError(400, `A bonus must be at least ₦${BONUS_MIN}.`);
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Submission not found.");
  { const bad = require("../utils/contactGuard").problem(note); if (bad) throw new AppError(400, bad); }
  const doc = await taskProofModel.findById(id);
  if (!doc || doc.approval_status !== "approved") throw new AppError(400, "Bonuses go on approved work only.");
  const task = await taskModel.findById(doc.task_id).select("advertiser_id title");
  if (!task || String(task.advertiser_id) !== String(advertiser_id)) throw new AppError(404, "Submission not found.");
  if ((doc.bonus_total || 0) + amt > BONUS_MAX_PER_SUBMISSION) {
    throw new AppError(400, `Bonuses on one submission can't go above ₦${BONUS_MAX_PER_SUBMISSION.toLocaleString()}.`);
  }
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      const debited = await walletModel.findOneAndUpdate(
        { advertiser_id, balance: { $gte: amt } },
        { $inc: { balance: -amt } },
        { session, new: true },
      );
      if (!debited) throw new AppError(400, "Not enough in your wallet for this bonus.");
      const bumped = await taskProofModel.findOneAndUpdate(
        { _id: doc._id, approval_status: "approved", bonus_total: { $lte: BONUS_MAX_PER_SUBMISSION - amt } },
        { $inc: { bonus_total: amt } },
        { session, new: true },
      );
      if (!bumped) throw new AppError(400, "This submission can't take that bonus.");
      await walletModel.findOneAndUpdate({ user_id: doc.user_id }, { $inc: { balance: amt }, $setOnInsert: { account: "User" } }, { session, upsert: true, new: true });
      const ref = `BONUS-${doc._id}-${Date.now()}`;
      await transactionModel.create([
        { reference: `${ref}-A`, amount: amt, type: "Debit", status: "success", description: `Bonus for work on: ${task.title}`, advertiser_id, task_id: task._id, is_task: true },
        { reference: `${ref}-U`, amount: amt, type: "Credit", status: "success", description: `Bonus from employer${note ? `: ${String(note).slice(0, 120)}` : ""}`, user_id: doc.user_id, task_id: task._id, is_task: true },
      ], { session, ordered: true });
    });
  } finally {
    await session.endSession();
  }
  pushAlert(doc.user_id, { title: `You got a ₦${amt.toLocaleString()} bonus`, body: `From the employer of “${String(task.title).slice(0, 60)}”.`, url: "/dashboard/wallet", tag: "bonus" });
  return { bonus: amt, submission: doc._id };
};

/* ---------------- Levels ---------------- */

const LEVELS = [
  { name: "Gold", min_approved: 200, min_rate: 90 },
  { name: "Silver", min_approved: 50, min_rate: 80 },
  { name: "Bronze", min_approved: 10, min_rate: 70 },
];

const levelOf = (approved, rate) => {
  const r = rate === null || typeof rate === "undefined" ? 100 : Number(rate);
  const hit = LEVELS.find((l) => approved >= l.min_approved && r >= l.min_rate);
  const name = hit ? hit.name : "Starter";
  const idx = hit ? LEVELS.indexOf(hit) : LEVELS.length;
  const next = idx > 0 ? LEVELS[idx - 1] : null;
  return {
    name,
    next: next && { name: next.name, approved_needed: Math.max(0, next.min_approved - approved), rate_needed: next.min_rate },
  };
};

module.exports = {
  APPEAL_DAYS, LEVELS,
  deadlineDays, deadlineFor, autoApproveOverdue,
  fileAppeal, listAppeals, decideAppeal,
  listWorkers, setWorker, removeWorker, assertCanWork, visibilityFilter,
  giveBonus, levelOf,
};
