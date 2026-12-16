const logger = require("./index");
const { logUser } = require("../middleware/auth");

const SENSITIVE_FIELDS = [
  "password",
  "pin",
  "otp",
  "token",
  "secret",
  "key",
  "auth",
  "authorization",
  "access_token",
  "refresh_token",
  "api_key",
  "private_key",
  "credit_card",
  "card_number",
  "cvv",
  "ssn",
  "social_security",
];

const sanitizeObject = (obj, maskValue = "***") => {
  if (!obj || typeof obj !== "object") return obj;

  if (obj._bsontype === "ObjectID" || obj._bsontype === "ObjectId") {
    return obj.toString();
  }

  if (obj instanceof Date) {
    return obj.toISOString();
  }

  if (Object.keys(obj).length === 0 && obj.constructor === Object) {
    return null;
  }

  const sanitized = Array.isArray(obj) ? [] : {};
  for (const [key, value] of Object.entries(obj)) {
    const keyLower = key.toLowerCase();
    const isSensitive = SENSITIVE_FIELDS.some((field) =>
      keyLower.includes(field.toLowerCase())
    );

    if (isSensitive) {
      sanitized[key] = maskValue;
    } else if (value && typeof value === "object") {
      sanitized[key] = sanitizeObject(value, maskValue);
    } else {
      sanitized[key] = value;
    }
  }

  return sanitized;
};

const sanitizeHeaders = (headers = {}) => {
  const sanitized = {};
  for (const [key, value] of Object.entries(headers)) {
    const keyLower = key.toLowerCase();
    sanitized[key] =
      keyLower.includes("authorization") || keyLower.includes("token")
        ? value
          ? "Bearer ***"
          : undefined
        : value;
  }
  return sanitized;
};

const unifiedLogger = (req, res, next) => {
  const startTime = Date.now();
  const requestId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  const environment = process.env.NODE_ENV || "unknown";

  const safeGet = (getter, fallback = undefined) => {
    try {
      return getter();
    } catch {
      return fallback;
    }
  };

  const requestLog = {
    method: req.method,
    url: req.originalUrl,
    ip: req.ip || req.connection?.remoteAddress || "unknown",
    userAgent: safeGet(() => req.get("User-Agent")),
    requestBody: safeGet(() => req.body, {}),
  };

  const originalJson = res.json;
  let responseBody = null;

  res.json = function (data) {
    responseBody = data;
    return originalJson.call(this, data);
  };

  res.on("finish", () => {
    try {
      const duration = Date.now() - startTime;

      const sanitizedRequestBody = sanitizeObject(requestLog.requestBody);
      const sanitizedResponseBody = sanitizeObject(responseBody);
      const sanitizedHeaders = sanitizeHeaders({
        "content-type": safeGet(() => req.get("content-type")),
        authorization: safeGet(() => req.get("authorization")),
        "x-forwarded-for": safeGet(() => req.get("x-forwarded-for")),
      });

      const { user_id } = safeGet(() => logUser(req), { user_id: null });

      const responseBodyString = JSON.stringify(sanitizedResponseBody);
      const truncatedResponseBody =
        responseBodyString.length > 10000
          ? JSON.stringify({
              ...sanitizedResponseBody,
              data: sanitizedResponseBody?.data
                ? {
                    ...sanitizedResponseBody.data,
                    data: Array.isArray(sanitizedResponseBody.data.data)
                      ? `[${sanitizedResponseBody.data.data.length} items]`
                      : sanitizedResponseBody.data.data,
                    metadata: sanitizedResponseBody.data.metadata,
                  }
                : sanitizedResponseBody.data,
            })
          : responseBodyString;

      const structuredLog = {
        level: "info",
        request_id: requestId,

        http_method: requestLog.method,
        http_url: requestLog.url,
        http_status_code: res.statusCode,
        http_duration_ms: duration,
        http_user_agent: requestLog.userAgent,
        http_remote_addr: requestLog.ip,
        http_content_length: safeGet(() => res.get("content-length"), 0),

        request_body: JSON.stringify(sanitizedRequestBody),
        request_headers: JSON.stringify(sanitizedHeaders),
        request_query: JSON.stringify(sanitizeObject(req.query)),
        request_params: JSON.stringify(sanitizeObject(req.params)),

        response_body: truncatedResponseBody,
        response_headers: JSON.stringify({
          "content-type": safeGet(() => res.get("content-type")),
        }),

        api_version: requestLog.url.split("/")[2] || "unknown",
        api_endpoint: requestLog.url.split("/").slice(3).join("/") || "unknown",
        api_service: "api-server",

        performance_slow_request: duration > 1000,
        performance_error_request: res.statusCode >= 400,
        performance_success_request: res.statusCode < 400,

        user_id: user_id || null,

        status_category:
          res.statusCode >= 500
            ? "server_error"
            : res.statusCode >= 400
            ? "client_error"
            : res.statusCode >= 300
            ? "redirect"
            : "success",

        login_email:
          requestLog.url.includes("/login") && requestLog.requestBody?.email
            ? requestLog.requestBody.email
            : null,

        response_item_count:
          sanitizedResponseBody?.data?.metadata?.total ||
          (Array.isArray(sanitizedResponseBody?.data?.data)
            ? sanitizedResponseBody.data.data.length
            : null),

        environment,
      };

      logger.info(structuredLog);
    } catch (err) {
      // Ensure logging never crashes the app
      console.error(
        "Logging failed in unifiedLogger middleware:",
        err.message || err
      );
    }
  });

  next();
};

module.exports = { unifiedLogger };
