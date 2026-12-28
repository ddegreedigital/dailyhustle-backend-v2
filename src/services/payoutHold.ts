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

const isSpecialTask = (task: { is_admin_created?: boolean; category?: string } | null | undefined) => Boolean(task && task.is_admin_created && specialRules.isSpecial(task.category));
const isProofCampaign = (task: { is_admin_created?: boolean; data?: { template?: string }; creative?: { template?: string }; ugc?: { template?: string } } | null | undefined) => Boolean(task && !task.is_admin_created && !(task.data && task.data.template === "data_work") && !(task.creative && task.creative.template === "creative") && !(task.ugc && task.ugc.template));
const limitFor = (task: { is_admin_created?: boolean; category?: string; data?: { template?: string }; creative?: { template?: string }; ugc?: { template?: string } } | null | undefined) => (isSpecialTask(task) ? spendRules.get().hold_first : isProofCampaign(task) ? (spendRules.get().hold_campaigns_first || 0) : 0);
const applies = (task: { is_admin_created?: boolean; category?: string; bank?: { template?: string }; data?: { template?: string }; creative?: { template?: string }; ugc?: { template?: string } } | null | undefined) => Boolean(task && !(task.bank && task.bank.template === bankTemplate.KEY) && limitFor(task) > 0);

/** Approved so far for this worker: Special Task entries, or payouts on employer campaigns. */
const paidSoFar = async (userId: unknown, task?: { is_admin_created?: boolean; category?: string }) => {
  if (task && !isSpecialTask(task)) return taskProofModel.countDocuments({ user_id: userId, approval_status: "approved" });
  const ids = await taskModel.distinct("_id", { is_admin_created: true, category: /special/i }).catch(() => []);
  const q: Record<string, unknown> = { user_id: userId, approval_status: "approved" };
  if (ids && ids.length) q.task_id = { $in: ids };
  return taskProofModel.countDocuments(q);
};

const holdFields = () => ({ payout_held: true, payout_release_at: new Date(Date.now() + spendRules.get().hold_days * 86400000) });

/** For one approval: the fields to set if this payout is held, or null to pay now. */
const decide = async (task: { is_admin_created?: boolean; category?: string; bank?: { template?: string }; data?: { template?: string }; creative?: { template?: string }; ugc?: { template?: string } }, doc: { user_id?: unknown }) => {
  if (!applies(task)) return null;
  const n = await paidSoFar(doc.user_id, task);
  return n < limitFor(task) ? holdFields() : null;
};

/** For a batch: the ids to hold (counts each worker's entries in order). */
const decideMany = async (task: { is_admin_created?: boolean; category?: string; bank?: { template?: string }; data?: { template?: string }; creative?: { template?: string }; ugc?: { template?: string } }, docs: Array<{ _id: unknown; user_id: unknown }>) => {
  const held = new Set<string>();
  if (!applies(task)) return held;
  const seen = new Map<string, number>();
  for (const d of docs) {
    const k = String(d.user_id);
    if (!seen.has(k)) seen.set(k, await paidSoFar(d.user_id, task));
    if ((seen.get(k) || 0) < limitFor(task)) held.add(String(d._id));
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

/** Staff: every payout on hold, across Special Tasks and employer campaigns. */
const listHeld = async ({ limit = 300 } = {}) => {
  const rows = await taskProofModel.find({ payout_held: true, approval_status: "approved" }).sort({ payout_release_at: 1 }).limit(limit)
    .populate("user_id", "first_name last_name username createdAt").populate("task_id", "title reward.amount_per_worker is_admin_created category advertiser_id").lean();
  return (rows || []).map((r: {
    _id: unknown;
    task_id?: { _id?: unknown; title?: string; is_admin_created?: boolean; reward?: { amount_per_worker?: number } };
    user_id?: { _id?: unknown; first_name?: string; last_name?: string; username?: string; createdAt?: Date };
    payout_release_at?: Date;
    flags?: string[];
    fraud_flags?: string[];
  }) => ({
    id: r._id, task_id: r.task_id && r.task_id._id, task: r.task_id && r.task_id.title, special: Boolean(r.task_id && r.task_id.is_admin_created),
    amount: (r.task_id && r.task_id.reward && r.task_id.reward.amount_per_worker) || 0,
    worker: r.user_id ? { id: r.user_id._id, name: [r.user_id.first_name, r.user_id.last_name].filter(Boolean).join(" ") || r.user_id.username, joined: r.user_id.createdAt } : null,
    release_at: r.payout_release_at, flags: r.flags || r.fraud_flags || [],
  }));
};

/** A worker's own payouts on hold, so they know when they're paid. */
const mine = async (userId: unknown) => {
  const rows = await taskProofModel.find({ user_id: userId, payout_held: true, approval_status: "approved" }).populate("task_id", "title reward.amount_per_worker").lean();
  const items = (rows || []).map((r: { task_id?: { title?: string; reward?: { amount_per_worker?: number } }; payout_release_at?: Date }) => ({
    task: r.task_id && r.task_id.title,
    amount: (r.task_id && r.task_id.reward && r.task_id.reward.amount_per_worker) || 0,
    release_at: r.payout_release_at,
  }));
  return { total: Math.round(items.reduce((a: number, b: { amount: number }) => a + b.amount, 0) * 100) / 100, items };
};

/** Staff, from the list: pay or stop any held payouts, grouped by task. */
const byTask = async (ids: unknown) => {
  const list = [...new Set((Array.isArray(ids) ? ids : []).map(String))].filter((x) => mongoose.isValidObjectId(x)).slice(0, 500);
  if (!list.length) throw new AppError(400, "Choose the held payouts.");
  const rows = await taskProofModel.find({ _id: { $in: list }, payout_held: true }).select("_id task_id").lean();
  const g = new Map<string, string[]>();
  for (const r of rows || []) { const k = String(r.task_id); if (!g.has(k)) g.set(k, []); g.get(k)!.push(String(r._id)); }
  return g;
};
const releaseAny = async ({ ids }: { ids: unknown }, paymentService = payments()) => {
  let paid = 0;
  const failed: Array<{ id: unknown; error: string }> = [];
  for (const [task_id, list] of await byTask(ids)) { const r = await release({ task_id, ids: list }, paymentService); paid += r.paid; failed.push(...r.failed); }
  return { paid, failed };
};
const stopAny = async ({ ids, reason }: { ids: unknown; reason?: unknown }, actor: Record<string, unknown> = {}) => {
  let stopped = 0;
  for (const [task_id, list] of await byTask(ids)) { const r = await stop({ task_id, ids: list, reason }, actor); stopped += r.stopped; }
  return { stopped };
};

module.exports = { holdFields, applies, decide, decideMany, release, stop, releaseDue, releaseOne, listHeld, mine, releaseAny, stopAny };
