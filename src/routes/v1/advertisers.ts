const router = require("express").Router();
const { isLoggedInAdvertiser, isLoggedInAdmin } = require("../../middleware/auth");
const advertiserController = require("../../controllers/advertisers");
const admin = require("../../controllers/advertisers/admins");
const team = require("../../controllers/team");
const { inWorkspace } = require("../../middleware/workspace");

// Advertiser routes
// Messages with DailyHustle (workers and employers never message each other).
const _msg = require("../../controllers/control");
router.get("/me/messages", isLoggedInAdvertiser, _msg.mine);
router.get("/me/messages/:id", isLoggedInAdvertiser, _msg.mineGet);
router.post("/me/messages", isLoggedInAdvertiser, _msg.mineStart);
router.post("/me/messages/:id/replies", isLoggedInAdvertiser, _msg.mineReply);
router.get("/me/referrals", isLoggedInAdvertiser, advertiserController.referralHistory);
router.get("/me/referrals/stats", isLoggedInAdvertiser, advertiserController.referralStats);
const kit = require("../../controllers/campaignKit");
const extras = require("../../controllers/employerExtras");
router.get("/me/billing", isLoggedInAdvertiser, inWorkspace("wallet.view"), extras.getBilling);
router.put("/me/billing", isLoggedInAdvertiser, inWorkspace("settings.edit"), extras.updateBilling);
router.get("/me/documents", isLoggedInAdvertiser, inWorkspace("wallet.view"), extras.documents);
router.get("/me/documents/export", isLoggedInAdvertiser, inWorkspace("wallet.view"), extras.exportDocuments);
router.get("/me/documents/:id", isLoggedInAdvertiser, inWorkspace("wallet.view"), extras.document);
router.get("/banks", isLoggedInAdvertiser, require("../../controllers/users").getBanks);
router.get("/me/withdrawals", isLoggedInAdvertiser, inWorkspace("wallet.view"), extras.withdrawSummary);
router.get("/me/withdrawals/quote", isLoggedInAdvertiser, inWorkspace("wallet.view"), extras.withdrawQuote);
router.post("/me/payout-account", isLoggedInAdvertiser, inWorkspace("wallet.withdraw"), extras.payoutAccount);
router.post("/me/withdrawals", isLoggedInAdvertiser, inWorkspace("wallet.withdraw"), extras.withdraw);
router.get("/me/account-number", isLoggedInAdvertiser, inWorkspace("wallet.view"), extras.myAccountNumber);
router.post("/me/account-number", isLoggedInAdvertiser, inWorkspace("wallet.fund"), extras.createAccountNumber);
router.post("/me/account-number/requery", isLoggedInAdvertiser, inWorkspace("wallet.fund"), extras.requeryAccountNumber);
router.get("/me/funding-transfers", isLoggedInAdvertiser, inWorkspace("wallet.view"), extras.myTransfers);
router.post("/me/funding-transfers", isLoggedInAdvertiser, inWorkspace("wallet.fund"), extras.requestTransfer);
router.post("/me/funding-transfers/:id/cancel", isLoggedInAdvertiser, inWorkspace("wallet.fund"), extras.cancelTransfer);
router.get("/api-keys", isLoggedInAdvertiser, inWorkspace("settings.edit"), extras.listKeys);
router.post("/api-keys", isLoggedInAdvertiser, inWorkspace("settings.edit"), extras.createKey);
router.delete("/api-keys/:id", isLoggedInAdvertiser, inWorkspace("settings.edit"), extras.revokeKey);
const p8 = require("../../controllers/phase8");
router.get("/webhooks", isLoggedInAdvertiser, inWorkspace("settings.edit"), p8.webhooksList);
router.post("/webhooks", isLoggedInAdvertiser, inWorkspace("settings.edit"), p8.webhooksCreate);
router.patch("/webhooks/:id", isLoggedInAdvertiser, inWorkspace("settings.edit"), p8.webhooksToggle);
router.delete("/webhooks/:id", isLoggedInAdvertiser, inWorkspace("settings.edit"), p8.webhooksRemove);
router.post("/webhooks/:id/test", isLoggedInAdvertiser, inWorkspace("settings.edit"), p8.webhooksTest);
router.get("/workers", isLoggedInAdvertiser, inWorkspace("submissions.review"), kit.listWorkers);
router.post("/workers", isLoggedInAdvertiser, inWorkspace("submissions.review"), kit.setWorker);
router.delete("/workers/:userId", isLoggedInAdvertiser, inWorkspace("submissions.review"), kit.removeWorker);
router.get("/me", isLoggedInAdvertiser, advertiserController.readSingle);
// Political account (needed for Political Campaign jobs)
const politicalCtl = require("../../controllers/political");
router.get("/me/political", isLoggedInAdvertiser, politicalCtl.mine);
router.post("/me/political", isLoggedInAdvertiser, inWorkspace("settings.edit"), politicalCtl.apply);
router.get("/political/admins", isLoggedInAdmin, politicalCtl.list);
router.get("/:id/political/letter/admins", isLoggedInAdmin, politicalCtl.letter);
router.post("/:id/political/admins", isLoggedInAdmin, politicalCtl.decide);
router.get("/me/wallet-balance", isLoggedInAdvertiser, inWorkspace("wallet.view"), advertiserController.walletBalance);

// Workspaces and team
router.get("/workspaces", isLoggedInAdvertiser, team.workspaces);
router.get("/invitations", isLoggedInAdvertiser, team.invitations);
router.post("/invitations/:id/accept", isLoggedInAdvertiser, team.accept);
router.get("/team", isLoggedInAdvertiser, inWorkspace("campaigns.view"), team.list);
router.post("/team", isLoggedInAdvertiser, inWorkspace("team.manage"), team.invite);
router.patch("/team/:id", isLoggedInAdvertiser, inWorkspace("team.manage"), team.changeRole);
router.delete("/team/:id", isLoggedInAdvertiser, inWorkspace("team.manage"), team.remove);
router.patch("/me", isLoggedInAdvertiser, advertiserController.update);
router.get("/", isLoggedInAdvertiser, advertiserController.readAll);

// admin routes
router.get("/admins", isLoggedInAdmin, admin.read);
router.get("/stats/admins", isLoggedInAdmin, admin.stats);
router.get("/top-spenders/admins", isLoggedInAdmin, advertiserController.getTopSpenders);
router.get("/:id/admins", isLoggedInAdmin, admin.readSingle);
// What workers say about this employer: stars, approval rate, review speed.
router.get("/:id/record/admins", isLoggedInAdmin, require("../../controllers/phase8").adminEmployerRecord);
router.patch("/:id/admins", isLoggedInAdmin, admin.updateStatus);

module.exports = router;