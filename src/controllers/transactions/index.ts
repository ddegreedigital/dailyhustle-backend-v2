const transactionService = require("../../services/transactions");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");

const transactionController = {
  /**
   * Get all transactions
   */
  readAll: asyncControllerWrapper(async (req, res) => {
    const params = req.sanitizedQuery;
    params["advertiser_id"] = req.user.currentUser._id;
    params["status"] = { $in: ["success", "failed"] };

    const data = await transactionService.read(params);
    sendResponse(200, "Successfully", data[0])(req, res);
  }),

  /**
   * Get a single transaction by ID
   */
  readSingle: asyncControllerWrapper(async (req, res) => {
    const transaction = await transactionService.readSingle({
      id: req.params.id,
      advertiser_id: req.user.currentUser._id,
    });
    sendResponse(200, "Successfully", transaction)(req, res);
  }),

  /**
   * Get total spent on tasks
   */
  getTotalSpent: asyncControllerWrapper(async (req, res) => {
    const advertiser_id = req.user.currentUser._id;
    const { total_spent, total_deposited } = await transactionService.getTotalSpent({ advertiser_id });
    const wallet_balance = total_deposited - total_spent;
    sendResponse(200, "Successfully", { total_spent, total_deposited, wallet_balance, currency: "NGN" })(req, res);
  }),
};

module.exports = transactionController;