const workflows = require("../utils/workflows");
const { SUBMITTED_PROOF_OR, hasSubmittedProof } = require("../utils/submittedProof");
const taskLinks = require("../utils/taskLinks");
const contactGuard = require("../utils/contactGuard");
const politicalRules = require("../utils/political");
const fmcgRules = require("../utils/fmcg");
const bankTemplate = require("../utils/bankTemplate");
const { taskProofModel, taskModel, userModel } = require("../models");
const validation = require("./validation/taskProof");
const reviewFlow = require("../utils/reviewFlow");
const businessRules = require("../utils/businessAccounts");
const BaseService = require("./base");
const helpers = require("../utils/helpers");
const { asyncLibWrapper, wrapper } = require("../utils/wrappers");
const { AppError } = require("../middleware/error");
const mongoose = require("mongoose");
const advertiserService = require("./advertisers");
const paymentService = require("./payments");
const trailService = require("./trails");
const notificationService = require("./notifications");
const rollingJacketService = require("./rollingJacket");

/** The email in a sign-up proof (the first field that looks like one), lower-cased. */
const emailIn = (src: Record<string, unknown> = {}) => {
  const v = Object.values(src || {}).find((x): x is string => typeof x === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x.trim()));
  return v ? v.trim().toLowerCase() : "";
};


class TaskProofService extends BaseService {
  constructor() {
    super(taskProofModel, validation);
  }

  create = asyncLibWrapper(async (params) => {
    const { error } = this.validation.create(params);
    if (error) throw new AppError(400, error.details[0].message);

    const task = await taskModel.findById(params.task_id);

    if (!task) {
      throw new AppError(404, "Sorry, this  task is not available.");
    }

    if (task.slots.used === task.slots.max) {
      throw new AppError(
        400,
        "Sorry, the slot for this task is filled up, please try another.",
      );
    }

    const doc = await this.model.create(params);
    if (!doc) throw new AppError(500, "Internal server error.");

    // increment the number of used up slots
    const newTask = await taskModel.findByIdAndUpdate(
      params.task_id,
      { $inc: { "slots.used": 1 } },
      { new: true },
    );

    const closed_review_option = doc.closed_review_option || null;

    // change the completion status of the task if it is filled up.
    if (newTask.slots.used === newTask.slots.max) {
      await taskModel.findByIdAndUpdate(newTask._id, {
        completion_status: "Completed",
      });
    }

    return { ...doc.toObject(), closed_review_option: reviewFlow.textForWorker(closed_review_option) };
  });

  // You can still override other methods as needed
  _getProjectionFields(download) {
    return {
      task_proof_id: "$_id",
      date: download
        ? {
            $dateToString: {
              date: "$createdAt",
              format: "%d-%m-%Y %H:%M",
            },
          }
        : "$createdAt",
      user_id: 1,
      src: 1,
      link_proofs: 1,
      date_submitted: 1,
      user: {
        first_name: 1,
        last_name: 1,
      },
      _id: 0,
      is_approved: 1,
      approval_status: 1,
      admin_approval_status: 1,
      advertiser_approval_status: 1,
      admin_approval_date: 1,
      advertiser_approval_date: 1,
      account_number: 1,
      account_name: 1,
      amount_deposited: 1,
    };
  }

  getAvailableJobs = asyncLibWrapper(async (user_id) => {
    // Get task IDs where user has completed submissions (approved/rejected, not resubmit)
    const completedTaskIds = await this.model.distinct("task_id", {
      user_id,
      approval_status: { $in: ["approved", "rejected"] },
    });

    const availableCount = await taskModel.countDocuments({
      _id: { $nin: completedTaskIds },
      status: true,
      completion_status: "Active",
    });
    return availableCount;
  });

  stats = asyncLibWrapper(async (params) => {
    const { user_id } = params;

    const pipeline = [
      {
        $match: {
          ...(user_id && { user_id }),
        },
      },
      {
        $group: {
          _id: null,
          completedJobs: {
            $sum: {
              $cond: [{ $eq: ["$approval_status", "approved"] }, 1, 0],
            },
          },
          pendingJobs: {
            $sum: {
              $cond: [
                { $in: ["$approval_status", ["pending", "resubmit"]] },
                1,
                0,
              ],
            },
          },
          rejectedJobs: {
            $sum: {
              $cond: [{ $eq: ["$approval_status", "rejected"] }, 1, 0],
            },
          },
        },
      },
      {
        $project: {
          _id: 0,
          completedJobs: 1,
          pendingJobs: 1,
          rejectedJobs: 1,
        },
      },
    ];

    const result = await this.model.aggregate(pipeline);

    const stats = result[0] || {
      completedJobs: 0,
      pendingJobs: 0,
      rejectedJobs: 0,
    };

    const availableJobs = await this.getAvailableJobs(user_id);

    return { ...stats, availableJobs };
  });

