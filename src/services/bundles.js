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

const MAX_ITEMS = 6;

const launch = async ({ advertiser_id, items }, currentUser, req, taskService) => {
  if (!Array.isArray(items) || items.length < 2) throw new AppError(400, "A bundle needs at least 2 campaigns.");
  if (items.length > MAX_ITEMS) throw new AppError(400, `A bundle can have up to ${MAX_ITEMS} campaigns.`);
  const quotes = items.map((it, i) => {
    try {
      return pricing.quote({ category: it.category, subCategory: it.sub_category, perWorker: it.reward && it.reward.amount_per_worker, workers: it.slots && it.slots.max });
    } catch (m) {
      throw new AppError(400, `Campaign ${i + 1}: ${m}`);
    }
  });
  const total = pricing.round2(quotes.reduce((a, q) => a + q.total, 0));
  const wallet = await walletModel.findOne({ advertiser_id }).select("balance").lean();
  if (!wallet || wallet.balance < total) throw new AppError(400, `This bundle costs ₦${total.toLocaleString()}. Add money to your wallet first.`);
  const bundle_id = `BND-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const created = [];
  const failed = [];
  for (let i = 0; i < items.length; i++) {
    try {
      const doc = await taskService.create({ ...items[i], advertiser_id, bundle_id }, currentUser, req);
      created.push({ index: i, id: doc && doc._id, title: items[i].title });
    } catch (err) {
      failed.push({ index: i, title: items[i].title, error: err.message });
    }
  }
  return { bundle_id, total, created, failed };
};

module.exports = { launch, MAX_ITEMS };
