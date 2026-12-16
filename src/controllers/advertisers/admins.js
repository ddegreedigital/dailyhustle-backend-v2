const advertiserService = require("../../services/advertisers");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");

const advertiserController = {
  /**
   * Get all advertisers
   * @param {Object} req - Express request object
   */
  read: asyncControllerWrapper(async (req, res) => {
    const advertisers = await advertiserService.adminRead(req.sanitizedQuery);

    if (req.query.download) {
      return res
        .status(200)
        .attachment("employers.csv")
        .type("text/csv")
        .send(advertisers);
    }

    sendResponse(
      200,
      "Advertisers retrieved successfully",
      advertisers[0]
    )(req, res);
  }),

  /**
   * Get a single advertiser by ID
   * @param {Object} req - Express request object
   * @param {Object} req.params - Contains advertiser ID
   */
  readSingle: asyncControllerWrapper(async (req, res) => {
    const advertiser = await advertiserService.readSingle(
      { id: req.params.id },
      "-temp -totp -password"
    );
    sendResponse(200, "Successfully", advertiser)(req, res);
  }),

  /**
   * Update advertiser status
   * @param {Object} req - Express request object
   * @param {Object} req.params - Contains advertiser ID
   * @param {Object} req.body - Updated status data
   */
  updateStatus: asyncControllerWrapper(async (req, res) => {
    const { status } = req.body;
    const { id } = req.params;

    await advertiserService.adminUpdateStatus({ advertiser_id: id, status });
    sendResponse(200, "Advertiser status updated successfully")(req, res);
  }),

  /**
   * Get advertiser statistics
   * @param {Object} req - Express request object
   */
  stats: asyncControllerWrapper(async (req, res) => {
    const stats = await advertiserService.adminStats();
    sendResponse(
      200,
      "Advertiser statistics retrieved successfully",
      stats
    )(req, res);
  }),
};

module.exports = advertiserController;