  update = asyncLibWrapper(async (params, selectFields, req = null) => {
    const actor = params.user || {};
    const userType = actor.type?.toLowerCase();

    const doc = await this.model.findById(params.id);
    if (!doc || doc.is_archived) throw new AppError(404, "Record not found.");

    /* ---------- Worker: upload or replace proof on their own submission ---------- */
    if (userType === "user") {
      if (String(doc.user_id) !== String(actor._id)) throw new AppError(404, "Record not found.");
      let src = params.src;
      const task = await taskModel.findById(doc.task_id);
      const wf = (task && task.workflow) || (task && workflows.defaultFor(task.category));
      const isFieldMap = src && typeof src === "object" && !Array.isArray(src);
      if (isFieldMap) {
        // Workflow proof: one value per proof field, only known keys, short text.
        if (!task || !task.workflow) throw new AppError(400, "Upload a screenshot as proof.");
        const keys = new Set(wf.proof.map((f) => f.key));
        const clean = {};
        for (const [k, v] of Object.entries(src)) {
          if (!keys.has(k)) continue;
          if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") continue;
          clean[k] = String(v).trim().slice(0, 4000);
        }
        src = clean;
      } else {
        const okSrc = (typeof src === "string" && src.trim()) ||
          (Array.isArray(src) && src.length && src.every((x) => typeof x === "string" && x.trim())) ||
          (task && (task.links || []).length > 1 && Array.isArray(params.link_proofs) && params.link_proofs.length);
        if (!okSrc) throw new AppError(400, "Upload a screenshot as proof.");
      }
      // Several links: one screenshot for each, in order. The first also
      // fills the usual screenshot field so the review screens show it.
      let linkProofs: Array<{ url: string; label: string; shot: string }> | null = null;
      try { linkProofs = taskLinks.proofs(task, params.link_proofs); } catch (m) { throw new AppError(400, String(m)); }
      if (linkProofs) {
        if (src && typeof src === "object" && !Array.isArray(src)) {
          for (const f of (wf.proof || [])) if (f.type === "shot" && !String(src[f.key] || "").trim()) src[f.key] = linkProofs[0].shot;
        } else if (!src || (Array.isArray(src) && !src.length)) {
          src = linkProofs[0].shot; // older screens show one image; every link is in link_proofs
        }
      }
      if (task && task.workflow) {
        const missing = workflows.missingProof(wf, src);
        if (missing.length) throw new AppError(400, `Please add: ${missing.join(", ")}.`);
      }
      // Political jobs: inside the campaign window; location inside a target
      // area (employers see the area and distance, not the coordinates); poll
      // answers must be one of the options.
      let location = null;
      if (task && politicalRules.isPolitical(task.category) && src && typeof src === "object" && !Array.isArray(src)) {
        const w = politicalRules.windowState(task.political && task.political.election && task.political.election.date);
        if (!w.ok) throw new AppError(400, w.reason);
        for (const f of (wf.proof || [])) {
          if (f.type === "gps" && Object.prototype.hasOwnProperty.call(src, f.key)) {
            const r = politicalRules.checkLocation((task.political && task.political.areas) || [], src[f.key]);
            if (!r.ok) throw new AppError(400, r.reason);
            location = { ...r.loc, area: r.area, km: r.km };
            src[f.key] = `Inside ${r.area} (${r.km} km from its centre)`;
          }
          if (f.type === "choice" && Object.prototype.hasOwnProperty.call(src, f.key) && !(f.options || []).includes(src[f.key])) {
            throw new AppError(400, `Choose one of the answers for: ${f.label}`);
          }
        }
      }
      // FMCG: location at the shop (inside a target area, if any); answers must be one of the options.
      if (task && fmcgRules.isFmcg(task.category) && src && typeof src === "object" && !Array.isArray(src)) {
        for (const f of (wf.proof || [])) {
          if (f.type === "gps" && Object.prototype.hasOwnProperty.call(src, f.key)) {
            const r = fmcgRules.checkOutlet((task.fmcg && task.fmcg.areas) || [], src[f.key]);
            if (!r.ok) throw new AppError(400, r.reason);
            location = { ...r.loc, area: r.area, km: r.km, outlet: r.outlet };
            src[f.key] = r.km === null ? "Location checked at the shop" : `Inside ${r.area} (${r.km} km from its centre)`;
          }
          if (f.type === "choice" && Object.prototype.hasOwnProperty.call(src, f.key) && !(f.options || []).includes(src[f.key])) {
            throw new AppError(400, `Choose one of the answers for: ${f.label}`);
          }
        }
      }
      if (doc.approval_status === "expired" || (doc.expires_at && doc.expires_at < new Date())) {
        throw new AppError(400, "Time ran out for this task, so the slot went to someone else.");
      }
      const canSubmit = doc.submission_progress === "STARTED" &&
        ["pending", "resubmit"].includes(doc.approval_status);
      if (!canSubmit) throw new AppError(400, "This submission is already waiting for review.");

      // Only these fields; anything else in the request is ignored.
      // Business accounts: a new address with the right provider and start,
      // never a password, and each address only once on DailyHustle.
      let businessAddress: string | null = null;
      if (task && businessRules.isBusiness(task.category)) {
        const fields = src && typeof src === "object" && !Array.isArray(src) ? src : {};
        businessAddress = String(fields.address || "").trim().toLowerCase();
        const used = businessAddress ? await taskProofModel.exists({ business_address: businessAddress, _id: { $ne: doc._id }, approval_status: { $ne: "rejected" } }) : null;
        const bad = businessRules.proofProblem(task.sub_category, task.business || {}, fields, Boolean(used));
        if (bad) throw new AppError(400, bad);
        src.address = businessAddress;
      }
      const set: Record<string, unknown> & { identifiers?: string[]; business_address?: string } = {
        src,
        submission_progress: "UPLOADED_PROOF",
        date_submitted: new Date(),
        approval_status: "pending",
      };
      for (const k of ["account_name", "account_number", "amount_deposited"]) {
        if (typeof params[k] !== "undefined") set[k] = params[k];
      }
      if (location) set.location = location;
      if (businessAddress) set.business_address = businessAddress;
      if (linkProofs) set.link_proofs = linkProofs;
      // Each email, phone, account or username is accepted once per task,
      // except on Special Tasks or where an admin approved repeats.
      set.identifiers = workflows.identifiersOf(wf, src, set.account_number || doc.account_number);
      if (businessAddress) set.business_address = businessAddress;
      // Bank account opening: check the entry, and accept each customer
      // account once on this task, whoever sends it (repeats are allowed,
      // the same account twice is not).
      if (task && task.bank && task.bank.template === bankTemplate.KEY) {
        const problem = bankTemplate.checkEntry(src);
        if (problem) throw new AppError(400, problem);
        src.account_last4 = String(src.account_last4).trim();
        const key = bankTemplate.claimKey(src.customer_name, src.account_last4);
        set.identifiers = [...new Set([...set.identifiers, key])];
        const taken = await this.model.findOne({
          _id: { $ne: doc._id },
          task_id: doc.task_id,
          submission_progress: "UPLOADED_PROOF",
          approval_status: { $nin: ["expired", "rejected"] },
          identifiers: key,
        });
        if (taken) throw new AppError(400, "This customer's account has already been sent on this task. Each account is accepted once.");
      }
      // Bundles: a sign-up followed by a closed review must use the worker's
      // own email (the one on their DailyHustle account), so each review
      // comes from one real person, never from accounts made for reviewing.
      if (task && task.bundle_id && Number.isInteger(task.bundle_step)) {
        const reviewNext = await taskModel.exists({ bundle_id: task.bundle_id, bundle_step: task.bundle_step + 1, bundle_rule: "own_email" });
        if (reviewNext) {
          const used = emailIn(src);
          if (!used || used !== String(actor.email || "").trim().toLowerCase()) {
            throw new AppError(400, "Sign up with your own email, the one on your DailyHustle account. The review that follows is only open to people who joined with their own email.");
          }
        }
      }
      if (set.identifiers.length && !workflows.allowsReuse(task)) {
        const clash = await this.model.findOne({
          _id: { $ne: doc._id },
          task_id: doc.task_id,
          submission_progress: "UPLOADED_PROOF",
          approval_status: { $ne: "expired" },
          identifiers: { $in: set.identifiers },
        });
        if (clash) {
          throw new AppError(400, "This email, phone number, account or username has already been used on this task. Each one is accepted once.");
        }
      }
      const updated = await this.model.findOneAndUpdate(
        { _id: doc._id, submission_progress: "STARTED" },
        { $set: set },
        { new: true },
      );
      if (!updated) throw new AppError(400, "This submission is already waiting for review.");
      await taskModel.findByIdAndUpdate(doc.task_id, { $inc: { "slots.submissions": 1 } });
      require("./proofChecks").queueIfUseful(updated, wf);
      if (task && task.advertiser_id) {
        require("./webhooks").emit(task.advertiser_id, "submission.received", { submission_id: updated._id, campaign_id: task._id, proof: updated.src, sent_at: updated.date_submitted });
      }
      return updated;
    }

    /* ---------- Employer (own campaign) or the nightly system job: review ---------- */
    const isSystem = userType === "system";
    if (userType !== "advertiser" && !isSystem) {
      throw new AppError(403, "You can't change this submission.");
    }
    const { error } = this.validation.updateStatus(params);
    if (error) throw new AppError(400, error.details[0].message);

    const decision = params.approval_status;
    if (!["approved", "rejected", "resubmit"].includes(decision)) {
      throw new AppError(400, "Choose approve, reject or resubmit.");
    }
    if ((decision === "resubmit" || decision === "rejected") && !params.rejection_reason) {
      throw new AppError(400, "Give the worker a reason.");
    }

    const task = await taskModel.findById(doc.task_id);
    if (!task) throw new AppError(404, "Task not found.");
    // Account opening entries are paid step by step from the provider's report
    // (bankMatch). Approving here would pay the full amount without that check.
    if (decision === "approved" && task.bank && task.bank.template === bankTemplate.KEY) {
      throw new AppError(400, "Account opening entries are paid from the provider's report, not approved one by one.");
    }
    if (!isSystem && String(task.advertiser_id) !== String(actor._id)) {
      throw new AppError(404, "Record not found.");
    }

    // Employers reach workers only through DailyHustle: no contact details in a reason.
    if (!isSystem && (decision === "rejected" || decision === "resubmit")) {
      const bad = contactGuard.problem(params.rejection_reason);
      if (bad) throw new AppError(400, bad);
    }
    // Lock the submission for this review. Only one review can hold the lock,
    // and only a submitted, still-pending proof can be reviewed.
    const locked = await this.model.findOneAndUpdate(
      {
        _id: doc._id,
        approval_status: "pending",
        $or: SUBMITTED_PROOF_OR,
        advertiser_approval_status: { $ne: "approved" },
        review_lock: null,
      },
      { $set: { review_lock: new Date() } },
      { new: true },
    );
    if (!locked) throw new AppError(400, "This submission is not waiting for review.");

    const set: Record<string, unknown> = {
      approval_status: decision,
      advertiser_approval_status: decision,
      advertiser_approval_date: new Date(),
      review_lock: null,
    };
    if (decision !== "resubmit") {
      set.submission_progress = "UPLOADED_PROOF";
    }
    if (decision === "rejected" || decision === "resubmit") {
      set.advertiser_rejection_reason = params.rejection_reason;
    }
    if (decision === "resubmit") {
      set.submission_progress = "STARTED";
      // A fresh window to fix it (the workflow's time limit, and at least a
      // day), so the slot isn't released the moment it's sent back.
      const mins = Number((task.workflow && task.workflow.time_limit_minutes) || 0);
      set.expires_at = new Date(Date.now() + Math.max(mins, 24 * 60) * 60000);
    }

    let updated;
    try {
      // New workers on Special Tasks: the payout waits a few days (payoutHold).
      const hold = decision === "approved" ? await require("./payoutHold").decide(task, doc) : null;
      if (hold) Object.assign(set, hold);
      if (decision === "approved" && !hold) {
        await paymentService.processTaskPayout(locked);
      }
      updated = await this.model.findByIdAndUpdate(doc._id, { $set: set }, { new: true });
    } catch (err) {
      await this.model.findByIdAndUpdate(doc._id, { $set: { review_lock: null } });
      throw err;
    }

    require("./webhooks").emit(task.advertiser_id, "submission.reviewed", { submission_id: updated._id, campaign_id: task._id, decision, reason: set.advertiser_rejection_reason || null, by: isSystem ? "system" : "employer" });

    // One approved submission = one roll towards the rolling jacket; a
    // rejection breaks the streak; a resubmit request leaves it alone.
    if (decision === "approved") await rollingJacketService.recordApproval(doc.user_id);
    if (decision === "rejected") await rollingJacketService.recordRejection(doc.user_id);

    params.approval_status = decision;
    const userTypeForTrail = "advertiser";
    // Log trail and notify user when advertiser approves, rejects, or requests resubmit for taskProof
    if (userTypeForTrail === "advertiser" && params.approval_status) {
      if (req) {
        const action =
          params.approval_status.charAt(0).toUpperCase() +
          params.approval_status.slice(1);
        trailService.create(req, "Submissions", action, {
          task_proof_id: updated._id,
          task_id: updated.task_id,
          user_id: updated.user_id,
        });
      }

      const [task, user] = await Promise.all([
        taskModel.findById(updated.task_id),
        userModel.findById(updated.user_id),
      ]);

      this._notifyUserSubmissionStatus(
        updated,
        task,
        user,
        params.approval_status,
        params.rejection_reason,
      );
    }

    return updated;
  });

