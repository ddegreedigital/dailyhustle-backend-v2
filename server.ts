require("dotenv").config();

const environment = process.env.NODE_ENV;
const http = require("http");
const cron = require("node-cron");
const logger = require("./src/logger");
const createDbConnection = require("./src/models/db");
const redisConnection = require("./src/models/db/redisConnection");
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
if (process.env.REDIS_URL) {
  redisConnection.connect().catch((err) => {
    logger.error("Redis connection failed (continuing without Redis):", err);
  });
}

if (process.env.TASK_JOBS !== "off") {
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

  // Start broadcast cron jobs
  broadcastCronJobs.startAll();
  logger.info(
    "Platform auto-approve cron job scheduled to run daily at 12:00 AM",
  );
}

// // keep-alive job to prevent Render from spinning down - runs every 5 minutes
// if (environment === "uat") {
//   cron.schedule("*/5 * * * *", keepAlive);
// }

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
});
