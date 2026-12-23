/**
 * Saved drafts: "continue where you stopped" for workers, employers and admins.
 * Each person sees only their own drafts. Saving again replaces the draft and
 * pushes its expiry back 30 days. Sensitive fields are dropped before saving
 * (NDPA data minimisation; OWASP ASVS V8.3): passwords, one-time codes, card
 * and bank numbers, BVN, NIN, PINs and tokens never reach a draft.
 */
const { AppError } = require("../middleware/error");
const models = require("../models");
const draftModel = new Proxy({}, { get: (_: any, k: string | symbol) => models.draftModel[k] });

const KIND = /^[a-z][a-z0-9_.:-]{1,39}$/;
const MAX_BYTES = 200 * 1024;
const BLOCKED = /password|passcode|^pass$|otp|one.?time|^pin$|_pin$|^pin_|cvv|cvc|card.?(no|num)|account.?(no|num)|routing|bvn|^nin$|_nin$|^nin_|token|secret|api.?key|identification|id.?number|passport|driv(er|ing).?licen|kyc/i;

const SKIP = Symbol("skip");
/** Copy of data without sensitive keys, files or functions; deep but bounded. */
function clean(value: any, depth = 0): any {
  if (depth > 8) return SKIP;
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") return value.length > 20000 ? value.slice(0, 20000) : value;
  if (Array.isArray(value)) return value.slice(0, 5000).map((v) => clean(v, depth + 1)).filter((v) => v !== SKIP);
  if (typeof value === "object") {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      if (k.startsWith("$") || k.includes(".") || BLOCKED.test(k)) continue;
      const c = clean(v, depth + 1);
      if (c !== SKIP) out[k] = c;
    }
    return out;
  }
  return SKIP;
}

const owner = (type: string, id: any) => ({ owner_type: type, owner_id: id });
const checkKind = (kind: any) => { if (!KIND.test(String(kind || ""))) throw new AppError(400, "Unknown draft kind."); };
const checkKey = (key: any) => String(key || "default").slice(0, 80);

async function save(type: string, id: any, { kind, key, title, step, route, data }: any) {
  checkKind(kind);
  const c = clean(data || {});
  const safe = c === SKIP ? {} : c;
  if (Buffer.byteLength(JSON.stringify(safe)) > MAX_BYTES) throw new AppError(413, "This draft is too large to save. Upload big lists as a file instead.");
  const doc = await draftModel.findOneAndUpdate(
    { ...owner(type, id), kind, key: checkKey(key) },
    { $set: { title: String(title || "").slice(0, 120), step: Number(step) || 0, route: String(route || "").slice(0, 200), data: safe, expires_at: new Date(Date.now() + draftModel.DAYS * 86400000) } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  ).lean();
  return { kind: doc.kind, key: doc.key, title: doc.title, step: doc.step, route: doc.route, updatedAt: doc.updatedAt, expires_at: doc.expires_at };
}

async function list(type: string, id: any, kind?: any) {
  const q: Record<string, any> = owner(type, id);
  if (kind) { checkKind(kind); q.kind = kind; }
  return draftModel.find({ ...q, expires_at: { $gt: new Date() } }).sort({ updatedAt: -1 }).limit(50).select("kind key title step route data updatedAt expires_at -_id").lean();
}

async function remove(type: string, id: any, kind: any, key?: any) {
  checkKind(kind);
  const r = await draftModel.deleteOne({ ...owner(type, id), kind, key: checkKey(key) });
  return { deleted: r.deletedCount || 0 };
}

const removeAllFor = (type: string, id: any) => draftModel.deleteMany(owner(type, id));

module.exports = { save, list, remove, removeAllFor, clean };
