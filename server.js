require("dotenv").config();

const environment = process.env.NODE_ENV;
const http = require("http");
const cron = require("node-cron");
const logger = require("./src/logger");
const createDbConnection = require("./src/models/db");
// const redisConnection = require("./src/models/db/redisConnection");
const TaskService = require("./src/services/tasks");
const broadcastCronJobs = require("./src/cron/broadcastCron");
const taskJobs = require("./src/cron/taskJobs");
// const keepAlive = require("./src/cron/keepAlive");

if (environment == "production") {
  require("newrelic");
}

const app = require("./app");
const port = process.env.PORT || 2000;

// connects to mongodb
createDbConnection();
// connects to redis
// redisConnection.connect();

// Cron job to auto-approve platform tasks every day at 12:00 AM
cron.schedule("0 0 * * *", async () => {
  try {
    logger.info("Running platform auto-approve cron job...");
    const result = await TaskService.platformAutoApprove();
    logger.info(
      `Platform auto-approve completed: ${result.total_approved} proofs approved`,
    );
  } catch (error) {
    logger.error("Error running platform auto-approve cron job:", error);
  }
});

// Free the slots of workers who started but ran out of time (every 5 minutes).
cron.schedule("*/5 * * * *", async () => {
  try {
    const { released } = await TaskService.releaseExpiredStarts();
    if (released) logger.info(`Released ${released} expired task starts`);
  } catch (error) {
    logger.error("Error releasing expired task starts:", error);
  }
});

// Automatic review with spot checks for campaigns set to "Auto" (every 10 minutes).
cron.schedule("*/10 * * * *", async () => {
  try {
    const r = await TaskService.autoReview();
    if (r.approved || r.spot_checked) logger.info(`Auto review: ${r.approved} approved, ${r.spot_checked} kept for a person`);
  } catch (error) {
    logger.error("Error running automatic review:", error);
  }
});

// // keep-alive job to prevent Render from spinning down - runs every 5 minutes
// if (environment === "uat") {
//   cron.schedule("*/5 * * * *", keepAlive);
// }

// Start broadcast cron jobs
broadcastCronJobs.startAll();
taskJobs.startAll();

const server = http.createServer(app);

server.on("error", (error) => {
  if (error.code === "EADDRINUSE") {
    logger.error(
      `Port ${port} is already in use. Stop the other process using it or set a different PORT.`,
    );
  } else {
    logger.error("Server error:", error);
  }
  process.exit(1);
});

server.listen(port, () => {
  console.log(`Started server at port: ${port}`)
  logger.info(`Started server at port: ${port}`);
  logger.info(
    "Platform auto-approve cron job scheduled to run daily at 12:00 AM",
  );
});
