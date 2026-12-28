/**
 * UGC Creation (utils/ugc.js): applications, hiring, product, concept,
 * drafts, revisions, final files, acceptance and pay, cancellations with a
 * kill fee, disputes decided by staff, and the hourly timers.
 *
 * Money (all inside transactions):
 *  - Posting paid for every creator place (pay + platform fee + VAT on the
 *    fee) and, when creators buy the product, the most that can be paid back
 *    per place (task.ugc.hold). It all sits in the platform wallet.
 *  - Hiring takes a place (slots.used). Withdrawing, releasing after a missed
 *    deadline or declining gives it back so someone else can be hired.
 *  - Accepting pays the creator, plus the receipt amount when they bought it.
 *  - Cancelling pays the kill fee and returns the rest of that place.
 *  - When the campaign is closed and no job is still running, the unused
 *    product money comes back to the employer.
 */
const mongoose = require("mongoose");
const { taskModel, userModel, walletModel, transactionModel, ugcJobModel, notificationModel, adminModel } = require("../models");
const { AppError } = require("../middleware/error");
const U = require("../utils/ugc");
const contactGuard = require("../utils/contactGuard");
const workflows = require("../utils/workflows");
const logger = require("../logger");

const DAY = 864e5;
const store = () => require("./mediaStore");
const preview = () => require("./mediaPreview");
const pricing = () => require("../utils/pricing");
const isUgc = (t) => Boolean(t && t.ugc && t.ugc.template === U.KEY);
const pay = (t) => Number(t.reward && t.reward.amount_per_worker) || 0;
const notify = (who, title, description, metadata = {}) => notificationModel.create({ ...who, title, description, metadata }).catch((e) => logger.error(e));
const toWorker = (job, task, title, text) => notify({ user_id: job.user_id }, title, text, { task_id: String(task._id), ugc: true });
const toEmployer = (task, title, text) => notify({ advertiser_id: task.advertiser_id }, title, text, { task_id: String(task._id), ugc: true });
/** Tell every active staff member (one notification each). */
async function toStaff(title, text, metadata) {
  try {
    const admins = await adminModel.find({ status: true, is_archived: false }).select("_id").lean();
    for (const a of admins) await notify({ admin_id: a._id }, title, text, metadata);
  } catch (e) { logger.error(e); }
}
const ref = (tag, id) => `UGC-${tag}-${id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

async function loadTask(taskId) {
  if (!mongoose.isValidObjectId(taskId)) throw new AppError(404, "Campaign not found.");
  const task = await taskModel.findById(taskId);
  if (!isUgc(task)) throw new AppError(404, "This isn't a UGC campaign.");
  return task;
}
function ownerOrStaff(task, actor) {
  if (actor.type === "admin") return;
  if (String(task.advertiser_id) !== String(actor._id)) throw new AppError(404, "Campaign not found.");
}
function ownerOnly(task, actor) {
  if (actor.type === "admin" || String(task.advertiser_id) !== String(actor._id)) throw new AppError(403, "Only the employer who posted this campaign can do this.");
}
async function loadJob(task, jobId) {
  if (!mongoose.isValidObjectId(jobId)) throw new AppError(404, "Creator not found.");
  const job = await ugcJobModel.findOne({ _id: jobId, task_id: task._id });
  if (!job) throw new AppError(404, "Creator not found.");
  return job;
}
async function myJob(task, user) {
  const job = await ugcJobModel.findOne({ task_id: task._id, user_id: user._id });
  if (!job) throw new AppError(404, "You haven't applied to this campaign.");
  return job;
}
function need(job, statuses, msg?: string) {
  if (!statuses.includes(job.status)) throw new AppError(400, msg || "That can't be done at this stage.");
}
/** Move a job to a new status, atomically from the status we read. */
async function move(job, from, set, by, what, session = null) {
  const now = new Date();
  const done = U.DONE.includes(set.status);
  const updated = await ugcJobModel.findOneAndUpdate(
    { _id: job._id, status: Array.isArray(from) ? { $in: from } : from },
    { $set: { ...set, stage_at: now, ...(done && { ended_at: now }) }, $push: { history: { at: now, by, what } } },
    { new: true, ...(session && { session }) },
  );
  if (!updated) throw new AppError(409, "This job has just changed. Refresh and try again.");
  return updated;
}
/**
 * Give a place back. While the campaign is open the employer can hire someone
 * else into it; once it's closed, the money for that place goes back instead.
 */
async function freePlace(task, session) {
  const fresh = await taskModel.findById(task._id).session(session || null);
  if (fresh && fresh.closed_at) {
    await refund(fresh, placeCost(fresh, pay(fresh)), `Unused UGC place after closing: ${fresh.title}`, session);
    return;
  }
  await taskModel.updateOne({ _id: task._id, "slots.used": { $gt: 0 } }, { $inc: { "slots.used": -1 } }, session ? { session } : {});
}

/** Platform wallet to a creator. */
async function payOut(task, userId, amount, label, session) {
  if (!(amount > 0)) return;
  const admin = await walletModel.findOneAndUpdate({ account: "Admin", balance: { $gte: amount } }, { $inc: { balance: -amount } }, { session, new: true });
  if (!admin) throw new AppError(400, "The platform wallet doesn't have enough money for this payment. Contact support.");
  const r = ref("PAY", task._id);
  await transactionModel.create([
    { reference: `ADMIN-${r}`, amount, type: "Debit", description: "task_reward_payment", is_task: true, task_id: task._id, status: "success", metadata: { ugc: true, label } },
    { reference: r, amount, type: "Credit", description: "task_reward_received", user_id: userId, is_task: true, task_id: task._id, status: "success", metadata: { ugc: true, label } },
  ], { session, ordered: true });
  await walletModel.findOneAndUpdate({ user_id: userId }, { $inc: { balance: amount }, $setOnInsert: { account: "User" } }, { session, upsert: true });
}
/** Platform wallet back to the employer. */
async function refund(task, amount, label, session, extra = {}) {
  if (!(amount > 0)) return 0;
  const admin = await walletModel.findOneAndUpdate({ account: "Admin", balance: { $gte: amount } }, { $inc: { balance: -amount } }, { session, new: true });
  if (!admin) throw new AppError(500, "Refund could not be processed. Please contact support.");
  await walletModel.findOneAndUpdate({ advertiser_id: task.advertiser_id }, { $inc: { balance: amount } }, { session });
  await taskModel.updateOne({ _id: task._id }, { $inc: { refunded_amount: amount, ...extra } }, { session });
  await transactionModel.create([{ reference: ref("REFUND", task._id), amount, currency: "NGN", status: "success", type: "Credit", description: label, advertiser_id: task.advertiser_id, is_task: true, task_id: task._id, metadata: { ugc: true } }], { session });
  return amount;
}
/** What one creator place cost the employer for a given part of the pay (pay share + fee + VAT). */
const placeCost = (task, part) => pricing().extraSlotsCost(part, 1, task.reward.vat_rate ?? 0, pricing().feeRateOf(task));

async function withTx(fn) {
  const session = await mongoose.startSession();
  try {
    let out;
    await session.withTransaction(async () => { out = await fn(session); });
    return out;
  } catch (err) {
    if (err instanceof AppError) throw err;
    logger.error(err);
    throw new AppError(500, "Something went wrong. Nothing was changed.");
  } finally {
    await session.endSession();
  }
}

/** Check and store uploaded files for a draft or the final: count and type per format. */
async function storeSet(task, job, files, tag) {
  const b = task.ugc;
  const F = U.FORMATS[b.format];
  const list = Array.isArray(files) ? files : files ? [files] : [];
  if (!list.length) throw new AppError(400, "Upload your files.");
  const mimeOf = (f) => String(f.mimetype || "").split(";")[0];
  const videos = list.filter((f) => /^video\//.test(mimeOf(f)));
  const images = list.filter((f) => /^image\//.test(mimeOf(f)));
  for (const f of list) {
    if (!F.mimes.test(mimeOf(f))) throw new AppError(400, b.format === "photo" ? "Send JPG, PNG or WebP photos." : "Send an MP4, MOV or WebM video and JPG, PNG or WebP photos.");
    const maxMb = /^video\//.test(mimeOf(f)) ? 200 : 15;
    if (f.size > maxMb * 1024 * 1024) throw new AppError(400, `Each ${/^video\//.test(mimeOf(f)) ? "video" : "photo"} must be under ${maxMb} MB.`);
  }
  if (b.format !== "photo" && videos.length !== 1) throw new AppError(400, "Send exactly one video.");
  if (b.format === "video" && images.length) throw new AppError(400, "This job asks for a video only.");
  if (b.format !== "video" && images.length !== b.photos) throw new AppError(400, `Send exactly ${b.photos} photo${b.photos === 1 ? "" : "s"}.`);
  const out = [];
  for (const f of list) {
    const type = /^video\//.test(mimeOf(f)) ? "video" : "image";
    const p = await preview().make(type, f);
    if (type === "video" && b.seconds && p.seconds > b.seconds + 2) throw new AppError(400, `Keep the video to ${b.seconds} seconds or less (yours is ${Math.round(p.seconds)}).`);
    const base = `ugc/${task._id}/${job.user_id}/${Date.now()}-${tag}-${out.length + 1}`;
    const key = `${base}-original.${preview().ext(mimeOf(f))}`;
    const previewKey = `${base}-preview.${p.mime === "video/mp4" ? "mp4" : "jpg"}`;
    await store().put(key, { buffer: f.buffer, mimetype: mimeOf(f) });
    await store().putBuffer(previewKey, p.buffer, p.mime);
    out.push({ key, preview_key: previewKey, mime: mimeOf(f), size: f.size, seconds: p.seconds || null, name: String(f.originalname || "").slice(0, 80) });
  }
  return out;
}
async function removeFiles(files) {
  for (const f of files || []) for (const k of [f.key, f.preview_key]) if (k) await store().remove(k).catch((e) => logger.error(e));
}
const previews = async (files) => Promise.all((files || []).map(async (f) => ({ mime: f.mime, seconds: f.seconds, preview: f.preview_key ? await store().link(f.preview_key, 1800) : null })));

