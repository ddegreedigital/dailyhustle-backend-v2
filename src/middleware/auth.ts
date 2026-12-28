const jwt = require("jsonwebtoken");

const getSecretKey = () => process.env.SECRET_KEY;
const verifyCAPTCHA = require("../thirdParty/reCAPTCHA");
const { AppError } = require("./error");
const { userModel, advertiserModel, adminModel } = require("../models");
const { verifySession, rateLimiter } = require("../models/db/redis");
const redisConnection = require("../models/db/redisConnection");
const { getTokenFromCookies } = require("../utils/authCookies");

const modelsMap = {
  user: userModel,
  advertiser: advertiserModel,
  admin: adminModel,
};

// use request header [Auth] or HttpOnly cookie to get token
// use jwt to decode user
const getCurrentUser = async (req, preferredApp = null) => {
  let token = req.headers["authorization"] || req.headers["x-access-token"];
  if (token && token.startsWith("Bearer")) token = token.slice(7).trim();
  if (!token) {
    token = getTokenFromCookies(req, preferredApp);
  }

  if (!token) {
    throw new AppError(401, "Please login.");
  }

  const secretKey = getSecretKey();
  if (!secretKey) {
    throw new AppError(500, "Server authentication is not configured.");
  }

  let decode;

  try {
    decode = jwt.verify(token, secretKey, { algorithms: ["HS256"] });
  } catch (error) {
    if (error.name === "TokenExpiredError") {
      throw new AppError(440, "Session Expired.");
    }
  }

  if (decode) {
    decode = decode.currentUser;
    const typeKey = String(decode?.type || "").toLowerCase();
    const Model = modelsMap[typeKey];

    if (!decode?.type || !Model) {
      throw new AppError(401, "Please login.");
    }

    const session = await verifySession(decode, token);

    if (!session) {
      throw new AppError(440, "Session Expired.");
    }

    const user = await Model.findById(decode._id);

    if (!user) {
      throw new AppError(404, "Please create an account.");
    }

    if (!user.status) {
      throw new AppError(
        403,
        "Account suspended, please contact admin support.",
      );
    }

    return {
      _id: user._id,
      name: `${user.first_name} ${user.last_name}`,
      email: user.email,
      status: user.status,
      type: user.type,
      role: user.role,
    };
  } else {
    throw new AppError(401, "Please login.");
  }
};

module.exports.validateGoogleRecaptchaToken = async (req, res, next) => {
  try {
    const params = req.body || {};

    if (process.env.NODE_ENV === "production") {
      if (process.env.GOOGLE_RECAPTCHA_SECRET_KEY && !params.captcha_token) {
        throw new AppError(401, "CAPTCHA verification is required.");
      }

      if (params.captcha_token) {
        const verify_captcha = await verifyCAPTCHA(params.captcha_token);

        if (!verify_captcha) {
          throw new AppError(
            401,
            "Unable to process information, please try again",
          );
        }
      }
    }

    next();
  } catch (error) {
    next(error);
  }
};

module.exports.setAppParam = (req, res, next) => {
  try {
    const base_url = req.baseUrl.split("/");

    // the app name should be the third segment in /api/v1/{app}
    req.body = req.body || {};
    req.body.app = base_url[3];

    next();
  } catch (error) {
    next(error);
  }
};

module.exports.isRateLimited = async (req, res, next) => {
  try {
    // use the user ID if logged in, otherwise fallback to IP address
    const user_id = req.user?.currentUser?._id || req.ip;

    const request_allowed = await rateLimiter(user_id);

    if (!request_allowed) {
      throw new AppError(
        429,
        `Too many requests. Please wait ${process.env.REDIS_REQUEST_RATE_LIMIT_TIME_WINDOW} seconds and try again.`,
      );
    }

    next();
  } catch (error) {
    next(error);
  }
};

let authRateLimiterSeq = 0;

