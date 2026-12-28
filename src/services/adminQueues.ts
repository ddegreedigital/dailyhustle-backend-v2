/**
 * Everything that is waiting for DailyHustle staff, in one place, so nothing a
 * worker or employer sends can sit unseen. Each queue is counted only for
 * staff whose role can act on it: the permission is the one its action needs.
 * Counts only: no personal details leave this service.
 */
const adminRoles = require("../utils/adminRoles");
const M = require("../models");

interface QueueDef {
  key: string;
  label: string;
  path: string;
  perm: string;
  count: () => Promise<number>;
}

const QUEUES: QueueDef[] = [
  { key: "messages", label: "Messages waiting for a reply", path: "/support", perm: "users.manage",
    count: () => M.conversationModel.countDocuments({ status: "open", unread_staff: { $gt: 0 } }) },
  { key: "campaigns", label: "Campaigns to approve", path: "/tasks", perm: "tasks.review",
    count: () => M.taskModel.countDocuments({ admin_approval_status: "pending", is_admin_created: { $ne: true } }) },
  { key: "appeals", label: "Appeals from workers", path: "/appeals", perm: "appeals.decide",
    count: () => M.taskProofModel.countDocuments({ "appeal.status": "open" }) },
  { key: "kyc", label: "Identity checks", path: "/kyc", perm: "users.manage",
    count: () => M.userModel.countDocuments({ "kyc.id_src": { $exists: true, $ne: null }, "kyc.is_approved": false, "kyc.status": { $nin: ["rejected"] } }) },
  { key: "misuse", label: "Creative misuse reports", path: "/misuse-reports", perm: "tasks.manage",
    count: () => M.creativeEntryModel.countDocuments({ "misuse.status": "open" }) },
  { key: "ugc_disputes", label: "UGC disputes to decide", path: "/ugc-disputes", perm: "tasks.manage",
    count: () => M.ugcJobModel.countDocuments({ status: "dispute" }) },
  { key: "special_approvals", label: "Special Tasks waiting for a second check", path: "/approvals", perm: "spend.approve",
    count: () => M.taskModel.countDocuments({ "spend_approval.status": "waiting" }) },
  { key: "wallet_records", label: "Admin wallet records waiting for a second check", path: "/approvals", perm: "spend.approve",
    count: () => M.platformFundingModel.countDocuments({ status: "waiting" }) },
  { key: "held_payouts", label: "Payouts on hold", path: "/held-payouts", perm: "tasks.review",
    count: () => M.taskProofModel.countDocuments({ payout_held: true, approval_status: "approved" }) },
  { key: "unmatched", label: "Unmatched transfers", path: "/funding", perm: "finance.manage",
    count: () => M.unmatchedDepositModel.countDocuments({ status: "open" }) },
  { key: "employer_withdrawals", label: "Employer withdrawals to check", path: "/funding", perm: "finance.manage",
    // Same rule as the Employer withdrawals list (services/employerWithdrawals.js waiting()).
    count: () => M.transactionModel.countDocuments({ description: "employer_withdrawal", status: "pending", "metadata.needs_approval": true, "metadata.transfer_code": { $exists: false }, "metadata.unconfirmed": { $ne: true }, "metadata.approved_by": { $exists: false } }) },
  { key: "invoice_payments", label: "Invoices waiting for the employer's payment", path: "/funding", perm: "finance.manage",
    count: () => M.fundingRequestModel.countDocuments({ status: "awaiting_payment" }) },
  { key: "stuck_withdrawals", label: "Worker withdrawals not confirmed", path: "/withdrawals", perm: "finance.manage",
    count: () => M.transactionModel.countDocuments({ description: "wallet_withdrawal", status: "pending", createdAt: { $lt: new Date(Date.now() - 3600e3) } }) },
  { key: "data_requests", label: "Privacy requests open", path: "/data-requests", perm: "users.manage",
    count: () => M.dataRequestModel.countDocuments({ status: "open" }) },
];

interface QueueResult {
  key: string;
  label: string;
  path: string;
  count: number;
}

/** Counts for this staff member's role. A queue that fails to count is left out, never shown as 0. */
const forRole = async (role: string) => {
  const mine = QUEUES.filter((q) => adminRoles.can(role, q.perm));
  const done = await Promise.all(mine.map(async (q): Promise<QueueResult | null> => {
    try {
      return { key: q.key, label: q.label, path: q.path, count: Number(await q.count()) || 0 };
    } catch {
      return null;
    }
  }));
  const queues = done.filter((q): q is QueueResult => Boolean(q));
  return { queues, total: queues.reduce((s, q) => s + q.count, 0), at: new Date() };
};

module.exports = { forRole, QUEUES };
