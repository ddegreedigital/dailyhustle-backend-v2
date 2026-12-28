const userService = require("../../services/users");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");

const userController = {
  /**
   * Get all users
   * @param {Object} req - Express request object
   */
  read: asyncControllerWrapper(async (req, res) => {
    const users = await userService.adminRead(req.sanitizedQuery);

    if (req.query.download) {
      return res
        .status(200)
        .attachment("workers.csv")
        .type("text/csv")
        .send(users);
    }

    sendResponse(200, "Users retrieved successfully", users[0])(req, res);
  }),

  /**
   * Get a single user by ID
   * @param {Object} req - Express request object
   * @param {Object} req.params - Contains user ID
   */
  /** Everything about one worker: profile, money, job counts (services/workerProfile). */
  profile: asyncControllerWrapper(async (req, res) => {
    sendResponse(200, "Successfully", await require("../../services/workerProfile").summary(req.params.id))(req, res);
  }),
  jobs: asyncControllerWrapper(async (req, res) => {
    sendResponse(200, "Successfully", await require("../../services/workerProfile").jobs(req.params.id, req.query || {}))(req, res);
  }),
  money: asyncControllerWrapper(async (req, res) => {
    sendResponse(200, "Successfully", await require("../../services/workerProfile").money(req.params.id, req.query || {}))(req, res);
  }),

  readSingle: asyncControllerWrapper(async (req, res) => {
    const user = await userService.readSingle(
      { id: req.params.id },
      "-temp -totp -password"
    );
    sendResponse(200, "Successfully", user)(req, res);
  }),

  /**
   * Update a user
   * @param {Object} req - Express request object
   * @param {Object} req.params - Contains user ID
   * @param {Object} req.body - Updated user data
   */
  update: asyncControllerWrapper(async (req, res) => {
    const user = await userService.update(
      { ...req.body, user_id: req.user.currentUser._id },
      req.user.currentUser,
      "-temp -totp"
    );
    sendResponse(200, "Successfully", user)(req, res);
  }),

  /**
   * Delete a user
   * @param {Object} req - Express request object
   * @param {Object} req.params - Contains user ID
   */
  delete: asyncControllerWrapper(async (req, res) => {
    await userService.delete(req.params);
    sendResponse(200, "User deleted successfully")(req, res);
  }),

  walletBalance: asyncControllerWrapper(async (req, res) => {
    const params = req.sanitizedQuery;
    params["user_id"] = req.user.currentUser._id;

    const data = await userService.walletBalance(params);
    sendResponse(200, "Successfully", data)(req, res);
  }),

  updateStatus: asyncControllerWrapper(async (req, res) => {
    const { status } = req.body;
    const { id } = req.params;

    await userService.adminUpdateStatus({ user_id: id, status });
    sendResponse(200, "User status updated successfully")(req, res);
  }),

  stats: asyncControllerWrapper(async (req, res) => {
    const stats = await userService.adminStats();
    sendResponse(
      200,
      "User statistics retrieved successfully",
      stats
    )(req, res);
  }),

  pendingWithdrawals: asyncControllerWrapper(async (req, res) => {
    const withdrawals = await userService.getPendingWithdrawals();
    sendResponse(
      200,
      "Pending withdrawals retrieved successfully",
      withdrawals
    )(req, res);
  }),

  completeWithdrawal: asyncControllerWrapper(async (req, res) => {
    const { transaction_id } = req.params;
    const { status, reason, payout_reference } = req.body;

    const result = await userService.completeWithdrawal({
      transaction_id,
      status,
      reason,
      payout_reference,
    }, req.user.currentUser);
    sendResponse(200, result.message, result)(req, res);
  }),

  getKYCSubmissions: asyncControllerWrapper(async (req, res) => {
    const kycSubmissions = await userService.getKYCSubmissions(
      req.sanitizedQuery
    );

    if (req.query.download) {
      return res
        .status(200)
        .attachment("kyc-submissions.csv")
        .type("text/csv")
        .send(kycSubmissions);
    }

    sendResponse(
      200,
      "KYC submissions retrieved successfully",
      kycSubmissions[0]
    )(req, res);
  }),

  getKYCPendingCount: asyncControllerWrapper(async (req, res) => {
    const result = await userService.getKYCPendingCount();
    sendResponse(
      200,
      "KYC pending count retrieved successfully",
      result
    )(req, res);
  }),

  updateKYCStatus: asyncControllerWrapper(async (req, res) => {
    const { id } = req.params;
    const { is_approved, rejection_reason } = req.body;

    await userService.updateKYCStatus({
      user_id: id,
      is_approved,
      rejection_reason,
    });
    const message = is_approved
      ? "KYC approved successfully"
      : "KYC rejected successfully";
    sendResponse(200, message)(req, res);
  }),
};

module.exports = userController;
