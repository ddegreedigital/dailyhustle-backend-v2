const router = require("express").Router();
const {
  isLoggedInAdvertiser,
  isLoggedIn,
  isLoggedInAdmin,
  notOnHold,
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
router.post("/bundle/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), notOnHold, require("../../controllers/employerExtras").bundle);
router.get("/bundles/advertisers", isLoggedInAdvertiser, require("../../controllers/employerExtras").bundleList);
router.get("/bundle/:bundleId/advertisers", isLoggedInAdvertiser, require("../../controllers/employerExtras").bundleSteps);
router.get("/bundle/:bundleId/admins", isLoggedInAdmin, require("../../controllers/employerExtras").bundleStepsAdmin);
router.post("/review-deadline/run/admins", isLoggedInAdmin, kit.runOverdue);
const creativeCtl = require("../../controllers/creative");
// Creative briefs: portfolios and misuse reports (before the /:id routes).
router.get("/creative/portfolio/me", isLoggedIn, creativeCtl.portfolio("user"));
router.get("/creative/portfolio/:userId/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), creativeCtl.portfolio("advertiser"));
router.get("/creative/portfolio/:userId/admins", isLoggedInAdmin, creativeCtl.portfolio("admin"));
router.get("/creative/misuse/admins", isLoggedInAdmin, creativeCtl.misuseReports);
const ugcCtl = require("../../controllers/ugc");
router.get("/ugc/disputes/admins", isLoggedInAdmin, ugcCtl.disputes);
router.get("/:id/screening", isLoggedIn, kit.screeningStatus);
router.post("/:id/screening", isLoggedIn, notOnHold, kit.screeningSubmit);

// advertiser routes
router.get("/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.view"), advertiser.read);
router.get("/admins", isLoggedInAdmin, admin.read);
router.get("/admins/pending", isLoggedInAdmin, admin.pendingTasks);
router.get("/spend-approvals/admins", isLoggedInAdmin, admin.spendApprovals);
router.post("/:id/spend-approval/admins", isLoggedInAdmin, admin.decideSpend);
router.post("/:id/spend-approval/resubmit/admins", isLoggedInAdmin, admin.resubmitSpend);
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
router.post("/:id/bank-match/preview/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), advertiser.bankMatchPreview);
router.post("/:id/bank-match/apply/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), advertiser.bankMatchApply);
router.post("/:id/bank-settle/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), advertiser.bankSettle);
router.post("/:id/approve-clean/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), advertiser.approveClean);
router.get("/:id/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.view"), advertiser.readSingle);
router.get("/:id/admins", isLoggedInAdmin, admin.readSingle);
router.patch("/:id/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), advertiser.update);
router.post("/:id/close/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), advertiser.close);
router.post("/:id/top-up/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), notOnHold, advertiser.topUp);
router.post("/:id/entries", isLoggedIn, notOnHold, require("../../controllers/specialEntries").submit);
router.get("/:id/entries/me", isLoggedIn, require("../../controllers/specialEntries").mine);
router.get("/:id/entries/admins", isLoggedInAdmin, require("../../controllers/specialEntries").staffList);
router.post("/:id/entries/review/admins", isLoggedInAdmin, require("../../controllers/specialEntries").staffDecide);
router.post("/:id/entries/release/admins", isLoggedInAdmin, require("../../controllers/specialEntries").staffRelease);
router.post("/:id/entries/stop-payout/admins", isLoggedInAdmin, require("../../controllers/specialEntries").staffStop);

router.post("/", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), notOnHold, taskController.create);
router.post("/start", isLoggedIn, notOnHold, taskController.start);
router.post("/resubmit", isLoggedIn, notOnHold, taskController.resubmit);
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

// Delete only a stopped campaign with nothing waiting (POST /admin/campaigns/:id/delete).
router.delete("/:id/admins", isLoggedInAdmin, (req, res, next) => { req.params.action = "delete"; next(); }, require("../../controllers/control").campaign);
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
router.get("/:id/political/poll/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), require("../../controllers/political").poll("advertiser"));
router.get("/:id/political/poll/admins", isLoggedInAdmin, require("../../controllers/political").poll("admin"));
// FMCG: outlet results and survey totals.
const fmcgCtl = require("../../controllers/fmcg");
router.get("/:id/fmcg/results/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), fmcgCtl.results("advertiser"));
router.get("/:id/fmcg/results/admins", isLoggedInAdmin, fmcgCtl.results("admin"));
// UGC Creation: creators apply, get hired and deliver step by step.
router.post("/:id/ugc/apply", isLoggedIn, notOnHold, ugcCtl.apply);
router.get("/:id/ugc/mine", isLoggedIn, ugcCtl.mine);
router.post("/:id/ugc/withdraw", isLoggedIn, ugcCtl.withdraw);
router.post("/:id/ugc/address", isLoggedIn, ugcCtl.address);
router.post("/:id/ugc/received", isLoggedIn, ugcCtl.received);
router.post("/:id/ugc/receipt", isLoggedIn, ugcCtl.receipt);
router.post("/:id/ugc/concept", isLoggedIn, ugcCtl.concept);
router.post("/:id/ugc/draft", isLoggedIn, ugcCtl.draft);
router.post("/:id/ugc/final", isLoggedIn, ugcCtl.final);
router.get("/:id/ugc/jobs/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), ugcCtl.jobs("advertiser"));
router.post("/:id/ugc/hire/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), ugcCtl.hire);
router.post("/:id/ugc/decline/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), ugcCtl.decline);
router.post("/:id/ugc/shipped/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), ugcCtl.shipped);
router.post("/:id/ugc/concept/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), ugcCtl.concept_);
router.post("/:id/ugc/draft/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), ugcCtl.draft_);
router.post("/:id/ugc/accept/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), ugcCtl.accept);
router.post("/:id/ugc/reject/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), ugcCtl.reject);
router.post("/:id/ugc/cancel/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), ugcCtl.cancel);
router.post("/:id/ugc/extend/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), ugcCtl.extend);
router.post("/:id/ugc/release/advertisers", isLoggedInAdvertiser, inWorkspace("campaigns.edit"), ugcCtl.release);
router.get("/:id/ugc/jobs/:job/download/advertisers", isLoggedInAdvertiser, inWorkspace("submissions.review"), ugcCtl.download("advertiser"));
router.get("/:id/ugc/jobs/admins", isLoggedInAdmin, ugcCtl.jobs("admin"));
router.get("/:id/ugc/jobs/:job/download/admins", isLoggedInAdmin, ugcCtl.download("admin"));
router.post("/:id/ugc/dispute/admins", isLoggedInAdmin, ugcCtl.decide);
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