  /**
   * Approve a batch of pending taskProofs for one task in a single
   * all-or-nothing operation. Unlike calling `update` in a loop, the payout
   * for the whole batch is checked and processed once (see
   * PaymentService.processBulkTaskPayout), so a wallet that can't cover
   * every submission fails the whole request up front instead of paying
   * some workers and not others.
   */
  bulkAdvertiserApprove = asyncLibWrapper(async (params, req = null) => {
    const { error } = this.validation.bulkApprove(params);
    if (error) throw new AppError(400, error.details[0].message);

    const { task_proof_ids, advertiser_id } = params;
    const uniqueIds = [...new Set(task_proof_ids.map(String))];

    let docs = await this.model.find({
      _id: { $in: uniqueIds },
      approval_status: "pending",
      $or: SUBMITTED_PROOF_OR,
      review_lock: null,
    });

    if (!docs.length) {
      throw new AppError(400, "No pending submissions found to approve.");
    }

    const taskIds = [...new Set(docs.map((d) => d.task_id.toString()))];
    if (taskIds.length > 1) {
      throw new AppError(
        400,
        "All submissions in a batch must belong to the same campaign.",
      );
    }

    const task = await taskModel.findById(taskIds[0]);
    if (!task) throw new AppError(404, "Task not found.");

    if (task.advertiser_id.toString() !== advertiser_id.toString()) {
      throw new AppError(
        403,
        "You are not authorized to approve submissions for this task.",
      );
    }

    // Lock the batch so a second click (or a single approval running at the
    // same moment) can't pay any of these submissions again.
    const lockStamp = new Date();
    await this.model.updateMany(
      { _id: { $in: docs.map((d) => d._id) }, approval_status: "pending", review_lock: null },
      { $set: { review_lock: lockStamp } },
    );
    docs = await this.model.find({ _id: { $in: docs.map((d) => d._id) }, review_lock: lockStamp });
    if (!docs.length) throw new AppError(400, "These submissions are already being reviewed.");

    // Single balance check + single transaction for the entire batch.
    let paidCount, totalPaid;
    const heldIds = await require("./payoutHold").decideMany(task, docs);
    try {
      ({ paidCount, totalPaid } = await paymentService.processBulkTaskPayout(docs.filter((d: any) => !heldIds.has(String(d._id))), task));
    } catch (err) {
      await this.model.updateMany({ review_lock: lockStamp }, { $set: { review_lock: null } });
      throw err;
    }

    const paidIds = docs.map((d) => d._id);
    const now = new Date();
    await this.model.updateMany(
      { _id: { $in: paidIds } },
      {
        $set: {
          approval_status: "approved",
          advertiser_approval_status: "approved",
          advertiser_approval_date: now,
          submission_progress: "UPLOADED_PROOF",
          review_lock: null,
        },
      },
    );

    // Each worker in the batch gets a roll towards their rolling jacket.
    if (heldIds.size) {
      await this.model.updateMany({ _id: { $in: [...heldIds] } }, { $set: require("./payoutHold").holdFields() });
    }
    for (const doc of docs) {
      await rollingJacketService.recordApproval(doc.user_id);
    }

    if (req) {
      trailService.create(req, "Submissions", "Bulk Approved", {
        task_id: task._id,
        task_proof_ids: paidIds,
        count: paidCount,
        total_paid: totalPaid,
      });
    }

    const users = await userModel.find({
      _id: { $in: docs.map((d) => d.user_id) },
    });
    const usersById = new Map(users.map((u) => [u._id.toString(), u]));

    for (const doc of docs) {
      this._notifyUserSubmissionStatus(
        doc,
        task,
        usersById.get(doc.user_id.toString()),
        "approved",
      );
    }

    return {
      approved_count: paidCount,
      total_paid: totalPaid,
      approved_ids: paidIds.map((id) => id.toString()),
    };
  });

