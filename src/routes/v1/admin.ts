/**
 * Admin tools (Phase 5). Every route needs an admin login; the staff role's
 * permission for each path is checked in isLoggedInAdmin (utils/adminRoles).
 */
const router = require("express").Router();
const { isLoggedInAdmin } = require("../../middleware/auth");
const c = require("../../controllers/adminTools");

router.get("/me", isLoggedInAdmin, c.me);

router.get("/staff", isLoggedInAdmin, c.staffList);
router.post("/staff", isLoggedInAdmin, c.staffInvite);
router.patch("/staff/:id/role", isLoggedInAdmin, c.staffRole);
router.patch("/staff/:id/status", isLoggedInAdmin, c.staffStatus);
router.delete("/staff/:id", isLoggedInAdmin, c.staffRemove);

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
router.post("/funding/:id/confirm", isLoggedInAdmin, extras.adminConfirmTransfer);

const p8 = require("../../controllers/phase8");
router.get("/privacy", isLoggedInAdmin, p8.adminRequests);
router.post("/privacy/:id/decide", isLoggedInAdmin, p8.adminDecide);

module.exports = router;
