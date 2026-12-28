/**
 * Bundles: launch several campaigns in one checkout (for example a product
 * launch across Instagram, TikTok and an app download). All prices are
 * checked first and the wallet must cover the whole bundle before anything is
 * charged. Each campaign is then created (and charged) on its own; if one
 * fails, the ones already created stay and the rest are reported.
 */
const crypto = require("crypto");
const reviewFlow = require("../utils/reviewFlow");
const pricing = require("../utils/pricing");
const { walletModel, taskModel } = require("../models");
const { AppError } = require("../middleware/error");
const bankTemplate = require("../utils/bankTemplate");
const BUNDLE = require("../utils/bundleKey");
const businessRules = require("../utils/businessAccounts");

const MAX_ITEMS = 6;

const isClosedReview = (it: any) => it && it.category === "Review" && it.review_type === "Closed";
const isAccount = (it: any) => it && it.category === bankTemplate.CATEGORY;
const EMAIL_SIGNUPS = ["Quick Email Sign Up", "Verify Email & Mobile Number", "Forum Sign Up", "Detailed Sign Up"];
const isEmailSignup = (it: any) => it && it.category === "Sign Up" && EMAIL_SIGNUPS.includes(it.sub_category);

const rulesFor = (items: any[], ordered: boolean) => items.map((it, i) => {
  if (i === 0) return null;
  if (businessRules.isBusiness(it.category)) return ordered ? "after" : null;
  if (isClosedReview(it) && isAccount(items[i - 1])) return "own_account";
  if (isClosedReview(it) && isEmailSignup(items[i - 1])) return "own_email";
  return ordered ? "after" : null;
});

