/**
 * Policies and terms library. Each document keeps every published version.
 * Admins with content.manage publish new versions (typed, or uploaded as a
 * text/markdown file read in the browser); anyone can read the current one.
 */
const { legalDocumentModel } = require("../models");
const { AppError } = require("../middleware/error");

// The documents DailyHustle needs. More can be added from the admin app.
const STANDARD = [
  ["terms", "Terms of Service", "Everyone"],
  ["privacy", "Privacy Notice (NDPA)", "Everyone"],
  ["worker-rules", "Worker Rules", "Workers"],
  ["employer-rules", "Employer and Campaign Policy", "Employers"],
  ["payments-refunds", "Payments, Withdrawals and Refunds", "Everyone"],
  ["appeals", "Reviews and Appeals", "Everyone"],
  ["cookies", "Cookie Notice", "Everyone"],
  ["data-retention", "Data Retention Schedule", "Staff"],
];

const slugOk = (s) => /^[a-z0-9][a-z0-9-]{1,58}$/.test(s);

const list = async () => {
  const rows = await legalDocumentModel.find().select("slug title audience current_version updatedAt versions.version versions.published_at versions.note").lean();
  const have = new Set(rows.map((r) => r.slug));
  const missing = STANDARD.filter(([slug]) => !have.has(slug)).map(([slug, title, audience]) => ({ slug, title, audience, current_version: 0, versions: [], missing: true }));
  return [...rows, ...missing].sort((a, b) => a.title.localeCompare(b.title));
};

const get = async ({ slug, version }) => {
  const doc = await legalDocumentModel.findOne({ slug: String(slug || "").toLowerCase() }).lean();
  if (!doc) {
    const std = STANDARD.find(([s]) => s === slug);
    if (std) return { slug, title: std[1], audience: std[2], current_version: 0, body: "", versions: [] };
    throw new AppError(404, "Document not found.");
  }
  const v = Number(version) || doc.current_version;
  const ver = (doc.versions || []).find((x) => x.version === v);
  return { slug: doc.slug, title: doc.title, audience: doc.audience, current_version: doc.current_version, version: v, body: ver ? ver.body : "", published_at: ver && ver.published_at, versions: (doc.versions || []).map((x) => ({ version: x.version, published_at: x.published_at, note: x.note })) };
};

const publish = async ({ slug, title, audience, body, note }, admin) => {
  const s = String(slug || "").trim().toLowerCase();
  if (!slugOk(s)) throw new AppError(400, "Use a short web name: lowercase letters, numbers and dashes.");
  const text = String(body || "").replace(/\r\n/g, "\n").trim();
  if (text.length < 50) throw new AppError(400, "The document is too short to publish.");
  if (text.length > 200000) throw new AppError(400, "The document is too long (200,000 characters at most).");
  if (/<\s*script|javascript:/i.test(text)) throw new AppError(400, "Scripts aren't allowed in documents.");
  const std = STANDARD.find(([x]) => x === s);
  const t = String(title || (std && std[1]) || "").trim().slice(0, 120);
  if (!t) throw new AppError(400, "Give the document a title.");
  const aud = ["Everyone", "Workers", "Employers", "Staff"].includes(audience) ? audience : (std ? std[2] : "Everyone");
  const existing = await legalDocumentModel.findOne({ slug: s }).select("current_version").lean();
  const next = ((existing && existing.current_version) || 0) + 1;
  // Only one publish can take a version number.
  const doc = await legalDocumentModel.findOneAndUpdate(
    { slug: s, current_version: (existing && existing.current_version) || 0 },
    { $set: { title: t, audience: aud, current_version: next }, $push: { versions: { version: next, body: text, note: String(note || "").slice(0, 300), published_by: admin._id } } },
    { upsert: !existing, new: true },
  );
  if (!doc) throw new AppError(409, "Someone published this document at the same moment. Reload and try again.");
  return { slug: s, version: next };
};

/** Public: current version of a document meant for workers or employers. */
const publicGet = async ({ slug }) => {
  const d = await get({ slug, version: null });
  if (d.audience === "Staff" || !d.current_version) throw new AppError(404, "Document not found.");
  return { slug: d.slug, title: d.title, version: d.version, published_at: d.published_at, body: d.body };
};

module.exports = { STANDARD, list, get, publish, publicGet };
