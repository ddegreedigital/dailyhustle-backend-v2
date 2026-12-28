/**
 * Staff controls over workers', employers' accounts and campaigns.
 *
 * Accounts (workers and employers):
 *   pause      on hold: can sign in, see their money and withdraw; can't take
 *              or send tasks (workers) or post, top up or resume campaigns
 *              (employers). An employer's live campaigns are paused too.
 *   suspend    can't sign in at all. Money stays theirs. Live campaigns paused.
 *   reinstate  back to normal; campaigns paused by the account action resume.
 *   delete     Super Admin only, and only once no money is owed either way.
 *              Personal details are wiped (NDPA); money records are kept,
 *              because the law needs them.
 *
 * Campaigns:
 *   pause      hidden from workers; the employer can't resume it.
 *   resume     staff lift their pause.
 *   stop       closed for good; unused places (and their fee and VAT) go back
 *              to the employer, like an employer's own close.
 *   delete     removes a stopped campaign from lists, once nothing is waiting.
 *
 * Every action needs a reason and is written to the audit trail.
 */
const { userModel, advertiserModel, walletModel, transactionModel, taskModel, taskProofModel, notificationModel, trailModel } = require("../models");
const { AppError } = require("../middleware/error");
const logger = require("../logger");

interface Actor {
  _id?: unknown;
}

interface AccountDoc {
  _id?: unknown;
  is_deleted?: boolean;
  status?: boolean;
  admin_hold?: { state?: string; reason?: string };
  suspension?: { reason?: string };
}

const KINDS: Record<string, typeof userModel> = { worker: userModel, employer: advertiserModel };
const modelOf = (kind: string) => {
  const m = KINDS[kind];
  if (!m) throw new AppError(400, "Choose a worker or an employer.");
  return m;
};
const ownerKey = (kind: string) => (kind === "worker" ? "user_id" : "advertiser_id");
const reasonOf = (r: unknown): string => {
  const s = String(r || "").replace(/<[^>]*>/g, "").trim();
  if (s.length < 5) throw new AppError(400, "Give a reason (at least 5 characters). It is kept in the audit log.");
  return s.slice(0, 500);
};
const audit = (admin: Actor | null | undefined, kind: string, id: unknown, action: string, metadata: Record<string, unknown>) =>
  trailModel.create({
    resource: kind === "worker" ? "users" : kind === "employer" ? "advertisers" : "tasks",
    admin_id: admin && admin._id,
    ...(kind === "worker" && { user_id: id }),
    ...(kind === "employer" && { advertiser_id: id }),
    action,
    metadata,
  }).catch((e: unknown) => logger.error(e));
const tell = (kind: string, id: unknown, title: string, description: string) =>
  notificationModel.create({ [ownerKey(kind)]: id, title, description, metadata: { account: true } }).catch((e: unknown) => logger.error(e));

/** What an account's state is, in one word. */
const stateOf = (doc: AccountDoc | null | undefined): string => {
  if (!doc) return "missing";
  if (doc.is_deleted) return "deleted";
  if (doc.status === false) return "suspended";
  if (doc.admin_hold && doc.admin_hold.state === "paused") return "paused";
  return "active";
};

async function load(kind: string, id: unknown): Promise<AccountDoc> {
  const doc = await modelOf(kind).findById(id);
  if (!doc) throw new AppError(404, kind === "worker" ? "Worker not found." : "Employer not found.");
  if (doc.is_deleted) throw new AppError(400, "This account has been deleted.");
  return doc;
}

// Live campaigns of an employer: paused by the account action (and resumed by reinstate).
const holdCampaigns = (id: unknown, reason: string) => taskModel.updateMany(
  { advertiser_id: id, status: true, closed_at: null, is_archived: { $ne: true } },
  { $set: { status: false, admin_pause: { by: "account", reason, at: new Date() } } },
);
const releaseCampaigns = (id: unknown) => taskModel.updateMany(
  { advertiser_id: id, "admin_pause.by": "account", closed_at: null },
  { $set: { status: true }, $unset: { admin_pause: "" } },
);

async function pause({ kind, id, reason, admin }: { kind: string; id: unknown; reason?: unknown; admin?: Actor }) {
  const why = reasonOf(reason);
  const doc = await load(kind, id);
  if (stateOf(doc) === "suspended") throw new AppError(400, "This account is suspended. Reinstate it first if you only want it on hold.");
  await modelOf(kind).updateOne({ _id: id }, { $set: { admin_hold: { state: "paused", reason: why, by: admin && admin._id, at: new Date() } } });
  if (kind === "employer") await holdCampaigns(id, why);
  audit(admin, kind, id, "account_paused", { reason: why });
  tell(kind, id, "Your account is on hold", kind === "worker"
    ? `DailyHustle has put your account on hold, so you can't take new tasks for now. Your wallet and withdrawals still work. Reason: ${why}`
    : `DailyHustle has put your account on hold and paused your live campaigns. Your wallet still works. Reason: ${why}`);
  return { state: "paused" };
}

