/**
 * Creative briefs: entries, previews, choosing and paying (utils/creative.js).
 *
 * Workers:   submit() one entry (file or text) with their consents; mine();
 *            withdraw(); deliverRevision() when asked.
 * Employers: entries() with watermarked previews; shortlist(); choose(),
 *            which pays the worker and unlocks the clean file; download();
 *            requestRevision() once per chosen entry.
 * Schedule:  tick() closes briefs after the review deadline (sharing one fee
 *            on guaranteed briefs nobody chose from), marks the rest not
 *            chosen, and deletes files that are no longer needed.
 *
 * Money: the employer paid upfront for up to slots.max picks (into the
 * platform wallet). Each pick moves one fee to the worker, once, in one
 * transaction; closing returns the money for picks not made.
 */
const mongoose = require("mongoose");
const crypto = require("crypto");
const { taskModel, userModel, walletModel, transactionModel, creativeEntryModel, notificationModel, advertiserModel } = require("../models");
const { AppError } = require("../middleware/error");
const cr = require("../utils/creative");
const pacing = require("./pacing");
const workflows = require("../utils/workflows");
const logger = require("../logger");

const isCreative = (t) => Boolean(t && t.creative && t.creative.template === cr.KEY);
const fee = (t) => Number(t.reward && t.reward.amount_per_worker) || 0;
const ACTIVE = ["submitted", "shortlisted", "chosen"];
const store = () => require("./mediaStore");
const DAY = 864e5;
const sha = (x) => crypto.createHash("sha256").update(x).digest("hex");
/** Until when the employer may still buy an entry after the brief closed. */
const lateUntil = (task) => (task.closed_at ? new Date(new Date(task.closed_at).getTime() + cr.LATE_PICK_DAYS * DAY) : null);
const lateOpen = (task, now = new Date()) => Boolean(task.closed_at && now <= lateUntil(task));
const pricing = () => require("../utils/pricing");
const preview = () => require("./mediaPreview");

async function loadTask(taskId) {
  if (!mongoose.isValidObjectId(taskId)) throw new AppError(404, "Brief not found.");
  const task = await taskModel.findById(taskId);
  if (!isCreative(task)) throw new AppError(404, "This isn't a creative brief.");
  return task;
}

function ownerOrStaff(task, actor) {
  if (actor.type === "admin") return true;
  if (String(task.advertiser_id) !== String(actor._id)) throw new AppError(404, "Brief not found.");
  return true;
}
function ownerOnly(task, actor) {
  if (actor.type === "admin" || String(task.advertiser_id) !== String(actor._id)) throw new AppError(403, "Only the employer who posted this brief can do this.");
}

/** Is the brief taking entries right now? Returns a reason if not. */
function closedReason(task, now = new Date()) {
  if (task.is_archived || task.admin_approval_status !== "approved") return "This brief isn't approved yet.";
  if (task.closed_at || task.status === false) return "This brief has closed.";
  if (task.creative.deadline_at && now >= task.creative.deadline_at) return "Entries for this brief have closed.";
  return null;
}

const notify = (who, title, description, metadata = {}) => notificationModel.create({ ...who, title, description, metadata }).catch((e) => logger.error(e));

async function storeFile(task, userId, kind, file, tag) {
  const K = cr.KINDS[kind];
  if (!file) throw new AppError(400, K.entry === "audio" ? "Record or upload your voice-over." : K.entry === "video" ? "Upload your video." : "Upload your image.");
  const mime = String(file.mimetype || "").split(";")[0];
  if (!K.mimes.test(mime)) throw new AppError(400, K.entry === "audio" ? "Send an audio file (MP3, WAV, M4A or a recording from the app)." : K.entry === "video" ? "Send an MP4, MOV or WebM video." : "Send a JPG, PNG or WebP image.");
  if (file.size > K.max_mb * 1024 * 1024) throw new AppError(400, `Files must be under ${K.max_mb} MB.`);
  const p = await preview().make(K.entry, file);
  if (K.max_seconds && p.seconds > K.max_seconds + 1) throw new AppError(400, `Keep it under ${K.max_seconds} seconds (yours is ${Math.round(p.seconds)}).`);
  if (K.entry === "audio" && p.seconds < 1) throw new AppError(400, "That recording is too short.");
  const base = `creative/${task._id}/${userId}/${Date.now()}-${tag}`;
  const key = `${base}-original.${preview().ext(mime)}`;
  const previewKey = `${base}-preview.${p.mime === "audio/mpeg" ? "mp3" : p.mime === "video/mp4" ? "mp4" : "jpg"}`;
  await store().put(key, { buffer: file.buffer, mimetype: mime });
  await store().putBuffer(previewKey, p.buffer, p.mime);
  return { key, preview_key: previewKey, mime, size: file.size, seconds: p.seconds, watermarked: true, fingerprint: sha(file.buffer) };
}

async function removeFiles(f) {
  if (!f) return;
  for (const k of [f.key, f.preview_key]) await store().remove(k).catch((e) => logger.error(e));
}

