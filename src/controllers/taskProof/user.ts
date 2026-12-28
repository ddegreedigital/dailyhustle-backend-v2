const TaskProofService = require("../../services/taskProof");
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
   * Retrieve taskProof records with optional CSV download
   * @param {Object} req - Express request object
   * @param {Object} req.query - Filter parameters
   * @param {boolean} [req.query.download] - Flag to trigger CSV download
   */
  read: asyncControllerWrapper(async (req, res) => {
    const params = req.query;
    params["user_id"] = req.user.currentUser._id;

    if (params.task_id) {
      params["task_id"] = new mongoose.Types.ObjectId(`${params.task_id}`);
    }

    params["projection"] = {
      date: req.query.download
        ? {
            $dateToString: {
              date: "$createdAt",
              format: "%d-%m-%Y %H:%M",
            },
          }
        : "$createdAt",
      user_id: 1,
      task: {
        _id: 1,
        title: 1,
        description: 1,
        status: 1,
        category: 1,
        "reward.amount_per_worker": 1,
        "reward.currency": 1,
        slots: {
          max: 1,
          used: 1,
        },
        task_site: 1,
        links: 1,
        review_type: 1,
        date: "$createdAt",
        attachment: 1,
        min_duration: 1,
        complexity_rating: 1,
      },
      src: 1,
      link_proofs: 1,
      date_submitted: 1,
      approval_status: 1,
      submission_progress: 1,
      expires_at: 1,
    };

    const data = await TaskProofService.read(params);

    if (req.query.download) {
      return res
        .status(200)
        .attachment("task-proofs.csv")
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

    await TaskProofService.update({ ...params, id: req.params.id });
    sendResponse(200, "Sucessfully.")(req, res);
  }),

  /** Give up a task started but not sent: its place goes back to other workers. */
  giveUp: asyncControllerWrapper(async (req: any, res: any) => {
    if (!mongoose.isValidObjectId(req.params.id)) return sendResponse(404, "Record not found.")(req, res);
    const out = await require("../../services/tasks").giveUpStart({ proof_id: req.params.id, user_id: req.user.currentUser._id });
    sendResponse(200, "Task given up. Its place has gone back to other workers.", out)(req, res);
  }),

  stats: asyncControllerWrapper(async (req: any, res: any) => {
    const params = req.sanitizedQuery;
    params["user_id"] = req.user.currentUser._id;

    const data = await TaskProofService.stats(params);
    sendResponse(200, "taskProof retrieved successfully", data)(req, res);
  }),
};

module.exports = taskProofController;