async function suspend({ kind, id, reason, admin }: { kind: string; id: unknown; reason?: unknown; admin?: Actor }) {
  const why = reasonOf(reason);
  await load(kind, id);
  await modelOf(kind).updateOne({ _id: id }, { $set: { status: false, suspension: { reason: why, by: admin && admin._id, at: new Date() } } });
  if (kind === "employer") await holdCampaigns(id, why);
  audit(admin, kind, id, "account_suspended", { reason: why });
  tell(kind, id, "Your account is suspended", `DailyHustle has suspended your account. Your money stays yours; contact support about it. Reason: ${why}`);
  return { state: "suspended" };
}

async function reinstate({ kind, id, reason, admin }: { kind: string; id: unknown; reason?: unknown; admin?: Actor }) {
  const why = reasonOf(reason);
  const doc = await load(kind, id);
  if (stateOf(doc) === "active") throw new AppError(400, "This account is already active.");
  await modelOf(kind).updateOne({ _id: id }, { $set: { status: true, admin_hold: { state: "none" } }, $unset: { suspension: "" } });
  if (kind === "employer") await releaseCampaigns(id);
  audit(admin, kind, id, "account_reinstated", { reason: why, was: stateOf(doc) });
  tell(kind, id, "Your account is active again", "DailyHustle has lifted the hold on your account. Welcome back.");
  return { state: "active" };
}

/** What stops an account being deleted (empty means it can be). */
async function deleteBlockers(kind: string, id: unknown): Promise<string[]> {
  const out: string[] = [];
  const wallet = await walletModel.findOne({ [ownerKey(kind)]: id }).select("balance").lean();
  const bal = Number((wallet && wallet.balance) || 0);
  if (bal > 0) out.push(`₦${bal.toLocaleString("en-NG")} is still in the wallet. Pay it out or settle it first.`);
  if (kind === "worker") {
    const wd = await transactionModel.countDocuments({ user_id: id, description: "wallet_withdrawal", status: { $in: ["pending", "held_kyc"] } });
    if (wd) out.push(`${wd} withdrawal${wd > 1 ? "s are" : " is"} still in progress.`);
    const waiting = await taskProofModel.countDocuments({ user_id: id, submission_progress: "UPLOADED_PROOF", $or: [{ approval_status: { $in: ["pending", "resubmit"] } }, { approval_status: "rejected", "appeal.status": "open" }] });
    if (waiting) out.push(`${waiting} job${waiting > 1 ? "s are" : " is"} waiting for review or appeal.`);
  } else {
    const open = await taskModel.countDocuments({ advertiser_id: id, closed_at: null, is_archived: { $ne: true } });
    if (open) out.push(`${open} campaign${open > 1 ? "s are" : " is"} still open. Stop them first (unused money goes back to the wallet).`);
  }
  return out;
}

async function remove({ kind, id, reason, confirm, admin }: { kind: string; id: unknown; reason?: unknown; confirm?: unknown; admin?: Actor }) {
  const why = reasonOf(reason);
  if (String(confirm || "") !== "DELETE") throw new AppError(400, "Type DELETE to confirm. This can't be undone.");
  await load(kind, id);
  const blockers = await deleteBlockers(kind, id);
  if (blockers.length) throw new AppError(400, `This account can't be deleted yet: ${blockers.join(" ")}`);
  // Wipe personal details; keep the record (and its money history) for the law.
  const set: Record<string, unknown> = {
    is_deleted: true, is_archived: true, status: false,
    first_name: "Deleted", last_name: kind === "worker" ? "Worker" : "Employer",
    email: `deleted-${id}@deleted.invalid`, phone: "", username: `deleted-${String(id)}`, google_id: null, facebook_id: null, totp: null, device_id: null,
    photo: "", my_referral_code: "", deletion_reason: why, deleted_at: new Date(), deleted_by: admin && admin._id,
  };
  if (kind === "worker") Object.assign(set, { bank_accounts: [], banks: [], kyc: { status: "none" } });
  if (kind === "employer") Object.assign(set, { company_name: "Deleted employer", company: "Deleted employer" });
  await modelOf(kind).updateOne({ _id: id }, { $set: set }, { strict: false });
  audit(admin, kind, id, "account_deleted", { reason: why });
  return { state: "deleted" };
}

/* ---------------- Campaigns ---------------- */

async function loadTask(id: unknown) {
  const t = await taskModel.findById(id);
  if (!t || t.is_archived) throw new AppError(404, "Campaign not found.");
  return t;
}

async function pauseTask({ id, reason, admin }: { id: unknown; reason?: unknown; admin?: Actor }) {
  const why = reasonOf(reason);
  const t = await loadTask(id);
  if (t.closed_at) throw new AppError(400, "This campaign is already stopped.");
  await taskModel.updateOne({ _id: id }, { $set: { status: false, admin_pause: { by: "campaign", reason: why, at: new Date(), admin_id: admin && admin._id } } });
  audit(admin, "task", id, "campaign_paused", { reason: why, task_id: String(id) });
  if (t.advertiser_id) tell("employer", t.advertiser_id, "Campaign paused by DailyHustle", `“${t.title}” was paused by DailyHustle staff. Reason: ${why}`);
  return { state: "paused" };
}

