require("dotenv").config();

const express = require("express");
const routes = require("./src/routes");
const morganBody = require("morgan-body");
const bodyParser = require("body-parser");
const compression = require("compression");
const environment = process.env.NODE_ENV;
const cors = require("cors");
const { AppError, handleError } = require("./src/middleware/error");
const sanitize = require("./src/middleware/sanitize");
const { unifiedLogger } = require("./src/logger/unifiedLogger");
// const { gateway } = require("./src/middleware/gateway");

// Silence console.info noise in production only. console.warn/error stay on
// so real failures are visible in the host's logs.
/* eslint-disable no-empty-function, no-console */
if (environment === "production") {
  console.info = function () {};
}
/* eslint-enable no-empty-function, no-console */

const app = express();

// Bank referral reports can be large (up to 20,000 rows); allow 3 MB on that
// route only. Everything else keeps the default limit below.
app.use(/\/bank-match\//, bodyParser.json({ limit: "3mb" }));
// Data work tasks arrive with their items (up to 2,000 plus tests).
app.use(/\/tasks(\/admins)?\/?$/, bodyParser.json({ limit: "3mb" }));

// Keep the exact request bytes (needed to verify Paystack webhook signatures).
app.use(
  bodyParser.json({
    verify: (req, res, buf) => {
      req.rawBody = buf;
    },
  }),
);

// returns the real client's IP
// even if client is behind a proxy
app.set("trust proxy", true);

// data sanitization against query injection
app.use(sanitize);

// compress all payload size
app.use(compression());

//logging
if (environment == "development") {
  morganBody(app);
} else {
  app.use(unifiedLogger);
}

const allowedOrigins = new Set(
  [
    "https://dailyhustle-employer-app-v2.vercel.app",
    "https://www.dailyhustle-employer-app-v2.vercel.app",
    "https://dailyhustle-worker-app-v2.vercel.app",
    "https://www.dailyhustle-worker-app-v2.vercel.app",
    "https://dailyhustle-admin-app-v2-hl31.vercel.app",
    "https://www.dailyhustle-admin-app-v2-hl31.vercel.app",

    ...(process.env.CORS_ORIGINS || "").split(","),
    process.env.FRONTEND_URL,
    process.env.EMPLOYER_APP_URL,
    process.env.ADMIN_APP_URL,
  ]
    .map((origin) =>
      String(origin || "")
        .trim()
        .replace(/\/$/, ""),
    )
    .filter(Boolean),
);

app.use(
  cors({
    credentials: true,
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      if (environment === "development" || environment === "test") {
        return callback(null, true);
      }
      const normalized = String(origin).trim().replace(/\/$/, "");
      if (allowedOrigins.has(normalized)) {
        return callback(null, true);
      }
      return callback(new AppError(403, "Not allowed by CORS"));
    },
  }),
);

// adjust dates timezone
// app.use(gateway());

// routes
app.use("/api", routes);

// eslint-disable-next-line no-unused-vars, @typescript-eslint/no-unused-vars
app.use((err, req, res, next) => {
  handleError(err, req, res);
});

module.exports = app;
