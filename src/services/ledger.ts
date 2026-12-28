/**
 * Money ledger for Finance: where every naira sits now, what moved in a
 * period, and a check that the platform wallet covers what it still owes.
 */
const mongoose = require("mongoose");
const { walletModel, transactionModel, taskModel, taskProofModel } = require("../models");

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const range = ({ from, to }: { from?: string | Date; to?: string | Date }) => {
  const end = to ? new Date(to) : new Date();
  const start = from ? new Date(from) : new Date(end.getTime() - 30 * 86400000);
  if (isNaN(start.getTime()) || isNaN(end.getTime())) return { start: new Date(Date.now() - 30 * 86400000), end: new Date() };
  end.setHours(23, 59, 59, 999);
  return { start, end };
};

/**
 * What the platform wallet still owes on live campaigns: places not yet paid
 * (taken, waiting or free) x pay per worker. Employer campaigns hold the
 * employer's money; Special Tasks are DailyHustle's own spending.
 */
const owed = async () => {
  const open = await taskModel.find({ is_archived: false, closed_at: null, admin_approval_status: { $ne: "rejected" } }).select("_id slots.max reward.amount_per_worker is_admin_created").lean();
  const out = { employer: 0, special: 0, employer_campaigns: 0, special_tasks: 0, closed_campaigns: 0 };
  if (!open || !open.length) return out;
  const paid = await taskProofModel.aggregate([
    // Held payouts aren't paid yet, so their money is still owed.
    { $match: { task_id: { $in: open.map((t) => t._id) }, approval_status: "approved", payout_held: { $ne: true } } },
    { $group: { _id: "$task_id", n: { $sum: 1 } } },
  ]);
  const pm = new Map<string, number>((paid || []).map((p: { _id: unknown; n: number }) => [String(p._id), Number(p.n)]));
  for (const t of open) {
    const left = Math.max(0, (t.slots?.max || 0) - (pm.get(String(t._id)) || 0)) * (t.reward?.amount_per_worker || 0);
    if (t.is_admin_created) { out.special += left; out.special_tasks += 1; } else { out.employer += left; out.employer_campaigns += 1; }
  }
  // Closed employer campaigns whose open work isn't decided yet still hold
  // that money for workers (or for the employer, once settled).
  const closed = await taskModel.find({ closed_at: { $ne: null }, closed_settled_at: null, is_admin_created: { $ne: true }, admin_approval_status: { $ne: "rejected" }, "data.template": { $ne: "data_work" }, "creative.template": { $ne: "creative" }, "ugc.template": null, "bank.by_employer": { $ne: true } })
    .select("reward refunded_amount").lean();
  for (const t of closed || []) {
    const fr = (t.reward && Number.isFinite(Number(t.reward.fee_rate)) && Number(t.reward.fee_rate) > 0) ? Number(t.reward.fee_rate) : 0.15;
    const vr = Number((t.reward && t.reward.vat_rate) ?? 0) / 100;
    const net = Math.max(0, (Number(t.reward && t.reward.amount) || 0) - (Number(t.refunded_amount) || 0));
    const left = Math.max(0, net / (1 + fr * (1 + vr)) - (Number(t.reward && t.reward.spent) || 0));
    if (left > 0.5) { out.employer += left; out.closed_campaigns += 1; }
  }
  out.employer = r2(out.employer); out.special = r2(out.special);
  return out;
};

