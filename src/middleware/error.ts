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

const DEFAULT_SERVER_MESSAGE =
  "Something went wrong on our end. Please try again in a moment.";

const formatDuplicateKeyMessage = (err) => {
  const fields = Object.keys(err?.keyPattern || err?.keyValue || {});
  if (fields.includes("email")) return "That email address is already registered.";
  if (fields.includes("phone")) return "That phone number is already in use.";
  if (fields.includes("username")) return "That username is already taken.";
  return "This record already exists.";
};

const formatValidationMessage = (err) => {
  const errors = err?.errors && typeof err.errors === "object" ? Object.values(err.errors) : [];
  const first = errors[0] as { message?: string; path?: string; kind?: string } | undefined;
  if (first) {
    const field = String(first.path || "").replace(/[_.]/g, " ").trim();
    if (first.kind === "required" && field) {
      return `Please provide your ${field}.`;
    }
    if (first.kind === "enum" && field) {
      return `Please choose a valid value for ${field}.`;
    }
    if (first.message) {
      return first.message
        .replace(/^Path\s+`([^`]+)`\s+/i, (_, p) => `${p.replace(/[_.]/g, " ")} `)
        .replace(/`/g, "");
    }
  }
  return "Please check the information you entered and try again.";
};

const normalizeError = (err) => {
  if (err instanceof AppError) {
    return {
      isAppError: true,
      status_code: err.status_code || 500,
      message: err.message || DEFAULT_SERVER_MESSAGE,
    };
  }

  if (err?.type === "entity.parse.failed") {
    return {
      isAppError: true,
      status_code: 400,
      message: "We couldn't read the request data. Please check your input and try again.",
    };
  }

  if (err?.type === "entity.too.large") {
    return {
      isAppError: true,
      status_code: 413,
      message: "The data you submitted is too large. Please reduce the size and try again.",
    };
  }

  if (err?.name === "MulterError") {
    const message =
      err.code === "LIMIT_FILE_SIZE"
        ? "The uploaded file is too large."
        : err.code === "LIMIT_FILE_COUNT" || err.code === "LIMIT_UNEXPECTED_FILE"
          ? "Too many files uploaded."
          : "We couldn't process the uploaded file. Please try another file.";
    return { isAppError: true, status_code: 400, message };
  }

  if (err?.name === "ValidationError") {
    return {
      isAppError: true,
      status_code: 400,
      message: formatValidationMessage(err),
    };
  }

  if (err?.name === "CastError") {
    return {
      isAppError: true,
      status_code: 400,
      message: "The item reference provided is invalid.",
    };
  }

  if (err?.code === 11000) {
    return {
      isAppError: true,
      status_code: 409,
      message: formatDuplicateKeyMessage(err),
    };
  }

  return {
    isAppError: false,
    status_code: err?.status_code || 500,
    message:
      process.env.NODE_ENV === "production" || !err?.message
        ? DEFAULT_SERVER_MESSAGE
        : DEFAULT_SERVER_MESSAGE,
  };
};

const handleError = (err, req, res) => {
  const { isAppError, status_code, message } = normalizeError(err);

  if (!isAppError || status_code >= 500) {
    logger.error(err);
  }

  sendResponse(status_code, message)(req, res);
};

module.exports = {
  AppError,
  handleError,
  formatDuplicateKeyMessage,
  formatValidationMessage,
  DEFAULT_SERVER_MESSAGE,
};
