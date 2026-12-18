/**
 * Bundles: launch several campaigns in one checkout (for example a product
 * launch across Instagram, TikTok and an app download). All prices are
 * checked first and the wallet must cover the whole bundle before anything is
 * charged. Each campaign is then created (and charged) on its own; if one
 * fails, the ones already created stay and the rest are reported.
 */
const crypto = require("crypto");
const pricing = require("../utils/pricing");
const { walletModel } = require("../models");
const { AppError } = require("../middleware/error");
const bankTemplate = require("../utils/bankTemplate");
const BUNDLE = require("../utils/bundleKey");

const MAX_ITEMS = 6;

const isClosedReview = (it) => it && it.category === "Review" && it.review_type === "Closed";
const isAccount = (it) => it && it.category === bankTemplate.CATEGORY;
// Sign-ups that collect an email (not KYC or deposit sign-ups).
const EMAIL_SIGNUPS = ["Quick Email Sign Up", "Verify Email & Mobile Number", "Forum Sign Up", "Detailed Sign Up"];
const isEmailSignup = (it) => it && it.category === "Sign Up" && EMAIL_SIGNUPS.includes(it.sub_category);

/**
 * Step rules. "after": the worker must have sent the step before.
 * "own_account": a closed review right after Account Opening opens only once
 * the worker's own account (in their own verified name) is confirmed by the
 * provider, so the review comes from a real customer.
 */
const rulesFor = (items, ordered) => items.map((it, i) => {
  if (i === 0) return null;
  if (isClosedReview(it) && isAccount(items[i - 1])) return "own_account";
  if (isClosedReview(it) && isEmailSignup(items[i - 1])) return "own_email";
  return ordered ? "after" : null;
});

const launch = async ({ advertiser_id, items, ordered = false }, currentUser, req, taskService) => {
  if (!Array.isArray(items) || items.length < 2) throw new AppError(400, "A bundle needs at least 2 campaigns.");
  if (items.length > MAX_ITEMS) throw new AppError(400, `A bundle can have up to ${MAX_ITEMS} campaigns.`);
  const quotes = items.map((it, i) => {
    try {
      let per = it.reward && it.reward.amount_per_worker;
      // Account Opening: the price is the most one customer can earn.
      if (isAccount(it)) per = bankTemplate.maxPerEntry(bankTemplate.forEmployer(it.bank || {}, it.sub_category));
      const workers = it.slots && it.slots.max;
      if (isClosedReview(it) && i === 0) throw "A closed review can't be the first step: put an Account Opening or an email sign-up step before it.";
      if (isClosedReview(it) && !isAccount(items[i - 1]) && !isEmailSignup(items[i - 1])) {
        throw "A closed review can only come straight after an Account Opening or an email sign-up step, so only people who really joined post it.";
      }
      if (isClosedReview(it)) {
        const opts = Array.isArray(it.closed_review_options) ? it.closed_review_options.filter((o) => String(o || "").trim()) : [];
        if (opts.length < Number(workers)) throw `A closed review needs one review text per worker: ${workers} needed, ${opts.length} given.`;
      }
      return pricing.quote({ category: it.category, subCategory: it.sub_category, perWorker: per, workers });
    } catch (m) {
      throw new AppError(400, `Campaign ${i + 1}: ${m.message || m}`);
    }
  });
  const rules = rulesFor(items, ordered === true);
  const chained = rules.some(Boolean);
  const total = pricing.round2(quotes.reduce((a, q) => a + q.total, 0));
  const wallet = await walletModel.findOne({ advertiser_id }).select("balance").lean();
  if (!wallet || wallet.balance < total) throw new AppError(400, `This bundle costs ₦${total.toLocaleString()}. Add money to your wallet first.`);
  const bundle_id = `BND-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const created = [];
  const failed = [];
  for (let i = 0; i < items.length; i++) {
    try {
      const doc = await taskService.create({ ...items[i], advertiser_id, [BUNDLE]: { id: bundle_id, step: i, rule: rules[i] } }, currentUser, req);
      created.push({ index: i, id: doc && doc._id, title: items[i].title });
    } catch (err) {
      failed.push({ index: i, title: items[i].title, error: err.message });
      // Steps done in order only work with every step present: undo the rest.
      if (chained) break;
    }
  }
  if (chained && failed.length) {
    for (const c of created) {
      try { await taskService.closeCampaign({ id: c.id, advertiser_id, system: true }); } catch { /* reported below */ }
    }
    return { bundle_id, total: 0, created: [], failed, undone: created.length };
  }
  return { bundle_id, total, created, failed, ordered: chained };
};

module.exports = { launch, MAX_ITEMS };
