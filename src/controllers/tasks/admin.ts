const TaskProofService = require("../../services/taskProof");
const TaskService = require("../../services/tasks");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");
const mongoose = require("mongoose");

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
   * Create a new task record
   * @param {Object} req - Express request object
   * @param {Object} req.body - Data for new record
   * @param {Object} req.user.currentUser - Authenticated user
   */
  create: asyncControllerWrapper(async (req: any, res: any) => {
    const params = req.body || {};
    params["admin_approval_status"] = "approved";
    params["is_admin_created"] = true;

    const doc = await TaskService.create(params, req.user.currentUser);
    const waiting = doc && doc.spend_approval && doc.spend_approval.status === "waiting";
    sendResponse(201, waiting
      ? "Special Task saved. Its budget needs a second approval: another staff member must approve it under Approvals before workers see it."
      : "Special Task created for this employer successfully.", doc ? { id: doc._id, admin_approval_status: doc.admin_approval_status, spend_approval: doc.spend_approval || null } : null)(
      req,
      res,
    );
  }),

  /** Special Tasks waiting for a second staff approval of their budget. */
  spendApprovals: asyncControllerWrapper(async (req, res) => {
    const data = await TaskService.spendApprovals();
    sendResponse(200, "Successfully.", data)(req, res);
  }),
  resubmitSpend: asyncControllerWrapper(async (req, res) => {
    const data = await TaskService.resubmitSpend({ id: req.params.id, note: req.body && req.body.note }, req.user.currentUser);
    sendResponse(200, data.status === "waiting" ? "Sent for a second approval again." : "Under the limit now, so it's live.", data)(req, res);
  }),
  decideSpend: asyncControllerWrapper(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return sendResponse(404, "Record not found.")(req, res);
    const b = req.body || {};
    const data = await TaskService.decideSpend({ id: req.params.id, decision: b.decision, reason: b.reason }, req.user.currentUser);
    try { require("../../services/trails").create(req, "Special Tasks", b.decision === "approved" ? "Second approval granted" : "Second approval rejected", { task_id: req.params.id, budget: data && data.spend_approval && data.spend_approval.budget, reason: b.reason }); } catch { /* audit must not block */ }
    sendResponse(200, b.decision === "approved" ? "Approved. Workers can see this Special Task now." : "Rejected. It stays hidden from workers.", data)(req, res);
  }),

  /**
   * Update an existing task record
   * @param {Object} req - Express request object
   * @param {Object} req.params - Contains record ID
   * @param {Object} req.body - Updated data
   * @param {Object} req.user.currentUser - Authenticated user
   */
  /** Approve or decline an employer's request for repeats or repeated details. */
  exception: asyncControllerWrapper(async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return sendResponse(404, "Record not found.")(req, res);
    const b = req.body || {};
    const data = await TaskService.decideException({ id: req.params.id, kind: b.kind, decision: b.decision, admin: req.user.currentUser._id });
    sendResponse(200, "Saved.", data)(req, res);
  }),
  update: asyncControllerWrapper(async (req, res) => {
    await TaskService.adminUpdate({ ...req.body, id: req.params.id });
    sendResponse(200, "Successfully.")(req, res);
  }),

  /**
   * Retrieve pending task records that need admin approval
   * @param {Object} req - Express request object
   * @param {Object} req.query - Filter parameters
   */
  pendingTasks: asyncControllerWrapper(async (req, res) => {
    const data = await TaskService.adminPendingTasks(req.query);
    sendResponse(200, "Successfully.", data[0])(req, res);
  }),

  /**
   * Retrieve task records with optional CSV download
   * @param {Object} req - Express request object
   * @param {Object} req.query - Filter parameters
   * @param {boolean} [req.query.download] - Flag to trigger CSV download
   */
  read: asyncControllerWrapper(async (req, res) => {
    const params = req.query;

    const data = await TaskService.adminRead(params);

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
    const data = await TaskService.adminReadSingle(req.params);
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

  adminDelete: asyncControllerWrapper(async (req, res) => {
    await TaskService.adminDelete(req.params);
    sendResponse(200, "Successfully.")(req, res);
  }),

  /** Bank account opening: compare entries with the bank's referral report. */
  bankMatchPreview: asyncControllerWrapper(async (req, res) => {
    const b = req.body || {};
    const data = await require("../../services/bankMatch").preview(req.params.id, b.rows, { month: b.month });
    sendResponse(200, "Successfully.", data)(req, res);
  }),
  /** Pay the entries the bank's report confirms (and close matches staff ticked). */
  bankMatchApply: asyncControllerWrapper(async (req, res) => {
    const b = req.body || {};
    const out = await require("../../services/bankMatch").apply(req.params.id, b.rows, { month: b.month, approve_ids: b.approve_ids }, require("../../services/payments"));
    try { Promise.resolve(require("../../services/trails").create(req, "Tasks", "Provider report matched", { task_id: req.params.id, month: b.month, payments: out.payments, amount: out.amount, failed: out.failed.length, ...out.summary })).catch(() => null); } catch { /* audit must not block */ }
    sendResponse(200, out.stopped ? out.stopped : `Made ${out.payments} ${out.payments === 1 ? "payment" : "payments"}.`, out)(req, res);
  }),

  adminApproval: asyncControllerWrapper(async (req, res) => {
    const { admin_approval_status, task_proof_id, rejection_reason } = req.body || {};

    const data = await TaskProofService.adminApproval({
      id: task_proof_id,
      admin_approval_status,
      rejection_reason,
    });
    sendResponse(200, "Successfully.", data)(req, res);
  }),

  adminTaskApproval: asyncControllerWrapper(async (req, res) => {
    const { admin_approval_status, admin_rejection_reason } = req.body || {};
    const { id } = req.params;

    const data = await TaskService.adminTaskApproval({
      id,
      admin_approval_status,
      admin_rejection_reason,
    });
    sendResponse(200, "Task approval updated successfully.", data)(req, res);
  }),

  platformAutoApprove: asyncControllerWrapper(async (req, res) => {
    const data = await TaskService.platformAutoApprove();
    sendResponse(
      200,
      "Platform auto-approval completed successfully.",
      data,
    )(req, res);
  }),
};

module.exports = taskController;
