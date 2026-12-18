const dashboardService = require("../../services/dashboard");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");

const AnalyticsService = require("../../services/analytics");
const drilldown = require("../../services/drilldown");
const trailService = require("../../services/trails");

const dashboardController = {
  /** The records behind an analytics number (same filter as the card). */
  details: asyncControllerWrapper(async (req, res) => {
    sendResponse(200, "Successfully.", await drilldown.list(req.query || {}))(req, res);
  }),
  /** Same list as CSV; needs the export permission and is audited. */
  detailsCsv: asyncControllerWrapper(async (req, res) => {
    const out = await drilldown.csv(req.query || {});
    try { Promise.resolve(trailService.create(req, "Exports", "Download", { kind: "analytics", metric: req.query.metric, value: req.query.value, period: req.query.period, from: req.query.from, to: req.query.to, rows: out.count })).catch(() => null); } catch { /* the audit must not break the download */ }
    res.status(200).attachment(out.filename).type("text/csv").send(out.csv);
  }),

  overview: asyncControllerWrapper(async (req, res) => {
    const data = await AnalyticsService.adminOverview({ days: req.query.days });
    sendResponse(200, "Successfully.", data)(req, res);
  }),

  /**
   * Tier 1 KPI cards for the main admin dashboard.
   * @param {Object} req.query
   * @param {string} [req.query.period] - today|7d|30d|90d|year|custom (default 7d)
   * @param {string} [req.query.from] - required when period=custom (ISO date)
   * @param {string} [req.query.to] - required when period=custom (ISO date)
   */
  getStats: asyncControllerWrapper(async (req, res) => {
    const stats = await dashboardService.getTier1Stats(req.query);
    sendResponse(200, "Dashboard statistics retrieved successfully", stats)(
      req,
      res,
    );
  }),

  /**
   * Worker analytics (registration, profile, activity breakdowns).
   * @param {Object} req.query - same period params as getStats
   */
  getWorkerAnalytics: asyncControllerWrapper(async (req, res) => {
    const stats = await dashboardService.getWorkerAnalytics(req.query);
    sendResponse(200, "Worker analytics retrieved successfully", stats)(
      req,
      res,
    );
  }),

  /**
   * Job/gig analytics (status, performance, category/location breakdowns).
   * @param {Object} req.query - same period params as getStats
   */
  getJobAnalytics: asyncControllerWrapper(async (req, res) => {
    const stats = await dashboardService.getJobAnalytics(req.query);
    sendResponse(200, "Job analytics retrieved successfully", stats)(
      req,
      res,
    );
  }),

  /**
   * Employer analytics (registration, verification, activity breakdowns).
   * @param {Object} req.query - same period params as getStats
   */
  getEmployerAnalytics: asyncControllerWrapper(async (req, res) => {
    const stats = await dashboardService.getEmployerAnalytics(req.query);
    sendResponse(200, "Employer analytics retrieved successfully", stats)(
      req,
      res,
    );
  }),
};

module.exports = dashboardController;
