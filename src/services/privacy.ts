/**
 * Personal data rights (NDPA 2023): a copy of my data (instant download),
 * and requests to delete, correct or object, answered by staff within 30 days.
 *
 * Deleting an account removes or blanks the person's identifying details and
 * their proof contents; payment records the law requires stay, tied to an
 * anonymous account. It can't run while money or work is still open.
 */
const mongoose = require("mongoose");
const {
  userModel, advertiserModel, taskModel, taskProofModel, transactionModel, walletModel,
  dataRequestModel, pushSubscriptionModel, workerListModel, membershipModel, apiKeyModel,
} = require("../models");
const { AppError } = require("../middleware/error");
const logger = require("../logger");

const DAYS = 30;
const KINDS = ["deletion", "correction", "objection"];
const typeOf = (owner) => (String(owner.type) === "Advertiser" ? "Advertiser" : "User");
const last4 = (n) => (n ? `••••${String(n).slice(-4)}` : "");

/** Everything we hold about this person, as JSON they can keep. */
const exportMine = async (owner) => {
  const id = owner._id;
  const kind = typeOf(owner);
  const out: Record<string, unknown> = { generated_at: new Date().toISOString(), account_type: kind === "User" ? "Worker" : "Employer", note: "Your personal data held by DailyHustle. Payment records are kept as the law requires." };
  if (kind === "User") {
    const u = await userModel.findById(id).select("-password -totp -reset_password").lean();
    if (!u) throw new AppError(404, "Account not found.");
    out.profile = { ...u, bank_accounts: (u.bank_accounts || []).map((b) => ({ bank_name: b.bank_name, account_name: b.account_name, account_number: last4(b.account_number), is_default: b.is_default })) };
    if (out.profile && typeof out.profile === "object" && "kyc" in out.profile && out.profile.kyc) {
      const kyc = out.profile.kyc as Record<string, unknown>;
      (out.profile as Record<string, unknown>).kyc = { ...kyc, identification_number: last4(kyc.identification_number) };
    }
    out.wallet = await walletModel.findOne({ user_id: id }).select("balance currency").lean();
    out.submissions = await taskProofModel.find({ user_id: id }).select("task_id src approval_status advertiser_rejection_reason date_submitted appeal bonus_total createdAt").populate("task_id", "title category").lean();
    out.transactions = await transactionModel.find({ user_id: id }).select("reference amount type status description createdAt").lean();
  } else {
    const a = await advertiserModel.findById(id).select("-password -totp -reset_password").lean();
    if (!a) throw new AppError(404, "Account not found.");
    out.profile = a;
    out.wallet = await walletModel.findOne({ advertiser_id: id }).select("balance currency").lean();
    out.campaigns = await taskModel.find({ advertiser_id: id }).select("title category sub_category reward slots createdAt closed_at").lean();
    out.transactions = await transactionModel.find({ advertiser_id: id }).select("reference amount type status description createdAt").lean();
    out.team_memberships = await membershipModel.find({ $or: [{ member_id: id }, { workspace_id: id }] }).select("workspace_id email role status").lean();
  }
  out.requests = await dataRequestModel.find({ owner_id: id }).select("kind status createdAt due_at response").lean();
  await dataRequestModel.create({ owner_type: kind, owner_id: id, kind: "copy", status: "done", due_at: new Date(), decided_at: new Date(), response: "Downloaded by the person." });
  return out;
};

const request = async (owner, { kind, details }) => {
  if (!KINDS.includes(kind)) throw new AppError(400, "Choose delete, correct or object.");
  const d = String(details || "").trim().slice(0, 2000);
  if (kind !== "deletion" && d.length < 10) throw new AppError(400, "Tell us what to correct or what use you object to.");
  const open = await dataRequestModel.findOne({ owner_id: owner._id, kind, status: "open" }).lean();
  if (open) throw new AppError(400, "You already have this request open. We'll answer by " + new Date(open.due_at).toDateString() + ".");
  return dataRequestModel.create({ owner_type: typeOf(owner), owner_id: owner._id, kind, details: d, due_at: new Date(Date.now() + DAYS * 86400000) });
};

const mine = (owner) => dataRequestModel.find({ owner_id: owner._id }).sort({ createdAt: -1 }).limit(20).lean();

/* ---------- Staff ---------- */

const list = async ({ status = "open" } = {}) => {
  const rows = await dataRequestModel.find({ kind: { $ne: "copy" }, ...(["open", "done", "refused"].includes(status) ? { status } : {}) }).sort({ due_at: 1 }).limit(200).lean();
  const users = await userModel.find({ _id: { $in: rows.filter((r) => r.owner_type === "User").map((r) => r.owner_id) } }).select("first_name last_name email").lean();
  const advs = await advertiserModel.find({ _id: { $in: rows.filter((r) => r.owner_type === "Advertiser").map((r) => r.owner_id) } }).select("first_name last_name email billing.company_name").lean();
  const who = new Map([...users, ...advs].map((x) => [String(x._id), x]));
  return rows.map((r) => ({ ...r, person: who.get(String(r.owner_id)) || null, overdue: r.status === "open" && new Date(r.due_at) < new Date() }));
};

