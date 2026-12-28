/**
 * Task housekeeping on a schedule. Every job is safe to run on several
 * servers at once: each change is claimed atomically.
 * - every 10 min: free slots whose time ran out; auto-review "Auto" campaigns
 * - hourly: approve and pay work the employer didn't review in time
 * - daily 9:00: push reminder to employers with work waiting
 * - every minute: employer webhooks; every 5 min: AI proof checks;
 *   hourly: close campaigns past their end date (refunding unused money)
 * Set TASK_JOBS=off to stop them on a server (e.g. a second instance).
 */
const cron = require("node-cron");
const logger = require("../logger");

const run = (name, fn) => async () => {
  try {
    const r = await fn();
    logger.info(`${name}: ${JSON.stringify(r)}`);
  } catch (err) {
    logger.error(`${name} failed`, err);
  }
};

const startAll = () => {
  // Platform builder changes: load now and refresh every 5 minutes on every
  // server, so all servers price campaigns the same way.
  const catalog = require("../services/platformCatalog");
  setTimeout(() => catalog.load(), 3000);
  cron.schedule("*/5 * * * *", () => catalog.load());
  if (process.env.TASK_JOBS === "off") return;
  const tasks = require("../services/tasks");
  const taskProofService = require("../services/taskProof");
  const trust = require("../services/trust");
  cron.schedule("*/10 * * * *", run("release-expired-starts", () => tasks.releaseExpiredStarts()));
  cron.schedule("5-59/10 * * * *", run("auto-review", () => tasks.autoReview()));
  cron.schedule("41 3 * * *", run("account-opening-settle", () => tasks.settleDueAccountOpening()));
  cron.schedule("17 * * * *", run("approve-overdue", () => trust.autoApproveOverdue(taskProofService)));
  cron.schedule("* * * * *", run("webhooks", () => require("../services/webhooks").deliverDue()));
  cron.schedule("*/5 * * * *", run("ai-proof-check", () => require("../services/proofChecks").runQueued()));
  cron.schedule("23 * * * *", run("close-ended-campaigns", () => tasks.closeEnded()));
  // Closed campaigns whose last open work was decided: return what wasn't paid.
  cron.schedule("29 * * * *", run("settle-closed-campaigns", () => tasks.settleClosedAll()));
  // Withdrawals Paystack hasn't confirmed: ask it, then mark paid or give the money back.
  cron.schedule("*/15 * * * *", run("settle-pending-withdrawals", () => require("../services/payments").settlePendingWithdrawals()));
  // Airtime, data and bills the provider hasn't confirmed.
  cron.schedule("7-59/15 * * * *", run("settle-pending-cashouts", () => require("../services/payouts").settlePendingCashouts()));
  // Rewards and bonuses that waited for DailyHustle to add money.
  cron.schedule("37 * * * *", run("pay-queued-rewards", () => require("../services/platformMoney").payQueued()));
  // Special Tasks: pay new workers' held entries once their hold is over.
  cron.schedule("*/15 * * * *", run("release-held-payouts", () => require("../services/payoutHold").releaseDue()));
  // Creative briefs: close after the review deadline, settle entries, delete old files.
  cron.schedule("41 * * * *", run("creative-briefs", () => require("../services/creative").tick()));
  // Political jobs close 24 hours before polling day; exact locations are deleted after review.
  cron.schedule("7 * * * *", run("political-campaigns", () => require("../services/political").tick()));
  cron.schedule("17 * * * *", run("ugc-jobs", () => require("../services/ugc").tick()));
  cron.schedule("27 * * * *", run("fmcg-locations", () => require("../services/fmcg").tick()));
  // 9:00 Lagos time: remind employers who have work waiting.
  cron.schedule("0 9 * * *", run("review-reminders", () => require("../services/push").remindReviewers()), { timezone: "Africa/Lagos" });
};

module.exports = { startAll };
