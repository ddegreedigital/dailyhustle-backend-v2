const express = require("express");
const referralController = require("../../controllers/referrals");
const { isLoggedIn } = require("../../middleware/auth");

const router = express.Router();

router.post("/request-code", isLoggedIn, referralController.requestReferralCode);
router.get("/code", isLoggedIn, referralController.getReferralCode);
router.get("/stats", isLoggedIn, referralController.getStats);
router.get("/history", isLoggedIn, referralController.getHistory);

module.exports = router;