/** Reasons an account can't be deleted yet (money or work still open). */
const blockers = async (owner_type, id) => {
  const out = [];
  if (owner_type === "User") {
    const w = await walletModel.findOne({ user_id: id }).select("balance").lean();
    if (w && w.balance > 0) out.push(`₦${w.balance.toLocaleString()} is still in the wallet: the worker should withdraw it first.`);
    if (await transactionModel.exists({ user_id: id, status: { $in: ["pending", "held_kyc"] } })) out.push("A withdrawal is still in progress.");
    if (await taskProofModel.exists({ user_id: id, approval_status: { $in: ["pending", "resubmit"] }, submission_progress: "UPLOADED_PROOF" })) out.push("Work is still waiting for review.");
    if (await taskProofModel.exists({ user_id: id, "appeal.status": "open" })) out.push("An appeal is still open.");
  } else {
    const w = await walletModel.findOne({ advertiser_id: id }).select("balance").lean();
    if (w && w.balance > 0) out.push(`₦${w.balance.toLocaleString()} is still in the wallet: refund it before deleting.`);
    if (await taskModel.exists({ advertiser_id: id, closed_at: null, is_archived: false, admin_approval_status: { $ne: "rejected" } })) out.push("Campaigns are still open: close them first.");
  }
  return out;
};

const anonymise = async (owner_type, id) => {
  const tag = String(id).slice(-8);
  const base = { first_name: "Deleted", last_name: "account", email: `deleted+${id}@deleted.invalid`, status: false, is_deleted: true };
  if (owner_type === "User") {
    await userModel.updateOne({ _id: id }, {
      $set: { ...base, username: `deleted_${tag}`, bank_accounts: [], "kyc.full_name": "", "kyc.identification_number": "", "kyc.residential_address": "", "kyc.id_src": "", "kyc.status": "deleted" },
      $unset: { phone: 1, photo: 1, device_id: 1, google_id: 1, facebook_id: 1 },
    });
    // Proof contents can hold handles, emails and screenshots: blank them.
    await taskProofModel.updateMany({ user_id: id }, { $set: { src: { deleted: true }, identifiers: [], account_name: "", account_number: "" } });
    await workerListModel.deleteMany({ user_id: id });
  } else {
    await advertiserModel.updateOne({ _id: id }, { $set: { ...base, username: `deleted_${tag}`, billing: {} }, $unset: { phone: 1, photo: 1, device_id: 1, google_id: 1, facebook_id: 1 } });
    await apiKeyModel.updateMany({ advertiser_id: id, revoked_at: null }, { $set: { revoked_at: new Date() } });
    await membershipModel.updateMany({ $or: [{ member_id: id }, { workspace_id: id }] }, { $set: { status: "removed" } });
  }
  await pushSubscriptionModel.deleteMany({ owner_id: id });
};

const decide = async ({ id, decision, response }, admin) => {
  if (!["done", "refused"].includes(decision)) throw new AppError(400, "Choose done or refused.");
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Request not found.");
  const r = await dataRequestModel.findById(id);
  if (!r || r.status !== "open") throw new AppError(400, "This request isn't open.");
  const text = String(response || "").trim().slice(0, 2000);
  if (decision === "refused" && text.length < 10) throw new AppError(400, "Explain why, in words the person will understand.");
  // Read the address first: a deletion removes it.
  const person = r.owner_type === "User" ? await userModel.findById(r.owner_id).select("email").lean() : await advertiserModel.findById(r.owner_id).select("email").lean();
  if (r.kind === "deletion" && decision === "done") {
    const b = await blockers(r.owner_type, r.owner_id);
    if (b.length) throw new AppError(400, `Can't delete yet: ${b.join(" ")}`);
    await anonymise(r.owner_type, r.owner_id);
  }
  const claimed = await dataRequestModel.findOneAndUpdate({ _id: id, status: "open" }, { $set: { status: decision, decided_at: new Date(), decided_by: admin._id, response: text } }, { new: true });
  if (!claimed) throw new AppError(400, "This request isn't open.");
  try {
    const { send } = require("../utils/mailer");
    if (person && person.email && !/@deleted\.invalid$/.test(person.email)) {
      send({ to: person.email, template: "data_request_answer", subject: "Your DailyHustle data request", title: "Your data request", paragraphs: [decision === "done" ? "We've completed your request." : "We couldn't complete your request.", text ? require("../utils/mailer").esc(text) : ""] });
    }
  } catch (err) {
    logger.error(err);
  }
  return claimed;
};

module.exports = { exportMine, request, mine, list, decide, blockers, anonymise, DAYS };
