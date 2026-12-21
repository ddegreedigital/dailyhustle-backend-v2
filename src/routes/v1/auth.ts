const router = require("express").Router();
const { isLoggedIn, isLoggedInAdvertiser, createAuthRateLimiter } = require("../../middleware/auth");
const authController = require("../../controllers/auth");
const admin = require("../../controllers/auth/admin");
const user = require("../../controllers/auth/user");
const advertiser = require("../../controllers/auth/advertiser");

const authLimiter = createAuthRateLimiter({ max: 20, windowMs: 60 * 1000 });
const otpLimiter = createAuthRateLimiter({ max: 5, windowMs: 60 * 1000 });

// admin auth routes
router.post("/admins/login", authLimiter, admin.login);
router.post("/admins/validate-login", authLimiter, admin.validateLogin);
router.post("/admins/send-otp", otpLimiter, admin.sendOTP);
router.post("/admins/verify-otp", authLimiter, admin.verifyOTP);
router.post("/admins/reset-password", authLimiter, admin.resetPassword);
router.post("/admins/logout", authController.logoutAdmin);

// advertiser auth routes
router.post("/advertisers/login", authLimiter, advertiser.login);
router.post("/advertisers/register", authLimiter, advertiser.register);
router.post(
  "/advertisers/register/validate-token",
  authLimiter,
  advertiser.validateRegistrationToken
);
router.post("/advertisers/onboarding", isLoggedInAdvertiser, advertiser.onboarding);
router.post("/advertisers/oauth-login", authLimiter, advertiser.oauthLogin);
router.post("/advertisers/verify-username", authLimiter, advertiser.verifyUsername);
router.post("/advertisers/send-otp", otpLimiter, advertiser.sendOTP);
router.post("/advertisers/verify-otp", authLimiter, advertiser.verifyOTP);
router.post("/advertisers/reset-password", authLimiter, advertiser.resetPassword);
router.post("/advertisers/logout", authController.logoutAdvertiser);

// user auth routes
router.post("/users/send-otp", otpLimiter, user.sendOTP);
router.post("/users/verify-otp", authLimiter, user.verifyOTP);
router.post("/users/verify-username", authLimiter, user.verifyUsername);
router.post("/users/register", authLimiter, user.register);
router.post("/users/register/validate-token", authLimiter, user.validateRegistrationToken);
router.post("/users/onboarding", isLoggedIn, user.onboarding);
router.post("/users/login", authLimiter, user.login);
router.post("/users/oauth-login", authLimiter, user.oauthLogin);
router.post("/users/reset-password", authLimiter, user.resetPassword);
router.post("/users/claim-bonus", isLoggedIn, user.claimBonus);
router.post("/users/logout", authController.logoutUser);

// Protected routes (require authentication)
router.post("/change-password", isLoggedIn, authController.changePassword);
router.post("/logout", authController.logout);

module.exports = router;
