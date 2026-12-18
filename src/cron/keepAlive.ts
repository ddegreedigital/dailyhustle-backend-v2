const axios = require("axios");
const logger = require("../logger");

const keepAlive = async () => {
    try {
      const url =
        process.env.RENDER_URL || `http://localhost:${process.env.PORT || 2000}`;
      await axios.get(`${url}/health/ping`, { timeout: 5000 });
      logger.info("Keep-alive ping successful");
    } catch (error) {
      if (error.response?.status === 503) {
        logger.info("Keep-alive ping successful (503 response)");
      } else {
        logger.error("Keep-alive ping failed:", error.message);
      }
    }
};

module.exports = keepAlive;
