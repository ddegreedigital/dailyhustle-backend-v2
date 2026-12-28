/**
 * Platform builder: admins pause or add campaign types, change task types
 * and minimum pay, and change each type's default workflow, without a code
 * release. Changes are stored in the database and loaded into memory on every
 * server (at start-up, after a change, and every 5 minutes).
 */
const { catalogEntryModel, settingModel } = require("../models");
const spendRules = require("../utils/spendRules");
const pricing = require("../utils/pricing");
const workflows = require("../utils/workflows");
const { AppError } = require("../middleware/error");
const logger = require("../logger");

const MIN_PRICE = 1;
const MAX_PRICE = 1000000;

const load = async () => {
  try {
    const rows = await catalogEntryModel.find().lean();
    const price: Record<string, any> = {};
    const wf: Record<string, any> = {};
    for (const r of rows) {
      price[r.category] = {
        active: r.active !== false,
        types: Object.fromEntries((r.types || []).map((t: any) => [t.name, { min: t.min, active: t.active !== false }])),
      };
      if (r.workflow) wf[r.category] = r.workflow;
    }
    pricing.setOverrides(price);
    workflows.setOverrides(wf);
    // VAT rate (charged on top of the platform fee) from Settings.
    const st = await settingModel.findOne().select("vat_pct bundle_fee_2 bundle_fee_3 second_approval_over hold_first hold_days fast_entries hold_campaigns_first referral_pct referral_days referral_cap link_reward welcome_bonus welcome_after promo_cap_pct bonus_tiers").lean();
    if (st && Number.isFinite(st.vat_pct)) pricing.setVatPct(st.vat_pct);
    if (st) pricing.setBundleFeeRates(st.bundle_fee_2, st.bundle_fee_3);
    if (st) spendRules.set(st);
    if (st) require("../utils/incentives").set(st);
    return { loaded: rows.length };
  } catch (err) {
    logger.error(err);
    return { loaded: 0 };
  }
};

const list = async () => {
  const rows = await catalogEntryModel.find().select("category updatedAt updated_by history").populate("updated_by", "first_name last_name").lean();
  const meta = new Map<string, any>(rows.map((r: any) => [r.category, r]));
  return pricing.catalogView().map((c: any) => ({
    ...c,
    workflow: workflows.defaultFor(c.category),
    updated_at: meta.get(c.category)?.updatedAt || null,
    updated_by: meta.get(c.category)?.updated_by || null,
    special: workflows.isSpecial(c.category),
    history: (meta.get(c.category)?.history || []).slice(0, 20),
  }));
};

const save = async ({ category, active, types, workflow, note }: any, admin: any) => {
  const name = String(category || "").trim().slice(0, 80);
  if (!name) throw new AppError(400, "Give the campaign type a name.");
  if (!Array.isArray(types) || !types.length) throw new AppError(400, "Add at least one task type.");
  const seen = new Set<string>();
  const clean = types.map((t: any, i: number) => {
    const n = String((t && t.name) || "").trim().slice(0, 120);
    const min = Math.round(Number(t && t.min) * 100) / 100;
    if (!n) throw new AppError(400, `Task type ${i + 1} needs a name.`);
    if (seen.has(n.toLowerCase())) throw new AppError(400, `"${n}" is listed twice.`);
    seen.add(n.toLowerCase());
    if (!(min >= MIN_PRICE && min <= MAX_PRICE)) throw new AppError(400, `Minimum pay for "${n}" must be between ₦${MIN_PRICE} and ₦${MAX_PRICE.toLocaleString()}.`);
    return { name: n, min, active: t.active !== false };
  });
  const builtIn = pricing.PRICES[name] || {};
  for (const b of Object.keys(builtIn)) {
    if (!clean.some((t: any) => t.name === b)) clean.push({ name: b, min: builtIn[b], active: false });
  }
  if (!clean.some((t: any) => t.active) && active !== false) throw new AppError(400, "Switch on at least one task type, or pause the whole campaign type.");
  let wf = null;
  if (workflow && typeof workflow === "object") {
    wf = workflows.resolve(name, workflow, { admin: true });
  }
  const before = new Map<string, any>(((pricing.catalogView().find((c: any) => c.category === name) || {}).types || []).map((t: any) => [t.name, t]));
  const changes = clean.map((t: any) => {
    const b = before.get(t.name);
    if (!b) return { name: t.name, from: null, to: t.min, was_on: false, now_on: t.active };
    if (b.min === t.min && (b.active !== false) === t.active) return null;
    return { name: t.name, from: b.min, to: t.min, was_on: b.active !== false, now_on: t.active };
  }).filter(Boolean);
  const entry = changes.length ? { at: new Date(), by: admin._id, by_name: [admin.first_name, admin.last_name].filter(Boolean).join(" ") || admin.email || "Admin", note: String(note || "").slice(0, 200), changes } : null;
  const doc = await catalogEntryModel.findOneAndUpdate(
    { category: name },
    { $set: { active: active !== false, types: clean, ...(wf ? { workflow: wf } : {}), updated_by: admin._id }, ...(entry && { $push: { history: { $each: [entry], $position: 0, $slice: 50 } } }) },
    { upsert: true, new: true },
  );
  await load();
  return doc;
};

const reset = async ({ category }: any) => {
  const name = String(category || "");
  if (!pricing.PRICES[name]) throw new AppError(400, "Only built-in campaign types can be reset. Pause this one instead.");
  await catalogEntryModel.deleteOne({ category: name });
  await load();
  return { reset: true };
};

