/**
 * CSV exports for staff with the export permission. Each export is limited
 * to a date range and 50,000 rows, leaves out passwords and secrets, masks
 * bank account numbers, and is recorded in the audit trail (who, what, when).
 */
const { userModel, advertiserModel, taskModel, taskProofModel, transactionModel } = require("../models");
const { AppError } = require("../middleware/error");
const { range } = require("./ledger");

const MAX_ROWS = 50000;

const cell = (v) => {
  if (v === null || typeof v === "undefined") return "";
  let s = v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v);
  // Stop spreadsheet formulas running when the file is opened.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (cols, rows) => [cols.map(([h]) => cell(h)).join(","), ...rows.map((r) => cols.map(([, f]) => cell(f(r))).join(","))].join("\n");
const maskAcct = (n) => (n ? `••••${String(n).slice(-4)}` : "");

const KINDS = {
  workers: {
    model: () => userModel, select: "first_name last_name username email country status kyc.status kyc.is_approved createdAt",
    cols: [["Joined", (r) => r.createdAt], ["First name", (r) => r.first_name], ["Last name", (r) => r.last_name], ["Username", (r) => r.username], ["Email", (r) => r.email], ["Country", (r) => r.country], ["Active", (r) => r.status], ["ID check", (r) => (r.kyc && (r.kyc.is_approved ? "approved" : r.kyc.status)) || "none"]],
  },
  employers: {
    model: () => advertiserModel, select: "first_name last_name company_name email status createdAt",
    cols: [["Joined", (r) => r.createdAt], ["Company", (r) => r.company_name], ["First name", (r) => r.first_name], ["Last name", (r) => r.last_name], ["Email", (r) => r.email], ["Active", (r) => r.status]],
  },
  campaigns: {
    model: () => taskModel, select: "title category sub_category advertiser_id reward slots admin_approval_status closed_at refunded_amount createdAt",
    cols: [["Created", (r) => r.createdAt], ["Title", (r) => r.title], ["Type", (r) => r.category], ["Task type", (r) => r.sub_category], ["Employer id", (r) => r.advertiser_id], ["Pay per worker", (r) => r.reward && r.reward.amount_per_worker], ["Total charged", (r) => r.reward && r.reward.amount], ["Workers wanted", (r) => r.slots && r.slots.max], ["Slots taken", (r) => r.slots && r.slots.used], ["Admin approval", (r) => r.admin_approval_status], ["Closed", (r) => r.closed_at], ["Refunded", (r) => r.refunded_amount]],
  },
  submissions: {
    model: () => taskProofModel, select: "task_id user_id approval_status submission_progress date_submitted advertiser_rejection_reason appeal.status bonus_total auto_approved_overdue createdAt",
    cols: [["Started", (r) => r.createdAt], ["Sent", (r) => r.date_submitted], ["Campaign id", (r) => r.task_id], ["Worker id", (r) => r.user_id], ["Progress", (r) => r.submission_progress], ["Decision", (r) => r.approval_status], ["Rejection reason", (r) => r.advertiser_rejection_reason], ["Appeal", (r) => r.appeal && r.appeal.status], ["Bonus", (r) => r.bonus_total], ["Auto-approved (late review)", (r) => r.auto_approved_overdue]],
  },
  transactions: {
    model: () => transactionModel, select: "reference type status amount currency description user_id advertiser_id task_id createdAt",
    cols: [["Date", (r) => r.createdAt], ["Reference", (r) => r.reference], ["Type", (r) => r.type], ["Status", (r) => r.status], ["Amount", (r) => r.amount], ["Currency", (r) => r.currency || "NGN"], ["Description", (r) => r.description], ["Worker id", (r) => r.user_id], ["Employer id", (r) => r.advertiser_id], ["Campaign id", (r) => r.task_id]],
  },
  withdrawals: {
    model: () => transactionModel, filter: { description: /withdraw/i }, select: "reference status amount currency user_id metadata createdAt",
    cols: [["Date", (r) => r.createdAt], ["Reference", (r) => r.reference], ["Status", (r) => r.status], ["Amount (₦)", (r) => r.amount], ["Paid in", (r) => (r.metadata && r.metadata.currency) || "NGN"], ["Payout amount", (r) => r.metadata && r.metadata.payout_amount], ["Worker id", (r) => r.user_id], ["Account", (r) => maskAcct(r.metadata && r.metadata.account_number)], ["Manual payout", (r) => r.metadata && r.metadata.manual]],
  },
};

const build = async ({ kind, from, to }) => {
  const k = KINDS[kind];
  if (!k) throw new AppError(400, "Choose what to export.");
  const { start, end } = range({ from, to });
  const rows = await k.model().find({ ...(k.filter || {}), createdAt: { $gte: start, $lte: end } }).select(k.select).sort({ createdAt: -1 }).limit(MAX_ROWS + 1).lean();
  if (rows.length > MAX_ROWS) throw new AppError(400, `More than ${MAX_ROWS.toLocaleString()} rows. Choose a shorter date range.`);
  const day = (d) => d.toISOString().slice(0, 10);
  return { filename: `dailyhustle-${kind}-${day(start)}-to-${day(end)}.csv`, csv: toCsv(k.cols, rows), count: rows.length };
};

module.exports = { build, KINDS: Object.keys(KINDS), toCsv, cell };
