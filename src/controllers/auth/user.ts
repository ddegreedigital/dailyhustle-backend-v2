const authService = require("../../services/auths");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");
const { setAuthCookie } = require("../../utils/authCookies");

/**
 * Authentication Controller
 *
 * Handles user authentication processes including:
 * - Registration and verification
 * - Login
 * - Password reset and change operations
 */
const authController = {
  /**
   * Register a new user
   * @param {Object} req - Express request object
   * @param {Object} req.body - User registration data
   */
  register: asyncControllerWrapper(async (req, res) => {
    req.body = req.body || {};
    req.body.app = "user";
    await authService.register(req.body);
    sendResponse(201, "Successful.")(req, res);
  }),

  validateRegistrationToken: asyncControllerWrapper(async (req, res) => {
    req.body = req.body || {};
    req.body.app = "user";
    const data = await authService.validateRegistrationToken(req.body);
    if (data?.token) {
      setAuthCookie(res, "user", data.token);
    }
    sendResponse(200, "Successful.", data)(req, res);
  }),

  sendOTP: asyncControllerWrapper(async (req, res) => {
    req.body = req.body || {};
    req.body.app = "user";
    await authService.sendOTP(req.body);
    sendResponse(200, "Successful.")(req, res);
  }),

  verifyOTP: asyncControllerWrapper(async (req, res) => {
    req.body = req.body || {};
    req.body.app = "user";
    await authService.verifyOTP(req.body);
    sendResponse(200, "Successful.")(req, res);
  }),

  verifyUsername: asyncControllerWrapper(async (req, res) => {
    req.body = req.body || {};
    req.body.app = "user";
    const data = await authService.verifyUsername(req.body);
    sendResponse(200, "Successful.", data)(req, res);
  }),

  /**
   * Authenticate user and return auth tokens
   * @param {Object} req - Express request object
   * @param {Object} req.body - Should contain email and password
   */
  login: asyncControllerWrapper(async (req, res) => {
    req.body = req.body || {};
    req.body.app = "user";
    const data = await authService.login(req.body);
    if (data?.token) {
      setAuthCookie(res, "user", data.token);
    }
    sendResponse(200, "Login successful", data)(req, res);
  }),

  /**
   * Reset user password
   * @param {Object} req - Express request object
   * @param {Object} req.body - Should contain new password and token
   */
  resetPassword: asyncControllerWrapper(async (req, res) => {
    req.body = req.body || {};
    req.body.app = "user";
    await authService.resetPassword(req.body);
    sendResponse(200, "Password reset successfully")(req, res);
  }),

  /**
   * OAuth login with Google or Facebook
   * @param {Object} req - Express request object
   * @param {Object} req.body - Should contain firebase_token
   */
  oauthLogin: asyncControllerWrapper(async (req, res) => {
    req.body = req.body || {};
    req.body.app = "user";
    const authData = await authService.oauthLogin(req.body);
    if (authData?.token) {
      setAuthCookie(res, "user", authData.token);
    }
    const message = authData.isNewUser
      ? "Account created and login successful"
      : "Login successful";
    sendResponse(200, message, {
      token: authData.token,
    })(req, res);
  }),

  /**
   * Complete user onboarding
   * @param {Object} req - Express request object
   * @param {Object} req.body - Should contain onboarding data
   */
  onboarding: asyncControllerWrapper(async (req, res) => {
    const data = await authService.onboarding(req.body, req.user.currentUser);
    sendResponse(200, "Onboarding completed successfully", data)(req, res);
  }),

  bonusOptions: asyncControllerWrapper(async (req, res) => {
    const data = await authService.bonusOptions(req.user.currentUser._id.toString());
    sendResponse(200, "Successfully.", data)(req, res);
  }),

  claimBonus: asyncControllerWrapper(async (req, res) => {
    req.body = req.body || {};
    req.body.user_id = req.user.currentUser._id.toString();
    await authService.claimBonus(req.body);
    sendResponse(200, "Bonus claimed successfully")(req, res);
  }),
};

module.exports = authController;
