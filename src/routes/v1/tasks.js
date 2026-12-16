const router = require("express").Router();
const {
  isLoggedInAdvertiser,
  isLoggedIn,
  isLoggedInAdmin,
} = require("../../middleware/auth");
const taskController = require("../../controllers/tasks");
const { inWorkspace } = require("../../middleware/workspace");

const advertiser = require("../../controllers/tasks/advertiser");
const admin = require("../../controllers/tasks/admin");

const kit = require("../../controllers/campaignKit");

// campaign wizard
router.get("/catalog/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.view"), kit.catalog);
router.post("/quote/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.view"), kit.quote);
router.post("/policy-check/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), kit.policyCheck);
router.post("/ai/brief/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), kit.writeBrief);
router.post("/ai/script/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), kit.writeScript);
// Staff writing a special task get the same AI writer (own daily limit per staff member).
router.post("/ai/brief/admins", isLoggedInAdmin, kit.writeBrief);
router.post("/bundle/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), require("../../controllers/employerExtras").bundle);
router.post("/review-deadline/run/admins", isLoggedInAdmin, kit.runOverdue);
const creativeCtl = require("../../controllers/creative");
// Creative briefs: portfolios and misuse reports (before the /:id routes).
router.get("/creative/portfolio/me", isLoggedIn, creativeCtl.portfolio("user"));
router.get("/creative/portfolio/:userId/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), creativeCtl.portfolio("advertiser"));
router.get("/creative/portfolio/:userId/admins", isLoggedInAdmin, creativeCtl.portfolio("admin"));
router.get("/creative/misuse/admins", isLoggedInAdmin, creativeCtl.misuseReports);
router.get("/:id/screening", isLoggedIn, kit.screeningStatus);
router.post("/:id/screening", isLoggedIn, kit.screeningSubmit);

// advertiser routes
router.get("/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.view"), advertiser.read);
router.get("/admins", isLoggedInAdmin, admin.read);
router.get("/admins/pending", isLoggedInAdmin, admin.pendingTasks);
router.post("/admins", isLoggedInAdmin, admin.create);
router.patch("/:id/admins", isLoggedInAdmin, admin.update);
router.patch("/:id/exceptions/admins", isLoggedInAdmin, admin.exception);
router.get(
  "/submissions/advertisers",
  isLoggedInAdvertiser,
  inWorkspace("submissions.review"),
  advertiser.submissions,
);
router.get(
  "/submissions/all/advertisers",
  isLoggedInAdvertiser,
  inWorkspace("submissions.review"),
  advertiser.getAdvertiserSubmissions,
);
router.get("/submissions/admins", isLoggedInAdmin, admin.submissions);
router.get("/stats/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.view"), advertiser.stats);
router.get("/pending/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), advertiser.pending);
router.get("/analytics/advertisers", isLoggedInAdvertiser, inWorkspace("analytics.view"), advertiser.analytics);
router.post("/:id/approve-clean/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), advertiser.approveClean);
router.get("/:id/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.view"), advertiser.readSingle);
router.get("/:id/admins", isLoggedInAdmin, admin.readSingle);
router.patch("/:id/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), advertiser.update);
router.post("/:id/close/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), advertiser.close);

router.post("/", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), taskController.create);
router.post("/start", isLoggedIn, taskController.start);
router.post("/resubmit", isLoggedIn, taskController.resubmit);
router.get("/", isLoggedIn, taskController.read);
router.get("/users", isLoggedIn, taskController.getUserTasks);
router.get("/stats/users", isLoggedIn, taskController.userStats);
router.get("/insights/users", isLoggedIn, taskController.workerInsights);
router.get("/:id", isLoggedIn, taskController.readSingle);
router.get(
  "/:task_id/closed-review-option",
  isLoggedIn,
  taskController.getClosedReviewOption,
);

// analytics endpoint
router.get(
  "/analytics/by-category",
  isLoggedInAdmin,
  taskController.getTasksByCategory,
);

router.delete("/:id/admins", isLoggedInAdmin, admin.adminDelete);
router.post("/submissions/admins", isLoggedInAdmin, admin.adminApproval);
router.post(
  "/submissions/advertisers",
  isLoggedInAdvertiser,
  inWorkspace("submissions.review"),
  advertiser.advertiserApproval,
);
router.post(
  "/submissions/advertisers/bulk-approve",
  isLoggedInAdvertiser,
  inWorkspace("submissions.review"),
  advertiser.bulkApproval,
);
router.post("/:id/admins/approval", isLoggedInAdmin, admin.adminTaskApproval);
// Creative briefs: entries, previews, choosing (pays and unlocks), revisions.
const creative = require("../../controllers/creative");
router.post("/:id/creative/entry", isLoggedIn, creative.submit);
router.post("/:id/creative/keep", isLoggedIn, creative.keep);
router.post("/:id/creative/misuse", isLoggedIn, creative.reportMisuse);
router.post("/:id/creative/late-pick/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), creative.latePick);
router.post("/:id/creative/misuse/admins", isLoggedInAdmin, creative.decideMisuse);
router.get("/:id/creative/mine", isLoggedIn, creative.mine);
router.post("/:id/creative/withdraw", isLoggedIn, creative.withdraw);
router.post("/:id/creative/revision", isLoggedIn, creative.revision);
router.get("/:id/creative/entries/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), creative.entries("advertiser"));
router.post("/:id/creative/shortlist/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), creative.shortlist);
router.post("/:id/creative/choose/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), creative.choose);
router.get("/:id/creative/entries/:entry/download/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), creative.download("advertiser"));
router.post("/:id/creative/revision/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), creative.requestRevision);
router.get("/:id/creative/entries/admins", isLoggedInAdmin, creative.entries("admin"));
router.get("/:id/creative/entries/:entry/download/admins", isLoggedInAdmin, creative.download("admin"));
router.post("/:id/creative/remove/admins", isLoggedInAdmin, creative.remove);

// AI data work: the in-app work player, results and recording reviews.
const dataWork = require("../../controllers/dataWork");
router.get("/:id/data/me", isLoggedIn, dataWork.me);
router.post("/:id/data/next", isLoggedIn, dataWork.next);
router.post("/:id/data/answer", isLoggedIn, dataWork.answer);
router.post("/:id/data/consent", isLoggedIn, dataWork.consent);
router.post("/:id/data/upload", isLoggedIn, dataWork.upload);
router.get("/:id/data/results/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.view"), dataWork.results("advertiser"));
router.get("/:id/data/review/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), dataWork.review("advertiser"));
router.post("/:id/data/review/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), dataWork.decide("advertiser"));
router.get("/:id/data/results/admins", isLoggedInAdmin, dataWork.results("admin"));
router.get("/:id/data/review/admins", isLoggedInAdmin, dataWork.review("admin"));
router.post("/:id/data/review/admins", isLoggedInAdmin, dataWork.decide("admin"));

// Bank account opening: match entries with the bank's referral report.
router.post("/:id/bank-match/preview/admins", isLoggedInAdmin, admin.bankMatchPreview);
router.post("/:id/bank-match/apply/admins", isLoggedInAdmin, admin.bankMatchApply);
router.post("/platform/auto-approve", isLoggedInAdmin, admin.platformAutoApprove);

module.exports = router;