async function resumeTask({ id, reason, admin }: { id: unknown; reason?: unknown; admin?: Actor }) {
  const why = reasonOf(reason);
  const t = await loadTask(id);
  if (t.closed_at) throw new AppError(400, "A stopped campaign can't be resumed. The employer can post it again.");
  if (!t.admin_pause || !t.admin_pause.by) throw new AppError(400, "This campaign isn't paused by staff.");
  if (t.advertiser_id) {
    const owner = await advertiserModel.findById(t.advertiser_id).select("status admin_hold is_deleted").lean();
    if (stateOf(owner) !== "active") throw new AppError(400, "The employer's account is on hold or suspended. Reinstate the account first.");
  }
  await taskModel.updateOne({ _id: id }, { $set: { status: true }, $unset: { admin_pause: "" } });
  audit(admin, "task", id, "campaign_resumed", { reason: why, task_id: String(id) });
  if (t.advertiser_id) tell("employer", t.advertiser_id, "Campaign live again", `“${t.title}” was resumed by DailyHustle staff.`);
  return { state: "live" };
}

async function stopTask({ id, reason, admin }: { id: unknown; reason?: unknown; admin?: Actor }) {
  const why = reasonOf(reason);
  const t = await loadTask(id);
  if (t.closed_at) throw new AppError(400, "This campaign is already stopped.");
  let refunded = 0;
  if (t.is_admin_created || !t.advertiser_id) {
    // DailyHustle's own money: nothing to refund; what's unspent stops being owed.
    await taskModel.updateOne({ _id: id, closed_at: null }, { $set: { closed_at: new Date(), status: false, completion_status: "Completed" }, $unset: { admin_pause: "" } });
  } else {
    const TaskService = require("./tasks");
    const r = await TaskService.closeCampaign({ id, advertiser_id: t.advertiser_id, system: true, by_staff: true });
    refunded = (r && r.refunded) || 0;
  }
  await taskModel.updateOne({ _id: id }, { $set: { stopped_by: { admin_id: admin && admin._id, reason: why, at: new Date() } } }, { strict: false });
  audit(admin, "task", id, "campaign_stopped", { reason: why, refunded, task_id: String(id) });
  if (t.advertiser_id) tell("employer", t.advertiser_id, "Campaign stopped by DailyHustle", `“${t.title}” was stopped by DailyHustle staff.${refunded ? ` ₦${refunded.toLocaleString("en-NG")} for unused places is back in your wallet.` : ""} Reason: ${why}`);
  return { state: "stopped", refunded };
}

async function deleteTask({ id, reason, confirm, admin }: { id: unknown; reason?: unknown; confirm?: unknown; admin?: Actor }) {
  const why = reasonOf(reason);
  if (String(confirm || "") !== "DELETE") throw new AppError(400, "Type DELETE to confirm.");
  const t = await loadTask(id);
  if (!t.closed_at) throw new AppError(400, "Stop the campaign first, so unused money goes back to the employer.");
  const waiting = await taskProofModel.countDocuments({ task_id: id, submission_progress: "UPLOADED_PROOF", $or: [{ approval_status: { $in: ["pending", "resubmit"] } }, { approval_status: "rejected", "appeal.status": "open" }] });
  if (waiting) throw new AppError(400, `${waiting} submission${waiting > 1 ? "s are" : " is"} still waiting for review or appeal. Decide them first.`);
  await taskModel.updateOne({ _id: id }, { $set: { is_archived: true, deleted_by: { admin_id: admin && admin._id, reason: why, at: new Date() } } }, { strict: false });
  audit(admin, "task", id, "campaign_deleted", { reason: why, task_id: String(id) });
  return { state: "deleted" };
}

/* ---------------- Checks used by other routes ---------------- */

/** Throws if a worker's or employer's account is on hold (pause). */
async function assertNotOnHold(kind: string, id: unknown) {
  if (!id) return;
  const doc = await modelOf(kind).findById(id).select("admin_hold status is_deleted").lean();
  const s = stateOf(doc);
  if (s === "paused") {
    throw new AppError(403, kind === "worker"
      ? "Your account is on hold, so you can't take or send tasks right now. Your wallet still works. Contact support to find out more."
      : "Your account is on hold, so campaigns can't be posted, topped up or resumed right now. Contact support to find out more.");
  }
  if (s === "suspended" || s === "deleted") throw new AppError(403, "Account suspended, please contact admin support.");
}

module.exports = { stateOf, pause, suspend, reinstate, remove, deleteBlockers, pauseTask, resumeTask, stopTask, deleteTask, assertNotOnHold };
