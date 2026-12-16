const SettingService = require("../../services/settings");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");

/**
 * setting CRUD Controller
 *
 * Handles basic CRUD operations with:
 * - Create, Read, Update, Delete functionality
 * - CSV download capability for read operations
 * - Authentication and authorization checks
 */
const settingController = {
  /**
   * Retrieve setting records with optional CSV download
   * @param {Object} req - Express request object
   * @param {Object} req.query - Filter parameters
   * @param {boolean} [req.query.download] - Flag to trigger CSV download
   */
  read: asyncControllerWrapper(async (req, res) => {
    const data = await SettingService.read(req.query);

    sendResponse(200, "settings retrieved successfully", data[0])(req, res);
  }),

  /**
   * Update an existing setting record
   * @param {Object} req - Express request object
   * @param {Object} req.params - Contains record ID
   * @param {Object} req.body - Updated data
   * @param {Object} req.user.currentUser - Authenticated user
   */
  update: asyncControllerWrapper(async (req, res) => {
    await SettingService.update(
      { ...req.body, id: req.params.id }
    );
    // A new VAT rate applies to the next campaign straight away on this server
    // (other servers pick it up within 5 minutes).
    if (req.body && typeof req.body.vat_pct !== "undefined") require("../../utils/pricing").setVatPct(req.body.vat_pct);
    sendResponse(200, "setting updated successfully")(req, res);
  }),
};

module.exports = settingController;
