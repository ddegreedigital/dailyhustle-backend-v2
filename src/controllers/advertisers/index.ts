const { AppError } = require("../../middleware/error");
const advertiserService = require("../../services/advertisers");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");

const advertiserController = {
  /**
   * Create a new advertiser
   */
  create: asyncControllerWrapper(async (req, res) => {
    const advertiser = await advertiserService.create(req.body);
    sendResponse(201, "Advertiser created successfully", advertiser)(req, res);
  }),

  /**
   * Get all advertisers
   */
  readAll: asyncControllerWrapper(async (req, res) => {
    const advertisers = await advertiserService.read(req.sanitizedQuery || {});
    sendResponse(200, "Advertisers retrieved successfully", advertisers)(req, res);
  }),

  /**
   * Get a single advertiser by ID
   */
  readSingle: asyncControllerWrapper(async (req, res) => {
    const advertiser = await advertiserService.readSingle(
      { id: req.user.currentUser._id },
      "-temp -totp -password"
    );
    sendResponse(200, "Successfully", advertiser)(req, res);
  }),

  /**
   * Update an advertiser
   */
  // An employer may change only their own profile details here; account
  // status, role, referral, password and KYC approval are set by the platform.
  update: asyncControllerWrapper(async (req, res) => {
    const body = req.body || {};
    const allowed = ["first_name", "last_name", "photo", "phone", "kyc"];
    const extra = Object.keys(body).filter((k) => !allowed.includes(k));
    if (extra.length) throw new AppError(400, `These details can't be changed here: ${extra.join(", ")}.`);
    const clean = Object.fromEntries(allowed.filter((k) => k in body).map((k) => [k, body[k]]));
    // New ID details need checking again.
    if (clean.kyc && typeof clean.kyc === "object") clean.kyc = { ...clean.kyc, is_approved: false };
    const advertiser = await advertiserService.update(
      { ...clean, user_id: req.user.currentUser._id },
      req.user.currentUser,
      "-temp -totp"
    );
    sendResponse(200, "Successfully", advertiser)(req, res);
  }),

  /**
   * Delete an advertiser
   */
  delete: asyncControllerWrapper(async (req, res) => {
    await advertiserService.delete(req.params);
    sendResponse(200, "Advertiser deleted successfully")(req, res);
  }),

  referralHistory: asyncControllerWrapper(async (req, res) => {
    const params = req.sanitizedQuery;
    params["user_id"] = req.user.currentUser._id;

    const data = await advertiserService.referralHistory(params);
    sendResponse(200, "Successfully", data[0])(req, res);
  }),

  referralStats: asyncControllerWrapper(async (req, res) => {
    const params = req.sanitizedQuery;
    params["user_id"] = req.user.currentUser._id;

    const data = await advertiserService.referralStats(params);
    sendResponse(200, "Successfully", data)(req, res);
  }),

  walletBalance: asyncControllerWrapper(async (req, res) => {
    const params = req.sanitizedQuery;
    params["advertiser_id"] = req.user.currentUser._id;

    const data = await advertiserService.walletBalance(params);
    sendResponse(200, "Successfully", data)(req, res);
  }),

  getTopSpenders: asyncControllerWrapper(async (req, res) => {
    const data = await advertiserService.getTopSpenders();
    sendResponse(200, "Successfully", data)(req, res);
  }),
};

module.exports = advertiserController;