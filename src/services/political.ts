/**
 * Political Campaign jobs: verified political accounts, workers' opt-in,
 * poll totals, and the hourly job that closes campaigns at the legal cut-off
 * and deletes exact locations after review. Rules: utils/political.js.
 */
const mongoose = require("mongoose");
const { advertiserModel, userModel, taskModel, taskProofModel, notificationModel } = require("../models");
const { AppError } = require("../middleware/error");
const logger = require("../logger");
const rules = require("../utils/political");

const store = () => require("./mediaStore");
const LETTER_TYPES = ["application/pdf", "image/jpeg", "image/png"];
const text = (v, max) => String(v || "").replace(/\s+/g, " ").trim().slice(0, max);
const notify = (to, title, description, metadata = {}) => notificationModel.create({ ...to, title, description, metadata }).catch((e) => logger.error(e));

const svc = {
  /** An employer applies for a political account, with an authorisation letter. */
  apply: async (advertiserId, body: { org_type?: unknown; org_name?: unknown; party?: unknown; office?: unknown; contact_role?: unknown } = {}, file = null) => {
    const adv = await advertiserModel.findById(advertiserId).select("political");
    if (!adv) throw new AppError(404, "Account not found.");
    const cur = (adv.political && adv.political.status) || "none";
    if (cur === "pending") throw new AppError(400, "Your application is being checked.");
    if (cur === "approved") throw new AppError(400, "Your political account is already verified.");
    const org_type = String(body.org_type || "");
    if (!Object.keys(rules.ORG_TYPES).includes(org_type)) throw new AppError(400, "Choose what you are: party, candidate's campaign, campaign organisation or civic group.");
    const org_name = text(body.org_name, 160);
    if (org_name.length < 3) throw new AppError(400, "Give the organisation's or campaign's full name.");
    const party = text(body.party, 120);
    if (org_type !== "civic" && party.length < 2) throw new AppError(400, "Give the party.");
    const office = text(body.office, 160);
    if (org_type === "candidate" && office.length < 3) throw new AppError(400, "Give the office the candidate is running for.");
    const contact_role = text(body.contact_role, 120);
    if (contact_role.length < 3) throw new AppError(400, "Say what your role is in the campaign.");
    if (!file || !file.buffer) throw new AppError(400, "Upload the authorisation letter (PDF, JPG or PNG) signed by the party, candidate or organisation.");
    if (!LETTER_TYPES.includes(file.mimetype)) throw new AppError(400, "The letter must be a PDF, JPG or PNG.");
    if (file.size > 10 * 1024 * 1024) throw new AppError(400, "The letter must be 10 MB or smaller.");
    const key = `political/${advertiserId}/letter-${Date.now()}.${file.mimetype === "application/pdf" ? "pdf" : file.mimetype === "image/png" ? "png" : "jpg"}`;
    await store().put(key, file);
    const old = adv.political && adv.political.letter_key;
    await advertiserModel.updateOne({ _id: advertiserId }, { $set: { political: { status: "pending", org_type, org_name, party: org_type === "civic" ? "" : party, office, contact_role, letter_key: key, submitted_at: new Date(), decided_at: null, decided_by: null, reason: null } } });
    if (old && old !== key) store().remove(old).catch((e) => logger.error(e));
    return svc.mine(advertiserId);
  },

  mine: async (advertiserId) => {
    const adv = await advertiserModel.findById(advertiserId).select("political").lean();
    const p = (adv && adv.political) || {};
    return { status: p.status || "none", org_type: p.org_type || null, org_name: p.org_name || "", party: p.party || "", office: p.office || "", contact_role: p.contact_role || "", submitted_at: p.submitted_at || null, decided_at: p.decided_at || null, reason: p.reason || null, org_types: rules.ORG_TYPES };
  },

  /** Staff: applications by status. */
  list: async ({ status = "pending" } = {}) => {
    const rows = await advertiserModel.find({ "political.status": status }).select("first_name last_name email company_name political").sort({ "political.submitted_at": -1 }).limit(200).lean();
    return rows.map((a) => {
      const { letter_key: key, ...p } = a.political || {};
      return { id: String(a._id), name: `${a.first_name || ""} ${a.last_name || ""}`.trim(), email: a.email, company: a.company_name || "", ...p, has_letter: Boolean(key) };
    });
  },

  letter: async (advertiserId) => {
    const adv = await advertiserModel.findById(advertiserId).select("political").lean();
    const key = adv && adv.political && adv.political.letter_key;
    if (!key) throw new AppError(404, "No letter on file.");
    return { url: await store().link(key, 600) };
  },

  /** Staff approve or reject an application. */
  decide: async (advertiserId, staffId, { decision, reason }) => {
    if (!["approved", "rejected"].includes(decision)) throw new AppError(400, "Choose approve or reject.");
    const why = text(reason, 500);
    if (decision === "rejected" && why.length < 5) throw new AppError(400, "Give the reason; the employer sees it.");
    const r = await advertiserModel.findOneAndUpdate(
      { _id: advertiserId, "political.status": "pending" },
      { $set: { "political.status": decision, "political.decided_at": new Date(), "political.decided_by": staffId, "political.reason": why || null } },
      { new: true },
    );
    if (!r) throw new AppError(400, "There's no application waiting on that account.");
    notify({ advertiser_id: r._id }, decision === "approved" ? "Political account verified" : "Political account not approved", decision === "approved" ? "You can now post Political Campaign jobs. Each one is still checked by DailyHustle before it goes live." : `Your political account wasn't approved: ${why}`);
    return { ok: true, status: decision };
  },

  /** A worker turns political jobs on or off. */
  consent: async (userId, on) => {
    await userModel.updateOne({ _id: userId }, { $set: { political_consent: { on: on === true, at: new Date() } } });
    return { on: on === true };
  },
  consentOf: async (userId) => {
    const u = await userModel.findById(userId).select("political_consent").lean();
    return { on: Boolean(u && u.political_consent && u.political_consent.on), at: (u && u.political_consent && u.political_consent.at) || null };
  },

  /** Poll totals for the campaign's owner or staff (from 10 answers, totals only). */
  pollResults: async (taskId, actor) => {
    if (!mongoose.isValidObjectId(taskId)) throw new AppError(404, "Campaign not found.");
    const task = await taskModel.findById(taskId).select("advertiser_id category sub_category political title").lean();
    if (!task || !rules.isPolitical(task.category)) throw new AppError(404, "Campaign not found.");
    if (actor.type !== "admin" && String(task.advertiser_id) !== String(actor._id)) throw new AppError(404, "Campaign not found.");
    if (!(task.political && task.political.poll)) throw new AppError(400, "This job isn't a poll.");
    const rows = await taskProofModel.find({ task_id: task._id, submission_progress: "UPLOADED_PROOF", approval_status: { $in: ["pending", "approved"] } }).select("src").lean();
    return { title: task.title, type: task.sub_category, ...rules.pollResults(task.political, rows.map((r) => r.src)) };
  },

  /**
   * Hourly. 1) Political campaigns at their cut-off (24 hours before polling
   * day) are closed and the unused money refunded. 2) Exact locations are
   * deleted LOCATION_KEEP_DAYS after the work was reviewed.
   */
  tick: async (now = new Date()) => {
    const tasks = require("./tasks");
    const due = await taskModel.find({ category: rules.CATEGORY, closed_at: null, "political.cutoff_at": { $lte: now } }).select("_id advertiser_id title").limit(200).lean();
    let closed = 0;
    for (const t of due) {
      try {
        await tasks.closeCampaign({ id: t._id, advertiser_id: t.advertiser_id, system: true });
        await taskModel.updateOne({ _id: t._id }, { $set: { "political.closed_at_cutoff": now, status: false } });
        notify({ advertiser_id: t.advertiser_id }, "Campaign closed for polling day", `“${t.title}” closed 24 hours before polling day, as the Electoral Act requires. Unused money is back in your wallet.`, { task_id: String(t._id) });
        closed += 1;
      } catch (e) { logger.error(e); }
    }
    const politicalTaskIds = (await taskModel.find({ category: rules.CATEGORY }).select("_id").lean()).map((t) => t._id);
    const purged = politicalTaskIds.length
      ? await taskProofModel.updateMany(
          { task_id: { $in: politicalTaskIds }, "location.lat": { $exists: true }, approval_status: { $in: ["approved", "rejected", "expired"] }, updatedAt: { $lte: new Date(now.getTime() - rules.LOCATION_KEEP_DAYS * 864e5) } },
          { $unset: { "location.lat": "", "location.lng": "", "location.accuracy_m": "" } },
        )
      : { modifiedCount: 0, nModified: 0 };
    return { closed, purged: purged.modifiedCount || purged.nModified || 0 };
  },
};

module.exports = svc;
