const cron = require("node-cron");
const NotificationBroadcastService = require("../services/notificationBroadcast");
const logger = require("../logger");

const broadcastCronJobs = {
  // Run every day at 9:00 AM to send scheduled broadcasts
  sendScheduledBroadcasts: () => {
    cron.schedule("0 9 * * *", async () => {
      try {
        logger.info("Running scheduled broadcast cron job...");
        const result =
          await NotificationBroadcastService.sendScheduledBroadcasts();
        logger.info(
          `Scheduled broadcast cron job completed. Sent: ${result.sent}`,
        );
      } catch (error) {
        logger.error("Error in scheduled broadcast cron job:", error);
      }
    });
  },

  // Run every hour to check and end expired broadcasts
  endExpiredBroadcasts: () => {
    cron.schedule("0 * * * *", async () => {
      try {
        logger.info("Running expired broadcast cron job...");
        const result =
          await NotificationBroadcastService.endExpiredBroadcasts();
        logger.info(
          `Expired broadcast cron job completed. Ended: ${result.ended}`,
        );
      } catch (error) {
        logger.error("Error in expired broadcast cron job:", error);
      }
    });
  },

  startAll: () => {
    broadcastCronJobs.sendScheduledBroadcasts();
    broadcastCronJobs.endExpiredBroadcasts();
    logger.info("Broadcast cron jobs started");
  },
};

module.exports = broadcastCronJobs;
