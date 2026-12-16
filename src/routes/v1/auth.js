const router = require("express").Router();
const { isLoggedIn } = require("../../middleware/auth");
const authController = require("../../controllers/auth");
const admin = require("../../controllers/auth/admin");
const user = require("../../controllers/auth/user");
const advertiser = require("../../controllers/auth/advertiser");

// admin auth routes
router.post("/admins/login", admin.login);
router.post("/admins/validate-login", admin.validateLogin);
router.post("/admins/send-otp", admin.sendOTP);
router.post("/admins/verify-otp", admin.verifyOTP);
router.post("/admins/reset-password", admin.resetPassword);

// advertiser auth routes
router.post("/advertisers/login", advertiser.login);
router.post("/advertisers/register", advertiser.register);
router.post(
  "/advertisers/register/validate-token",
  advertiser.validateRegistrationToken
);
router.post("/advertisers/onboarding", isLoggedIn, advertiser.onboarding);
router.post("/advertisers/oauth-login", advertiser.oauthLogin);
router.post("/advertisers/verify-username", advertiser.verifyUsername);
router.post("/advertisers/send-otp", advertiser.sendOTP);
router.post("/advertisers/verify-otp", advertiser.verifyOTP);
router.post("/advertisers/reset-password", advertiser.resetPassword);

// user auth routes
router.post("/users/send-otp", user.sendOTP);
router.post("/users/verify-otp", user.verifyOTP);
router.post("/users/verify-username", user.verifyUsername);
router.post("/users/register", user.register);
router.post("/users/register/validate-token", user.validateRegistrationToken);
router.post("/users/onboarding", isLoggedIn, user.onboarding);
router.post("/users/login", user.login);
router.post("/users/oauth-login", user.oauthLogin);
router.post("/users/reset-password", user.resetPassword);
router.post("/users/claim-bonus", isLoggedIn, user.claimBonus);

// Protected routes (require authentication)
router.post("/change-password", isLoggedIn, authController.changePassword);

module.exports = router;
