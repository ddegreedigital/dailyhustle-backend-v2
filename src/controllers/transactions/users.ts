const transactionService = require("../../services/transactions");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");

const userTransactionController = {
  /**
   * Get all transactions for user
   */
  readAll: asyncControllerWrapper(async (req, res) => {
    const params = req.sanitizedQuery;
    params["user_id"] = req.user.currentUser._id;
    if (!params["status"]) {
      params["status"] = { $in: ["success", "failed", "pending", "held_kyc", "cancelled"] };
    }

    const data = await transactionService.read(params);
    sendResponse(200, "Successfully", data[0])(req, res);
  }),

  /**
   * Get a single transaction by ID for user
   */
  readSingle: asyncControllerWrapper(async (req, res) => {
    const transaction = await transactionService.readSingle({
      id: req.params.id,
      user_id: req.user.currentUser._id,
    });
    sendResponse(200, "Successfully", transaction)(req, res);
  }),
};

module.exports = userTransactionController;