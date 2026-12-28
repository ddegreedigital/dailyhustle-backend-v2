/**
 * Admin tools (Phase 5). Every route needs an admin login; the staff role's
 * permission for each path is checked in isLoggedInAdmin (utils/adminRoles).
 */
const router = require("express").Router();
const { isLoggedInAdmin } = require("../../middleware/auth");
const c = require("../../controllers/adminTools");

router.get("/me", isLoggedInAdmin, c.me);
// Workers' and employers' accounts: on hold, suspend, reinstate, delete (Super Admin).
const ctl = require("../../controllers/control");
router.get("/accounts/:kind/:id/delete-check", isLoggedInAdmin, ctl.accountCheck);
router.post("/accounts/:kind/:id/:action", isLoggedInAdmin, ctl.account);
// Campaigns: pause, resume, stop (unused money back to the employer), delete.
router.post("/campaigns/:id/:action", isLoggedInAdmin, ctl.campaign);
// One submission with its proof, for the worker profile's job list.
router.get("/submissions/:id", isLoggedInAdmin, ctl.submission);
// Direct messages: staff to a worker or employer (the only way anyone messages workers).
router.get("/conversations", isLoggedInAdmin, ctl.staffList);
router.get("/conversations/with/:party/:id", isLoggedInAdmin, ctl.staffForParty);
router.get("/conversations/:id", isLoggedInAdmin, ctl.staffGet);
router.post("/conversations", isLoggedInAdmin, ctl.staffStart);
router.post("/conversations/:id/messages", isLoggedInAdmin, ctl.staffReply);
router.post("/conversations/:id/status", isLoggedInAdmin, ctl.staffStatus);

router.get("/staff", isLoggedInAdmin, c.staffList);
router.post("/staff", isLoggedInAdmin, c.staffInvite);
router.patch("/staff/:id/role", isLoggedInAdmin, c.staffRole);
router.patch("/staff/:id/status", isLoggedInAdmin, c.staffStatus);
router.delete("/staff/:id", isLoggedInAdmin, c.staffRemove);
router.get("/vat", isLoggedInAdmin, c.vatSummary);
router.post("/reconcile", isLoggedInAdmin, c.reconcileRun);
router.get("/reconcile", isLoggedInAdmin, c.reconcileHistory);
router.get("/held-payouts", isLoggedInAdmin, c.heldPayouts);
router.post("/held-payouts/release", isLoggedInAdmin, c.heldRelease);
router.post("/held-payouts/stop", isLoggedInAdmin, c.heldStop);
// Everything waiting for staff (counts only), for the dashboard and menu badges.
router.get("/queues", isLoggedInAdmin, c.queues);
router.get("/platform-wallet", isLoggedInAdmin, c.platformWallet);
router.post("/platform-wallet/topup", isLoggedInAdmin, c.platformTopup);
router.get("/platform-wallet/topup/:reference", isLoggedInAdmin, c.platformTopupVerify);
router.post("/platform-wallet/queued/pay", isLoggedInAdmin, c.platformPayQueued);
router.post("/platform-wallet/queued/:id/cancel", isLoggedInAdmin, c.platformCancelQueued);
router.get("/platform-funding", isLoggedInAdmin, c.fundingList);
router.post("/platform-funding", isLoggedInAdmin, c.fundingRecord);
router.post("/platform-funding/:id/decision", isLoggedInAdmin, c.fundingDecide);

router.get("/roles", isLoggedInAdmin, c.rolesList);
router.post("/roles", isLoggedInAdmin, c.roleCreate);
router.patch("/roles/:name", isLoggedInAdmin, c.roleUpdate);
router.delete("/roles/:name", isLoggedInAdmin, c.roleRemove);

router.get("/catalog", isLoggedInAdmin, c.catalogList);
router.put("/catalog-bulk", isLoggedInAdmin, c.catalogBulk);
router.get("/pricing-fees", isLoggedInAdmin, c.feesGet);
router.put("/pricing-fees", isLoggedInAdmin, c.feesSave);
router.put("/catalog/:category", isLoggedInAdmin, c.catalogSave);
router.delete("/catalog/:category", isLoggedInAdmin, c.catalogReset);

router.get("/legal", isLoggedInAdmin, c.legalList);
router.get("/legal/:slug", isLoggedInAdmin, c.legalGet);
router.post("/legal/:slug", isLoggedInAdmin, c.legalPublish);

router.get("/exports", isLoggedInAdmin, c.exportKinds);
router.get("/exports/:kind", isLoggedInAdmin, c.exportRun);

router.get("/messages", isLoggedInAdmin, c.messages);
router.get("/ledger", isLoggedInAdmin, c.ledgerSummary);
router.get("/ledger/entries", isLoggedInAdmin, c.ledgerEntries);

const extras = require("../../controllers/employerExtras");
router.get("/funding", isLoggedInAdmin, extras.adminTransfers);
router.get("/funding/unmatched", isLoggedInAdmin, extras.adminUnmatched);
router.post("/funding/unmatched/:id/match", isLoggedInAdmin, extras.adminMatchUnmatched);
router.post("/funding/unmatched/:id/return", isLoggedInAdmin, extras.adminReturnUnmatched);
router.get("/employer-withdrawals", isLoggedInAdmin, extras.adminEmployerWithdrawals);
router.post("/employer-withdrawals/:id/decision", isLoggedInAdmin, extras.adminDecideEmployerWithdrawal);
router.get("/banks", isLoggedInAdmin, require("../../controllers/users").getBanks);
router.get("/company-account", isLoggedInAdmin, extras.companyAccount);
router.put("/company-account", isLoggedInAdmin, extras.setCompanyAccount);
router.post("/funding/:id/confirm", isLoggedInAdmin, extras.adminConfirmTransfer);

const p8 = require("../../controllers/phase8");
router.get("/privacy", isLoggedInAdmin, p8.adminRequests);
router.post("/privacy/:id/decide", isLoggedInAdmin, p8.adminDecide);

module.exports = router;