const svc = {
  isCreative,
  closedReason,

  submit: async (taskId, userIn, { file, text, consent }) => {
    const task = await loadTask(taskId);
    const why = closedReason(task);
    if (why) throw new AppError(400, why);
    pacing.assertRunning(task);
    const user = await userModel.findById(userIn._id);
    if (!user) throw new AppError(404, "Account not found.");
    await require("./tasks")._checkRequirements(task, task.workflow || workflows.defaultFor(task.category), user);
    const kind = task.creative.kind;
    let c;
    try { c = cr.cleanConsent(kind, consent || {}); } catch (m) { throw new AppError(400, String(m)); }
    const existing = await creativeEntryModel.findOne({ task_id: task._id, user_id: user._id });
    if (existing && ["shortlisted", "chosen", "not_chosen", "removed"].includes(existing.status)) {
      throw new AppError(400, existing.status === "shortlisted" ? "The employer has shortlisted your entry, so it can't be replaced now." : "You can't send another entry to this brief.");
    }
    let entryText = null;
    if (cr.KINDS[kind].entry === "text") {
      try { entryText = cr.cleanText(kind, text); } catch (m) { throw new AppError(400, String(m)); }
      const same = await creativeEntryModel.find({ task_id: task._id, status: { $in: ACTIVE }, user_id: { $ne: user._id } }).select("text").lean();
      if (same.some((e) => cr.normText(e.text) === cr.normText(entryText))) throw new AppError(400, "This is the same as another entry. Send your own words.");
    }
    // A new entry takes a place, if one is left.
    const isNew = !existing || existing.status === "withdrawn";
    let n = existing && existing.n;
    if (isNew) {
      const t = await taskModel.findOneAndUpdate(
        { _id: task._id, $expr: { $lt: [{ $ifNull: ["$creative.entries", 0] }, "$creative.max_entries"] } },
        { $inc: { "creative.entries": 1 } },
        { new: true },
      );
      if (!t) throw new AppError(400, "This brief has all the entries it asked for.");
      n = t.creative.entries;
    }
    let stored = null;
    try {
      if (cr.KINDS[kind].entry !== "text") stored = await storeFile(task, user._id, kind, file, "entry");
    } catch (err) {
      if (isNew) await taskModel.updateOne({ _id: task._id }, { $inc: { "creative.entries": -1 } });
      throw err;
    }
    const fingerprint = stored ? stored.fingerprint : sha(cr.normText(entryText));
    if (stored) delete stored.fingerprint;
    const doc = await creativeEntryModel.findOneAndUpdate(
      { task_id: task._id, user_id: user._id },
      { $set: { n, kind, file: stored, text: entryText, status: "submitted", consent: c, revision: {}, delete_after: null, files_deleted: false, fingerprint, keep: null } },
      { upsert: true, new: true },
    );
    if (existing && existing.file) await removeFiles(existing.file);
    if (isNew && n === 1) notify({ advertiser_id: task.advertiser_id }, "First entry received", `Your brief “${task.title}” has its first entry. Entries close ${task.creative.deadline_at ? task.creative.deadline_at.toDateString() : "soon"}.`, { task_id: String(task._id) });
    if (isNew && n === task.creative.max_entries) notify({ advertiser_id: task.advertiser_id }, "Your brief is full", `“${task.title}” has all ${n} entries. Listen to them and choose the best.`, { task_id: String(task._id) });
    return { id: String(doc._id), n: doc.n, status: doc.status };
  },

  mine: async (taskId, userIn) => {
    const task = await loadTask(taskId);
    const e = await creativeEntryModel.findOne({ task_id: task._id, user_id: userIn._id }).lean();
    const base = {
      open: !closedReason(task),
      reason: closedReason(task),
      entries: task.creative.entries || 0,
      max_entries: task.creative.max_entries,
      deadline_at: task.creative.deadline_at,
      fee: fee(task),
      picks: task.slots.max,
      usage: cr.usageText(task.creative),
    };
    if (!e || e.status === "withdrawn") return { ...base, entry: null };
    return {
      ...base,
      entry: {
        id: String(e._id), n: e.n, status: e.status, text: e.text, amount: e.amount || 0, shared_pay: e.shared_pay,
        url: e.file && e.file.key && !e.files_deleted ? await store().link(e.file.key) : null, mime: e.file && e.file.mime,
        revision: e.revision && e.revision.requested_at ? { note: e.revision.note, due_at: e.revision.due_at, delivered: Boolean(e.revision.delivered_at) } : null,
        // After the brief closes: what happens to the entry, and the worker's choices.
        keep: e.keep || null,
        delete_after: e.keep ? null : e.delete_after || null,
        files_deleted: Boolean(e.files_deleted),
        shortlisted: Boolean(e.shortlisted_at),
        late_pick: Boolean(e.late_pick),
        can_public: !task.creative.confidential,
        late_until: e.status === "not_chosen" ? lateUntil(task) : null,
        misuse: (e.misuse || []).map((m) => ({ at: m.at, status: m.status, decision_note: m.decision_note || null, charged: m.charged || 0 })),
      },
    };
  },

  withdraw: async (taskId, userIn) => {
    const task = await loadTask(taskId);
    const e = await creativeEntryModel.findOneAndUpdate({ task_id: task._id, user_id: userIn._id, status: "submitted" }, { $set: { status: "withdrawn", files_deleted: true } });
    if (!e) throw new AppError(400, "Only an entry that hasn't been shortlisted or chosen can be withdrawn.");
    await taskModel.updateOne({ _id: task._id }, { $inc: { "creative.entries": -1 } });
    await removeFiles(e.file);
    return { ok: true };
  },

  entries: async (taskId, actor, { status = "", page = 1 } = {}) => {
    const task = await loadTask(taskId);
    ownerOrStaff(task, actor);
    // Entries not chosen stay visible (watermarked) to the employer only while a
    // late pick is still possible; after that they are the worker's alone.
    const visible = actor.type === "admin" ? [...ACTIVE, "not_chosen"] : lateOpen(task) ? [...ACTIVE, "not_chosen"] : ACTIVE;
    const q: Record<string, unknown> = { task_id: task._id, status: { $in: status && visible.includes(status) ? [status] : visible } };
    if (actor.type !== "admin") q.files_deleted = { $ne: true };
    const list = await creativeEntryModel.find(q).sort({ status: 1, n: 1 }).skip((Math.max(1, Number(page)) - 1) * 24).limit(24).lean();
    const users = await userModel.find({ _id: { $in: list.map((e) => e.user_id) } }).select("first_name last_name username country level").lean();
    const byId = Object.fromEntries(users.map((u) => [String(u._id), u]));
    const counts = await creativeEntryModel.aggregate([{ $match: { task_id: task._id } }, { $group: { _id: "$status", n: { $sum: 1 } } }]);
    const by = Object.fromEntries(counts.map((x) => [x._id, x.n]));
    const rows = [];
    for (const e of list) {
      const u = byId[String(e.user_id)] || {};
      const chosen = e.status === "chosen";
      rows.push({
        id: String(e._id), n: e.n, status: e.status, at: e.createdAt,
        worker: { id: String(e.user_id), name: `${u.first_name || "Worker"} ${u.last_name ? u.last_name[0] + "." : ""}`.trim(), username: u.username, country: u.country, level: u.level },
        late_pick: Boolean(e.late_pick),
        ...(actor.type === "admin" && { misuse: (e.misuse || []).map((m) => ({ at: m.at, note: m.note, link: m.link, status: m.status, decision_note: m.decision_note || null, charged: m.charged || 0 })), fingerprint: e.fingerprint || null, files_deleted: Boolean(e.files_deleted) }),
        text: e.text || null,
        // Before choosing: a watermarked preview. After: the clean file can be downloaded.
        preview: e.file && !e.files_deleted ? await store().link(e.file.preview_key) : null,
        mime: e.file ? (chosen ? e.file.mime : (e.kind === "voice_over" ? "audio/mpeg" : e.kind === "video_ad" ? "video/mp4" : "image/jpeg")) : null,
        seconds: e.file ? e.file.seconds : null,
        watermarked: Boolean(e.file && e.file.watermarked),
        revision: e.revision && e.revision.requested_at ? { note: e.revision.note, due_at: e.revision.due_at, delivered: Boolean(e.revision.delivered_at), text: e.revision.text || null } : null,
      });
    }
    return {
      summary: {
        kind: task.creative.kind,
        entries: (by.submitted || 0) + (by.shortlisted || 0) + (by.chosen || 0),
        shortlisted: by.shortlisted || 0,
        chosen: by.chosen || 0,
        picks_left: Math.max(0, (task.slots.max || 0) - (task.slots.used || 0)),
        fee: fee(task),
        max_entries: task.creative.max_entries,
        deadline_at: task.creative.deadline_at,
        review_until: task.creative.review_until,
        guaranteed: Boolean(task.creative.guaranteed),
        closed: Boolean(task.closed_at),
        confidential: Boolean(task.creative.confidential),
        late_until: lateUntil(task),
        late_open: lateOpen(task),
        not_chosen: by.not_chosen || 0,
      },
      rows,
    };
  },

  shortlist: async (taskId, actor, { entry_id, on }) => {
    const task = await loadTask(taskId);
    ownerOnly(task, actor);
    if (!mongoose.isValidObjectId(entry_id)) throw new AppError(400, "Entry not found.");
    const r = await creativeEntryModel.updateOne(
      { _id: entry_id, task_id: task._id, status: on ? "submitted" : "shortlisted" },
      { $set: { status: on ? "shortlisted" : "submitted", ...(on && { shortlisted_at: new Date() }) } },
    );
    if (!r.modifiedCount) throw new AppError(400, "That entry can't be changed now.");
    return { ok: true };
  },

  /** Choose an entry: pays the worker and unlocks the clean file. */
  choose: async (taskId, actor, { entry_id }) => {
    const task = await loadTask(taskId);
    ownerOnly(task, actor);
    if (!mongoose.isValidObjectId(entry_id)) throw new AppError(400, "Entry not found.");
    if (task.closed_at) throw new AppError(400, "This brief has closed.");
    if (task.creative.review_until && new Date() > task.creative.review_until) throw new AppError(400, "The time to choose has passed.");
    const amount = fee(task);
    const session = await mongoose.startSession();
    let entry = null;
    try {
      await session.withTransaction(async () => {
        entry = await creativeEntryModel.findOneAndUpdate(
          { _id: entry_id, task_id: task._id, status: { $in: ["submitted", "shortlisted"] } },
          { $set: { status: "chosen", chosen_at: new Date(), amount } },
          { session, new: true },
        );
        if (!entry) throw new AppError(400, "That entry was already chosen or isn't available.");
        await svc._move(task, entry.user_id, amount, `${task.title}: entry #${entry.n} chosen`, `CREATIVE-${task._id}-${entry._id}`, session, true);
      });
    } finally {
      await session.endSession();
    }
    notify({ user_id: entry.user_id }, "Your entry was chosen!", `The employer chose your entry for “${task.title}”. ₦${amount.toLocaleString("en-NG")} has been added to your wallet.`, { task_id: String(task._id) });
    require("./webhooks").emit(task.advertiser_id, "creative.entry_chosen", { campaign_id: task._id, entry: entry.n, amount });
    return { ok: true, ...(await svc.download(taskId, actor, { entry_id })) };
  },

  /** Move money from the platform wallet to a worker (inside a transaction). */
  _move: async (task, userId, amount, label, ref, session, takesPick) => {
    if (takesPick) {
      const t = await taskModel.findOneAndUpdate(
        { _id: task._id, closed_at: null, $expr: { $lt: ["$slots.used", "$slots.max"] } },
        { $inc: { "slots.used": 1, "slots.submissions": 1, "reward.spent": amount } },
        { session, new: true },
      );
      if (!t) throw new AppError(400, "You've used all the picks you paid for. Add a pick, or close the brief.");
    }
    const admin = await walletModel.findOneAndUpdate({ account: "Admin", balance: { $gte: amount } }, { $inc: { balance: -amount } }, { session, new: true });
    if (!admin) throw new AppError(400, "The platform wallet doesn't have enough money for this payment. Contact support.");
    await transactionModel.create([
      { reference: `ADMIN-${ref}`, amount, type: "Debit", description: "task_reward_payment", is_task: true, task_id: task._id, status: "success", metadata: { creative: true, label } },
      { reference: ref, amount, type: "Credit", description: "task_reward_received", user_id: userId, is_task: true, task_id: task._id, status: "success", metadata: { creative: true, label } },
    ], { session, ordered: true });
    await walletModel.findOneAndUpdate({ user_id: userId }, { $inc: { balance: amount } }, { session });
  },

  download: async (taskId, actor, { entry_id }) => {
    const task = await loadTask(taskId);
    ownerOrStaff(task, actor);
    if (!mongoose.isValidObjectId(entry_id)) throw new AppError(400, "Entry not found.");
    const e = await creativeEntryModel.findOne({ _id: entry_id, task_id: task._id }).lean();
    if (!e || e.status !== "chosen") throw new AppError(403, "Choose this entry first. The clean file unlocks once it's paid for.");
    if (e.files_deleted) throw new AppError(410, "This file has been deleted after the brief closed.");
    const name = (f, tag) => `${task.title.slice(0, 40)}-entry-${e.n}${tag}.${(f.key.split(".").pop() || "bin")}`;
    return {
      text: e.text || null,
      download: e.file ? await store().link(e.file.key, 3600, name(e.file, "")) : null,
      revision: e.revision && e.revision.delivered_at ? { text: e.revision.text || null, download: e.revision.file ? await store().link(e.revision.file.key, 3600, name(e.revision.file, "-revised")) : null } : null,
    };
  },

  requestRevision: async (taskId, actor, { entry_id, note }) => {
    const task = await loadTask(taskId);
    ownerOnly(task, actor);
    if (!task.creative.revision) throw new AppError(400, "This brief doesn't include a revision.");
    const msg = String(note || "").trim().slice(0, 500);
    if (msg.length < 5) throw new AppError(400, "Say what should change.");
    const due = new Date(Date.now() + cr.REVISION_DAYS * 864e5);
    const e = await creativeEntryModel.findOneAndUpdate(
      { _id: entry_id, task_id: task._id, status: "chosen", "revision.requested_at": null },
      { $set: { "revision.requested_at": new Date(), "revision.note": msg, "revision.due_at": due } },
      { new: true },
    );
    if (!e) throw new AppError(400, "A revision was already asked for on this entry, or it isn't chosen.");
    notify({ user_id: e.user_id }, "Revision requested", `The employer asked for one change to your chosen entry for “${task.title}”: ${msg} Please send it by ${due.toDateString()}.`, { task_id: String(task._id) });
    return { ok: true, due_at: due };
  },

  deliverRevision: async (taskId, userIn, { file, text }) => {
    const task = await loadTask(taskId);
    const e = await creativeEntryModel.findOne({ task_id: task._id, user_id: userIn._id, status: "chosen", "revision.requested_at": { $ne: null }, "revision.delivered_at": null });
    if (!e) throw new AppError(400, "There's no revision waiting for you on this brief.");
    let stored = null;
    let t = null;
    if (cr.KINDS[e.kind].entry === "text") { try { t = cr.cleanText(e.kind, text); } catch (m) { throw new AppError(400, String(m)); } } else { stored = await storeFile(task, e.user_id, e.kind, file, "revision"); delete stored.fingerprint; }
    const r = await creativeEntryModel.updateOne({ _id: e._id, "revision.delivered_at": null }, { $set: { "revision.delivered_at": new Date(), "revision.file": stored, "revision.text": t } });
    if (!r.modifiedCount) { if (stored) await removeFiles(stored); throw new AppError(409, "The revision was already sent."); }
    notify({ advertiser_id: task.advertiser_id }, "Revision delivered", `The revised entry #${e.n} for “${task.title}” is ready to download.`, { task_id: String(task._id) });
    return { ok: true };
  },

  /** Staff: remove an entry that breaks the rules (it frees its place). */
  remove: async (taskId, actor, { entry_id, reason }) => {
    const task = await loadTask(taskId);
    if (actor.type !== "admin") throw new AppError(403, "Only staff can remove entries.");
    const e = await creativeEntryModel.findOneAndUpdate({ _id: entry_id, task_id: task._id, status: { $in: ["submitted", "shortlisted"] } }, { $set: { status: "removed", files_deleted: true } });
    if (!e) throw new AppError(400, "That entry can't be removed now.");
    await taskModel.updateOne({ _id: task._id }, { $inc: { "creative.entries": -1 } });
    await removeFiles(e.file);
    notify({ user_id: e.user_id }, "Entry removed", `Your entry for “${task.title}” was removed: ${String(reason || "it broke the rules of the brief").slice(0, 200)}`, { task_id: String(task._id) });
    return { ok: true };
  },

  /**
   * Late pick: within LATE_PICK_DAYS of closing, the employer may still buy an
   * entry that wasn't chosen. A fresh charge (pay, platform fee and VAT on the
   * fee) from the employer's wallet; the worker gets the pay; the clean file unlocks.
   */
  latePick: async (taskId, actor, { entry_id }) => {
    const task = await loadTask(taskId);
    ownerOnly(task, actor);
    if (!mongoose.isValidObjectId(entry_id)) throw new AppError(400, "Entry not found.");
    if (!task.closed_at) throw new AppError(400, "The brief is still open: choose the entry instead.");
    if (!lateOpen(task)) throw new AppError(400, `Entries can be bought only for ${cr.LATE_PICK_DAYS} days after the brief closes.`);
    const amount = fee(task);
    const q = pricing().quote({ category: task.category, subCategory: task.sub_category, perWorker: amount, workers: 1, minWorkers: 1 });
    const session = await mongoose.startSession();
    let entry = null;
    try {
      await session.withTransaction(async () => {
        // Check first (no charge) so a wrong entry never costs anything, then charge, then claim.
        if (!(await creativeEntryModel.findOne({ _id: entry_id, task_id: task._id, status: "not_chosen", files_deleted: { $ne: true } }).session(session))) throw new AppError(400, "That entry isn't available any more.");
        const paid = await walletModel.findOneAndUpdate({ advertiser_id: task.advertiser_id, balance: { $gte: q.total } }, { $inc: { balance: -q.total } }, { session, new: true });
        if (!paid) throw new AppError(400, `Your wallet needs ₦${q.total.toLocaleString("en-NG")} for this. Fund your wallet and try again.`);
        entry = await creativeEntryModel.findOneAndUpdate(
          { _id: entry_id, task_id: task._id, status: "not_chosen", files_deleted: { $ne: true } },
          { $set: { status: "chosen", chosen_at: new Date(), amount, late_pick: true, delete_after: new Date(Date.now() + 90 * DAY) } },
          { session, new: true },
        );
        if (!entry) throw new AppError(409, "That entry was just bought. Nothing was charged.");
        await walletModel.findOneAndUpdate({ account: "Admin" }, { $inc: { balance: q.total } }, { session });
        await transactionModel.create([
          { reference: `LATE-${task._id}-${entry._id}`, amount: q.total, type: "Debit", description: `Late pick: ${task.title} entry #${entry.n}`, advertiser_id: task.advertiser_id, is_task: true, task_id: task._id, status: "success", metadata: { creative: true, fee: q.fee, vat: q.vat } },
          { reference: `ADMIN-LATE-${task._id}-${entry._id}`, amount: q.total, type: "Credit", description: `Late pick revenue: ${task.title}`, is_task: true, task_id: task._id, status: "success" },
        ], { session, ordered: true });
        await taskModel.updateOne({ _id: task._id }, { $inc: { "reward.spent": amount, "reward.amount": q.total } }, { session });
        await svc._move(task, entry.user_id, amount, `${task.title}: entry #${entry.n} bought after closing`, `CREATIVE-LATE-${task._id}-${entry._id}`, session, false);
      });
    } finally {
      await session.endSession();
    }
    notify({ user_id: entry.user_id }, "Your entry was bought!", `The employer bought your entry for “${task.title}” after the brief closed. ₦${amount.toLocaleString("en-NG")} has been added to your wallet.`, { task_id: String(task._id) });
    require("./webhooks").emit(task.advertiser_id, "creative.entry_chosen", { campaign_id: task._id, entry: entry.n, amount, late: true });
    return { ok: true, charged: q.total, ...(await svc.download(taskId, actor, { entry_id })) };
  },

  /**
   * The worker's own choice for an entry after the brief closed: keep it in a
   * private or public portfolio (it is then not deleted), go back to the
   * normal deletion date ("none"), or delete it now.
   */
  keep: async (taskId, userIn, { mode }) => {
    const task = await loadTask(taskId);
    const e = await creativeEntryModel.findOne({ task_id: task._id, user_id: userIn._id, status: { $in: ["chosen", "not_chosen"] } });
    if (!e) throw new AppError(400, "You can do this once the brief has closed.");
    if (e.files_deleted) throw new AppError(410, "This entry has already been deleted.");
    if (mode === "delete") {
      if (e.status !== "not_chosen") throw new AppError(400, "A chosen entry belongs to the employer's licence; it is deleted on its own schedule.");
      await removeFiles(e.file);
      await creativeEntryModel.updateOne({ _id: e._id }, { $set: { files_deleted: true, keep: null, text: null } });
      return { ok: true, deleted: true };
    }
    if (mode === "public" && task.creative.confidential) throw new AppError(400, "The employer marked this brief confidential, so it can be kept only in your private portfolio.");
    if (mode === "none") {
      const base = task.closed_at ? new Date(task.closed_at).getTime() : Date.now();
      await creativeEntryModel.updateOne({ _id: e._id }, { $set: { keep: null, delete_after: new Date(base + (e.status === "chosen" ? 90 : cr.KEEP_DAYS) * DAY) } });
      return { ok: true, keep: null };
    }
    if (!cr.KEEP_MODES.includes(mode)) throw new AppError(400, "Choose private, public, none or delete.");
    await creativeEntryModel.updateOne({ _id: e._id }, { $set: { keep: mode, delete_after: null } });
    return { ok: true, keep: mode };
  },

  /**
   * A worker's portfolio. Others (employers, staff) see only entries kept
   * public, from briefs that aren't confidential, as watermarked previews,
   * with the type of work but not the brief or brand. The worker sees all
   * they kept.
   */
  portfolio: async (userId, viewer) => {
    if (!mongoose.isValidObjectId(userId)) throw new AppError(404, "Worker not found.");
    const self = viewer.type === "user" && String(viewer._id) === String(userId);
    const list = await creativeEntryModel.find({ user_id: userId, keep: self ? { $in: cr.KEEP_MODES } : "public", files_deleted: { $ne: true } }).sort({ updatedAt: -1 }).limit(60).lean();
    const tasks = await taskModel.find({ _id: { $in: list.map((e) => e.task_id) } }).select("title sub_category creative.confidential").lean();
    const tById = Object.fromEntries(tasks.map((t) => [String(t._id), t]));
    const items = [];
    for (const e of list) {
      const t = tById[String(e.task_id)];
      if (!t || (!self && t.creative && t.creative.confidential)) continue;
      items.push({
        id: String(e._id), kind: e.kind, type: t.sub_category, keep: e.keep, chosen: e.status === "chosen",
        ...(self && { title: t.title, task_id: String(t._id) }),
        text: e.text || null,
        preview: e.file && e.file.preview_key ? await store().link(e.file.preview_key) : null,
        mime: e.file ? (e.kind === "voice_over" ? "audio/mpeg" : e.kind === "video_ad" ? "video/mp4" : "image/jpeg") : null,
      });
    }
    const counts = await creativeEntryModel.aggregate([
      { $match: { user_id: new mongoose.Types.ObjectId(String(userId)), status: { $nin: ["withdrawn", "removed"] } } },
      { $group: { _id: null, entries: { $sum: 1 }, chosen: { $sum: { $cond: [{ $eq: ["$status", "chosen"] }, 1, 0] } }, shortlisted: { $sum: { $cond: [{ $ne: [{ $ifNull: ["$shortlisted_at", null] }, null] }, 1, 0] } } } },
    ]);
    const c = counts[0] || { entries: 0, chosen: 0, shortlisted: 0 };
    return { stats: { entries: c.entries, chosen: c.chosen, shortlisted: c.shortlisted, badge: svc.badge(c) }, items };
  },

  /** Recognition for near-misses as well as wins. */
  badge: ({ chosen = 0, shortlisted = 0 }) => (chosen >= 5 ? "Top creative" : chosen >= 1 ? "Chosen creative" : shortlisted >= 3 ? "Rising talent" : null),

  /** A worker reports that their unpaid entry is being used. */
  reportMisuse: async (taskId, userIn, { note, link }) => {
    const task = await loadTask(taskId);
    const n = String(note || "").trim().slice(0, 1000);
    if (n.length < 10) throw new AppError(400, "Say where you saw or heard your work being used.");
    const l = String(link || "").trim().slice(0, 500);
    if (l && !/^https?:\/\//i.test(l)) throw new AppError(400, "The link must start with http:// or https://.");
    const e = await creativeEntryModel.findOneAndUpdate(
      { task_id: task._id, user_id: userIn._id, status: "not_chosen", "misuse.status": { $ne: "open" } },
      { $push: { misuse: { at: new Date(), note: n, link: l || null, status: "open" } } },
      { new: true },
    );
    if (!e) throw new AppError(400, "You can report misuse only for an entry that wasn't chosen or bought, and only one report at a time.");
    return { ok: true };
  },

  /** Staff: open misuse reports across all briefs. */
  misuseReports: async ({ status = "open" } = {}) => {
    const list = await creativeEntryModel.find({ "misuse.status": status }).sort({ updatedAt: -1 }).limit(100).lean();
    const tasks = await taskModel.find({ _id: { $in: list.map((e) => e.task_id) } }).select("title advertiser_id reward.amount_per_worker").lean();
    const tById = Object.fromEntries(tasks.map((t) => [String(t._id), t]));
    return list.map((e) => {
      const t = tById[String(e.task_id)] || {};
      const m = (e.misuse || []).filter((x) => x.status === status).pop();
      return { entry_id: String(e._id), task_id: String(e.task_id), title: t.title, advertiser_id: t.advertiser_id, user_id: String(e.user_id), n: e.n, kind: e.kind, fingerprint: e.fingerprint, at: m && m.at, note: m && m.note, link: m && m.link, owed: t.reward ? Math.round(t.reward.amount_per_worker * (1 + cr.MISUSE_PENALTY) * 100) / 100 : 0 };
    });
  },

  /**
   * Staff decide a misuse report. Confirmed: the employer pays the fee plus
   * MISUSE_PENALTY, all of it to the worker, from their wallet; staff may
   * also suspend the employer. Dismissed: nothing is charged.
   */
  decideMisuse: async (taskId, actor, { entry_id, decision, note, suspend }) => {
    const task = await loadTask(taskId);
    if (actor.type !== "admin") throw new AppError(403, "Only staff can decide misuse reports.");
    if (!["confirmed", "dismissed"].includes(decision)) throw new AppError(400, "Choose confirmed or dismissed.");
    const why = String(note || "").trim().slice(0, 500);
    if (why.length < 5) throw new AppError(400, "Give a short reason; the worker and employer see it.");
    const owed = Math.round(fee(task) * (1 + cr.MISUSE_PENALTY) * 100) / 100;
    const session = await mongoose.startSession();
    let e = null;
    try {
      await session.withTransaction(async () => {
        if (!(await creativeEntryModel.findOne({ _id: entry_id, task_id: task._id, "misuse.status": "open" }).session(session))) throw new AppError(400, "There's no open report on that entry.");
        if (decision === "confirmed" && !(await walletModel.findOne({ advertiser_id: task.advertiser_id, balance: { $gte: owed } }).session(session))) {
          throw new AppError(400, `The employer's wallet doesn't cover ₦${owed.toLocaleString("en-NG")}. Ask them to fund it, or suspend the account and collect it first.`);
        }
        e = await creativeEntryModel.findOneAndUpdate(
          { _id: entry_id, task_id: task._id, "misuse.status": "open" },
          { $set: { "misuse.$.status": decision, "misuse.$.decided_at": new Date(), "misuse.$.decided_by": actor._id, "misuse.$.decision_note": why, "misuse.$.charged": decision === "confirmed" ? owed : 0 } },
          { session, new: true },
        );
        if (!e) throw new AppError(400, "There's no open report on that entry.");
        if (decision !== "confirmed") return;
        const paid = await walletModel.findOneAndUpdate({ advertiser_id: task.advertiser_id, balance: { $gte: owed } }, { $inc: { balance: -owed } }, { session, new: true });
        if (!paid) throw new AppError(400, `The employer's wallet doesn't cover ₦${owed.toLocaleString("en-NG")}. Ask them to fund it, or suspend the account and collect it first.`);
        await walletModel.findOneAndUpdate({ account: "Admin" }, { $inc: { balance: owed } }, { session });
        await transactionModel.create([
          { reference: `MISUSE-${task._id}-${e._id}-${Date.now()}`, amount: owed, type: "Debit", description: `Unpaid use of entry #${e.n}: ${task.title}`, advertiser_id: task.advertiser_id, is_task: true, task_id: task._id, status: "success", metadata: { creative: true, misuse: true } },
          { reference: `ADMIN-MISUSE-${task._id}-${e._id}-${Date.now()}`, amount: owed, type: "Credit", description: "Misuse charge collected", is_task: true, task_id: task._id, status: "success" },
        ], { session, ordered: true });
        await svc._move(task, e.user_id, owed, `${task.title}: payment for unpaid use of your entry`, `CREATIVE-MISUSE-${task._id}-${e._id}-${Date.now()}`, session, false);
      });
    } finally {
      await session.endSession();
    }
    if (decision === "confirmed" && suspend === true) await advertiserModel.updateOne({ _id: task.advertiser_id }, { $set: { account_status: "SUSPENDED" } });
    notify({ user_id: e.user_id }, decision === "confirmed" ? "Misuse report upheld" : "Misuse report closed", decision === "confirmed" ? `Your report on “${task.title}” was upheld. ₦${owed.toLocaleString("en-NG")} has been added to your wallet. ${why}` : `Your report on “${task.title}” was closed: ${why}`, { task_id: String(task._id) });
    if (decision === "confirmed") notify({ advertiser_id: task.advertiser_id }, "Charge for unpaid use of an entry", `DailyHustle found that entry #${e.n} from “${task.title}” was used without being chosen. ₦${owed.toLocaleString("en-NG")} (the fee plus ${cr.MISUSE_PENALTY * 100}%) was charged and paid to the worker. ${why}`, { task_id: String(task._id) });
    return { ok: true, charged: decision === "confirmed" ? owed : 0, suspended: decision === "confirmed" && suspend === true };
  },

  /**
   * Hourly. 1) Briefs past the review deadline: share one fee if it was
   * guaranteed and nobody was chosen, then close (refunds unused picks).
   * 2) Closed briefs: mark entries not chosen and set when files go.
   * 3) Delete files that are due.
   */
  tick: async (now = new Date()) => {
    const tasks = require("./tasks");
    const out = { closed: 0, shared: 0, settled: 0, deleted: 0 };
    const due = await taskModel.find({ "creative.template": cr.KEY, closed_at: null, "creative.review_until": { $ne: null, $lte: now } }).limit(100);
    for (const t of due) {
      try {
        if (t.creative.guaranteed && !(t.slots.used > 0)) out.shared += await svc._shareGuaranteed(t);
        await tasks.closeCampaign({ id: t._id, advertiser_id: t.advertiser_id, system: true });
        out.closed++;
      } catch (err) { logger.error(err); }
    }
    const closed = await taskModel.find({ "creative.template": cr.KEY, closed_at: { $ne: null }, "creative.settled_at": null }).limit(100);
    for (const t of closed) {
      const left = await creativeEntryModel.find({ task_id: t._id, status: { $in: ["submitted", "shortlisted"] } }).select("user_id shared_pay").lean();
      await creativeEntryModel.updateMany({ task_id: t._id, status: { $in: ["submitted", "shortlisted"] } }, { $set: { status: "not_chosen", delete_after: new Date(t.closed_at.getTime() + cr.KEEP_DAYS * 864e5) } });
      // Chosen files stay longer so the employer can download them.
      await creativeEntryModel.updateMany({ task_id: t._id, status: "chosen", delete_after: null }, { $set: { delete_after: new Date(t.closed_at.getTime() + 90 * 864e5) } });
      for (const e of left) {
        notify({ user_id: e.user_id }, "Brief closed", e.shared_pay ? `“${t.title}” closed without a pick, so its fee was shared among everyone who entered. Your share is in your wallet.` : `“${t.title}” has closed and your entry wasn't chosen this time. It's still yours: download it, keep it in your portfolio, or it will be deleted in ${cr.KEEP_DAYS} days. The employer can still buy it for ${cr.LATE_PICK_DAYS} days.`, { task_id: String(t._id) });
      }
      await taskModel.updateOne({ _id: t._id }, { $set: { "creative.settled_at": now } });
      out.settled++;
    }
    const old = await creativeEntryModel.find({ delete_after: { $ne: null, $lte: now }, files_deleted: false, keep: null }).limit(200);
    for (const e of old) {
      await removeFiles(e.file);
      if (e.revision && e.revision.file) await removeFiles(e.revision.file);
      await creativeEntryModel.updateOne({ _id: e._id }, { $set: { files_deleted: true } });
      out.deleted++;
    }
    return out;
  },

  /** Guaranteed brief, nobody chosen: one fee shared among all entrants. */
  _shareGuaranteed: async (task) => {
    const entrants = await creativeEntryModel.find({ task_id: task._id, status: { $in: ["submitted", "shortlisted"] }, shared_pay: false }).lean();
    if (!entrants.length) return 0;
    const parts = cr.shares(fee(task), entrants.length);
    const session = await mongoose.startSession();
    let paid = 0;
    try {
      await session.withTransaction(async () => {
        // One pick's worth of money, used once.
        const t = await taskModel.findOneAndUpdate(
          { _id: task._id, closed_at: null, "slots.used": 0, $expr: { $lt: ["$slots.used", "$slots.max"] } },
          { $inc: { "slots.used": 1, "reward.spent": parts.reduce((a, b) => a + b, 0) } },
          { session, new: true },
        );
        if (!t) return;
        for (let i = 0; i < entrants.length; i++) {
          const e = entrants[i];
          const r = await creativeEntryModel.updateOne({ _id: e._id, shared_pay: false }, { $set: { shared_pay: true, amount: parts[i] } }, { session });
          if (!r.modifiedCount || !(parts[i] > 0)) continue;
          await svc._move(task, e.user_id, parts[i], `${task.title}: share of a guaranteed fee`, `CREATIVE-SHARE-${task._id}-${e._id}`, session, false);
          paid++;
        }
      });
    } finally {
      await session.endSession();
    }
    return paid;
  },
};

module.exports = svc;
