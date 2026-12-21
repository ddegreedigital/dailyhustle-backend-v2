/**
 * Wrappers module provides utility functions to wrap asynchronous controllers and library functions
 * with consistent error handling and logging.
 * @module utils/wrappers
 */

const {
  AppError,
  formatDuplicateKeyMessage,
  formatValidationMessage,
  DEFAULT_SERVER_MESSAGE,
} = require("../middleware/error");
const logger = require("../logger");

//error codes
const DUPLICATE_KEY_ERROR_CODE = 11000; // Mongo duplicate key error code

/**
 * Collection of wrapper functions for async operations
 * @namespace
 */
const wrappers = {
  /**
   * Wraps an async controller function to handle errors and pass them to Express error middleware
   * @param {Function} fn - Async controller function to wrap
   * @returns {Function} Wrapped middleware function with error handling
   * @example
   * router.get('/path', asyncControllerWrapper(async (req, res) => {
   *   // controller logic
   * }));
   */
  asyncControllerWrapper(fn) {
    return async (req, res, next) => {
      try {
        await fn(req, res, next);
      } catch (error) {
        next(error);
      }
    };
  },

  /**
   * Wraps an async library function to handle errors and log unexpected errors
   * @param {Function} libFn - Async library function to wrap
   * @returns {Function} Wrapped function with error handling
   * @example
   * const safeLibFunction = asyncLibWrapper(libFunction);
   * await safeLibFunction(param1, param2);
   */
  asyncLibWrapper(libFn) {
    return async (...params) => {
      try {
        return await libFn(...params);
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        // Handle Mongo duplicate key error specifically
        if (error.code === DUPLICATE_KEY_ERROR_CODE) {
          logger.error(error);
          throw new AppError(409, formatDuplicateKeyMessage(error));
        }
        if (error.name === "ValidationError") {
          logger.error(error);
          throw new AppError(400, formatValidationMessage(error));
        }
        if (error.name === "CastError") {
          throw new AppError(400, "The item reference provided is invalid.");
        }
        logger.error("Unexpected error in library function:", error);
        throw new AppError(500, DEFAULT_SERVER_MESSAGE);
      }
    };
  },

  wrapper(libFn) {
    return (...params) => {
      try {
        const result = libFn(...params);

        if (result instanceof Promise) {
          return result.catch((error) => {
            logger.error("Error in wrapped async function:", error);
            return null;
          });
        }

        return result;
      } catch (error) {
        logger.error("Error in wrapped sync function:", error);
        return null;
      }
    };
  },
};

module.exports = wrappers;
