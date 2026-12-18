/**
 * Platform builder: admins pause or add campaign types, change task types
 * and minimum pay, and change each type's default workflow, without a code
 * release. Changes are stored in the database and loaded into memory on every
 * server (at start-up, after a change, and every 5 minutes).
 */
const { catalogEntryModel, settingModel } = require("../models");
const pricing = require("../utils/pricing");
const workflows = require("../utils/workflows");
const { AppError } = require("../middleware/error");
const logger = require("../logger");

const MIN_PRICE = 1;
const MAX_PRICE = 1000000;

const load = async () => {
  try {
    const rows = await catalogEntryModel.find().lean();
    const price = {};
    const wf = {};
    for (const r of rows) {
      price[r.category] = {
        active: r.active !== false,
        types: Object.fromEntries((r.types || []).map((t) => [t.name, { min: t.min, active: t.active !== false }])),
      };
      if (r.workflow) wf[r.category] = r.workflow;
    }
    pricing.setOverrides(price);
    workflows.setOverrides(wf);
    // VAT rate (charged on top of the platform fee) from Settings.
    const st = await settingModel.findOne().select("vat_pct").lean();
    if (st && Number.isFinite(st.vat_pct)) pricing.setVatPct(st.vat_pct);
    return { loaded: rows.length };
  } catch (err) {
    logger.error(err);
    return { loaded: 0 };
  }
};

const list = async () => {
  const rows = await catalogEntryModel.find().select("category updatedAt updated_by").populate("updated_by", "first_name last_name").lean();
  const meta = new Map<string, { updatedAt?: unknown; updated_by?: unknown }>(rows.map((r) => [r.category, r]));
  return pricing.catalogView().map((c) => ({
    ...c,
    workflow: workflows.defaultFor(c.category),
    updated_at: meta.get(c.category)?.updatedAt || null,
    updated_by: meta.get(c.category)?.updated_by || null,
  }));
};

/**
 * Save one campaign type. `types` is the full list wanted: name, min, active.
 * Built-in task types can be paused or repriced, not deleted (live campaigns
 * may use them); new ones can be added and removed.
 */
const save = async ({ category, active, types, workflow }, admin) => {
  const name = String(category || "").trim().slice(0, 80);
  if (!name) throw new AppError(400, "Give the campaign type a name.");
  if (!Array.isArray(types) || !types.length) throw new AppError(400, "Add at least one task type.");
  const seen = new Set();
  const clean = types.map((t, i) => {
    const n = String(t && t.name || "").trim().slice(0, 120);
    const min = Math.round(Number(t && t.min) * 100) / 100;
    if (!n) throw new AppError(400, `Task type ${i + 1} needs a name.`);
    if (seen.has(n.toLowerCase())) throw new AppError(400, `"${n}" is listed twice.`);
    seen.add(n.toLowerCase());
    if (!(min >= MIN_PRICE && min <= MAX_PRICE)) throw new AppError(400, `Minimum pay for "${n}" must be between ₦${MIN_PRICE} and ₦${MAX_PRICE.toLocaleString()}.`);
    return { name: n, min, active: t.active !== false };
  });
  const builtIn = pricing.PRICES[name] || {};
  for (const b of Object.keys(builtIn)) {
    if (!clean.some((t) => t.name === b)) clean.push({ name: b, min: builtIn[b], active: false });
  }
  if (!clean.some((t) => t.active) && active !== false) throw new AppError(400, "Switch on at least one task type, or pause the whole campaign type.");
  let wf = null;
  if (workflow && typeof workflow === "object") {
    // Same checks as a campaign's own workflow; the admin may set any rule.
    wf = workflows.resolve(name, workflow, { admin: true });
  }
  const doc = await catalogEntryModel.findOneAndUpdate(
    { category: name },
    { $set: { active: active !== false, types: clean, ...(wf ? { workflow: wf } : {}), updated_by: admin._id } },
    { upsert: true, new: true },
  );
  await load();
  return doc;
};

/** Back to the built-in settings for a type (only for built-in types). */
const reset = async ({ category }) => {
  const name = String(category || "");
  if (!pricing.PRICES[name]) throw new AppError(400, "Only built-in campaign types can be reset. Pause this one instead.");
  await catalogEntryModel.deleteOne({ category: name });
  await load();
  return { reset: true };
};

module.exports = { load, list, save, reset };