  submissionStats = asyncLibWrapper(async (params) => {
    const { task_id } = params;
    if (!task_id || !mongoose.isValidObjectId(task_id)) {
      throw new AppError(400, "Invalid task ID.");
    }

    const pipeline = [
      {
        // Match only documents for the specified task and with submission_progress = "UPLOADED_PROOF"
        $match: {
          task_id: new mongoose.Types.ObjectId(`${task_id}`),
          submission_progress: "UPLOADED_PROOF",
          is_archived: false, // optional: exclude archived if desired
        },
      },
      {
        // Group by approval_status and count how many per status
        $group: {
          _id: "$approval_status",
          count: { $sum: 1 },
        },
      },
      {
        // Transform the grouped data into a flat object
        $group: {
          _id: null,
          pending_submissions: {
            $sum: {
              $cond: [{ $eq: ["$_id", "pending"] }, "$count", 0],
            },
          },
          approved_submissions: {
            $sum: {
              $cond: [{ $eq: ["$_id", "approved"] }, "$count", 0],
            },
          },
          rejected_submissions: {
            $sum: {
              $cond: [{ $eq: ["$_id", "rejected"] }, "$count", 0],
            },
          },
          resubmit_submissions: {
            $sum: {
              $cond: [{ $eq: ["$_id", "resubmit"] }, "$count", 0],
            },
          },
        },
      },
      {
        // Remove the _id field for cleaner response
        $project: {
          _id: 0,
          pending_submissions: 1,
          approved_submissions: 1,
          rejected_submissions: 1,
          resubmit_submissions: 1,
        },
      },
    ];

    const result = await taskProofModel.aggregate(pipeline);

    // Return formatted object or defaults if no results
    return (
      result[0] || {
        pending_submissions: 0,
        approved_submissions: 0,
        rejected_submissions: 0,
        resubmit_submissions: 0,
      }
    );
  });