const fees = async () => {
  const st = await settingModel.findOne().select("fee_history").lean();
  return { platform_fee: pricing.PLATFORM_FEE_RATE, vat_pct: pricing.vatPct(), bundle_fee_2: pricing.bundleFeeRate(2), bundle_fee_3: pricing.bundleFeeRate(3), ...spendRules.get(), incentives: require("../utils/incentives").get(), history: ((st && st.fee_history) || []).slice(0, 20) };
};

const saveFees = async (input: any, admin: any) => {
  const { vat_pct } = input || {};
  const now = await fees();
  const set: Record<string, any> = {};
  const log: any[] = [];
  const who = [admin.first_name, admin.last_name].filter(Boolean).join(" ") || admin.email || "Admin";
  if (typeof vat_pct !== "undefined") {
    const v = Number(vat_pct);
    if (!(Number.isFinite(v) && v >= 0 && v <= 25)) throw new AppError(400, "VAT must be between 0% and 25%.");
    if (v !== now.vat_pct) { set.vat_pct = v; log.push({ at: new Date(), by_name: who, field: "VAT %", from: now.vat_pct, to: v }); }
  }
  for (const [k, n] of [["bundle_fee_2", "Bundle fee, 2 campaigns"], ["bundle_fee_3", "Bundle fee, 3 or more"]]) {
    if (typeof input[k] === "undefined") continue;
    const r = Number(input[k]);
    if (!(Number.isFinite(r) && r >= 0 && r <= pricing.PLATFORM_FEE_RATE)) throw new AppError(400, `${n} must be between 0% and ${Math.round(pricing.PLATFORM_FEE_RATE * 100)}% (the normal fee).`);
    if (r !== now[k]) { set[k] = r; log.push({ at: new Date(), by_name: who, field: n, from: now[k], to: r }); }
  }
  const SPEND: Record<string, string> = { second_approval_over: "Second approval over (₦)", hold_first: "Entries held for new workers", hold_days: "Days a payout is held", fast_entries: "Entries in 10 minutes before a flag", hold_campaigns_first: "Campaign payouts held for new workers" };
  // Worker incentives (utils/incentives.ts), each change logged.
  const inc = require("../utils/incentives");
  const nowInc = now.incentives || inc.get();
  const src = (input && input.incentives) || {};
  for (const [k, lim] of Object.entries(inc.LIMITS) as Array<[string, [number, number, string]]>) {
    if (typeof src[k] === "undefined" || src[k] === null || src[k] === "") continue;
    let r;
    try { r = inc.check(k, src[k]); } catch (m) { throw new AppError(400, String(m)); }
    if (r !== nowInc[k]) { set[k] = r; log.push({ at: new Date(), by_name: who, field: lim[2], from: nowInc[k], to: r }); }
  }
  if (Array.isArray(src.bonus_tiers)) {
    const t = inc.cleanTiers(src.bonus_tiers);
    if (!t.length) throw new AppError(400, "Give at least one earning bonus tier: a target of ₦100 to ₦1,000,000 and 0.1% to 20%.");
    if (JSON.stringify(t) !== JSON.stringify(nowInc.bonus_tiers)) { set.bonus_tiers = t; log.push({ at: new Date(), by_name: who, field: "Earning bonus tiers", from: JSON.stringify(nowInc.bonus_tiers), to: JSON.stringify(t) }); }
  }
  for (const [k, n] of Object.entries(SPEND)) {
    if (typeof input[k] === "undefined" || input[k] === null || input[k] === "") continue;
    let r;
    try { r = spendRules.check(k, input[k]); } catch (m) { throw new AppError(400, String(m)); }
    if (r !== now[k]) { set[k] = r; log.push({ at: new Date(), by_name: who, field: n, from: now[k], to: r }); }
  }
  const two = typeof set.bundle_fee_2 === "number" ? set.bundle_fee_2 : now.bundle_fee_2;
  const three = typeof set.bundle_fee_3 === "number" ? set.bundle_fee_3 : now.bundle_fee_3;
  if (three > two) throw new AppError(400, "The fee for 3 or more campaigns can't be higher than the fee for 2.");
  if (!log.length) return fees();
  await settingModel.findOneAndUpdate({}, { $set: set, $push: { fee_history: { $each: log, $position: 0, $slice: 50 } } }, { upsert: true, new: true });
  await load();
  return fees();
};

const saveMany = async ({ changes, note }: any, admin: any) => {
  const list = Array.isArray(changes) ? changes.slice(0, 500) : [];
  if (!list.length) throw new AppError(400, "Nothing to change.");
  const view = pricing.catalogView();
  const by = new Map<string, any[]>();
  for (const c of list) {
    const cat = view.find((x: any) => x.category === c.category);
    if (!cat) throw new AppError(400, `Unknown campaign type: ${c.category}`);
    if (!cat.types.some((t: any) => t.name === c.name)) throw new AppError(400, `Unknown task type: ${c.name} (${c.category})`);
    if (!by.has(c.category)) by.set(c.category, cat.types.map((t: any) => ({ name: t.name, min: t.min, active: t.active })));
    const t = by.get(c.category)!.find((x: any) => x.name === c.name);
    if (typeof c.min !== "undefined") t.min = Number(c.min);
    if (typeof c.active !== "undefined") t.active = c.active !== false;
  }
  const saved: string[] = [];
  for (const [category, types] of by) {
    const cat = view.find((x: any) => x.category === category);
    await save({ category, active: cat.active, types, note }, admin);
    saved.push(category);
  }
  return { saved };
};

module.exports = { load, list, save, reset, fees, saveFees, saveMany };
