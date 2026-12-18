require("dotenv").config();

const cron = require("node-cron");
const mongoose = require("mongoose");
const logger = require("./src/logger");
const createDbConnection = require("./src/models/db");
const redisConnection = require("./src/models/db/redisConnection");
const TaskService = require("./src/services/tasks");
const broadcastCronJobs = require("./src/cron/broadcastCron");
const taskJobs = require("./src/cron/taskJobs");
const proofChecks = require("./src/services/proofChecks");
const mediaPreview = require("./src/services/mediaPreview");
const queue = require("./src/queue");

const consumers = [];
let shuttingDown = false;

async function startWorker() {
  // Ensure scheduled task jobs are always active in the dedicated worker process.
  process.env.TASK_JOBS = "on";

  createDbConnection();

  if (process.env.REDIS_URL) {
    try {
      await redisConnection.connect();
    } catch (err) {
      logger.error("Worker Redis connection failed (continuing without Redis):", err);
    }
  }

  // Cron job to auto-approve platform tasks every day at 12:00 AM
  cron.schedule("0 0 * * *", async () => {
    try {
      logger.info("Running platform auto-approve cron job...");
      const result = await TaskService.platformAutoApprove();
      logger.info(
        `Platform auto-approve completed: ${result.total_approved} proofs approved`
      );
    } catch (error) {
      logger.error("Error running platform auto-approve cron job:", error);
    }
  });

  broadcastCronJobs.startAll();
  taskJobs.startAll();
  logger.info("Worker scheduled crons started");

  if (process.env.REDIS_URL) {
    consumers.push(
      queue.startConsumer("proof-fingerprint", async (payload) => {
        const items = (payload?.items || [])
          .filter((item) => item && item.src && item.bufferBase64)
          .map((item) => ({
            src: item.src,
            mimetype: item.mimetype,
            buffer: Buffer.from(item.bufferBase64, "base64"),
          }));
        if (items.length) {
          await proofChecks.recordUploads(items, payload.userId);
        }
      })
    );

    consumers.push(
      queue.startConsumer("media-preview", async (payload) => {
        await mediaPreview.processQueuedJob(payload);
      })
    );

    logger.info("Worker queue consumers started (proof-fingerprint, media-preview)");
  }
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`Worker received ${signal}, shutting down gracefully...`);

  await Promise.all(consumers.map((c) => c.stop().catch(() => null)));

  try {
    await redisConnection.disconnect();
  } catch (err) {
    logger.error("Error disconnecting worker Redis:", err);
  }

  try {
    await mongoose.disconnect();
  } catch (err) {
    logger.error("Error disconnecting worker MongoDB:", err);
  }

  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

startWorker().catch((err) => {
  logger.error("Worker startup error:", err);
  process.exit(1);
});
