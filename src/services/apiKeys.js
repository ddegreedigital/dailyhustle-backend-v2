/**
 * Employer API keys. A key is shown once at creation ("dh_live_" + 40 hex);
 * only its SHA-256 hash is stored. Each key has scopes and can be revoked.
 */
const crypto = require("crypto");
const mongoose = require("mongoose");
const { apiKeyModel } = require("../models");
const { AppError } = require("../middleware/error");

const SCOPES = ["campaigns:read", "campaigns:write", "submissions:read", "submissions:review"];
const MAX_KEYS = 10;
const hash = (k) => crypto.createHash("sha256").update(String(k)).digest("hex");

const list = async (advertiser_id) => {
  const rows = await apiKeyModel.find({ advertiser_id }).sort({ createdAt: -1 }).lean();
  return rows.map((k) => ({ id: k._id, name: k.name, prefix: k.prefix, scopes: k.scopes, created: k.createdAt, last_used_at: k.last_used_at, revoked: Boolean(k.revoked_at) }));
};

const create = async (advertiser_id, { name, scopes }, actor_id) => {
  const n = String(name || "").trim().slice(0, 60);
  if (!n) throw new AppError(400, "Name the key after where it's used, e.g. \"Shop server\".");
  const sc = [...new Set((Array.isArray(scopes) ? scopes : []).filter((s) => SCOPES.includes(s)))];
  if (!sc.length) throw new AppError(400, "Choose at least one permission.");
  const live = await apiKeyModel.countDocuments({ advertiser_id, revoked_at: null });
  if (live >= MAX_KEYS) throw new AppError(400, `You can have ${MAX_KEYS} active keys. Revoke one first.`);
  const key = `dh_live_${crypto.randomBytes(20).toString("hex")}`;
  await apiKeyModel.create({ advertiser_id, name: n, prefix: key.slice(0, 12), hash: hash(key), scopes: sc, created_by: actor_id });
  return { key, name: n, scopes: sc, note: "Copy this key now. It won't be shown again." };
};

const revoke = async (advertiser_id, id) => {
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Key not found.");
  const d = await apiKeyModel.findOneAndUpdate({ _id: id, advertiser_id, revoked_at: null }, { $set: { revoked_at: new Date() } }, { new: true });
  if (!d) throw new AppError(404, "Key not found or already revoked.");
  return { revoked: true };
};

/** Look up a key from a request. Returns the key record or throws 401. */
const authenticate = async (raw) => {
  const k = String(raw || "").trim();
  if (!/^dh_live_[a-f0-9]{40}$/.test(k)) throw new AppError(401, "Send a valid API key in the x-api-key header.");
  const doc = await apiKeyModel.findOne({ hash: hash(k), revoked_at: null }).lean();
  if (!doc) throw new AppError(401, "This API key is not valid or was revoked.");
  apiKeyModel.updateOne({ _id: doc._id }, { $set: { last_used_at: new Date() } }).catch(() => null);
  return doc;
};

module.exports = { SCOPES, list, create, revoke, authenticate, hash };