const summary = async (q: { from?: string | Date; to?: string | Date } = {}) => {
  const { start, end } = range(q);
  const wallets = await walletModel.aggregate([{ $group: { _id: "$account", balance: { $sum: "$balance" }, n: { $sum: 1 } } }]);
  const by = Object.fromEntries(wallets.map((w) => [w._id, { balance: r2(w.balance), count: w.n }]));
  const flows = await transactionModel.aggregate([
    { $match: { createdAt: { $gte: start, $lte: end } } },
    { $group: { _id: { d: "$description", t: "$type", s: "$status" }, amount: { $sum: "$amount" }, n: { $sum: 1 } } },
    { $sort: { amount: -1 } },
  ]);
  const held = await transactionModel.aggregate([
    { $match: { status: { $in: ["pending", "held_kyc"] }, description: /withdraw/i } },
    { $group: { _id: "$status", amount: { $sum: "$amount" }, n: { $sum: 1 } } },
  ]);
  // Still owed to workers on employer campaigns that are open: slots not
  // yet paid out (taken, waiting or free) x pay per worker.
  const open = await taskModel.find({ is_archived: false, is_admin_created: { $ne: true }, closed_at: null, admin_approval_status: { $ne: "rejected" } }).select("_id slots.max reward.amount_per_worker").lean();
  let owed = 0;
  if (open.length) {
    const paid = await taskProofModel.aggregate([
      { $match: { task_id: { $in: open.map((t) => t._id) }, approval_status: "approved" } },
      { $group: { _id: "$task_id", n: { $sum: 1 } } },
    ]);
    const pm = new Map<string, number>(paid.map((p) => [String(p._id), Number(p.n)]));
    for (const t of open) owed += Math.max(0, (t.slots?.max || 0) - (pm.get(String(t._id)) || 0)) * (t.reward?.amount_per_worker || 0);
  }
  const platform = by.Admin ? by.Admin.balance : 0;
  return {
    from: start, to: end,
    wallets: { workers: by.User || { balance: 0, count: 0 }, employers: by.Advertiser || { balance: 0, count: 0 }, platform: by.Admin || { balance: 0, count: 0 } },
    withdrawals_waiting: Object.fromEntries(held.map((h) => [h._id, { amount: r2(h.amount), count: h.n }])),
    open_campaigns: open.length,
    owed_on_open_campaigns: r2(owed),
    platform_surplus: r2(platform - owed),
    covered: platform >= owed,
    flows: flows.map((f) => ({ description: f._id.d || "(none)", type: f._id.t, status: f._id.s, amount: r2(f.amount), count: f.n })),
  };
};

const entries = async (q: { from?: string | Date; to?: string | Date; type?: string; status?: string; description?: string; party?: unknown; reference?: unknown; limit?: number | string; page?: number | string } = {}) => {
  const { start, end } = range(q);
  const match: Record<string, unknown> = { createdAt: { $gte: start, $lte: end } };
  if (["Credit", "Debit"].includes(q.type)) match.type = q.type;
  if (["pending", "success", "failed", "held_kyc", "cancelled"].includes(q.status)) match.status = q.status;
  if (q.description) match.description = String(q.description).slice(0, 80);
  if (q.party && mongoose.isValidObjectId(q.party)) {
    const id = new mongoose.Types.ObjectId(String(q.party));
    match.$or = [{ user_id: id }, { advertiser_id: id }];
  }
  if (q.reference) match.reference = String(q.reference).slice(0, 120);
  const lim = Math.min(200, Math.max(1, Number(q.limit) || 50));
  const skip = (Math.max(1, Number(q.page) || 1) - 1) * lim;
  const [rows, total] = await Promise.all([
    transactionModel.find(match).sort({ createdAt: -1 }).skip(skip).limit(lim)
      .populate("user_id", "first_name last_name").populate("advertiser_id", "first_name last_name company_name").lean(),
    transactionModel.countDocuments(match),
  ]);
  return {
    total,
    rows: rows.map((t) => ({
      id: t._id, date: t.createdAt, reference: t.reference, type: t.type, status: t.status, amount: r2(t.amount), currency: t.currency || "NGN", description: t.description,
      party: t.user_id ? { kind: "Worker", id: t.user_id._id, name: `${t.user_id.first_name || ""} ${t.user_id.last_name || ""}`.trim() }
        : t.advertiser_id ? { kind: "Employer", id: t.advertiser_id._id, name: t.advertiser_id.company_name || `${t.advertiser_id.first_name || ""} ${t.advertiser_id.last_name || ""}`.trim() }
          : { kind: "Platform" },
    })),
  };
};

module.exports = { summary, entries, range, owed };
