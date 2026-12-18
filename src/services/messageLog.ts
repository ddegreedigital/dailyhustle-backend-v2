/**
 * Records each email, SMS and push alert and whether it went. Never throws.
 * Addresses are masked before they are stored.
 */
const logger = require("../logger");

const mask = (to) => {
  const s = String(to || "");
  if (!s) return "";
  if (s.includes("@")) {
    const [u, d] = s.split("@");
    return `${u.slice(0, 2)}***@${d}`;
  }
  if (/^\+?\d[\d\s-]{6,}$/.test(s)) return `${s.slice(0, 4)}•••${s.slice(-3)}`;
  if (/^https?:\/\//.test(s)) return new URL(s).host;
  return s.slice(0, 40);
};

const record = (entry) => {
  try {
    const { messageLogModel } = require("../models");
    if (!messageLogModel || !messageLogModel.create) return;
    Promise.resolve(messageLogModel.create({
      channel: entry.channel,
      template: String(entry.template || "").slice(0, 80),
      to: mask(entry.to),
      ...(entry.owner_id && { owner_id: entry.owner_id }),
      status: entry.status,
      ...(entry.error && { error: String(entry.error).slice(0, 300) }),
    })).catch((e) => logger.error(e));
  } catch (err) {
    logger.error(err);
  }
};

const list = async ({ channel, status, template, page = 1, limit = 50 }: { channel?: string; status?: string; template?: string; page?: number | string; limit?: number | string } = {}) => {
  const { messageLogModel } = require("../models");
  const q: Record<string, unknown> = {};
  if (["email", "sms", "push"].includes(channel)) q.channel = channel;
  if (["sent", "failed", "skipped"].includes(status)) q.status = status;
  if (template) q.template = String(template).slice(0, 80);
  const lim = Math.min(200, Math.max(1, Number(limit) || 50));
  const skip = (Math.max(1, Number(page) || 1) - 1) * lim;
  const [rows, total, failed24h] = await Promise.all([
    messageLogModel.find(q).sort({ createdAt: -1 }).skip(skip).limit(lim).lean(),
    messageLogModel.countDocuments(q),
    messageLogModel.countDocuments({ status: "failed", createdAt: { $gte: new Date(Date.now() - 86400000) } }),
  ]);
  return { rows, total, failed_last_24h: failed24h };
};

module.exports = { record, list, mask };
