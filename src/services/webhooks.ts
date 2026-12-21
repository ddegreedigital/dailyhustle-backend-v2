/**
 * Employer webhooks: DailyHustle calls the employer's own server when
 * something happens, instead of them asking the API again and again.
 *
 * Each request is a POST of JSON with a signature header:
 *   x-dailyhustle-signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>" with the endpoint secret>
 * A 2xx answer counts as delivered. Otherwise it is retried after 1, 5, 30,
 * 120 and 720 minutes, then marked failed. An endpoint that fails 20 times
 * in a row is switched off. Only public https addresses are called.
 * Payloads carry no worker names or contact details.
 */
const crypto = require("crypto");
const mongoose = require("mongoose");
const { webhookEndpointModel, webhookDeliveryModel } = require("../models");
const { AppError } = require("../middleware/error");
const { assertPublicHttps, safeFetch } = require("../utils/netGuard");
const logger = require("../logger");

const EVENTS = ["submission.received", "submission.reviewed", "campaign.approved", "campaign.rejected", "campaign.closed", "creative.entry_chosen"];
const BACKOFF_MIN = [1, 5, 30, 120, 720];
const MAX_ENDPOINTS = 5;

const sign = (secret, ts, body) => crypto.createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");

const list = async (advertiser_id) => {
  const rows = await webhookEndpointModel.find({ advertiser_id }).sort({ createdAt: -1 }).lean();
  const recent = await webhookDeliveryModel.find({ advertiser_id }).sort({ createdAt: -1 }).limit(20).select("event status attempts response_code last_error createdAt endpoint_id").lean();
  return { endpoints: rows.map((e) => ({ id: e._id, url: e.url, events: e.events, active: e.active, failures_in_row: e.failures_in_row, last_success_at: e.last_success_at, created: e.createdAt })), recent, events: EVENTS };
};

const create = async (advertiser_id, { url, events }) => {
  const u = await assertPublicHttps(url).catch((e) => { throw new AppError(400, e.message); });
  const ev = [...new Set((Array.isArray(events) ? events : []).filter((x) => EVENTS.includes(x)))];
  if (!ev.length) throw new AppError(400, "Choose at least one event.");
  if ((await webhookEndpointModel.countDocuments({ advertiser_id })) >= MAX_ENDPOINTS) throw new AppError(400, `You can have up to ${MAX_ENDPOINTS} webhook addresses.`);
  const secret = `whsec_${crypto.randomBytes(24).toString("hex")}`;
  const doc = await webhookEndpointModel.create({ advertiser_id, url: u.toString(), secret, events: ev });
  return { id: doc._id, url: doc.url, events: ev, secret, note: "Copy the signing secret now. It won't be shown again." };
};

const remove = async (advertiser_id, id) => {
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Webhook not found.");
  const d = await webhookEndpointModel.findOneAndDelete({ _id: id, advertiser_id });
  if (!d) throw new AppError(404, "Webhook not found.");
  return { removed: true };
};

const setActive = async (advertiser_id, id, active) => {
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Webhook not found.");
  const d = await webhookEndpointModel.findOneAndUpdate({ _id: id, advertiser_id }, { $set: { active: Boolean(active), ...(active ? { failures_in_row: 0 } : {}) } }, { new: true });
  if (!d) throw new AppError(404, "Webhook not found.");
  return { active: d.active };
};

/** Queue an event for every matching endpoint. Never throws. */
const emit = (advertiser_id, event, data) => {
  Promise.resolve().then(async () => {
    if (!advertiser_id || !EVENTS.includes(event)) return;
    const eps = await webhookEndpointModel.find({ advertiser_id, active: true, events: event }).select("_id").lean();
    if (!eps.length) return;
    const payload = { id: `evt_${crypto.randomBytes(10).toString("hex")}`, type: event, created: new Date().toISOString(), data };
    await webhookDeliveryModel.insertMany(eps.map((e) => ({ endpoint_id: e._id, advertiser_id, event, payload, next_at: new Date() })));
  }).catch((err) => logger.error(err));
};

const test = async (advertiser_id, id) => {
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Webhook not found.");
  const ep = await webhookEndpointModel.findOne({ _id: id, advertiser_id }).lean();
  if (!ep) throw new AppError(404, "Webhook not found.");
  await webhookDeliveryModel.create({ endpoint_id: ep._id, advertiser_id, event: "test", payload: { id: `evt_test_${Date.now()}`, type: "test", created: new Date().toISOString(), data: { message: "Hello from DailyHustle" } } });
  return { queued: true };
};

/** Deliver what's due (scheduled every minute). Safe on several servers: each delivery is locked. */
const deliverDue = async ({ limit = 50 } = {}) => {
  let sent = 0;
  let failed = 0;
  for (let i = 0; i < limit; i++) {
    const d = await webhookDeliveryModel.findOneAndUpdate(
      { status: "pending", next_at: { $lte: new Date() }, $or: [{ lock: null }, { lock: { $lt: new Date(Date.now() - 5 * 60000) } }] },
      { $set: { lock: new Date() } },
      { new: true, sort: { next_at: 1 } },
    );
    if (!d) break;
    const ep = await webhookEndpointModel.findById(d.endpoint_id).lean();
    if (!ep || !ep.active) {
      await webhookDeliveryModel.updateOne({ _id: d._id }, { $set: { status: "failed", lock: null, last_error: "Webhook removed or switched off" } });
      continue;
    }
    const body = JSON.stringify(d.payload);
    const ts = Math.floor(Date.now() / 1000);
    let code = 0;
    let err = "";
    try {
      const res = await safeFetch(ep.url, { method: "POST", headers: { "content-type": "application/json", "user-agent": "DailyHustle-Webhooks/1", "x-dailyhustle-event": d.event, "x-dailyhustle-signature": `t=${ts},v1=${sign(ep.secret, ts, body)}` }, body }, 10000);
      code = res.status;
      if (code < 200 || code >= 300) err = `Answered ${code}`;
    } catch (e) {
      err = e.name === "AbortError" ? "Timed out after 10 seconds" : String(e.message || e).slice(0, 200);
    }
    const attempts = d.attempts + 1;
    if (!err) {
      sent++;
      await webhookDeliveryModel.updateOne({ _id: d._id }, { $set: { status: "sent", attempts, response_code: code, lock: null, last_error: "" } });
      await webhookEndpointModel.updateOne({ _id: ep._id }, { $set: { failures_in_row: 0, last_success_at: new Date() } });
    } else {
      failed++;
      const done = attempts > BACKOFF_MIN.length;
      await webhookDeliveryModel.updateOne({ _id: d._id }, { $set: { status: done ? "failed" : "pending", attempts, response_code: code || null, last_error: err, lock: null, next_at: new Date(Date.now() + (BACKOFF_MIN[attempts - 1] || 720) * 60000) } });
      const e2 = await webhookEndpointModel.findOneAndUpdate({ _id: ep._id }, { $inc: { failures_in_row: 1 } }, { new: true });
      if (e2 && e2.failures_in_row >= 20) await webhookEndpointModel.updateOne({ _id: ep._id }, { $set: { active: false } });
    }
  }
  return { sent, failed };
};

module.exports = { EVENTS, sign, list, create, remove, setActive, emit, test, deliverDue, BACKOFF_MIN };
