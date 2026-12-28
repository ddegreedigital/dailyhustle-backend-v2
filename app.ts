require("dotenv").config();

const express = require("express");
const routes = require("./src/routes");
const morganBody = require("morgan-body");
const bodyParser = require("body-parser");
const compression = require("compression");
const environment = process.env.NODE_ENV;
const security = require("./src/middleware/security");
const { handleError } = require("./src/middleware/error");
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

// Security headers & CORS first so every response (including preflight and early parse/body errors) has CORS headers
app.disable("x-powered-by");
app.use(security.headers());
app.use(security.corsPolicy());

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

// The real client's IP, read from the proxy in front of the server. Trust only
// that many hops (default 1), so a client can't fake its IP with its own
// X-Forwarded-For header and slip past the rate limits.
app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS || 1));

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

// adjust dates timezone
// app.use(gateway());

// routes
app.use("/api", routes);

// eslint-disable-next-line no-unused-vars, @typescript-eslint/no-unused-vars
app.use((err, req, res, next) => {
  handleError(err, req, res);
});

module.exports = app;
