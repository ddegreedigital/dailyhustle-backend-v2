const TaskService = require("../../services/tasks");
const TaskProofService = require("../../services/taskProof");
const AnalyticsService = require("../../services/analytics");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");
const mongoose = require("mongoose");
const politicalRules = require("../../utils/political");
const { taskModel: TaskModel } = require("../../models");

/**
 * task CRUD Controller
 *
 * Handles basic CRUD operations with:
 * - Create, Read, Update, Delete functionality
 * - CSV download capability for read operations
 * - Authentication and authorization checks
 */
const taskController = {
  /**
   * Retrieve task records with optional CSV download
   * @param {Object} req - Express request object
   * @param {Object} req.query - Filter parameters
   * @param {boolean} [req.query.download] - Flag to trigger CSV download
   */
  read: asyncControllerWrapper(async (req, res) => {
    const params = req.query;
    params["advertiser_id"] = new mongoose.Types.ObjectId(
      req.user.currentUser._id,
    );

    const data = await TaskService.read(params);

    if (req.query.download) {
      return res
        .status(200)
        .attachment("tasks.csv")
        .type("text/csv")
        .send(data);
    }

    sendResponse(200, "Successfully.", data[0])(req, res);
  }),

  /**
   * Get a single task record by ID
   * @param {Object} req - Express request object
   * @param {Object} req.params - Contains record ID
   * @param {Object} req.user.currentUser - Authenticated user
   */
  readSingle: asyncControllerWrapper(async (req, res) => {
    const data = await TaskService.readSingle(req.params);
    // Employers can only open their own campaigns.
    if (String(data.advertiser_id) !== String(req.user.currentUser._id)) {
      return sendResponse(404, "Record not found.")(req, res);
    }
    sendResponse(200, "Successfully.", data)(req, res);
  }),

  /** Approvals inbox: campaigns with work waiting, clean and flagged counts. */
  pending: asyncControllerWrapper(async (req, res) => {
    const data = await TaskService.pendingSummary({
      advertiser_id: req.user.currentUser._id,
      task_id: req.query.task_id && mongoose.isValidObjectId(req.query.task_id) ? req.query.task_id : null,
      include_items: req.query.items === "true",
    });
    sendResponse(200, "Successfully.", data)(req, res);
  }),

  /** Approve all clean work on one campaign. */
  /** Account Opening: compare entries with the provider's own report (owner only). */
  bankMatchPreview: asyncControllerWrapper(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return sendResponse(404, "Record not found.")(req, res);
    const bm = require("../../services/bankMatch");
    await bm.assertOwner(req.params.id, req.user.currentUser._id);
    const b = req.body || {};
    sendResponse(200, "Successfully.", await bm.preview(req.params.id, b.rows, { month: b.month }))(req, res);
  }),
  /** Pay the steps the report confirms (and close matches the employer ticked). */
  bankMatchApply: asyncControllerWrapper(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return sendResponse(404, "Record not found.")(req, res);
    const bm = require("../../services/bankMatch");
    await bm.assertOwner(req.params.id, req.user.currentUser._id);
    const b = req.body || {};
    const out = await bm.apply(req.params.id, b.rows, { month: b.month, approve_ids: b.approve_ids }, require("../../services/payments"));
    sendResponse(200, out.stopped ? out.stopped : `Paid ${out.payments} ${out.payments === 1 ? "step" : "steps"}.`, out)(req, res);
  }),
  /** Return the unused pay once the provider's reports are done. */
  bankSettle: asyncControllerWrapper(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return sendResponse(404, "Record not found.")(req, res);
    const out = await TaskService.settleAccountOpening({ id: req.params.id, advertiser_id: req.user.currentUser._id });
    sendResponse(200, out.refunded > 0 ? `₦${out.refunded.toLocaleString("en-NG")} is back in your wallet.` : "Settled. Nothing was left to return.", out)(req, res);
  }),

  approveClean: asyncControllerWrapper(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return sendResponse(404, "Record not found.")(req, res);
    const data = await TaskService.approveClean({ advertiser_id: req.user.currentUser._id, task_id: req.params.id }, req);
    sendResponse(200, `Approved ${data.approved} submissions.`, data)(req, res);
  }),

  /** Results for this workspace: spend, funnel, cost per approved action, per campaign. */
  analytics: asyncControllerWrapper(async (req, res) => {
    const data = await AnalyticsService.employerOverview({ advertiser_id: req.user.currentUser._id, days: req.query.days });
    sendResponse(200, "Successfully.", data)(req, res);
  }),

  /** Close a campaign and refund the money for slots that will never be paid. */
  close: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await TaskService.closeCampaign({
      id: req.params.id,
      advertiser_id: req.user.currentUser._id,
    });
    sendResponse(200, "Campaign closed.", data)(req, res);
  }),

  /** Top-up: add workers to a running, filled-up or closed campaign (preview: quote only). */
  topUp: asyncControllerWrapper(async (req: any, res: any) => {
    if (!mongoose.isValidObjectId(req.params.id)) return sendResponse(404, "Record not found.")(req, res);
    const preview = req.query.preview === "true" || (req.body && req.body.preview === true);
    const out = await TaskService.topUp({ id: req.params.id, advertiser_id: req.user.currentUser._id, workers: req.body && req.body.workers, closed_review_options: req.body && req.body.closed_review_options, preview });
    sendResponse(200, preview ? "Top-up quote." : `Added ${out.workers} workers${out.reopens ? " and reopened the campaign" : ""}.`, out)(req, res);
  }),

  /**
   * Update an existing task record
   * @param {Object} req - Express request object
   * @param {Object} req.params - Contains record ID
   * @param {Object} req.body - Updated data
   * @param {Object} req.user.currentUser - Authenticated user
   */
  update: asyncControllerWrapper(async (req, res) => {
    await TaskService.update(
      {
        ...req.body,
        id: req.params.id,
        user: req.user.currentUser,
      },
      null,
      req,
    );
    sendResponse(200, "Successfully.")(req, res);
  }),

  /**
   * Delete an task record
   * @param {Object} req - Express request object
   * @param {Object} req.params - Contains record ID
   * @param {Object} req.user.currentUser - Authenticated user
   */
  delete: asyncControllerWrapper(async (req, res) => {
    await TaskService.delete(req.params, req.user.currentUser);
    sendResponse(200, "Successfully.")(req, res);
  }),

  stats: asyncControllerWrapper(async (req, res) => {
    const params = req.query;
    params["advertiser_id"] = new mongoose.Types.ObjectId(
      req.user.currentUser._id,
    );
    const data = await TaskService.stats(params);
    sendResponse(200, "Successfully.", data)(req, res);
  }),

  /**
   * Retrieve taskProof records with optional CSV download
   * @param {Object} req - Express request object
   * @param {Object} req.query - Filter parameters
   * @param {boolean} [req.query.download] - Flag to trigger CSV download
   */
  submissions: asyncControllerWrapper(async (req, res) => {
    const params = req.query;

    // Submissions hold workers' personal data: only for the employer's own campaign.
    if (!params.task_id || !mongoose.Types.ObjectId.isValid(`${params.task_id}`)) {
      return sendResponse(400, "Choose a campaign.")(req, res);
    }
    const owned = await TaskModel.findOne({
      _id: params.task_id,
      advertiser_id: req.user.currentUser._id,
    }).select("category political.poll").lean();
    if (!owned) return sendResponse(404, "Record not found.")(req, res);
    params["task_id"] = new mongoose.Types.ObjectId(`${params.task_id}`);

    // Poll answers are political opinions: employers get totals only.
    if (politicalRules.hasPoll(owned) && req.query.download) return sendResponse(403, "Poll answers can't be downloaded. Use the poll totals.")(req, res);
    const data = await TaskProofService.read(params);
    if (!req.query.download && data && data[0]) data[0].data = politicalRules.forEmployer(owned, data[0].data);

    if (req.query.download) {
      return res
        .status(200)
        .attachment("taskProofs.csv")
        .type("text/csv")
        .send(data);
    }

    sendResponse(200, "Successful.", data[0])(req, res);
  }),

  advertiserApproval: asyncControllerWrapper(async (req, res) => {
    const { approval_status, task_proof_id, rejection_reason } = req.body;
    // The real signed-in employer, so the service can check the campaign is theirs.
    const user = req.user.currentUser;

    const data = await TaskProofService.update({
      id: task_proof_id,
      approval_status,
      rejection_reason,
      user,
    }, null, req);
    sendResponse(200, "Successfully.", data)(req, res);
  }),

  /**
   * Approve every submission in `task_proof_ids` (all pending, all from the
   * same campaign) as a single all-or-nothing payout.
   */
  bulkApproval: asyncControllerWrapper(async (req, res) => {
    const { task_proof_ids } = req.body;

    const data = await TaskProofService.bulkAdvertiserApprove(
      {
        task_proof_ids,
        advertiser_id: req.user.currentUser._id,
      },
      req,
    );

    sendResponse(200, "Successfully approved submissions.", data)(req, res);
  }),

  getAdvertiserSubmissions: asyncControllerWrapper(async (req, res) => {
    const params = req.query;
    params["advertiser_id"] = req.user.currentUser._id;

    const data = await TaskService.getAdvertiserSubmissions(params);

    if (req.query.download) {
      return res
        .status(200)
        .attachment("submissions.csv")
        .type("text/csv")
        .send(data);
    }

    sendResponse(200, "Successfully.", data[0])(req, res);
  }),
};

module.exports = taskController;
