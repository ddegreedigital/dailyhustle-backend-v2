const jwt = require("jsonwebtoken");
const authService = require("../../services/auths");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");
const { deleteSession } = require("../../models/db/redis");
const {
  setAuthCookie,
  clearAuthCookie,
  getTokenFromCookies,
} = require("../../utils/authCookies");

async function performLogout(req, res, preferredApp = null) {
  let token = req.headers["authorization"] || req.headers["x-access-token"];
  if (token && token.startsWith("Bearer")) token = token.slice(7).trim();
  if (!token) {
    token = getTokenFromCookies(req, preferredApp);
  }

  let tokenApp = null;
  if (token && process.env.SECRET_KEY) {
    try {
      const decoded = jwt.verify(token, process.env.SECRET_KEY);
      const currentUser = decoded?.currentUser;
      if (currentUser?._id && currentUser?.type) {
        tokenApp = String(currentUser.type).toLowerCase();
        await deleteSession(`${tokenApp}-${currentUser._id}`);
      }
    } catch {
      // Ignore invalid/expired token during logout; still clear cookies.
    }
  }

  if (preferredApp) {
    clearAuthCookie(res, preferredApp);
  } else {
    const hintApp = req.headers?.["x-dh-app"] || tokenApp;
    if (hintApp) {
      clearAuthCookie(res, hintApp);
      clearAuthCookie(res, null);
    } else {
      clearAuthCookie(res, "user");
      clearAuthCookie(res, "advertiser");
      clearAuthCookie(res, "admin");
      clearAuthCookie(res, null);
    }
  }

  return sendResponse(200, "Logged out successfully.")(req, res);
}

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
  registerUser: asyncControllerWrapper(async (req, res) => {
    await authService.registerUser(req.body);
    sendResponse(
      201,
      "Registration successful. Please check your email for verification."
    )(req, res);
  }),

  /**
   * Resend registration verification code
   * @param {Object} req - Express request object
   * @param {Object} req.body - Should contain user email
   */
  resendVerificationCode: asyncControllerWrapper(async (req, res) => {
    await authService.resendRegistrationVerificationCode(req.body);
    sendResponse(200, "Verification code resent successfully")(req, res);
  }),

  /**
   * Validate registration token and complete registration
   * @param {Object} req - Express request object
   * @param {Object} req.body - Should contain verification token
   */
  completeRegistration: asyncControllerWrapper(async (req, res) => {
    await authService.validateRegistrationToken(req.body);
    sendResponse(200, "Registration completed successfully")(req, res);
  }),

  /**
   * Authenticate user and return auth tokens
   * @param {Object} req - Express request object
   * @param {Object} req.body - Should contain email and password
   */
  login: asyncControllerWrapper(async (req, res) => {
    const authData = await authService.login(req.body);
    if (authData?.token) {
      setAuthCookie(res, req.body?.app || "user", authData.token);
    }
    sendResponse(200, "Login successful", authData)(req, res);
  }),

  /**
   * Initiate password reset process
   * @param {Object} req - Express request object
   * @param {Object} req.body - Should contain user email
   */
  requestPasswordReset: asyncControllerWrapper(async (req, res) => {
    await authService.generateResetPasswordToken(req.body);
    sendResponse(200, "Password reset instructions sent to your email")(
      req,
      res
    );
  }),

  /**
   * Validate password reset token
   * @param {Object} req - Express request object
   * @param {Object} req.body - Should contain reset token
   */
  validateResetToken: asyncControllerWrapper(async (req, res) => {
    await authService.validateResetPasswordToken(req.body);
    sendResponse(200, "Reset token validated")(req, res);
  }),

  /**
   * Reset user password
   * @param {Object} req - Express request object
   * @param {Object} req.body - Should contain new password and token
   */
  resetPassword: asyncControllerWrapper(async (req, res) => {
    await authService.resetPassword(req.body);
    sendResponse(200, "Password reset successfully")(req, res);
  }),

  /**
   * Change password for authenticated user
   * @param {Object} req - Express request object
   */
  changePassword: asyncControllerWrapper(async (req, res) => {
    await authService.changePassword(
      { current_password: (req.body || {}).current_password, new_password: (req.body || {}).new_password },
      req.user.currentUser,
    );
    sendResponse(200, "Password changed successfully")(req, res);
  }),

  /**
   * OAuth login with Google or Facebook
   * @param {Object} req - Express request object
   * @param {Object} req.body - Should contain firebase_token
   */
  oauthLogin: asyncControllerWrapper(async (req, res) => {
    const authData = await authService.oauthLogin(req.body);
    if (authData?.token) {
      setAuthCookie(res, req.body?.app || "user", authData.token);
    }
    const message = authData.isNewUser ? "Account created and login successful" : "Login successful";
    sendResponse(200, message, { token: authData.token })(req, res);
  }),

  logout: asyncControllerWrapper(async (req, res) => {
    await performLogout(req, res, null);
  }),

  logoutAdmin: asyncControllerWrapper(async (req, res) => {
    await performLogout(req, res, "admin");
  }),

  logoutAdvertiser: asyncControllerWrapper(async (req, res) => {
    await performLogout(req, res, "advertiser");
  }),

  logoutUser: asyncControllerWrapper(async (req, res) => {
    await performLogout(req, res, "user");
  }),
};

module.exports = authController;