module.exports.createAuthRateLimiter = ({ max = 20, windowMs = 60000 } = {}) => {
  const limiterId = ++authRateLimiterSeq;
  const memoryStore = new Map();
  const MAX_ENTRIES = 10000;
  let lastPrunedAt = Date.now();

  const pruneExpired = (now) => {
    if (now - lastPrunedAt < windowMs && memoryStore.size < MAX_ENTRIES) {
      return;
    }
    for (const [k, entry] of memoryStore) {
      if (entry.resetAt <= now) {
        memoryStore.delete(k);
      }
    }
    while (memoryStore.size >= MAX_ENTRIES) {
      const oldestKey = memoryStore.keys().next().value;
      if (typeof oldestKey === "undefined") break;
      memoryStore.delete(oldestKey);
    }
    lastPrunedAt = now;
  };

  const checkMemoryLimit = (key) => {
    const now = Date.now();
    pruneExpired(now);
    const existing = memoryStore.get(key);
    if (!existing || existing.resetAt <= now) {
      memoryStore.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    existing.count += 1;
    return existing.count <= max;
  };

  return async (req, res, next) => {
    try {
      if (process.env.NODE_ENV === "test") {
        return next();
      }

      const ip = req.ip || req.socket?.remoteAddress || "unknown";
      const client = redisConnection.getClient();

      if (client && client.status === "ready") {
        try {
          const redisKey = `auth_rate_limit:${limiterId}:${ip}`;
          const count = await client.incr(redisKey);
          if (count === 1) {
            await client.pexpire(redisKey, windowMs);
          }
          if (count > max) {
            throw new AppError(429, "Too many requests. Please try again later.");
          }
          return next();
        } catch (err) {
          if (err instanceof AppError) throw err;
          // Fall through to in-memory limiter if Redis errors mid-request
        }
      }

      if (!checkMemoryLimit(ip)) {
        throw new AppError(429, "Too many requests. Please try again later.");
      }

      return next();
    } catch (error) {
      return next(error);
    }
  };
};

module.exports.isLoggedIn = async (req, res, next) => {
  try {
    const user = await getCurrentUser(req);

    req.user = {
      currentUser: user,
    };

    next();
  } catch (error) {
    next(error);
  }
};

module.exports.isLoggedInAdvertiser = async (req, res, next) => {
  try {
    const user = await getCurrentUser(req, "advertiser");

    if (user.type !== "Advertiser") {
      throw new AppError(403, "You are not allowed to perform this action.");
    }

    req.user = {
      currentUser: user,
    };

    next();
  } catch (error) {
    next(error);
  }
};

module.exports.isLoggedInAdmin = async (req, res, next) => {
  try {
    const user = await getCurrentUser(req, "admin");

    if (user.type !== "Admin") {
      throw new AppError(403, "You are not allowed to perform this action.");
    }

    // Staff roles: each admin request needs the permission its role has.
    const adminRoles = require("../utils/adminRoles");
    if (!adminRoles.isBuiltIn(user.role)) await require("../services/adminRolesStore").ensureFresh();
    const need = adminRoles.required(req.method, req.originalUrl);
    if (!adminRoles.can(user.role, need)) {
      throw new AppError(403, "Your staff role doesn't allow this. Ask a Super Admin.");
    }

    req.user = {
      currentUser: user,
    };

    next();
  } catch (error) {
    next(error);
  }
};

// module.exports.isLoggedInSuperAdmin = async (req, res, next) => {
//   try {
//     const user = await getCurrentUser(req);

//     if (user.type !== "Admin" || user.role !== "Super Admin") {
//       throw new AppError(403, "You are not allowed to perform this action.");
//     }

//     req.user = {
//       currentUser: user,
//     };

//     next();
//   } catch (error) {
//     next(error);
//   }
// };

/**
 * Blocks task work for a worker, and campaign work for an employer, while
 * DailyHustle staff have the account on hold. Use after isLoggedIn /
 * inWorkspace (an employer's team acts for the workspace owner's account).
 */
module.exports.notOnHold = async (req, res, next) => {
  try {
    const u = req.user && req.user.currentUser;
    const t = String((u && u.type) || "").toLowerCase();
    const kind = t === "user" ? "worker" : t === "advertiser" ? "employer" : null;
    if (kind) await require("../services/accountControl").assertNotOnHold(kind, u._id);
    next();
  } catch (error) {
    next(error);
  }
};
