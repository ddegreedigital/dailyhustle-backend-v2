const environment = process.env.NODE_ENV;

const logger = require("../../logger");
const redisConnection = require("./redisConnection");

const redis = {
  async storeSession(user, token) {
    try {
      if (environment === "test") return;

      const client = redisConnection.getClient();
      if (!client || client.status !== "ready") {
        logger.warn("Redis client not ready, skipping session storage");
        return;
      }

      const key = `session:${user.type.toLowerCase()}-${user.id}`;
      const ttl = Number(process.env.REDIS_USER_SESSION_TIME) || 60 * 60 * 24 * 30;

      await client.set(key, token, "EX", ttl);
    } catch (error) {
      logger.error("Error storing session on redis:", error);
    }
  },

  async verifySession(user, token) {
    try {
      // if (environment === "development" || environment === "uat") return true;

      const client = redisConnection.getClient();
      if (!client || client.status !== "ready") {
        logger.warn(
          "Redis client not ready, skipping session verification",
        );
        return true; // Allow access if Redis is down
      }

      const key = `session:${user.type.toLowerCase()}-${user._id}`;

      const storedToken = await client.get(key);
      return storedToken === token;
    } catch (error) {
      logger.error("Error verifying session on redis:", error);
      return true; // Allow access on error
    }
  },

  async deleteSession(user_id) {
    try {
      if (environment === "test") return;

      const client = redisConnection.getClient();
      if (!client || client.status !== "ready") {
        logger.warn("Redis client not ready, skipping session deletion");
        return;
      }

      const key = `session:${user_id}`;
      await client.del(key);
    } catch (error) {
      logger.error("Error deleting session on redis:", error);
    }
  },

  // get or set cache
  async redisCache(key, fetchDB) {
    try {
      if (environment === "test") return;

      const client = redisConnection.getClient();
      if (!client || client.status !== "ready") {
        logger.warn("Redis client not ready, fetching from DB");
        return fetchDB();
      }

      const cached_data = await client.get(key);

      if (cached_data) {
        return JSON.parse(cached_data);
      }

      const fetched_data = await fetchDB();

      // set if it does not already exist in redis db.
      await client.set(key, JSON.stringify(fetched_data), "NX");

      return fetched_data;
    } catch (error) {
      logger.error(`Error on redis Cache for key "${key}":`, error);
      return fetchDB(); // fallback to DB
    }
  },

  async rateLimiter(user_id) {
    try {
      if (environment === "test") return;

      const client = redisConnection.getClient();
      if (!client || client.status !== "ready") {
        logger.warn("Redis client not ready, skipping rate limiting");
        return true; // Allow request if Redis is down
      }

      const limit = Number(process.env.REDIS_REQUEST_RATE_LIMIT) || 120;
      const seconds = Number(process.env.REDIS_REQUEST_RATE_LIMIT_TIME_WINDOW) || 60;

      const key = `rate_limit:${user_id}`;
      const count = await client.incr(key);

      // set key expiry time
      if (count === 1) {
        await client.expire(key, seconds);
      }

      if (count > limit) return false;

      return true;
    } catch (error) {
      logger.error("Error on redis rate limit:", error);
      return true; // Allow request on error
    }
  },
};

module.exports = redis;
