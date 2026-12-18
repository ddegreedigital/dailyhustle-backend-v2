const crypto = require("crypto");
const Redis = require("ioredis");
const redisConnection = require("../models/db/redisConnection");
const logger = require("../logger");

const QUEUE_PREFIX = "dh:queue:";

function isQueueEnabled() {
  if (process.env.WORKER_QUEUE !== "on") return false;
  if (process.env.NODE_ENV === "test") return false;
  const client = redisConnection.getClient();
  return Boolean(client && client.status === "ready");
}

async function enqueue(queueName, payload, inlineFallback) {
  if (isQueueEnabled()) {
    const client = redisConnection.getClient();
    const id = crypto.randomUUID();
    const job = {
      id,
      queue: queueName,
      payload,
      attempts: 0,
      enqueuedAt: new Date().toISOString(),
    };
    await client.lpush(`${QUEUE_PREFIX}${queueName}`, JSON.stringify(job));
    return { queued: true, id };
  }

  const result =
    typeof inlineFallback === "function" ? await inlineFallback(payload) : null;
  return { queued: false, result };
}

function startConsumer(queueName, handler, { maxRetries = 3 } = {}) {
  if (!process.env.REDIS_URL) {
    throw new Error("REDIS_URL is required to start a queue consumer.");
  }

  const key = `${QUEUE_PREFIX}${queueName}`;
  const dlqKey = `${key}:dlq`;
  const consumerRedis = new Redis(process.env.REDIS_URL);
  consumerRedis.on("error", (err) => {
    if (running) {
      logger.error(`Queue consumer (${queueName}) Redis error:`, err);
    }
  });

  let running = true;

  const loopPromise = (async () => {
    while (running) {
      let item;
      try {
        item = await consumerRedis.brpop(key, 5);
      } catch (err) {
        if (!running) break;
        logger.error(`Queue consumer (${queueName}) brpop error:`, err);
        await new Promise((resolve) => setTimeout(resolve, 1000));
        continue;
      }

      if (!item || !item[1]) continue;

      let job;
      try {
        job = JSON.parse(item[1]);
      } catch (err) {
        logger.error(`Queue consumer (${queueName}) invalid JSON job:`, err);
        await consumerRedis.lpush(dlqKey, item[1]).catch(() => null);
        continue;
      }

      try {
        await handler(job.payload, job);
      } catch (err) {
        const attempts = Number(job.attempts || 0) + 1;
        logger.error(
          `Queue consumer (${queueName}) job ${job.id || "unknown"} failed (attempt ${attempts}):`,
          err
        );
        if (attempts <= maxRetries) {
          const retryJob = { ...job, attempts };
          await consumerRedis
            .lpush(key, JSON.stringify(retryJob))
            .catch((pushErr) =>
              logger.error(`Queue consumer (${queueName}) requeue error:`, pushErr)
            );
        } else {
          const dlqJob = {
            ...job,
            attempts,
            failedAt: new Date().toISOString(),
            error: err?.message || String(err),
          };
          await consumerRedis
            .lpush(dlqKey, JSON.stringify(dlqJob))
            .catch((dlqErr) =>
              logger.error(`Queue consumer (${queueName}) DLQ push error:`, dlqErr)
            );
        }
      }
    }
  })();

  return {
    stop: async () => {
      running = false;
      try {
        await consumerRedis.quit();
      } catch {
        consumerRedis.disconnect();
      }
      await loopPromise.catch(() => null);
    },
  };
}

module.exports = {
  QUEUE_PREFIX,
  isQueueEnabled,
  enqueue,
  startConsumer,
};
