/**
 * AI data work: hand out items, take answers, check quality, pay per answer.
 *
 * Flow for a worker:
 *   next()    gives one item (held for them for 15 minutes) or a hidden test item
 *   answer()  saves the answer; when enough workers have answered an item its
 *             final answer is worked out and the answers that agree are paid
 *   me()      their progress, test score and earnings on the task
 * Flow for the employer (or staff):
 *   results() progress and one row per item (also as CSV)
 *   review()/decide()  listen to recordings and accept or reject them
 *
 * Money: the employer paid for every answer upfront (into the platform
 * wallet). Each accepted answer moves its price from the platform wallet to
 * the worker's wallet in one transaction, at most once, and never beyond the
 * number of answers paid for (slots.max). Withdrawals still need KYC.
 */
const mongoose = require("mongoose");
const { taskModel, userModel, walletModel, transactionModel, dataItemModel, dataWorkerModel } = require("../models");
const { AppError } = require("../middleware/error");
const dw = require("../utils/dataWork");
const pacing = require("./pacing");
const workflows = require("../utils/workflows");
const logger = require("../logger");

const none = (v) => v === null || typeof v === "undefined";
const oid = (v) => new mongoose.Types.ObjectId(String(v));
const isData = (t) => Boolean(t && t.data && t.data.template === dw.KEY);
const price = (t) => Number(t.reward && t.reward.amount_per_worker) || 0;
const KEY_RE = (taskId, userId) => new RegExp(`^datawork/${taskId}/${userId}/[A-Za-z0-9._-]+$`);

/** Items saved with a new task (called by TaskService.create). */
async function saveItems(task, items, tests, session = null) {
  const s = task.data;
  const docs = [
    ...items.map((it, i) => ({ task_id: task._id, idx: i, ref: it.ref, payload: it.payload, need: s.overlap })),
    ...tests.map((it, i) => ({ task_id: task._id, idx: items.length + i, ref: it.ref, payload: it.payload, is_gold: true, gold: it.gold, need: 0 })),
  ];
  await dataItemModel.insertMany(docs, { session, ordered: false });
}

async function loadTask(taskId) {
  if (!mongoose.isValidObjectId(taskId)) throw new AppError(404, "Task not found.");
  const task = await taskModel.findById(taskId);
  if (!isData(task)) throw new AppError(404, "This isn't a data work task.");
  return task;
}

function assertOpen(task) {
  if (task.is_archived || task.admin_approval_status !== "approved") throw new AppError(403, "This task is not yet approved.");
  if (task.status === false || task.closed_at || task.completion_status === "Completed") throw new AppError(400, "This task is not open right now.");
  pacing.assertRunning(task);
}

/** Free items whose hold ran out, so other workers can take them. */
async function freeExpired(taskId, now = new Date()) {
  const held = await dataItemModel.find({ task_id: taskId, "leases.until": { $lt: now } }).select("leases").limit(100).lean();
  for (const it of held) {
    for (const l of it.leases.filter((x) => x.until < now)) {
      // One lease at a time, so two cleanups can't free the same place twice.
      await dataItemModel.updateOne(
        { _id: it._id, leases: { $elemMatch: { user_id: l.user_id, until: l.until } } },
        { $pull: { leases: { user_id: l.user_id, until: l.until } }, $inc: { taken: -1 } },
      );
    }
  }
}

const forWorker = (task, item) => ({
  item_id: String(item._id),
  kind: task.data.kind,
  question: task.data.question,
  labels: task.data.labels || [],
  language: task.data.language || "",
  payload: item.payload,
  min_seconds: task.data.min_seconds,
});

async function workerFor(task, user) {
  return dataWorkerModel.findOneAndUpdate(
    { task_id: task._id, user_id: user._id },
    { $setOnInsert: { task_id: task._id, user_id: user._id, status: task.data.kind === "record" ? "trusted" : "trial" } },
    { upsert: true, new: true },
  );
}

