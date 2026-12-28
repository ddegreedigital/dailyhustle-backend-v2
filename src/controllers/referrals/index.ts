const ReferralService = require("../../services/referrals");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");

/**
 * Referral Controller
 *
 * Handles referral-related operations including:
 * - Getting referral statistics
 * - Managing hustle points
 */
const referralController = {
  requestReferralCode: asyncControllerWrapper(async (req, res) => {
    const params = req.body;
    params.user_id = req.user.currentUser._id;

    const referral_code = await ReferralService.requestReferralCode(params);
    sendResponse(
      200,
      "Referral code generated successfully.",
      referral_code,
    )(req, res);
  }),

  /**
   * Get referral statistics for the authenticated user
   * @param {Object} req - Express request object
   * @param {Object} req.user.currentUser - Authenticated user
   */
  getStats: asyncControllerWrapper(async (req, res) => {
    const params = { user_id: req.user.currentUser._id };
    const stats = await ReferralService.getReferralStats(params);
    // Today's terms for new referrals, so the app can say what a friend earns you.
    const inc = require("../../utils/incentives").get();
    if (stats && typeof stats === "object") stats.terms = { pct: inc.referral_pct, days: inc.referral_days, cap: inc.referral_cap };
    sendResponse(
      200,
      "Referral statistics retrieved successfully",
      stats,
    )(req, res);
  }),

  getHistory: asyncControllerWrapper(async (req, res) => {
    const params = { ...req.query, user_id: req.user.currentUser._id };
    const history = await ReferralService.getReferralHistory(params);

    if (req.query.download) {
      return res
        .status(200)
        .attachment("referrals.csv")
        .type("text/csv")
        .send(history);
    }

    sendResponse(
      200,
      "Referral history retrieved successfully",
      history[0],
    )(req, res);
  }),

  getReferralCode: asyncControllerWrapper(async (req, res) => {
    const params = { user_id: req.user.currentUser._id };
    const data = await ReferralService.getReferralCode(params);
    sendResponse(200, "Referral code retrieved successfully", data)(req, res);
  }),
};

module.exports = referralController;
