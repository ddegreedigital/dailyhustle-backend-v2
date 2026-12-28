/**
 * VAT DailyHustle owes the tax office.
 *
 * Employers pay VAT on DailyHustle's fee (not on workers' pay). It goes into
 * the platform wallet with the rest of the campaign money, but it isn't
 * DailyHustle's to spend. Every naira charged splits in a fixed ratio
 * (pricing.extraSlotsCost), so the VAT in an amount is
 *   amount x fee x VAT / (1 + fee x (1 + VAT)),
 * and refunds return VAT in the same ratio.
 * VAT owed = VAT on charges - VAT on refunds - VAT payments confirmed.
 */
const { transactionModel, platformFundingModel } = require("../models");
const pricing = require("../utils/pricing");

const r2 = (n: unknown) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * VAT is counted in the month the money moved (the tax point): when the
 * employer paid for places (launch, top-up, reopen) and, as a minus, when
 * unused places were refunded. Each amount's VAT share uses that campaign's
 * own fee and VAT rates. Money held for UGC product purchases carries no VAT
 * and is left out.
 */
const CHARGE = /^(Task creation: |Added \d+ workers|Topped up with |Reopened and added )/;
const REFUND = /^(Refund for |Refund: campaign not approved|Money kept for open work returned|Unused account opening pay returned|Unused UGC place)/;
const byMonth = async () => {
  const rows = (await transactionModel.aggregate([
    { $match: { status: "success", advertiser_id: { $ne: null }, task_id: { $ne: null }, $or: [{ type: "Debit", description: CHARGE }, { type: "Credit", description: REFUND }] } },
    { $lookup: { from: "tasks", localField: "task_id", foreignField: "_id", as: "t" } },
    { $unwind: "$t" },
    { $match: { "t.is_admin_created": { $ne: true }, "t.reward.vat_rate": { $gt: 0 } } },
    { $project: {
      month: { $dateToString: { format: "%Y-%m", date: "$createdAt", timezone: "Africa/Lagos" } },
      task: "$task_id",
      // A launch also holds UGC product money, which carries no VAT.
      base: { $cond: [
        { $and: [{ $eq: ["$type", "Debit"] }, { $eq: [{ $substrCP: ["$description", 0, 15] }, "Task creation: "] }] },
        { $max: [0, { $subtract: ["$amount", { $ifNull: ["$t.ugc.hold.total", 0] }] }] },
        "$amount",
      ] },
      sign: { $cond: [{ $eq: ["$type", "Debit"] }, 1, -1] },
      fr: { $ifNull: ["$t.reward.fee_rate", pricing.PLATFORM_FEE_RATE] },
      vr: { $divide: [{ $ifNull: ["$t.reward.vat_rate", 0] }, 100] },
    } },
    { $project: { month: 1, task: 1, vat: { $multiply: ["$sign", { $divide: [{ $multiply: ["$base", "$fr", "$vr"] }, { $add: [1, { $multiply: ["$fr", { $add: [1, "$vr"] }] }] }] }] } } },
    { $group: { _id: "$month", vat: { $sum: "$vat" }, tasks: { $addToSet: "$task" } } },
    { $project: { vat: 1, campaigns: { $size: "$tasks" } } },
    { $sort: { _id: -1 } },
  ])) as Array<{ _id: string; campaigns: number; vat: number }>;
  const paid = (await platformFundingModel.aggregate([
    { $match: { kind: "vat_payment", status: "confirmed" } },
    { $group: { _id: "$period", paid: { $sum: "$amount" } } },
  ])) as Array<{ _id: string; paid: number }>;
  const pm = new Map<string, number>((paid || []).map((p) => [p._id, p.paid]));
  const months = (rows || []).map((r) => ({ month: r._id, campaigns: r.campaigns, vat: r2(r.vat), paid: r2(pm.get(r._id) || 0), owed: r2(r.vat - (pm.get(r._id) || 0)) }));
  for (const [m, v] of pm) if (!months.some((x) => x.month === m)) months.push({ month: m, campaigns: 0, vat: 0, paid: r2(v), owed: r2(-v) });
  months.sort((a, b) => (a.month < b.month ? 1 : -1));
  const collected = r2(months.reduce((a, m) => a + m.vat, 0));
  const paidTotal = r2(months.reduce((a, m) => a + m.paid, 0));
  return { months, collected, paid: paidTotal, owed: r2(Math.max(0, collected - paidTotal)) };
};

const owed = async () => (await byMonth()).owed;

module.exports = { byMonth, owed };
