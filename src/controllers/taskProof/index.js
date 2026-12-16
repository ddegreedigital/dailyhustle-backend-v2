const TaskProofService = require("../../services/taskProof");
const TaskService = require("../../services/tasks");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");
const mongoose = require("mongoose");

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
    const { task_id, src, account_number, account_name, amount_deposited, referred_by } = req.body;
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
    const params = req.query;

    if (params.task_id) {
      params["task_id"] = new mongoose.Types.ObjectId(`${params.task_id}`);
    }

    const data = await TaskProofService.read(params);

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

  adminApproval: asyncControllerWrapper(async (req, res) => {
    const { admin_approval_status } = req.body;
    const { id } = req.params;

    const data = await TaskProofService.adminApproval({ id, admin_approval_status });
    sendResponse(200, "Successfully.", data)(req, res);
  }),
};

module.exports = taskProofController;
