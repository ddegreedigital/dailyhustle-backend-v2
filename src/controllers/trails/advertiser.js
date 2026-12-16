const trailService = require("../../services/trails");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");

/**
 * Trail Controller
 *
 * Handles trail-related operations including:
 * - Retrieving trails with optional CSV download
 */
const trailController = {
  /**
   * Get trails with optional CSV download
   * @param {Object} req - Express request object
   * @param {Object} req.query - Query parameters
   * @param {boolean} [req.query.download] - Flag for CSV download
   * @param {Object} req.user.currentUser - Authenticated user
   */
  read: asyncControllerWrapper(async (req, res) => {
    const { download, ...queryParams } = req.query;
    const user = req.user.currentUser;
    const advertiser_id = req.user.currentUser._id;

    const data = await trailService.read({
      ...queryParams,
      user,
      advertiser_id,
    });

    if (download) {
      return res
        .status(200)
        .attachment("trails.csv")
        .type("text/csv")
        .send(data);
    }

    return sendResponse(200, "Trails retrieved successfully", data)(req, res);
  }),
};

module.exports = trailController;
