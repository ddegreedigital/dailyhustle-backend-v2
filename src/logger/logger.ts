const { createLogger, format, transports } = require("winston");
const { combine, timestamp, printf, simple, errors } = format;
const OpenObserveTransport = require("./transports/openobserve");
const environment = process.env.NODE_ENV;

let IS_CONSOLE_LOGGING_ENABLED = true;
let IS_OPENOBSERVE_ENABLED = false;
let IS_NEW_RELIC_ENABLED = false;

if (environment === "development") {
  IS_CONSOLE_LOGGING_ENABLED = true;
} else {
  IS_OPENOBSERVE_ENABLED = true;
  IS_NEW_RELIC_ENABLED = true;
}
const OPENOBSERVE_CONFIG = {
  username: process.env.OPENOBSERVE_USERNAME,
  password: process.env.OPENOBSERVE_PASSWORD,
  url: `${process.env.OPENOBSERVE_URL}/api/${process.env.OPENOBSERVE_ORG}/${process.env.OPENOBSERVE_STREAM}/_json`,
  job: environment,
};

const baseLogger = () => {
  const logger = createLogger({
    level: "silly",
    format: combine(
      timestamp(),
      errors({ stack: true }),
      printf(({ level, message, stack }) => {
        return stack
          ? `${level}: ${message}\n${stack}`
          : `${level}: ${message}`;
      })
    ),
    transports: [
      ...(IS_CONSOLE_LOGGING_ENABLED ? [new transports.Console()] : []),
      ...(IS_OPENOBSERVE_ENABLED
        ? [new OpenObserveTransport(OPENOBSERVE_CONFIG)]
        : []),
    ],
  });

  // Only hook into New Relic if enabled
  if (IS_NEW_RELIC_ENABLED && process.env.NEW_RELIC_LICENSE_KEY) {
    const newrelic = require("newrelic");
    logger.on("data", (logEntry) => {
      if (logEntry.level === "error") {
        if (logEntry.stack) {
          newrelic.noticeError(`${logEntry.message}\n${logEntry.stack}`);
        } else {
          newrelic.noticeError(logEntry.message);
        }
      }
    });
  }

  return logger;
};

const VALID_LOG_LEVELS = [
  "error",
  "warn",
  "info",
  "http",
  "verbose",
  "debug",
  "silly",
];

const productionLogger = () => {
  const logger = baseLogger();

  // Create a wrapper object, not touching the original logger
  const wrapper = new Proxy(
    {},
    {
      get(_, prop) {
        if (
          typeof prop === "string" &&
          VALID_LOG_LEVELS.includes(prop) &&
          typeof logger[prop] === "function"
        ) {
          return logger[prop].bind(logger);
        }

        if (prop === "log" && typeof logger.log === "function") {
          // Just forward log calls normally (Winston handles levels properly)
          return logger.log.bind(logger);
        }

        // For any unknown method, fallback to logger.info
        if (typeof logger.info === "function") {
          return logger.info.bind(logger);
        }

        // As a very last fallback, return a no-op function
        return () => {};
      },
    }
  );

  return wrapper;
};

module.exports = productionLogger;
