const authService = require("../../services/auths");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");
const { setAuthCookie } = require("../../utils/authCookies");

const authController = {
  /**
   * User login endpoint
   * @param {Object} req - Express request object
   * @param {Object} req.body - Contains email and password
   */
  login: asyncControllerWrapper(async (req, res) => {
    req.body = req.body || {};
    req.body.app = "admin";
    const data = await authService.login(req.body);
    if (data?.token) {
      setAuthCookie(res, "admin", data.token);
    }
    sendResponse(200, "Successful.", data)(req, res);
  }),

  verifyOTP: asyncControllerWrapper(async (req, res) => {
    req.body = req.body || {};
    req.body.app = "admin";
    await authService.verifyOTP(req.body);
    sendResponse(200, "Successful.")(req, res);
  }),

  sendOTP: asyncControllerWrapper(async (req, res) => {
    req.body = req.body || {};
    req.body.app = "admin";
    await authService.sendOTP(req.body);
    sendResponse(200, "OTP sent successfully.")(req, res);
  }),

  validateLogin: asyncControllerWrapper(async (req, res) => {
    req.body = req.body || {};
    req.body.app = "admin";
    const data = await authService.validateAdminLogin(req.body);
    if (data?.token) {
      setAuthCookie(res, "admin", data.token);
    }
    sendResponse(200, "Login successful.", data)(req, res);
  }),

  resetPassword: asyncControllerWrapper(async (req, res) => {
    req.body = req.body || {};
    req.body.app = "admin";
    await authService.resetPassword(req.body);
    sendResponse(200, "Password reset successfully")(req, res);
  }),

  claimBonus: asyncControllerWrapper(async (req, res) => {
    const result = await authService.claimBonus(req.body);
    sendResponse(200, result.message, { amount: result.amount })(req, res);
  }),
};

module.exports = authController;