  _getDefaultQuery() {
    return {
      is_archived: false,
    };
  }

  _buildSearchStage(searchTerm) {
    const searchRegex = new RegExp(helpers.escapeRegex(searchTerm), "i");
    return {
      $match: {
        $or: [
          { name: searchRegex },
          { email: searchRegex },
          { role: searchRegex },
        ],
      },
    };
  }

  adminApproval = asyncLibWrapper(async (params) => {
    const { id, admin_approval_status, rejection_reason } = params;

    if (!["approved", "rejected"].includes(admin_approval_status)) {
      throw new AppError(400, "Choose approve or reject.");
    }

    const doc = await this.model.findById(id);
    if (!doc || doc.is_archived) throw new AppError(404, "Record not found.");

    const task = await taskModel.findById(doc.task_id);
    if (!task) throw new AppError(404, "Task not found.");

    if (admin_approval_status === "approved") {
      if (task.bank && task.bank.template === bankTemplate.KEY) {
        throw new AppError(
          400,
          "Account opening entries are paid from the provider's report, not approved one by one.",
        );
      }
      if (!hasSubmittedProof(doc)) {
        throw new AppError(400, "This submission has no proof uploaded yet.");
      }

      const locked = await this.model.findOneAndUpdate(
        {
          _id: doc._id,
          admin_approval_status: { $ne: "approved" },
          approval_status: { $ne: "expired" },
          review_lock: null,
        },
        { $set: { review_lock: new Date() } },
        { new: true },
      );
      if (!locked) {
        throw new AppError(400, "This submission is not waiting for review.");
      }

      const alreadyPaidOrHeld =
        locked.approval_status === "approved" ||
        locked.advertiser_approval_status === "approved" ||
        locked.is_approved === true ||
        locked.payout_held === true;

      let updated;
      try {
        const now = new Date();
        const set: Record<string, unknown> = {
          admin_approval_status: "approved",
          admin_approval_date: now,
          is_approved: true,
          approval_status: "approved",
          approval_date: locked.approval_date || now,
          submission_progress: "UPLOADED_PROOF",
          review_lock: null,
        };

        if (!alreadyPaidOrHeld) {
          set.advertiser_approval_status = "approved";
          set.advertiser_approval_date = locked.advertiser_approval_date || now;
          const hold = await require("./payoutHold").decide(task, locked);
          if (hold) {
            Object.assign(set, hold);
          } else {
            await paymentService.processTaskPayout(locked);
          }
        }

        updated = await this.model.findByIdAndUpdate(
          doc._id,
          { $set: set },
          { new: true },
        );
      } catch (err) {
        await this.model.findByIdAndUpdate(doc._id, {
          $set: { review_lock: null },
        });
        throw err;
      }

      if (!updated) {
        throw new AppError(
          500,
          "Unable to approve submission, please try again later.",
        );
      }

      if (!alreadyPaidOrHeld) {
        await rollingJacketService.recordApproval(locked.user_id);
        const user = await userModel.findById(locked.user_id);
        this._notifyUserSubmissionStatus(updated, task, user, "approved");
      }

      return updated;
    }

    const locked = await this.model.findOneAndUpdate(
      {
        _id: doc._id,
        admin_approval_status: { $ne: "rejected" },
        review_lock: null,
      },
      { $set: { review_lock: new Date() } },
      { new: true },
    );
    if (!locked) {
      throw new AppError(
        400,
        "This submission is already rejected or being reviewed.",
      );
    }

    let updated;
    try {
      const set: Record<string, unknown> = {
        admin_approval_status: "rejected",
        admin_approval_date: new Date(),
        is_approved: false,
        approval_status: "rejected",
        review_lock: null,
        ...(rejection_reason ? { admin_rejection_reason: rejection_reason } : {}),
        ...(locked.payout_held ? { payout_held: false } : {}),
      };
      updated = await this.model.findByIdAndUpdate(
        doc._id,
        { $set: set },
        { new: true },
      );
    } catch (err) {
      await this.model.findByIdAndUpdate(doc._id, {
        $set: { review_lock: null },
      });
      throw err;
    }

    if (!updated) {
      throw new AppError(
        500,
        "Unable to reject submission, please try again later.",
      );
    }

    await rollingJacketService.recordRejection(doc.user_id);
    const user = await userModel.findById(doc.user_id);
    this._notifyUserSubmissionStatus(
      updated,
      task,
      user,
      "rejected",
      rejection_reason || null,
    );

    return updated;
  });

