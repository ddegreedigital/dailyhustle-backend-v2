const router = require("express").Router();
const { isLoggedInAdmin } = require("../../middleware/auth");
const dashboardController = require("../../controllers/dashboard");

router.get("/stats", isLoggedInAdmin, dashboardController.getStats);
// Platform analytics: KPIs with the previous period, daily series, supply and
// demand, per work type, per country, worker journey and the money check.
router.get("/overview", isLoggedInAdmin, dashboardController.overview);
router.get(
  "/workers",
  isLoggedInAdmin,
  dashboardController.getWorkerAnalytics,
);
router.get("/jobs", isLoggedInAdmin, dashboardController.getJobAnalytics);
router.get(
  "/employers",
  isLoggedInAdmin,
  dashboardController.getEmployerAnalytics,
);

// Analytics drill-downs: the list behind each number, and the same list as CSV.
router.get("/details", isLoggedInAdmin, dashboardController.details);
router.get("/details/csv", isLoggedInAdmin, dashboardController.detailsCsv);

module.exports = router;
