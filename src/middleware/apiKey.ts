/**
 * Employer API authentication: x-api-key header, scope check, and a simple
 * per-key limit of 120 requests a minute.
 */
const apiKeys = require("../services/apiKeys");
const { AppError } = require("./error");

const hits = new Map(); // key id -> { minute, n }
const LIMIT = Number(process.env.API_RATE_PER_MIN || 120);

const requireScope = (scope) => async (req, res, next) => {
  try {
    const key = await apiKeys.authenticate(req.headers["x-api-key"]);
    if (!key.scopes.includes(scope)) throw new AppError(403, `This key doesn't have the "${scope}" permission.`);
    const minute = Math.floor(Date.now() / 60000);
    const h = hits.get(String(key._id));
    const n = h && h.minute === minute ? h.n + 1 : 1;
    hits.set(String(key._id), { minute, n });
    if (hits.size > 50000) hits.clear();
    if (n > LIMIT) throw new AppError(429, `Too many requests: ${LIMIT} a minute per key.`);
    req.user = { currentUser: { _id: key.advertiser_id, type: "Advertiser", via: "api_key", api_key_id: key._id } };
    next();
  } catch (err) {
    next(err);
  }
};

module.exports = { requireScope };