  _notifyUserSubmissionStatus = wrapper(
    async (taskProof, task, user, approval_status, rejection_reason = null) => {
      const templateMap = {
        approved: "submission_approved",
        rejected: "submission_rejected",
        resubmit: "submission_resubmit",
      };

      const template = templateMap[approval_status];
      if (!template || !user) return;

      const notificationData: Record<string, unknown> = {
        user_name: `${user.first_name} ${user.last_name}`,
        task_title: task.title,
        reward_amount: task.reward.amount_per_worker || task.reward.amount,
      };

      if (rejection_reason) {
        notificationData.rejection_reason = rejection_reason;
      }

      notificationService.notify(
        template,
        {
          email: user.email,
          user_id: user._id,
          type: "SINGLE",
        },
        { email: true, inapp: true },
        notificationData,
      );
    },
  );

  _getLookups() {
    return [
      {
        $lookup: {
          from: "tasks", // target collection
          localField: "task_id", // local field
          foreignField: "_id", // foreign field
          as: "task", // output array field
        },
      },
      {
        $unwind: {
          path: "$task",
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $lookup: {
          from: "users", // target collection
          localField: "user_id", // local field
          foreignField: "_id", // foreign field
          as: "user", // output array field
        },
      },
      {
        $unwind: {
          path: "$user",
          preserveNullAndEmptyArrays: true,
        },
      },
    ]; // By default, no lookups
  }
}

module.exports = new TaskProofService();
