const router = require("express").Router();
const { isLoggedIn, isLoggedInAdmin } = require("../../middleware/auth");
const userController = require("../../controllers/users");
const admin = require("../../controllers/users/admins");

// User routes
// router.post("/", isLoggedInAdmin, userController.create);

router.get("/me", isLoggedIn, userController.readSingle);
router.get("/me/wallet-balance", isLoggedIn, userController.walletBalance);
router.get("/me/bonus-balance", isLoggedIn, userController.bonusBalance);
router.patch("/me", isLoggedIn, userController.update);
// Political jobs: workers opt in (NDPA: political leaning is sensitive data).
const politicalCtl = require("../../controllers/political");
router.get("/me/political-consent", isLoggedIn, politicalCtl.consentOf);
router.post("/me/political-consent", isLoggedIn, politicalCtl.consent);
router.get("/me/bank-accounts", isLoggedIn, userController.getBankAccounts);
router.post("/me/bank-accounts", isLoggedIn, userController.addBankAccount);
router.patch(
  "/me/bank-accounts/default",
  isLoggedIn,
  userController.setDefaultAccount
);
router.post(
  "/me/bank-accounts/:accountId",
  isLoggedIn,
  userController.removeBankAccount
);
router.post("/verify-account", isLoggedIn, userController.verifyAccount);
router.get("/banks", isLoggedIn, userController.getBanks);
router.post("/me/withdrawal", isLoggedIn, userController.withdrawal);
router.get("/me/payout-options", isLoggedIn, userController.payoutOptions);
router.post("/me/withdrawals/:id/cancel", isLoggedIn, userController.cancelHeldWithdrawal);
router.post("/me/cashout", isLoggedIn, userController.cashout);
router.get("/me/rolling-jacket", isLoggedIn, userController.rollingJacket);

// router.put("/:id", isLoggedInAdmin, userController.update);
// router.delete("/:id", isLoggedInAdmin, userController.delete);

// admin routes
router.get("/admins", isLoggedInAdmin, admin.read);
router.get("/stats/admins", isLoggedInAdmin, admin.stats);
router.get(
  "/top-earners/admins",
  isLoggedInAdmin,
  userController.getTopEarners
);
router.get(
  "/withdrawals/pending/admins",
  isLoggedInAdmin,
  admin.pendingWithdrawals
);
router.patch(
  "/withdrawals/:transaction_id/complete/admins",
  isLoggedInAdmin,
  admin.completeWithdrawal
);
router.get("/kyc/submissions/admins", isLoggedInAdmin, admin.getKYCSubmissions);
router.get(
  "/kyc/pending-count/admins",
  isLoggedInAdmin,
  admin.getKYCPendingCount
);
router.patch("/:id/kyc/status/admins", isLoggedInAdmin, admin.updateKYCStatus);
router.get("/:id/admins", isLoggedInAdmin, admin.readSingle);
router.patch("/:id/admins", isLoggedInAdmin, admin.updateStatus);

module.exports = router;