const launch = async ({ advertiser_id, items, ordered = false, name = "" }: any, currentUser: any, req: any, taskService: any) => {
  if (!Array.isArray(items) || items.length < 2) throw new AppError(400, "A bundle needs at least 2 campaigns.");
  if (items.length > MAX_ITEMS) throw new AppError(400, `A bundle can have up to ${MAX_ITEMS} campaigns.`);
  const business = items.filter((it: any) => it && businessRules.isBusiness(it.category)).length;
  if (business && business !== items.length) throw new AppError(400, "Business accounts are a bundle of their own. They can only be combined with other business account campaigns.");
  const feeRate = pricing.bundleFeeRate(items.length);
  const quotes = items.map((it: any, i: number) => {
    try {
      let per = it.reward && it.reward.amount_per_worker;
      if (isAccount(it)) per = bankTemplate.maxPerEntry(bankTemplate.forEmployer(it.bank || {}, it.sub_category));
      const workers = it.slots && it.slots.max;
      if (isClosedReview(it) && i === 0) throw "A closed review can't be the first step: put an Account Opening or an email sign-up step before it.";
      if (isClosedReview(it) && !isAccount(items[i - 1]) && !isEmailSignup(items[i - 1])) {
        throw "A closed review can only come straight after an Account Opening or an email sign-up step, so only people who really joined post it.";
      }
      if (isClosedReview(it)) {
        const opts = reviewFlow.tidy(it.closed_review_options);
        const bad = reviewFlow.countProblem(opts.length, workers);
        if (bad) throw bad;
      }
      const nLinks = Array.isArray(it.links) ? it.links.filter((l: { url?: string } | string) => l && (typeof l === "string" || l.url)).length : 1;
      return pricing.quote({ category: it.category, subCategory: it.sub_category, perWorker: per, workers, feeRate, links: nLinks > 1 ? nLinks : 1 });
    } catch (m: any) {
      throw new AppError(400, `Campaign ${i + 1}: ${m.message || m}`);
    }
  });
  const rules = rulesFor(items, ordered === true);
  const chained = rules.some(Boolean);
  const total = pricing.round2(quotes.reduce((a: number, q: any) => a + q.total, 0));
  const separate = pricing.round2(quotes.reduce((a: number, q: any) => a + pricing.extraSlotsCost(q.perWorker, q.workers, q.vat_rate), 0));
  const saving = pricing.round2(separate - total);
  const wallet = await walletModel.findOne({ advertiser_id }).select("balance").lean();
  if (!wallet || wallet.balance < total) throw new AppError(400, `This bundle costs ₦${total.toLocaleString()}. Add money to your wallet first.`);
  const bundle_id = `BND-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const bundleName = String(name || "").replace(/\s+/g, " ").trim().slice(0, 80) || null;
  const created: any[] = [];
  const failed: any[] = [];
  for (let i = 0; i < items.length; i++) {
    try {
      const doc = await taskService.create({ ...items[i], advertiser_id, [BUNDLE]: { id: bundle_id, step: i, rule: rules[i], fee_rate: feeRate, name: bundleName } }, currentUser, req);
      created.push({ index: i, id: doc && doc._id, title: items[i].title });
    } catch (err: any) {
      failed.push({ index: i, title: items[i].title, error: err.message });
      if (chained) break;
    }
  }
  if (chained && failed.length) {
    for (const c of created) {
      try { await taskService.closeCampaign({ id: c.id, advertiser_id, system: true }); } catch { /* reported below */ }
    }
    return { bundle_id, total: 0, created: [], failed, undone: created.length };
  }
  return { bundle_id, total, separate, saving, fee_rate: feeRate, created, failed, ordered: chained };
};

const steps = async (bundle_id: any, advertiser_id: any = null) => {
  if (!/^BND-[0-9A-F]{8}$/.test(String(bundle_id || ""))) throw new AppError(400, "That isn't a bundle number.");
  const q: Record<string, any> = { bundle_id };
  if (advertiser_id) q.advertiser_id = advertiser_id;
  const rows = await taskModel.find(q).select("title category sub_category bundle_step bundle_rule admin_approval_status admin_rejection_reason status closed_at slots reward.amount_per_worker reward.amount reward.fee_rate").sort({ bundle_step: 1 }).lean();
  if (!rows.length) throw new AppError(404, "Bundle not found.");
  const state = (t: any) => (t.admin_approval_status === "rejected" ? "Rejected" : t.closed_at ? "Closed" : t.admin_approval_status === "approved" ? (t.status ? "Live" : "Paused") : "Waiting for approval");
  return {
    bundle_id,
    ordered: rows.some((t: any) => t.bundle_rule),
    fee_rate: rows[0].reward && rows[0].reward.fee_rate,
    total: pricing.round2(rows.reduce((a: number, t: any) => a + Number((t.reward && t.reward.amount) || 0), 0)),
    steps: rows.map((t: any) => ({ id: t._id, step: (t.bundle_step || 0) + 1, title: t.title, category: t.category, sub_category: t.sub_category, after_previous: Boolean(t.bundle_rule), state: state(t), reason: t.admin_rejection_reason || null, workers: t.slots && t.slots.max, used: t.slots && t.slots.used, per_worker: t.reward && t.reward.amount_per_worker })),
  };
};

const list = async (advertiser_id: any, limit = 30) => {
  const rows = await taskModel.find({ advertiser_id, bundle_id: { $ne: null } })
    .select("title bundle_id bundle_name bundle_step bundle_rule admin_approval_status status closed_at slots reward.amount reward.fee_rate createdAt")
    .sort({ createdAt: -1 }).limit(Math.min(600, limit * 6)).lean();
  const by = new Map<string, any[]>();
  for (const t of rows) {
    if (!t.bundle_id) continue;
    if (!by.has(t.bundle_id)) { if (by.size >= limit) continue; by.set(t.bundle_id, []); }
    by.get(t.bundle_id)!.push(t);
  }
  const st = (t: any) => (t.admin_approval_status === "rejected" ? "Rejected" : t.closed_at ? "Closed" : t.admin_approval_status === "approved" ? (t.status ? "Live" : "Paused") : "Waiting for approval");
  return [...by.entries()].map(([bundle_id, ts]) => {
    ts.sort((a, b) => (a.bundle_step || 0) - (b.bundle_step || 0));
    const states = ts.map(st);
    const status = states.includes("Rejected") ? "Not approved" : states.every((x) => x === "Closed") ? "Finished" : states.includes("Waiting for approval") ? "Waiting for approval" : states.includes("Live") ? "Live" : states[0];
    return {
      bundle_id,
      name: ts[0].bundle_name || ts[0].title,
      created_at: ts[0].createdAt,
      ordered: ts.some((t) => t.bundle_rule),
      fee_rate: ts[0].reward && ts[0].reward.fee_rate,
      total: pricing.round2(ts.reduce((a, t) => a + Number((t.reward && t.reward.amount) || 0), 0)),
      workers_done: ts.reduce((a, t) => a + Number((t.slots && t.slots.used) || 0), 0),
      workers: ts.reduce((a, t) => a + Number((t.slots && t.slots.max) || 0), 0),
      status,
      steps: ts.map((t, k) => ({ id: t._id, step: (t.bundle_step ?? k) + 1, title: t.title, state: states[k] })),
    };
  });
};

module.exports = { launch, steps, list, MAX_ITEMS };
