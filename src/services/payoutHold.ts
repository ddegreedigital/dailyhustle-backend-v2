/**
 * Payout hold for new workers on Special Tasks paid by DailyHustle.
 *
 * A worker's first N approved entries (Settings, default 3) are marked
 * approved but paid only after a few days (default 2). In that time staff
 * can stop the payout (the entry becomes rejected with a reason) or release
 * it early. A job pays the ones that are due. Account Opening entries are
 * paid from the provider's report and are never held here.
 */
const mongoose = require("mongoose");
const { taskModel, taskProofModel } = require("../models");
const { AppError } = require("../middleware/error");
const spendRules = require("../utils/spendRules");
const specialRules = require("../utils/specialTask");
const bankTemplate = require("../utils/bankTemplate");
const logger = require("../logger");

const applies = (task: any) => Boolean(task && task.is_admin_created && specialRules.isSpecial(task.category) && !(task.bank && task.bank.template === bankTemplate.KEY) && spendRules.get().hold_first > 0);

/** How many Special Task entries of this worker have been approved so far (paid or still held). */
const paidSoFar = async (userId: any) => {
  const ids = await taskModel.distinct("_id", { is_admin_created: true, category: /special/i }).catch(() => []);
  const q: Record<string, any> = { user_id: userId, approval_status: "approved" };
  if (ids && ids.length) q.task_id = { $in: ids };
  return taskProofModel.countDocuments(q);
};

const holdFields = () => ({ payout_held: true, payout_release_at: new Date(Date.now() + spendRules.get().hold_days * 86400000) });

/** For one approval: the fields to set if this payout is held, or null to pay now. */
const decide = async (task: any, doc: any) => {
  if (!applies(task)) return null;
  const n = await paidSoFar(doc.user_id);
  return n < spendRules.get().hold_first ? holdFields() : null;
};

/** For a batch: the ids to hold (counts each worker's entries in order). */
const decideMany = async (task: any, docs: any[]) => {
  const held = new Set<string>();
  if (!applies(task)) return held;
  const seen = new Map<string, number>();
  for (const d of docs) {
    const k = String(d.user_id);
    if (!seen.has(k)) seen.set(k, await paidSoFar(d.user_id));
    if ((seen.get(k) || 0) < spendRules.get().hold_first) held.add(String(d._id));
    seen.set(k, (seen.get(k) || 0) + 1);
  }
  return held;
};

/** Pay one held entry now. Claims it first so it can never be paid twice. */
const releaseOne = async (id: any, paymentService: any) => {
  const doc = await taskProofModel.findOneAndUpdate({ _id: id, payout_held: true, approval_status: "approved" }, { $set: { payout_held: false, payout_releasing: true } }, { new: true }).lean();
  if (!doc) return false;
  try {
    // processTaskPayout pays only entries it sees as not yet approved.
    await paymentService.processTaskPayout({ ...doc, approval_status: "pending", advertiser_approval_status: "pending" });
    await taskProofModel.updateOne({ _id: id }, { $set: { payout_releasing: false, payout_released_at: new Date() } });
    return true;
  } catch (err) {
    logger.error(err);
    await taskProofModel.updateOne({ _id: id }, { $set: { payout_held: true, payout_releasing: false } });
    throw err;
  }
};

const payments = () => { const P = require("./payments"); return typeof P === "function" ? new P() : P; };

/** Staff: pay held entries now (ids on one task). */
const release = async ({ task_id, ids }: any, paymentService = payments()) => {
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(String))].filter((x) => mongoose.isValidObjectId(x)).slice(0, 500);
  if (!list.length) throw new AppError(400, "Choose the held entries to pay.");
  const mine = await taskProofModel.find({ _id: { $in: list }, task_id, payout_held: true }).select("_id").lean();
  let paid = 0; const failed: any[] = [];
  for (const m of mine) {
    try { if (await releaseOne(m._id, paymentService)) paid += 1; } catch (err: any) { failed.push({ id: m._id, error: err.message }); }
  }
  return { paid, failed, not_held: list.length - mine.length };
};

/** Staff: stop held payouts; the entries become rejected with a reason. Nothing was paid, so nothing is taken back. */
const stop = async ({ task_id, ids, reason }: any, actor: any = {}) => {
  const why = String(reason || "").trim().slice(0, 500);
  if (why.length < 5) throw new AppError(400, "Give the worker a reason.");
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(String))].filter((x) => mongoose.isValidObjectId(x)).slice(0, 500);
  if (!list.length) throw new AppError(400, "Choose the held entries.");
  const r = await taskProofModel.updateMany({ _id: { $in: list }, task_id, payout_held: true }, { $set: {
    payout_held: false, approval_status: "rejected", advertiser_approval_status: "rejected", is_approved: false,
    advertiser_rejection_reason: why, payout_stopped: { by: actor._id, at: new Date(), reason: why },
  } });
  const n = (r && (r.modifiedCount || r.nModified)) || 0;
  // The place goes back to the task so another entry can take it.
  if (n) await taskModel.updateOne({ _id: task_id, "slots.used": { $gte: n } }, { $inc: { "slots.used": -n } }).catch((err: any) => logger.error(err));
  return { stopped: n };
};

/** The job: pay every held entry whose time is up. */
const releaseDue = async ({ limit = 200 } = {}, paymentService = payments()) => {
  const due = await taskProofModel.find({ payout_held: true, approval_status: "approved", payout_release_at: { $lte: new Date() } }).select("_id").limit(limit).lean();
  let paid = 0;
  for (const d of due) {
    try { if (await releaseOne(d._id, paymentService)) paid += 1; } catch { /* stays held; tried again next run */ }
  }
  return { due: due.length, paid };
};

module.exports = { holdFields, applies, decide, decideMany, release, stop, releaseDue, releaseOne };
