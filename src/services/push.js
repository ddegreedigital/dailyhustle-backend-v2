/**
 * Web push alerts to the installed apps (worker, employer, admin).
 *
 * Off until VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are set (make a pair once
 * with `npx web-push generate-vapid-keys`). VAPID_SUBJECT is a contact,
 * e.g. mailto:support@dailyhustle.fun.
 *
 * Alerts carry a short title, a line of text and a link inside the app; no
 * personal data beyond what the person would see in the app (NDPA).
 */
const webpush = require("web-push");
const { pushSubscriptionModel } = require("../models");
const { AppError } = require("../middleware/error");
const logger = require("../logger");

const enabled = () => Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
let configured = false;
const configure = () => {
  if (configured || !enabled()) return;
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:support@dailyhustle.fun", process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  configured = true;
};

const publicKey = () => ({ enabled: enabled(), key: enabled() ? process.env.VAPID_PUBLIC_KEY : null });

const APPS = { User: "worker", Advertiser: "employer", Admin: "admin" };

const subscribe = async ({ owner, subscription }) => {
  if (!enabled()) throw new AppError(503, "Alerts are not switched on yet.");
  const s = subscription || {};
  const endpoint = String(s.endpoint || "");
  if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000) throw new AppError(400, "That alert subscription isn't valid.");
  if (!s.keys || !s.keys.p256dh || !s.keys.auth) throw new AppError(400, "That alert subscription isn't valid.");
  const type = APPS[owner.type] ? owner.type : "User";
  return pushSubscriptionModel.findOneAndUpdate(
    { endpoint },
    { $set: { owner_id: owner._id, owner_type: type, app: APPS[type], keys: { p256dh: String(s.keys.p256dh), auth: String(s.keys.auth) } } },
    { upsert: true, new: true },
  );
};

const unsubscribe = async ({ owner, endpoint }) => {
  await pushSubscriptionModel.deleteOne({ endpoint: String(endpoint || ""), owner_id: owner._id });
  return { removed: true };
};

// Some alerts (like "new tasks") are limited so phones aren't flooded.
const lastSent = new Map(); // `${owner}:${tag}` -> time
const throttled = (owner, tag, minutes) => {
  if (!tag || !minutes) return false;
  const key = `${owner}:${tag}`;
  const t = lastSent.get(key);
  if (t && Date.now() - t < minutes * 60000) return true;
  lastSent.set(key, Date.now());
  if (lastSent.size > 200000) lastSent.clear();
  return false;
};

/**
 * Send one alert to every device of one person. Never throws: an alert that
 * can't be delivered must not break the action that caused it.
 * @param {string} ownerId user, employer or admin id
 * @param {{title: string, body: string, url?: string, tag?: string}} msg
 * @param {{throttleMinutes?: number}} [opts]
 */
const send = async (ownerId, msg, { throttleMinutes = 0 } = {}) => {
  try {
    if (!enabled() || !ownerId) return { sent: 0 };
    if (throttled(String(ownerId), msg.tag, throttleMinutes)) return { sent: 0, throttled: true };
    configure();
    const subs = await pushSubscriptionModel.find({ owner_id: ownerId }).limit(10).lean();
    const payload = JSON.stringify({
      title: String(msg.title || "DailyHustle").slice(0, 80),
      body: String(msg.body || "").slice(0, 200),
      url: String(msg.url || "/").slice(0, 200),
      ...(msg.tag && { tag: String(msg.tag).slice(0, 40) }),
    });
    let sent = 0;
    for (const s of subs) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, payload, { TTL: 86400 });
        sent++;
        require("./messageLog").record({ channel: "push", template: msg.tag || "alert", to: s.endpoint, owner_id: ownerId, status: "sent" });
        pushSubscriptionModel.updateOne({ _id: s._id }, { $set: { last_ok: new Date() } }).catch((e) => logger.error(e));
      } catch (err) {
        require("./messageLog").record({ channel: "push", template: msg.tag || "alert", to: s.endpoint, owner_id: ownerId, status: "failed", error: err && (err.statusCode || err.message) });
        if (err && (err.statusCode === 404 || err.statusCode === 410)) {
          await pushSubscriptionModel.deleteOne({ _id: s._id });
        } else {
          logger.error(`push failed: ${err && err.statusCode}`);
        }
      }
    }
    return { sent };
  } catch (err) {
    logger.error(err);
    return { sent: 0 };
  }
};

/** Where an in-app notification should open, by template. */
const LINKS = {
  new_task_created: { url: "/dashboard/tasks", tag: "new_task", throttle: 180 },
  submission_approved: { url: "/dashboard/tasks", tag: "reviewed" },
  submission_rejected: { url: "/dashboard/tasks", tag: "reviewed" },
  submission_resubmit: { url: "/dashboard/tasks", tag: "resubmit" },
  referral_earnings: { url: "/dashboard/referrals", tag: "referral" },
  task_resubmitted: { url: "/approvals", tag: "approvals", throttle: 60 },
  broadcast_notification: { url: "/dashboard/notifications", tag: "news", throttle: 60 },
  direct_notification: { url: "/dashboard/notifications" },
};

const fromInApp = (ownerId, template, title, body) => {
  const l = LINKS[template] || { url: "/" };
  return send(ownerId, { title, body, url: l.url, tag: l.tag }, { throttleMinutes: l.throttle || 0 });
};

/** Daily nudge for employers with work waiting. */
const remindReviewers = async () => {
  if (!enabled()) return { reminded: 0 };
  const { taskProofModel } = require("../models");
  const trust = require("./trust");
  const days = await trust.deadlineDays();
  const rows = await taskProofModel.aggregate([
    { $match: { approval_status: "pending", submission_progress: "UPLOADED_PROOF" } },
    { $lookup: { from: "tasks", localField: "task_id", foreignField: "_id", as: "t" } },
    { $unwind: "$t" },
    { $group: { _id: "$t.advertiser_id", n: { $sum: 1 } } },
    { $limit: 5000 },
  ]);
  let reminded = 0;
  for (const r of rows) {
    if (!r._id) continue;
    const res = await send(r._id, {
      title: `${r.n} submission${r.n === 1 ? "" : "s"} waiting`,
      body: `Review today. Work not reviewed within ${days} days is approved and paid automatically.`,
      url: "/approvals",
      tag: "approvals",
    });
    if (res.sent) reminded++;
  }
  return { reminded };
};

module.exports = { enabled, publicKey, subscribe, unsubscribe, send, fromInApp, remindReviewers, LINKS };
