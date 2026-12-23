const router = require("express").Router();
const { isLoggedIn } = require("../../middleware/auth");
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
router.patch("/users/:id", isLoggedIn, user.update);
router.get("/users/stats", isLoggedIn, user.stats); 



router.post("/", isLoggedIn, taskProofController.create);
router.patch("/:id", isLoggedIn, employerWorkspace("submissions.review"), taskProofController.update);
router.get("/", isLoggedIn, employerWorkspace("submissions.review"), taskProofController.read);
router.get("/submission-stats", isLoggedInAdmin, taskProofController.submissionStats);

module.exports = router;