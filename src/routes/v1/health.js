const router = require("express").Router();
const mongoose = require("mongoose");
const { sendResponse } = require("../../utils/helpers");
const redisConnection = require("../../models/db/redisConnection");

const withTimeout = (promise, ms) =>
  Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("timeout")), ms),
    ),
  ]);

router.get("/ping", async (req, res) => {
  const checks = {
    status: "OK",
    date: new Date(),
    uptime: process.uptime(),
    db: "unknown",
    redis: "unknown",
  };
  let httpStatus = 200;

  try {
    if (mongoose.connection.readyState === 1 && mongoose.connection.db) {
      await withTimeout(mongoose.connection.db.admin().ping(), 2000);
      checks.db = "up";
    } else {
      throw new Error("db not ready");
    }
  } catch {
    checks.db = "down";
    httpStatus = 503;
  }

  const client = redisConnection.getClient();
  if (!process.env.REDIS_URL && !client) {
    checks.redis = "disabled";
  } else {
    try {
      if (!client || client.status !== "ready")
        throw new Error("redis not ready");
      const pong = await withTimeout(client.ping(), 2000);
      checks.redis = pong === "PONG" ? "up" : "up";
    } catch {
      checks.redis = "down";
      httpStatus = 503;
    }
  }

  checks.status = httpStatus === 200 ? "OK" : "DEGRADED";
  const message = httpStatus === 200 ? "Successful." : "Service degraded.";

  return sendResponse(httpStatus, message, checks)(req, res);
});

module.exports = router;
