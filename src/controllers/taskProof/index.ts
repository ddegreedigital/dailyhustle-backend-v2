const TaskProofService = require("../../services/taskProof");
const TaskService = require("../../services/tasks");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");
const mongoose = require("mongoose");
const { AppError } = require("../../middleware/error");
const { taskModel } = require("../../models");
const politicalRules = require("../../utils/political");

/**
 * taskProof CRUD Controller
 *
 * Handles basic CRUD operations with:
 * - Create, Read, Update, Delete functionality
 * - CSV download capability for read operations
 * - Authentication and authorization checks
 */
const taskProofController = {
  /**
   * Create a new taskProof record
   * @param {Object} req - Express request object
   * @param {Object} req.body - Data for new record
   * @param {Object} req.user.currentUser - Authenticated user
   */
  create: asyncControllerWrapper(async (req, res) => {
    // Starting a task goes through the same checks as /tasks/start (campaign
    // approved and open, one slot per worker, slots claimed atomically).
    // Only these fields are taken from the request.
    const { task_id, src, account_number, account_name, amount_deposited, referred_by } = req.body || {};
    if (!task_id) return sendResponse(400, "Task is required.")(req, res);
    const data = await TaskService.start({
      task_id,
      user_id: req.user.currentUser._id,
      src,
      account_number,
      account_name,
      amount_deposited,
      referred_by,
    });
    sendResponse(201, "Successfully", data)(req, res);
  }),

  /**
   * Retrieve taskProof records with optional CSV download
   * @param {Object} req - Express request object
   * @param {Object} req.query - Filter parameters
   * @param {boolean} [req.query.download] - Flag to trigger CSV download
   */
  read: asyncControllerWrapper(async (req, res) => {
    const params = { ...req.query };
    const me = req.user.currentUser;
    const type = me && me.type;
    let ownTask = null;

    if (params.task_id && !mongoose.isValidObjectId(params.task_id)) throw new AppError(400, "Invalid task id.");
    if (params.task_id) params.task_id = new mongoose.Types.ObjectId(`${params.task_id}`);

    // Scope who sees which submissions: staff see all, employers only their own
    // campaigns, workers only their own work (NDPA data minimisation).
    if (type === "Advertiser") {
      if (!params.task_id) throw new AppError(400, "Choose a campaign.");
      ownTask = await taskModel.findOne({ _id: params.task_id, advertiser_id: me._id }).select("category political.poll").lean();
      if (!ownTask) throw new AppError(404, "Campaign not found.");
      delete params.user_id;
    } else if (type !== "Admin") {
      params.user_id = new mongoose.Types.ObjectId(`${me._id}`);
    }

    // Poll answers are political opinions: employers get totals only.
    if (politicalRules.hasPoll(ownTask) && req.query.download) throw new AppError(403, "Poll answers can't be downloaded. Use the poll totals.");
    const data = await TaskProofService.read(params);
    if (ownTask && !req.query.download && data && data[0]) data[0].data = politicalRules.forEmployer(ownTask, data[0].data);

    if (req.query.download) {
      return res
        .status(200)
        .attachment("taskProofs.csv")
        .type("text/csv")
        .send(data);
    }

    sendResponse(200, "Successful.", data[0])(req, res);
  }),

  /**
   * Get a single taskProof record by ID
   * @param {Object} req - Express request object
   * @param {Object} req.params - Contains record ID
   * @param {Object} req.user.currentUser - Authenticated user
   */
  readSingle: asyncControllerWrapper(async (req, res) => {
    const data = await TaskProofService.readSingle(
      req.params,
      req.user.currentUser
    );
    sendResponse(200, "taskProof retrieved successfully", data)(req, res);
  }),

  /**
   * Update an existing taskProof record
   * @param {Object} req - Express request object
   * @param {Object} req.params - Contains record ID
   * @param {Object} req.body - Updated data
   * @param {Object} req.user.currentUser - Authenticated user
   */
  update: asyncControllerWrapper(async (req, res) => {
    const params = req.body;
    params.user = req.user.currentUser;

    await TaskProofService.update(
      { ...params, id: req.params.id },
    );
    sendResponse(200, "Successful")(req, res);
  }),

  /**
   * Delete an taskProof record
   * @param {Object} req - Express request object
   * @param {Object} req.params - Contains record ID
   * @param {Object} req.user.currentUser - Authenticated user
   */
  delete: asyncControllerWrapper(async (req, res) => {
    await TaskProofService.delete(req.params, req.user.currentUser);
    sendResponse(200, "taskProof deleted successfully")(req, res);
  }),

  submissionStats: asyncControllerWrapper(async (req, res) => {
    const data  = await TaskProofService.submissionStats(req.query);
    sendResponse(200, "Successfully.", data)(req, res);
  }),

  adminReadSingle: asyncControllerWrapper(async (req, res) => {
    const mongoose = require("mongoose");
    if (!mongoose.isValidObjectId(req.params.id)) {
      return sendResponse(404, "Submission not found.")(req, res);
    }
    const { taskProofModel } = require("../../models");
    const doc = await taskProofModel
      .findById(req.params.id)
      .populate("user_id", "first_name last_name username email")
      .populate("task_id", "title category sub_category reward slots advertiser_id")
      .lean();
    if (!doc) return sendResponse(404, "Submission not found.")(req, res);
    return sendResponse(200, "Successfully.", doc)(req, res);
  }),

  adminApproval: asyncControllerWrapper(async (req, res) => {
    const { admin_approval_status } = req.body || {};
    const { id } = req.params;

    const data = await TaskProofService.adminApproval({ id, admin_approval_status });
    sendResponse(200, "Successfully.", data)(req, res);
  }),
};

module.exports = taskProofController;
