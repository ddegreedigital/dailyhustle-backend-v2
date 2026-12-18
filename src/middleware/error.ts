const { sendResponse } = require("../utils/helpers");
const logger = require("../logger");

class AppError extends Error {
  status_code: number;

  constructor(status_code, message) {
    super(message);
    this.status_code = status_code;
    this.message = message;
  }
}

const handleError = (err, req, res) => {
  const isAppError = err instanceof AppError;
  const status_code = err?.status_code || 500;
  let message = err?.message || "Internal server error.";

  if (!isAppError || status_code >= 500) {
    logger.error(err);
  }

  if (process.env.NODE_ENV === "production" && !isAppError) {
    message = "Internal server error.";
  }

  sendResponse(status_code, message)(req, res);
};

module.exports = {
  AppError,
  handleError,
};
