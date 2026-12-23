const Redis = require('ioredis');
const logger = require("../../logger");

let redisClient = null;

const lib = {

  async connect() {
    // If client already exists and is connected, return it
    if (redisClient && redisClient.status === 'ready') {
      return redisClient;
    }

    try {
      const maxRetries = Number(process.env.REDIS_MAX_RETRIES ?? 10);
      redisClient = new Redis(process.env.REDIS_URL, {
        retryStrategy(times: number) {
          if (times > maxRetries) {
            logger.error(`Redis reconnect stopped after ${maxRetries} attempts.`);
            return null;
          }
          return Math.min(times * 500, 30000);
        },
      });
      
      // Set up event listeners
      redisClient.on('error', (err) => {
        logger.error('Redis connection error:', err);
      });
      
      redisClient.on('connect', () => {
        logger.info('Connected to Redis');
      });
      
      redisClient.on('reconnecting', () => {
        logger.info('Reconnecting to Redis...');
      });
      
      // Wait for connection to be ready with a timeout so worker/server never hang
      await new Promise<void>((resolve, reject) => {
        if (redisClient.status === 'ready') {
          resolve();
          return;
        }
        const timeoutMs = Number(process.env.REDIS_CONNECT_TIMEOUT_MS) || 5000;
        const onReady = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          redisClient?.removeListener('ready', onReady);
          reject(new Error(`Redis connection timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        redisClient.once('ready', onReady);
      });
      
      return redisClient;
    } catch (error) {
      if (redisClient) {
        redisClient.disconnect();
        redisClient = null;
      }
      logger.error('Failed to connect to Redis:', error);
      throw error;
    }
  },

  /**
   * Get the Redis client instance
   * @returns {Redis|null} Redis client or null if not connected
   */
  getClient() {
    return redisClient;
  },

  async disconnect() {
    if (redisClient) {
      await redisClient.quit();
      redisClient = null;
      logger.info('Disconnected from Redis');
    }
  }
};

module.exports = lib;