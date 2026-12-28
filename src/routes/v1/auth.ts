const router = require("express").Router();
const { isLoggedIn, isLoggedInAdvertiser } = require("../../middleware/auth");
const { LIMITS } = require("../../middleware/security");
const authController = require("../../controllers/auth");
const admin = require("../../controllers/auth/admin");
const user = require("../../controllers/auth/user");
const advertiser = require("../../controllers/auth/advertiser");

// admin auth routes
router.post("/admins/login", LIMITS.login, admin.login);
router.post("/admins/validate-login", LIMITS.otpVerify, admin.validateLogin);
router.post("/admins/send-otp", LIMITS.otpSend, admin.sendOTP);
router.post("/admins/verify-otp", LIMITS.otpVerify, admin.verifyOTP);
router.post("/admins/reset-password", LIMITS.reset, admin.resetPassword);
router.post("/admins/logout", authController.logoutAdmin);

// advertiser auth routes
router.post("/advertisers/login", LIMITS.login, advertiser.login);
router.post("/advertisers/register", LIMITS.register, advertiser.register);
router.post(
  "/advertisers/register/validate-token",
  LIMITS.otpVerify,
  advertiser.validateRegistrationToken
);
router.post("/advertisers/onboarding", isLoggedInAdvertiser, advertiser.onboarding);
router.post("/advertisers/onboarding", isLoggedInAdvertiser, advertiser.onboarding);
router.post("/advertisers/oauth-login", LIMITS.login, advertiser.oauthLogin);
router.post("/advertisers/verify-username", LIMITS.lookup, advertiser.verifyUsername);
router.post("/advertisers/send-otp", LIMITS.otpSend, advertiser.sendOTP);
router.post("/advertisers/verify-otp", LIMITS.otpVerify, advertiser.verifyOTP);
router.post("/advertisers/reset-password", LIMITS.reset, advertiser.resetPassword);
router.post("/advertisers/logout", authController.logoutAdvertiser);

// user auth routes
router.post("/users/send-otp", LIMITS.otpSend, user.sendOTP);
router.post("/users/verify-otp", LIMITS.otpVerify, user.verifyOTP);
router.post("/users/verify-username", LIMITS.lookup, user.verifyUsername);
router.post("/users/register", LIMITS.register, user.register);
router.post("/users/register/validate-token", LIMITS.otpVerify, user.validateRegistrationToken);
router.post("/users/onboarding", isLoggedIn, user.onboarding);
router.post("/users/login", LIMITS.login, user.login);
router.post("/users/oauth-login", LIMITS.login, user.oauthLogin);
router.post("/users/reset-password", LIMITS.reset, user.resetPassword);
router.get("/users/bonus-options", isLoggedIn, user.bonusOptions);
router.post("/users/claim-bonus", isLoggedIn, user.claimBonus);
router.post("/users/logout", authController.logoutUser);

// Protected routes (require authentication)
router.post("/change-password", LIMITS.reset, isLoggedIn, authController.changePassword);
router.post("/logout", authController.logout);

module.exports = router;
