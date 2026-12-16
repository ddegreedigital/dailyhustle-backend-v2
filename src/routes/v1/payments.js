const express = require("express");
const router = express.Router();
const { initializePayment, verifyPayment, handleWebhook } = require("../../controllers/payments");
const { isLoggedInAdvertiser } = require("../../middleware/auth");
const { inWorkspace } = require("../../middleware/workspace");

router.post("/initialize", isLoggedInAdvertiser, inWorkspace("wallet.fund"), initializePayment);
router.get("/verify/:reference", isLoggedInAdvertiser, inWorkspace("wallet.fund"), verifyPayment);
router.post("/webhook", express.raw({ type: "application/json" }), handleWebhook);

module.exports = router;