/** Test answers still affordable without cutting into real items. */
function testsAffordable(task) {
  const s = task.data;
  const plannedReal = Math.max((s.items_total || 0) * s.overlap, (s.counts && s.counts.real) || 0);
  return (task.slots.max || 0) - ((s.counts && s.counts.test) || 0) - plannedReal > 0;
}

function stats(task, w) {
  return {
    status: w.status,
    answered: w.answered || 0,
    paid: w.paid_count || 0,
    earned: Math.round((w.earned || 0) * 100) / 100,
    tests_done: w.gold_answered || 0,
    accuracy: w.gold_answered ? Math.round((w.gold_correct / w.gold_answered) * 100) : null,
    min_accuracy: task.data.min_accuracy,
    tests_to_go: task.data.kind === "record" ? 0 : Math.max(0, dw.MIN_TESTS - (w.gold_answered || 0)),
    limit: task.data.max_per_worker,
    price: price(task),
    needs_consent: task.data.kind === "record" && !w.consent_at,
  };
}

const svc = {
  isData,
  saveItems,

  /** Agree to share voice recordings (recording tasks only). */
  consent: async (taskId, user) => {
    const task = await loadTask(taskId);
    const w = await workerFor(task, user);
    if (!w.consent_at) await dataWorkerModel.updateOne({ _id: w._id }, { $set: { consent_at: new Date() } });
    return { ok: true };
  },

  me: async (taskId, user) => {
    const task = await loadTask(taskId);
    const w = await dataWorkerModel.findOne({ task_id: task._id, user_id: user._id }).lean();
    return stats(task, w || { status: task.data.kind === "record" ? "trusted" : "trial" });
  },

  next: async (taskId, userIn) => {
    const task = await loadTask(taskId);
    assertOpen(task);
    const user = await userModel.findById(userIn._id);
    if (!user) throw new AppError(404, "Account not found.");
    const wf = task.workflow || workflows.defaultFor(task.category);
    await require("./tasks")._checkRequirements(task, wf, user);
    const w = await workerFor(task, user);
    if (w.status === "blocked") {
      throw new AppError(403, `Your answers on the quality checks were below ${task.data.min_accuracy}%, so this task has closed for you. Your paid answers stay paid. Try other tasks.`);
    }
    if (task.data.kind === "record" && !w.consent_at) return { needs_consent: true, stats: stats(task, w) };
    if ((w.answered || 0) >= task.data.max_per_worker) return { done: true, message: "You've done the most items allowed per worker on this task. Thank you!", stats: stats(task, w) };
    const now = new Date();
    await freeExpired(task._id, now);

    // A test item already shown and not yet answered comes back first.
    if (w.current_gold) {
      const g = await dataItemModel.findById(w.current_gold);
      if (g) return { item: forWorker(task, g), stats: stats(task, w) };
    }
    // An item already held for this worker.
    const mine = await dataItemModel.findOne({ task_id: task._id, leases: { $elemMatch: { user_id: user._id, until: { $gt: now } } } });
    if (mine) return { item: forWorker(task, mine), stats: stats(task, w) };

    // New workers always get their qualification checks (unpaid); trusted
    // workers get ongoing checks while the budget for them lasts.
    if (dw.testDue(task.data, w) && (w.status === "trial" || testsAffordable(task))) {
      const n = await dataItemModel.countDocuments({ task_id: task._id, is_gold: true, _id: { $nin: w.gold_seen } });
      if (n > 0) {
        const g = await dataItemModel.findOne({ task_id: task._id, is_gold: true, _id: { $nin: w.gold_seen } }).skip(Math.floor(Math.random() * n));
        if (g) {
          await dataWorkerModel.updateOne({ _id: w._id }, { $set: { current_gold: g._id, current_gold_at: now } });
          return { item: forWorker(task, g), stats: stats(task, w) };
        }
      }
    }
    const item = await dataItemModel.findOneAndUpdate(
      { task_id: task._id, is_gold: false, status: "open", $expr: { $lt: ["$taken", "$need"] }, "answers.user_id": { $ne: user._id }, "leases.user_id": { $ne: user._id } },
      { $inc: { taken: 1 }, $push: { leases: { user_id: user._id, until: new Date(now.getTime() + dw.LEASE_MINUTES * 60000) } } },
      { sort: { idx: 1 }, new: true },
    );
    if (!item) return { done: true, message: "No items left for you on this task right now. Check back later, or try another task.", stats: stats(task, w) };
    return { item: forWorker(task, item), stats: stats(task, w) };
  },

  answer: async (taskId, userIn, body: { item_id?: unknown; ms?: unknown; value?: unknown; duration?: unknown } = {}) => {
    const task = await loadTask(taskId);
    assertOpen(task);
    const userId = oid(userIn._id);
    const w = await dataWorkerModel.findOne({ task_id: task._id, user_id: userId });
    if (!w) throw new AppError(400, "Open the task first.");
    if (w.status === "blocked") throw new AppError(403, "This task has closed for you.");
    if (!mongoose.isValidObjectId(body.item_id)) throw new AppError(400, "Item not found.");
    const ms = Math.max(0, Math.min(Number(body.ms) || 0, 3600000));
    let value;
    try { value = dw.cleanValue(task.data, body.value); } catch (m) { throw new AppError(400, String(m)); }
    if (task.data.kind === "record") {
      if (!KEY_RE(task._id, userId).test(value)) throw new AppError(400, "Record your voice, then send it.");
      const secs = Number(body.duration);
      if (!(secs >= 1 && secs <= 60)) throw new AppError(400, "Recordings must be between 1 and 60 seconds.");
    }
    const tooFast = ms < task.data.min_seconds * 1000;

    // Test item
    if (w.current_gold && String(w.current_gold) === String(body.item_id)) {
      const g = await dataItemModel.findById(body.item_id).select("+gold");
      const correct = !tooFast && dw.passes(task.data, value, g.gold);
      // The first checks qualify a worker and aren't paid; later ones are.
      const qualifying = (w.gold_answered || 0) < dw.MIN_TESTS;
      const claimed = await dataWorkerModel.findOneAndUpdate(
        { _id: w._id, current_gold: g._id },
        { $set: { current_gold: null, since_gold: 0, last_at: new Date() }, $push: { gold_seen: g._id }, $inc: { gold_answered: 1, gold_correct: correct ? 1 : 0, answered: 1 } },
        { new: true },
      );
      if (!claimed) throw new AppError(409, "This answer was already sent.");
      if (!qualifying) {
        await taskModel.updateOne({ _id: task._id }, { $inc: { "data.counts.test": 1 } });
        if (correct) await svc._pay(task, userId, { test: g._id }).catch((e) => logger.error(e));
      }
      const after = await svc._restand(task, claimed);
      return {
        ok: true,
        correct,
        // Feedback only when wrong, so workers learn without a list of answers to share.
        feedback: correct ? null : (tooFast ? "That was a quality check, answered too quickly to count." : `That was a quality check. The expected answer was: ${task.data.kind === "transcribe" ? String(g.gold).slice(0, 200) : g.gold}`),
        stats: stats(task, after),
      };
    }

    // Real item: must be held for this worker.
    const state = tooFast ? "too_fast" : task.data.kind === "record" ? "review" : "counted";
    const item = await dataItemModel.findOneAndUpdate(
      { _id: body.item_id, task_id: task._id, "leases.user_id": userId, "answers.user_id": { $ne: userId } },
      {
        $pull: { leases: { user_id: userId } },
        $push: { answers: { user_id: userId, value, ms, state, agree: null, paid: false, at: new Date() } },
        ...(tooFast && { $inc: { taken: -1 } }),
      },
      { new: true },
    );
    if (!item) throw new AppError(409, "This item timed out or was already answered. Here's the next one.");
    const wUp = await dataWorkerModel.findOneAndUpdate(
      { _id: w._id },
      { $inc: { answered: 1, ...(tooFast ? { too_fast: 1 } : { since_gold: 1 }) }, $set: { last_at: new Date() } },
      { new: true },
    );
    if (tooFast) return { ok: true, counted: false, feedback: `That was answered in under ${task.data.min_seconds} seconds, so it doesn't count. Take a little more time on each item.`, stats: stats(task, wUp) };
    if (state === "counted") {
      await taskModel.updateOne({ _id: task._id }, { $inc: { "data.counts.real": 1 } });
      await svc._settle(task, item._id).catch((e) => logger.error(e));
    }
    return { ok: true, counted: true, feedback: state === "review" ? "Sent. You're paid once the recording is checked." : null, stats: stats(task, wUp) };
  },

  /** Work out an item once it has enough answers, then pay those who agree. */
  _settle: async (task, itemId, tries = 2) => {
    const item = await dataItemModel.findById(itemId);
    if (!item || item.status !== "open") return;
    const counted = item.answers.filter((a) => a.state === "counted");
    if (counted.length < item.need) return;
    const r = dw.resolve(task.data, counted.map((a) => a.value), item.need);
    if (!r.done && r.more) {
      // Answers split: ask one more worker.
      await dataItemModel.updateOne({ _id: item._id, status: "open", need: item.need }, { $inc: { need: 1 } });
      return;
    }
    let k = 0;
    const plain = (a) => (a && typeof a.toObject === "function" ? a.toObject() : { ...a });
    const answers = item.answers.map((a) => (a.state === "counted" ? { ...plain(a), agree: r.agree[k++] } : plain(a)));
    const upd = await dataItemModel.updateOne(
      { _id: item._id, status: "open", answers: { $size: item.answers.length } },
      { $set: { status: "resolved", final: r.final, agreement: r.agreement, unsure: r.unsure, answers, resolved_at: new Date() } },
    );
    if (!upd.modifiedCount) { if (tries > 0) await svc._settle(task, itemId, tries - 1); return; }
    for (const a of answers.filter((x) => x.state === "counted" && x.agree && !x.paid)) {
      const w = await dataWorkerModel.findOne({ task_id: task._id, user_id: a.user_id }).lean();
      if (w && w.status === "trusted") await svc._pay(task, a.user_id, { item: item._id }).catch((e) => logger.error(e));
    }
  },

  /** Update a worker's standing after a test answer. */
  _restand: async (task, w) => {
    const next = dw.standing(task.data, w);
    if (next === w.status) return w;
    const upd = await dataWorkerModel.findOneAndUpdate({ _id: w._id, status: w.status }, { $set: { status: next } }, { new: true });
    if (!upd) return w;
    if (next === "trusted") {
      // Pay answers that already agreed with the final answer.
      const owed = await dataItemModel.find({ task_id: task._id, status: "resolved", answers: { $elemMatch: { user_id: w.user_id, state: "counted", agree: true, paid: false } } }).select("_id").lean();
      for (const it of owed) await svc._pay(task, w.user_id, { item: it._id }).catch((e) => logger.error(e));
    }
    if (next === "blocked") {
      // Their answers on unfinished items no longer count; others fill the places.
      const open = await dataItemModel.find({ task_id: task._id, status: "open", answers: { $elemMatch: { user_id: w.user_id, state: "counted" } } }).select("_id").lean();
      for (const it of open) {
        const r = await dataItemModel.updateOne(
          { _id: it._id, status: "open", answers: { $elemMatch: { user_id: w.user_id, state: "counted" } } },
          { $set: { "answers.$.state": "void" }, $inc: { taken: -1 } },
        );
        if (r.modifiedCount) await taskModel.updateOne({ _id: task._id }, { $inc: { "data.counts.real": -1 } });
      }
      await dataItemModel.updateMany({ task_id: task._id, "leases.user_id": w.user_id }, { $pull: { leases: { user_id: w.user_id } }, $inc: { taken: -1 } });
    }
    return upd;
  },

  /** Pay one answer (or one correct test answer). Once only, within budget. */
  _pay: async (task, userId, { item = null, test = null }) => {
    const amount = price(task);
    if (!(amount > 0)) return { paid: false };
    const session = await mongoose.startSession();
    let paid = false;
    try {
      await session.withTransaction(async () => {
        const claimed = item
          ? await dataItemModel.findOneAndUpdate(
            { _id: item, answers: { $elemMatch: { user_id: userId, state: "counted", paid: false } } },
            { $set: { "answers.$.paid": true, "answers.$.amount": amount } },
            { session, new: true },
          )
          : await dataWorkerModel.findOneAndUpdate(
            { task_id: task._id, user_id: userId, paid_tests: { $ne: test } },
            { $push: { paid_tests: test } },
            { session, new: true },
          );
        if (!claimed) return;
        // Never pay more answers than the employer paid for.
        const t = await taskModel.findOneAndUpdate(
          { _id: task._id, $expr: { $lt: ["$slots.used", "$slots.max"] } },
          { $inc: { "slots.used": 1, "slots.submissions": 1, "reward.spent": amount } },
          { session, new: true },
        );
        if (!t) throw new AppError(400, "This task's budget is used up.");
        const admin = await walletModel.findOneAndUpdate({ account: "Admin", balance: { $gte: amount } }, { $inc: { balance: -amount } }, { session, new: true });
        if (!admin) throw new AppError(400, "The platform wallet doesn't have enough money for this payment.");
        const ref = `DATA-${task._id}-${item || test}-${userId}`;
        const label = `${task.title}: ${test ? "quality check" : "item"}`;
        await transactionModel.create([
          { reference: `ADMIN-${ref}`, amount, type: "Debit", description: "task_reward_payment", is_task: true, task_id: task._id, status: "success", metadata: { data_work: true, label } },
          { reference: ref, amount, type: "Credit", description: "task_reward_received", user_id: userId, is_task: true, task_id: task._id, status: "success", metadata: { data_work: true, label } },
        ], { session, ordered: true });
        await walletModel.findOneAndUpdate({ user_id: userId }, { $inc: { balance: amount } }, { session });
        await dataWorkerModel.updateOne({ task_id: task._id, user_id: userId }, { $inc: { paid_count: 1, earned: amount } }, { session });
        if (t.slots.used >= t.slots.max) await taskModel.updateOne({ _id: task._id }, { $set: { completion_status: "Completed" } }, { session });
        paid = true;
      });
    } finally {
      await session.endSession();
    }
    return { paid };
  },

  /** Recording upload: kept in private storage, under the task and worker. */
  upload: async (taskId, userIn, file) => {
    const task = await loadTask(taskId);
    if (task.data.kind !== "record") throw new AppError(400, "This task doesn't take recordings.");
    if (!file || !/^audio\//.test(file.mimetype)) throw new AppError(400, "Send an audio recording.");
    if (file.size > 3 * 1024 * 1024) throw new AppError(400, "Recordings must be under 3 MB (about a minute).");
    const store = require("./mediaStore");
    const ext = (file.mimetype.split("/")[1] || "webm").replace(/[^a-z0-9]/g, "").slice(0, 5);
    const key = `datawork/${task._id}/${userIn._id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    await store.put(key, file);
    return { key };
  },

  _canSee: (task, actor) => {
    if (actor.type === "admin") return true;
    if (String(task.advertiser_id) !== String(actor.owner || actor._id)) throw new AppError(404, "Task not found.");
    return true;
  },

  results: async (taskId, actor, { format = "json", page = 1 } = {}) => {
    const task = await loadTask(taskId);
    svc._canSee(task, actor);
    const [agg] = await dataItemModel.aggregate([
      { $match: { task_id: task._id, is_gold: false } },
      { $group: { _id: null, items: { $sum: 1 }, resolved: { $sum: { $cond: [{ $eq: ["$status", "resolved"] }, 1, 0] } }, unsure: { $sum: { $cond: ["$unsure", 1, 0] } }, agreement: { $avg: "$agreement" }, review: { $sum: { $size: { $filter: { input: "$answers", as: "a", cond: { $eq: ["$$a.state", "review"] } } } } } } },
    ]);
    const workers = await dataWorkerModel.aggregate([{ $match: { task_id: task._id } }, { $group: { _id: "$status", n: { $sum: 1 } } }]);
    const by = Object.fromEntries(workers.map((x) => [x._id, x.n]));
    const summary = {
      kind: task.data.kind,
      items: (agg && agg.items) || 0,
      done: (agg && agg.resolved) || 0,
      unsure: (agg && agg.unsure) || 0,
      agreement: agg && agg.agreement !== null ? Math.round(agg.agreement) : null,
      waiting_review: (agg && agg.review) || 0,
      workers: { trusted: by.trusted || 0, trial: by.trial || 0, blocked: by.blocked || 0 },
      paid_answers: task.slots.used || 0,
      answers_paid_for: task.slots.max || 0,
      spent: task.reward.spent || 0,
    };
    const q = dataItemModel.find({ task_id: task._id, is_gold: false }).sort({ idx: 1 }).select("ref status final agreement unsure answers.state answers.value").lean();
    const rows = (format === "csv" ? await q : await q.skip((Math.max(1, Number(page)) - 1) * 50).limit(50)).map((it) => ({
      id: String(it._id),
      ref: it.ref,
      status: it.status === "resolved" ? (it.unsure ? "done (unsure)" : "done") : "in progress",
      final: none(it.final) ? "" : it.final,
      agreement: none(it.agreement) ? "" : it.agreement,
      answers: it.answers.filter((a) => a.state === "counted").length,
      unsure: it.unsure,
      recordings: task.data.kind === "record" ? it.answers.filter((a) => a.state === "counted").map((a) => a.value) : [],
    }));
    if (format === "csv") {
      if (task.data.kind === "record") {
        // Links in the file work for 7 days; download the recordings before then.
        const store = require("./mediaStore");
        for (const r of rows) r.recordings = await Promise.all(r.recordings.map((k) => store.link(k, 604800)));
      }
      return dw.csv(rows);
    }
    return { summary, rows, page: Number(page) || 1 };
  },

  /** Recordings waiting to be checked, with short-lived private links. */
  review: async (taskId, actor) => {
    const task = await loadTask(taskId);
    svc._canSee(task, actor);
    const store = require("./mediaStore");
    const items = await dataItemModel.find({ task_id: task._id, "answers.state": "review" }).sort({ idx: 1 }).limit(25).lean();
    const out = [];
    for (const it of items) {
      for (const a of it.answers.filter((x) => x.state === "review")) {
        out.push({ item_id: String(it._id), ref: it.ref, text: it.payload.text, user_id: String(a.user_id), at: a.at, url: await store.link(a.value) });
      }
    }
    return out;
  },

  decide: async (taskId, actor, { item_id, user_id, decision, reason = "" }) => {
    const task = await loadTask(taskId);
    svc._canSee(task, actor);
    if (!["accept", "reject"].includes(decision)) throw new AppError(400, "Choose accept or reject.");
    if (!mongoose.isValidObjectId(item_id) || !mongoose.isValidObjectId(user_id)) throw new AppError(400, "Recording not found.");
    const accept = decision === "accept";
    const r = await dataItemModel.findOneAndUpdate(
      { _id: item_id, task_id: task._id, answers: { $elemMatch: { user_id: oid(user_id), state: "review" } } },
      { $set: { "answers.$.state": accept ? "counted" : "rejected", "answers.$.agree": accept, ...(!accept && { "answers.$.reason": String(reason).slice(0, 200) }) }, ...(!accept && { $inc: { taken: -1 } }) },
      { new: true },
    );
    if (!r) throw new AppError(404, "This recording was already checked.");
    if (accept) {
      await svc._pay(task, oid(user_id), { item: r._id });
      const accepted = r.answers.filter((a) => a.state === "counted").length;
      if (accepted >= r.need) await dataItemModel.updateOne({ _id: r._id, status: "open" }, { $set: { status: "resolved", agreement: 100, resolved_at: new Date() } });
    }
    return { ok: true };
  },
};

module.exports = svc;
