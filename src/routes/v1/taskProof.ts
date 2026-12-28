const router = require("express").Router();
const { isLoggedIn, notOnHold } = require("../../middleware/auth");
// Workers on hold can't send proof; employers can still review what's waiting.
const workerNotOnHold = (req, res, next) => (String(req.user && req.user.currentUser && req.user.currentUser.type || "").toLowerCase() === "user" ? notOnHold(req, res, next) : next());
const taskProofController = require("../../controllers/taskProof");
const { employerWorkspace } = require("../../middleware/workspace");
const user = require("../../controllers/taskProof/user");
const kit = require("../../controllers/campaignKit");
const { isLoggedInAdmin, isLoggedInAdvertiser } = require("../../middleware/auth");
const { inWorkspace } = require("../../middleware/workspace");

// Appeals, bonuses
router.post("/users/:id/appeal", isLoggedIn, kit.fileAppeal);
router.post("/users/:id/give-up", isLoggedIn, user.giveUp);
const p8 = require("../../controllers/phase8");
router.get("/rating-tags", isLoggedIn, p8.ratingTags);
router.post("/users/:id/rate", isLoggedIn, p8.rateEmployer);
router.post("/:id/rate/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), p8.rateWorker);
router.get("/appeals/admins", isLoggedInAdmin, kit.listAppeals);
router.post("/:id/appeal/admins", isLoggedInAdmin, kit.decideAppeal);
router.get("/:id/admins", isLoggedInAdmin, taskProofController.adminReadSingle);
router.post("/:id/bonus/advertisers", isLoggedInAdvertiser, inWorkspace("wallet.fund"), kit.bonus);

router.get("/users", isLoggedIn, user.read);
router.patch("/users/:id", isLoggedIn, workerNotOnHold, user.update);
router.get("/users/stats", isLoggedIn, user.stats); 



router.post("/", isLoggedIn, workerNotOnHold, taskProofController.create);
router.patch("/:id", isLoggedIn, employerWorkspace("submissions.review"), workerNotOnHold, taskProofController.update);
router.get("/", isLoggedIn, employerWorkspace("submissions.review"), taskProofController.read);
router.get("/submission-stats", isLoggedInAdmin, taskProofController.submissionStats);

module.exports = router;