/** The creator's next step, in plain words. */
function nextStep(job, task) {
  const b = task.ugc;
  return ({
    applied: "Waiting for the employer to choose creators.",
    awaiting_product: b.handling === "ship" ? (job.product && job.product.shipped_at ? "Confirm when the product arrives." : job.product && job.product.address ? "Waiting for the employer to send the product." : "Give your delivery address so the product can be sent.") : "Buy the product and upload your receipt.",
    concept: job.concept && job.concept.decision === "changes" ? "Update your concept using the employer's notes." : "Send your concept: your hook and what you'll show.",
    concept_review: "The employer is reading your concept.",
    drafting: "Make your draft and upload it.",
    draft_review: "The employer is reviewing your draft.",
    revising: "Make the changes asked for and upload the new draft.",
    final: "Upload the final files.",
    final_review: "The employer is checking your final files.",
    accepted: "Done. You've been paid.",
    dispute: "DailyHustle staff are reviewing this job.",
    resolved: "Closed by DailyHustle staff.",
    declined: "Not selected this time.",
    expired: "Applications closed and you weren't selected.",
    cancelled: "The employer cancelled this job.",
    withdrawn: "You withdrew.",
    released: "Released after the deadline passed.",
  })[job.status] || "";
}

/** Start the delivery clock once the creator has what they need. */
const startWork = (b) => ({ status: "concept", due_at: new Date(Date.now() + b.deliver_days * DAY), late: false });

const svc = {
  isUgc,
  nextStep,

  /* ---------------- Creators ---------------- */

  apply: async (taskId, userIn, body = {}) => {
    const task = await loadTask(taskId);
    if (task.is_archived || task.admin_approval_status !== "approved") throw new AppError(400, "This campaign isn't open yet.");
    if (task.closed_at || task.status === false) throw new AppError(400, "This campaign has closed.");
    if (task.ugc.apply_until && new Date() > task.ugc.apply_until) throw new AppError(400, "Applications for this campaign have closed.");
    if ((task.slots.used || 0) >= task.slots.max) throw new AppError(400, "The employer has hired all the creators they need.");
    const user = await userModel.findById(userIn._id);
    if (!user) throw new AppError(404, "Account not found.");
    await require("./tasks")._checkRequirements(task, task.workflow || workflows.defaultFor(task.category), user);
    let p;
    try { p = U.cleanPitch(body, task.ugc); } catch (m) { throw new AppError(400, String(m)); }
    const existing = await ugcJobModel.findOne({ task_id: task._id, user_id: user._id });
    if (existing && existing.status !== "withdrawn") throw new AppError(400, existing.status === "applied" ? "You've already applied." : "You can't apply to this campaign again.");
    if (existing && existing.hired_at) throw new AppError(400, "You can't apply to this campaign again.");
    const t = await taskModel.findOneAndUpdate({ _id: task._id }, { $inc: { "ugc.applications": 1 }, ...(!task.ugc.apply_until && { $set: { "ugc.apply_until": new Date(Date.now() + task.ugc.apply_days * DAY) } }) }, { new: true });
    const now = new Date();
    const job = await ugcJobModel.findOneAndUpdate(
      { task_id: task._id, user_id: user._id },
      { $set: { ...p, n: t.ugc.applications, status: "applied", applied_at: now, stage_at: now, ended_at: null }, $push: { history: { at: now, by: "creator", what: "Applied" } } },
      { upsert: true, new: true },
    );
    if (t.ugc.applications === 1) toEmployer(task, "First UGC application", `A creator applied to “${task.title}”. Read their pitch and portfolio, then hire.`);
    return { id: String(job._id), status: job.status };
  },

  mine: async (taskId, user) => {
    const task = await loadTask(taskId);
    const job = await ugcJobModel.findOne({ task_id: task._id, user_id: user._id }).lean();
    if (!job) return { job: null, steps: U.STEPS };
    const lastDraft = (job.drafts || [])[job.drafts.length - 1] || null;
    return {
      steps: U.STEPS,
      job: {
        id: String(job._id), status: job.status, next: nextStep(job, task), pitch: job.pitch, due_at: job.due_at, late: job.late,
        product: job.product ? { address: job.product.address || null, shipped_at: job.product.shipped_at, tracking: job.product.tracking, received_at: job.product.received_at, receipt_amount: job.product.receipt_amount, reimbursed: job.product.reimbursed } : null,
        concept: job.concept || null,
        draft: lastDraft ? { at: lastDraft.at, note: lastDraft.note, decision: lastDraft.decision, feedback: lastDraft.feedback, files: await previews(lastDraft.files) } : null,
        revisions_left: Math.max(0, (task.ugc.revisions || 1) - (job.revisions_used || 0)),
        final: job.final && job.final.at ? { at: job.final.at, caption: job.final.caption, post_link: job.final.post_link, raw_link: job.final.raw_link } : null,
        paid: job.paid, licence: job.licence, decline_note: job.decline_note, end_note: job.end_note,
        history: job.history,
      },
    };
  },

  withdraw: async (taskId, user) => {
    const task = await loadTask(taskId);
    const job = await myJob(task, user);
    need(job, ["applied", ...U.HIRED.filter((s) => s !== "final_review")], job.status === "final_review" ? "Your final files are with the employer. Wait for their answer." : "You can't withdraw now.");
    const wasHired = job.status !== "applied";
    await withTx(async (session) => {
      await move(job, job.status, { status: "withdrawn" }, "creator", "Withdrew", session);
      if (wasHired) await freePlace(task, session);
    });
    if (wasHired) toEmployer(task, "A creator withdrew", `A creator you hired for “${task.title}” withdrew. Their place is free: hire someone else from your applicants.`);
    return { ok: true };
  },

  address: async (taskId, user, body) => {
    const task = await loadTask(taskId);
    const job = await myJob(task, user);
    need(job, ["awaiting_product"]);
    if (task.ugc.handling !== "ship") throw new AppError(400, "This campaign doesn't send a product.");
    if (job.product && job.product.shipped_at) throw new AppError(400, "The product has already been sent.");
    let a;
    try { a = U.cleanAddress(body); } catch (m) { throw new AppError(400, String(m)); }
    await ugcJobModel.updateOne({ _id: job._id }, { $set: { "product.address": a.address, "product.phone": a.phone, "product.address_at": a.at }, $push: { history: { at: new Date(), by: "creator", what: "Gave a delivery address" } } });
    toEmployer(task, "Delivery address ready", `A creator on “${task.title}” gave their delivery address. Send the product within ${U.SHIP_DAYS} days and mark it sent.`);
    return { ok: true };
  },

  received: async (taskId, user) => {
    const task = await loadTask(taskId);
    const job = await myJob(task, user);
    need(job, ["awaiting_product"]);
    if (task.ugc.handling !== "ship" || !(job.product && job.product.shipped_at)) throw new AppError(400, "The employer hasn't sent the product yet.");
    await move(job, "awaiting_product", { ...startWork(task.ugc), "product.received_at": new Date() }, "creator", "Received the product");
    return { ok: true };
  },

  receipt: async (taskId, user, { file, amount }) => {
    const task = await loadTask(taskId);
    const job = await myJob(task, user);
    need(job, ["awaiting_product"]);
    if (task.ugc.handling !== "reimburse") throw new AppError(400, "This campaign doesn't pay back purchases.");
    const n = Math.round(Number(amount));
    if (!(n >= 1)) throw new AppError(400, "Enter what you paid.");
    if (!file) throw new AppError(400, "Upload a photo or PDF of your receipt.");
    const mime = String(file.mimetype || "").split(";")[0];
    if (!/^(image\/(jpeg|png|webp)|application\/pdf)$/.test(mime)) throw new AppError(400, "Send the receipt as a JPG, PNG, WebP or PDF.");
    if (file.size > 10 * 1024 * 1024) throw new AppError(400, "The receipt must be under 10 MB.");
    const key = `ugc/${task._id}/${job.user_id}/receipt-${Date.now()}.${preview().ext(mime) === "bin" ? "pdf" : preview().ext(mime)}`;
    await store().put(key, { buffer: file.buffer, mimetype: mime });
    const back = Math.min(n, task.ugc.reimburse_cap);
    await move(job, "awaiting_product", { ...startWork(task.ugc), "product.receipt": { key, mime, size: file.size }, "product.receipt_amount": n, "product.received_at": new Date() }, "creator", `Bought the product (₦${n.toLocaleString("en-NG")}; ₦${back.toLocaleString("en-NG")} paid back on acceptance)`);
    return { ok: true, payback: back };
  },

  concept: async (taskId, user, { text }) => {
    const task = await loadTask(taskId);
    const job = await myJob(task, user);
    need(job, ["concept"]);
    const t = String(text || "").trim().slice(0, 1500);
    if (t.length < 30) throw new AppError(400, "Describe your hook, what you'll show and how you'll get the key messages across.");
    await move(job, "concept", { status: "concept_review", concept: { text: t, at: new Date() } }, "creator", "Sent a concept");
    toEmployer(task, "Concept to approve", `A creator on “${task.title}” sent their concept. Approve it or ask for changes within ${U.CONCEPT_AUTO_DAYS} days, or it's approved automatically.`);
    return { ok: true };
  },

  draft: async (taskId, user, { files, note }) => {
    const task = await loadTask(taskId);
    const job = await myJob(task, user);
    need(job, ["drafting", "revising"], "Send a draft once your concept is approved.");
    const stored = await storeSet(task, job, files, "draft");
    const from = job.status;
    try {
      await move(job, from, { status: "draft_review" }, "creator", from === "revising" ? "Sent a revised draft" : "Sent a draft");
    } catch (e) { await removeFiles(stored); throw e; }
    await ugcJobModel.updateOne({ _id: job._id }, { $push: { drafts: { files: stored, note: String(note || "").trim().slice(0, 500), at: new Date() } } });
    toEmployer(task, from === "revising" ? "Revised draft to review" : "Draft to review", `A creator on “${task.title}” sent a ${from === "revising" ? "revised " : ""}draft. Review it within ${U.DRAFT_AUTO_DAYS} days, or it's approved automatically.`);
    return { ok: true };
  },

  final: async (taskId, user, { files, caption, raw_link, post_link }) => {
    const task = await loadTask(taskId);
    const job = await myJob(task, user);
    need(job, ["final"], "Send your final files once the draft is approved.");
    const b = task.ugc;
    const clean = (v) => { const s = String(v || "").trim(); if (!s) return ""; try { const u = new URL(s); if (u.protocol !== "https:") throw 0; return u.toString(); } catch { throw new AppError(400, "Links must start with https://"); } };
    const raw = clean(raw_link);
    const post = clean(post_link);
    if (b.raw_footage && !raw) throw new AppError(400, "Add a link to your raw footage (Google Drive, Dropbox or similar).");
    if (b.creator_post && !post) throw new AppError(400, "Add the link to your post, labelled as an ad.");
    const stored = await storeSet(task, job, files, "final");
    try {
      await move(job, "final", { status: "final_review", final: { files: stored, caption: String(caption || "").trim().slice(0, 1000), raw_link: raw, post_link: post, at: new Date() } }, "creator", "Sent the final files");
    } catch (e) { await removeFiles(stored); throw e; }
    toEmployer(task, "Final files to accept", `A creator on “${task.title}” sent their final files. Accept them within ${U.FINAL_AUTO_DAYS} days, or they're accepted and paid automatically.`);
    return { ok: true };
  },

  /* ---------------- Employers ---------------- */

  jobs: async (taskId, actor) => {
    const task = await loadTask(taskId);
    ownerOrStaff(task, actor);
    const staff = actor.type === "admin";
    const rows = await ugcJobModel.find({ task_id: task._id }).sort({ n: 1 }).lean();
    const users = await userModel.find({ _id: { $in: rows.map((r) => r.user_id) } }).select("first_name last_name username approval_rate").lean();
    const done = await ugcJobModel.aggregate([{ $match: { user_id: { $in: rows.map((r) => r.user_id) }, status: "accepted" } }, { $group: { _id: "$user_id", n: { $sum: 1 } } }]);
    let ratings = new Map();
    try { ratings = await require("./ratings").workerAverages(rows.map((r) => r.user_id)); } catch (e) { logger.error(e); }
    const out = [];
    for (const j of rows) {
      const u = users.find((x) => String(x._id) === String(j.user_id)) || {};
      const lastDraft = (j.drafts || [])[j.drafts.length - 1] || null;
      const showAddress = task.ugc.handling === "ship" && j.product && j.product.address && ["awaiting_product", "concept"].includes(j.status);
      out.push({
        id: String(j._id), n: j.n, status: j.status, next: nextStep(j, task),
        creator: { id: String(j.user_id), name: [u.first_name, (u.last_name || "").slice(0, 1)].filter(Boolean).join(" ") || u.username || `Creator ${j.n}`, approval_rate: u.approval_rate ?? null, ugc_done: (done.find((d) => String(d._id) === String(j.user_id)) || {}).n || 0, rating: ratings.get(String(j.user_id)) || null },
        pitch: j.pitch, portfolio: j.portfolio, applied_at: j.applied_at, hired_at: j.hired_at, due_at: j.due_at, late: j.late,
        product: j.product ? { address: showAddress || staff ? j.product.address || null : null, phone: showAddress || staff ? j.product.phone || null : null, has_address: !!j.product.address, shipped_at: j.product.shipped_at, tracking: j.product.tracking, received_at: j.product.received_at, receipt_amount: j.product.receipt_amount, receipt: j.product.receipt && j.product.receipt.key ? await store().link(j.product.receipt.key, 900) : null } : null,
        concept: j.concept || null,
        drafts: (j.drafts || []).length,
        draft: lastDraft ? { at: lastDraft.at, note: lastDraft.note, decision: lastDraft.decision, feedback: lastDraft.feedback, files: await previews(lastDraft.files) } : null,
        revisions_left: Math.max(0, (task.ugc.revisions || 1) - (j.revisions_used || 0)),
        final: j.final && j.final.at ? { at: j.final.at, caption: j.final.caption, raw_link: j.final.raw_link, post_link: j.final.post_link, files: await previews(j.final.files) } : null,
        kill_fee: U.killFee(j.status, pay(task)),
        paid: j.paid, licence: j.licence, dispute: j.dispute && j.dispute.at ? j.dispute : null, files_deleted: j.files_deleted,
        history: j.history,
      });
    }
    return {
      brief: { ...((typeof task.toObject === "function" ? task.toObject() : task).ugc || {}), rights_text: U.rightsText(task.ugc), deliverables: U.deliverables(task.ugc) },
      places: { max: task.slots.max, used: task.slots.used || 0 }, pay: pay(task), steps: U.STEPS, jobs: out,
    };
  },

  hire: async (taskId, actor, { job_id }) => {
    const task = await loadTask(taskId);
    ownerOnly(task, actor);
    if (task.closed_at) throw new AppError(400, "This campaign has closed.");
    const job = await loadJob(task, job_id);
    need(job, ["applied"], "Only applicants can be hired.");
    const b = task.ugc;
    const next = ["ship", "reimburse"].includes(b.handling) ? { status: "awaiting_product", due_at: null } : startWork(b);
    await withTx(async (session) => {
      const t = await taskModel.findOneAndUpdate({ _id: task._id, closed_at: null, $expr: { $lt: [{ $ifNull: ["$slots.used", 0] }, "$slots.max"] } }, { $inc: { "slots.used": 1 } }, { session, new: true });
      if (!t) throw new AppError(400, "You've hired all the creators you paid for. Add places or cancel a job first.");
      await move(job, "applied", { ...next, hired_at: new Date() }, "employer", "Hired", session);
    });
    const how = b.handling === "ship" ? "Give your delivery address so the employer can send the product." : b.handling === "reimburse" ? `Buy the product and upload your receipt. Up to ₦${b.reimburse_cap.toLocaleString("en-NG")} is paid back when your work is accepted.` : `Send your concept. You have ${b.deliver_days} days to deliver.`;
    toWorker(job, task, "You're hired!", `You've been hired for “${task.title}”. ${how}`);
    return { ok: true };
  },

  decline: async (taskId, actor, { job_id, note }) => {
    const task = await loadTask(taskId);
    ownerOnly(task, actor);
    const job = await loadJob(task, job_id);
    need(job, ["applied"]);
    const n = String(note || "").trim().slice(0, 300);
    { const bad = contactGuard.problem(n); if (bad) throw new AppError(400, bad); }
    await move(job, "applied", { status: "declined", declined_at: new Date(), decline_note: n }, "employer", "Not selected");
    toWorker(job, task, "Application not selected", `The employer chose other creators for “${task.title}”.${n ? ` Their note: ${n}` : ""}`);
    return { ok: true };
  },

  shipped: async (taskId, actor, { job_id, tracking }) => {
    const task = await loadTask(taskId);
    ownerOnly(task, actor);
    const job = await loadJob(task, job_id);
    need(job, ["awaiting_product"]);
    if (task.ugc.handling !== "ship") throw new AppError(400, "This campaign doesn't send a product.");
    if (!(job.product && job.product.address)) throw new AppError(400, "Wait for the creator's delivery address.");
    const tr = String(tracking || "").trim().slice(0, 120);
    await ugcJobModel.updateOne({ _id: job._id }, { $set: { "product.shipped_at": new Date(), "product.tracking": tr }, $push: { history: { at: new Date(), by: "employer", what: `Sent the product${tr ? ` (${tr})` : ""}` } } });
    toWorker(job, task, "Your product is on its way", `The employer sent the product for “${task.title}”.${tr ? ` Tracking: ${tr}.` : ""} Confirm when it arrives; your ${task.ugc.deliver_days} days start then.`);
    return { ok: true };
  },

  conceptDecision: async (taskId, actor, { job_id, decision, note }) => {
    const task = await loadTask(taskId);
    ownerOnly(task, actor);
    const job = await loadJob(task, job_id);
    need(job, ["concept_review"]);
    const n = String(note || "").trim().slice(0, 800);
    { const bad = contactGuard.problem(n); if (bad) throw new AppError(400, bad); }
    if (decision === "approve") {
      await move(job, "concept_review", { status: "drafting", "concept.decision": "approved", "concept.note": n, "concept.decided_at": new Date() }, "employer", "Approved the concept");
      toWorker(job, task, "Concept approved", `Your concept for “${task.title}” is approved.${n ? ` Note: ${n}` : ""} Make your draft.`);
    } else if (decision === "changes") {
      if (n.length < 5) throw new AppError(400, "Say what should change.");
      await move(job, "concept_review", { status: "concept", "concept.decision": "changes", "concept.note": n, "concept.decided_at": new Date() }, "employer", "Asked for concept changes");
      toWorker(job, task, "Changes to your concept", `The employer asked for changes to your concept for “${task.title}”: ${n}`);
    } else throw new AppError(400, "Approve the concept or ask for changes.");
    return { ok: true };
  },

  draftDecision: async (taskId, actor, { job_id, decision, note }) => {
    const task = await loadTask(taskId);
    ownerOnly(task, actor);
    const job = await loadJob(task, job_id);
    need(job, ["draft_review"]);
    const n = String(note || "").trim().slice(0, 1000);
    { const bad = contactGuard.problem(n); if (bad) throw new AppError(400, bad); }
    const i = job.drafts.length - 1;
    if (decision === "approve") {
      await move(job, "draft_review", { status: "final", [`drafts.${i}.decision`]: "approved", [`drafts.${i}.feedback`]: n, [`drafts.${i}.decided_at`]: new Date() }, "employer", "Approved the draft");
      toWorker(job, task, "Draft approved", `Your draft for “${task.title}” is approved.${n ? ` Note: ${n}` : ""} Upload the final files${task.ugc.creator_post ? " and post it on your account, labelled as an ad" : ""}.`);
    } else if (decision === "revise") {
      if ((job.revisions_used || 0) >= (task.ugc.revisions || 1)) throw new AppError(400, "You've used the revisions included. Approve this draft, or reject the final files if they don't match the brief.");
      if (n.length < 10) throw new AppError(400, "Say exactly what should change, so the creator can fix it in one go.");
      await move(job, "draft_review", { status: "revising", [`drafts.${i}.decision`]: "revise", [`drafts.${i}.feedback`]: n, [`drafts.${i}.decided_at`]: new Date(), revisions_used: (job.revisions_used || 0) + 1, due_at: new Date(Math.max(Date.now() + 3 * DAY, job.due_at ? new Date(job.due_at).getTime() : 0)), late: false }, "employer", "Asked for a revision");
      toWorker(job, task, "Revision requested", `The employer asked for changes to your draft for “${task.title}”: ${n}`);
    } else throw new AppError(400, "Approve the draft or ask for a revision.");
    return { ok: true };
  },

  /** Accept the final files: pay the creator (and the product receipt), issue the licence. */
  accept: async (taskId, actor, { job_id }, auto = false) => {
    const task = await loadTask(taskId);
    if (!auto) ownerOnly(task, actor);
    const job = await loadJob(task, job_id);
    need(job, ["final_review"]);
    const amount = pay(task);
    const back = task.ugc.handling === "reimburse" ? Math.min(job.product?.receipt_amount || 0, task.ugc.reimburse_cap || 0) : 0;
    const lic = U.licence(task.ugc);
    await withTx(async (session) => {
      await move(job, "final_review", { status: "accepted", accepted_at: new Date(), auto_accepted: auto, paid: amount, licence: lic, ...(back && { "product.reimbursed": back }) }, auto ? "system" : "employer", auto ? "Accepted automatically after the review time" : "Accepted the final files", session);
      await payOut(task, job.user_id, amount, "UGC creator pay", session);
      if (back) {
        await payOut(task, job.user_id, back, "UGC product paid back", session);
        await taskModel.updateOne({ _id: task._id }, { $inc: { "ugc.hold.used": back } }, { session });
      }
      await taskModel.updateOne({ _id: task._id }, { $inc: { "slots.submissions": 1, "reward.spent": amount } }, { session });
    });
    toWorker(job, task, "Accepted and paid", `Your work for “${task.title}” was accepted${auto ? " automatically" : ""}. ₦${(amount + back).toLocaleString("en-NG")} is in your wallet. Licence granted: ${lic.text}.`);
    if (auto) toEmployer(task, "Final files accepted automatically", `A creator's final files for “${task.title}” were accepted after ${U.FINAL_AUTO_DAYS} days without an answer. Download them from the campaign.`);
    require("./webhooks").emit(task.advertiser_id, "ugc.accepted", { campaign_id: task._id, job: job.n, amount });
    return { ok: true, paid: amount + back };
  },

  /** Reject the final files: goes to staff, who decide the pay. */
  reject: async (taskId, actor, { job_id, reason }) => {
    const task = await loadTask(taskId);
    ownerOnly(task, actor);
    const job = await loadJob(task, job_id);
    need(job, ["final_review"]);
    const r = String(reason || "").trim().slice(0, 1000);
    if (r.length < 20) throw new AppError(400, "Explain how the final files don't match the brief. DailyHustle staff will check it against the brief and the approved draft.");
    await move(job, "final_review", { status: "dispute", dispute: { reason: r, at: new Date() } }, "employer", "Rejected the final files");
    toWorker(job, task, "Your final files are under review", `The employer says your final files for “${task.title}” don't match the brief. DailyHustle staff will decide. Their reason: ${r}`);
    toStaff("UGC dispute to decide", `An employer rejected a creator's final files on “${task.title}”.`, { task_id: String(task._id), ugc: true });
    return { ok: true };
  },

  /** Cancel a hired creator: they get the kill fee, the rest of the place comes back. */
  cancel: async (taskId, actor, { job_id, reason }) => {
    const task = await loadTask(taskId);
    ownerOnly(task, actor);
    const job = await loadJob(task, job_id);
    need(job, U.HIRED.filter((s) => s !== "final_review"), job.status === "final_review" ? "The final files are in. Accept them, or reject them so staff can decide." : "Only hired creators can be cancelled.");
    const r = String(reason || "").trim().slice(0, 500);
    if (r.length < 5) throw new AppError(400, "Give the creator a reason.");
    const kill = U.killFee(job.status, pay(task));
    const back = task.ugc.handling === "reimburse" ? Math.min(job.product?.receipt_amount || 0, task.ugc.reimburse_cap || 0) : 0;
    const returned = await withTx(async (session) => {
      await move(job, job.status, { status: "cancelled", paid: kill, end_note: r, ...(back && { "product.reimbursed": back }) }, "employer", `Cancelled (kill fee ₦${kill.toLocaleString("en-NG")})`, session);
      await payOut(task, job.user_id, kill, "UGC kill fee", session);
      if (back) {
        await payOut(task, job.user_id, back, "UGC product paid back", session);
        await taskModel.updateOne({ _id: task._id }, { $inc: { "ugc.hold.used": back } }, { session });
      }
      await taskModel.updateOne({ _id: task._id }, { $inc: { "reward.spent": kill } }, { session });
      return refund(task, placeCost(task, pay(task) - kill), `Unused part of a cancelled UGC place: ${task.title}`, session);
    });
    toWorker(job, task, "Job cancelled", `The employer cancelled your job on “${task.title}”: ${r}. You've been paid a kill fee of ₦${(kill + back).toLocaleString("en-NG")}.`);
    return { ok: true, kill_fee: kill, refunded: returned };
  },

  extend: async (taskId, actor, { job_id, days }) => {
    const task = await loadTask(taskId);
    ownerOnly(task, actor);
    const job = await loadJob(task, job_id);
    need(job, U.LATE_STAGES);
    const d = Math.round(Number(days));
    if (!(d >= 1 && d <= 14)) throw new AppError(400, "Extend by 1 to 14 days.");
    const due = new Date(Math.max(Date.now(), job.due_at ? new Date(job.due_at).getTime() : 0) + d * DAY);
    await ugcJobModel.updateOne({ _id: job._id }, { $set: { due_at: due, late: false }, $push: { history: { at: new Date(), by: "employer", what: `Gave ${d} more day${d === 1 ? "" : "s"}` } } });
    toWorker(job, task, "More time", `The employer gave you ${d} more day${d === 1 ? "" : "s"} on “${task.title}”. New deadline: ${due.toDateString()}.`);
    return { ok: true, due_at: due };
  },

  /** After a missed deadline: end the job without pay and free the place. */
  release: async (taskId, actor, { job_id }) => {
    const task = await loadTask(taskId);
    ownerOnly(task, actor);
    const job = await loadJob(task, job_id);
    need(job, U.LATE_STAGES);
    if (!job.late) throw new AppError(400, "You can release a creator only after they miss their deadline. Otherwise cancel (with the kill fee).");
    const back = task.ugc.handling === "reimburse" ? Math.min(job.product?.receipt_amount || 0, task.ugc.reimburse_cap || 0) : 0;
    await withTx(async (session) => {
      await move(job, job.status, { status: "released", ...(back && { "product.reimbursed": back }) }, "employer", "Released after the deadline passed", session);
      // A creator who bought the product is still paid back for it.
      if (back) {
        await payOut(task, job.user_id, back, "UGC product paid back", session);
        await taskModel.updateOne({ _id: task._id }, { $inc: { "ugc.hold.used": back } }, { session });
      }
      await freePlace(task, session);
    });
    toWorker(job, task, "Released from a job", `The deadline on “${task.title}” passed, so the employer released you from the job. There's no pay for it.`);
    return { ok: true };
  },

  download: async (taskId, actor, { job_id }) => {
    const task = await loadTask(taskId);
    ownerOrStaff(task, actor);
    const job = await loadJob(task, job_id);
    if (!(["accepted"].includes(job.status) || (job.status === "resolved" && job.dispute && job.dispute.decision !== "no_pay"))) throw new AppError(403, "The clean files unlock once the work is accepted and paid.");
    if (job.files_deleted) throw new AppError(410, `These files were deleted ${U.KEEP_FILES_DAYS} days after acceptance.`);
    const files = await Promise.all((job.final.files || []).map(async (f, i) => ({ mime: f.mime, download: await store().link(f.key, 3600, `${task.title.slice(0, 40)}-creator-${job.n}-${i + 1}.${f.key.split(".").pop()}`) })));
    return { files, raw_link: job.final.raw_link || null, post_link: job.final.post_link || null, caption: job.final.caption || "", licence: job.licence };
  },

  /* ---------------- Staff ---------------- */

  disputes: async () => {
    const rows = await ugcJobModel.find({ status: "dispute" }).sort({ "dispute.at": 1 }).lean();
    const tasks = await taskModel.find({ _id: { $in: rows.map((r) => r.task_id) } }).select("title advertiser_id reward").lean();
    return rows.map((r) => {
      const t = tasks.find((x) => String(x._id) === String(r.task_id)) || {};
      return { id: String(r._id), task_id: String(r.task_id), title: t.title, pay: t.reward && t.reward.amount_per_worker, n: r.n, reason: r.dispute.reason, at: r.dispute.at };
    });
  },

  /** Staff decide a dispute: pay the creator in full, in part, or not at all; the rest returns to the employer. */
  decideDispute: async (taskId, actor, { job_id, decision, amount, note }) => {
    const task = await loadTask(taskId);
    const job = await loadJob(task, job_id);
    need(job, ["dispute"]);
    const full = pay(task);
    const n = String(note || "").trim().slice(0, 800);
    { const bad = contactGuard.problem(n); if (bad) throw new AppError(400, bad); }
    if (n.length < 10) throw new AppError(400, "Explain the decision; both sides see it.");
    let paid;
    if (decision === "pay_full") paid = full;
    else if (decision === "pay_part") {
      paid = Math.round(Number(amount));
      if (!(paid >= 1 && paid < full)) throw new AppError(400, `A part payment is between ₦1 and ₦${(full - 1).toLocaleString("en-NG")}.`);
    } else if (decision === "no_pay") paid = 0;
    else throw new AppError(400, "Choose pay in full, pay part or no pay.");
    const back = task.ugc.handling === "reimburse" ? Math.min(job.product?.receipt_amount || 0, task.ugc.reimburse_cap || 0) : 0;
    const lic = paid > 0 ? U.licence(task.ugc) : null;
    await withTx(async (session) => {
      await move(job, "dispute", { status: "resolved", paid, ...(lic ? { licence: lic } : {}), "dispute.decision": decision, "dispute.amount": paid, "dispute.note": n, "dispute.decided_at": new Date(), "dispute.decided_by": actor._id, ...(back && { "product.reimbursed": back }) }, "staff", `Dispute decided: ${decision.replace("_", " ")}`, session);
      await payOut(task, job.user_id, paid, "UGC pay after review", session);
      if (back) {
        await payOut(task, job.user_id, back, "UGC product paid back", session);
        await taskModel.updateOne({ _id: task._id }, { $inc: { "ugc.hold.used": back } }, { session });
      }
      await taskModel.updateOne({ _id: task._id }, { $inc: { "reward.spent": paid, ...(paid > 0 && { "slots.submissions": 1 }) } }, { session });
      await refund(task, placeCost(task, full - paid), `UGC dispute settled: ${task.title}`, session);
    });
    const msg = decision === "pay_full" ? "the creator is paid in full" : decision === "pay_part" ? `the creator is paid ₦${paid.toLocaleString("en-NG")}` : "the creator isn't paid";
    toWorker(job, task, "Dispute decided", `DailyHustle staff decided the dispute on “${task.title}”: ${msg}. ${n}`);
    toEmployer(task, "Dispute decided", `DailyHustle staff decided the dispute on “${task.title}”: ${msg}; the rest is back in your wallet. ${n}`);
    return { ok: true, paid };
  },

  /* ---------------- Timers (hourly) ---------------- */

  tick: async (now = new Date()) => {
    const out = { expired: 0, concepts: 0, drafts: 0, accepted: 0, late: 0, addresses: 0, files: 0, settled: 0 };
    // Open the application window when a campaign is approved.
    const fresh = await taskModel.find({ "ugc.template": U.KEY, admin_approval_status: "approved", "ugc.apply_until": null, closed_at: null }).select("_id ugc.apply_days").lean();
    for (const t of fresh) await taskModel.updateOne({ _id: t._id, "ugc.apply_until": null }, { $set: { "ugc.apply_until": new Date(now.getTime() + (t.ugc.apply_days || 5) * DAY) } });

    // Applications left after the window, or on closed or full campaigns.
    const open = await ugcJobModel.find({ status: "applied" }).lean();
    const taskCache = new Map();
    const getTask = async (id) => { if (!taskCache.has(String(id))) taskCache.set(String(id), await taskModel.findById(id)); return taskCache.get(String(id)); };
    for (const j of open) {
      const t = await getTask(j.task_id);
      if (!t) continue;
      const shut = t.closed_at || (t.ugc.apply_until && now > t.ugc.apply_until && (t.slots.used || 0) >= t.slots.max) || (t.ugc.apply_until && now > new Date(new Date(t.ugc.apply_until).getTime() + 7 * DAY));
      if (!shut) continue;
      const r = await ugcJobModel.updateOne({ _id: j._id, status: "applied" }, { $set: { status: "expired", stage_at: now, ended_at: now }, $push: { history: { at: now, by: "system", what: "Applications closed" } } });
      if (r.modifiedCount) { out.expired++; toWorker(j, t, "Application closed", `Applications for “${t.title}” have closed and you weren't selected this time.`); }
    }

    const older = (days) => new Date(now.getTime() - days * DAY);
    // Employer silent: approve the concept, approve the draft, accept the final.
    for (const j of await ugcJobModel.find({ status: "concept_review", stage_at: { $lte: older(U.CONCEPT_AUTO_DAYS) } })) {
      const t = await getTask(j.task_id);
      try { await move(j, "concept_review", { status: "drafting", "concept.decision": "approved", "concept.auto": true, "concept.decided_at": now }, "system", "Concept approved automatically"); out.concepts++; toWorker(j, t, "Concept approved", `Your concept for “${t.title}” was approved automatically. Make your draft.`); } catch (e) { logger.error(e); }
    }
    for (const j of await ugcJobModel.find({ status: "draft_review", stage_at: { $lte: older(U.DRAFT_AUTO_DAYS) } })) {
      const t = await getTask(j.task_id);
      const i = j.drafts.length - 1;
      try { await move(j, "draft_review", { status: "final", [`drafts.${i}.decision`]: "approved", [`drafts.${i}.auto`]: true, [`drafts.${i}.decided_at`]: now }, "system", "Draft approved automatically"); out.drafts++; toWorker(j, t, "Draft approved", `Your draft for “${t.title}” was approved automatically. Upload the final files.`); } catch (e) { logger.error(e); }
    }
    for (const j of await ugcJobModel.find({ status: "final_review", stage_at: { $lte: older(U.FINAL_AUTO_DAYS) } }).select("_id task_id").lean()) {
      try { await svc.accept(j.task_id, { type: "system" }, { job_id: j._id }, true); out.accepted++; } catch (e) { logger.error(e); }
    }
    // Missed deadlines on the creator's turn.
    for (const j of await ugcJobModel.find({ status: { $in: U.LATE_STAGES }, late: false, due_at: { $ne: null, $lte: now } })) {
      const t = await getTask(j.task_id);
      await ugcJobModel.updateOne({ _id: j._id }, { $set: { late: true }, $push: { history: { at: now, by: "system", what: "Missed the deadline" } } });
      out.late++;
      toWorker(j, t, "Deadline passed", `Your deadline on “${t.title}” has passed. Deliver as soon as you can; the employer may give more time or release you.`);
      toEmployer(t, "A creator missed their deadline", `A creator on “${t.title}” missed their deadline. Give them more time, or release them and hire someone else.`);
    }
    // Product not sent within SHIP_DAYS of the address: remind the employer once.
    for (const j of await ugcJobModel.find({ status: "awaiting_product", "product.address_at": { $lte: older(U.SHIP_DAYS) }, "product.shipped_at": null, "history.what": { $ne: "Reminded to send the product" } })) {
      const t = await getTask(j.task_id);
      await ugcJobModel.updateOne({ _id: j._id }, { $push: { history: { at: now, by: "system", what: "Reminded to send the product" } } });
      toEmployer(t, "Send the product", `A creator on “${t.title}” has been waiting ${U.SHIP_DAYS} days for the product. Send it and mark it sent, or cancel the job.`);
    }
    // Data minimisation: addresses and receipts go after the job ends; files after the keep time.
    const ended = await ugcJobModel.find({ status: { $in: U.DONE }, ended_at: { $lte: older(U.ADDRESS_KEEP_DAYS) }, $or: [{ "product.address": { $nin: [null, ""] } }, { "product.phone": { $nin: [null, ""] } }, { "product.receipt.key": { $nin: [null, ""] } }] });
    for (const j of ended) {
      if (j.product && j.product.receipt && j.product.receipt.key) await store().remove(j.product.receipt.key).catch((e) => logger.error(e));
      await ugcJobModel.updateOne({ _id: j._id }, { $unset: { "product.address": 1, "product.phone": 1, "product.receipt": 1 } });
      out.addresses++;
    }
    const stale = await ugcJobModel.find({ files_deleted: false, $or: [{ status: { $in: ["accepted", "resolved"] }, ended_at: { $lte: older(U.KEEP_FILES_DAYS) } }, { status: { $in: ["cancelled", "withdrawn", "released", "declined", "expired"] }, ended_at: { $lte: older(30) } }] });
    for (const j of stale) {
      await removeFiles([...(j.drafts || []).flatMap((d) => d.files || []), ...((j.final && j.final.files) || [])]);
      await ugcJobModel.updateOne({ _id: j._id }, { $set: { files_deleted: true } });
      out.files++;
    }
    // Closed campaigns with nothing running: return the product money not used.
    const closed = await taskModel.find({ "ugc.template": U.KEY, closed_at: { $ne: null }, "ugc.settled_at": null });
    for (const t of closed) {
      const running = await ugcJobModel.countDocuments({ task_id: t._id, status: { $in: [...U.HIRED, "dispute"] } });
      if (running) continue;
      const left = Math.max(0, ((t.ugc.hold && t.ugc.hold.total) || 0) - ((t.ugc.hold && t.ugc.hold.used) || 0) - ((t.ugc.hold && t.ugc.hold.refunded) || 0));
      try {
        await withTx(async (session) => {
          const claimed = await taskModel.findOneAndUpdate({ _id: t._id, "ugc.settled_at": null }, { $set: { "ugc.settled_at": now } }, { session, new: true });
          if (!claimed || !left) return;
          await refund(t, left, `Product money not used: ${t.title}`, session, { "ugc.hold.refunded": left });
        });
        out.settled++;
        if (left) toEmployer(t, "Product money returned", `₦${left.toLocaleString("en-NG")} set aside for creators' purchases on “${t.title}” wasn't used and is back in your wallet.`);
      } catch (e) { logger.error(e); }
    }
    return out;
  },
};

module.exports = svc;
