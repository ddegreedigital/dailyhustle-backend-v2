const COOKIE_NAMES = {
  admin: "dh_admin_token",
  advertiser: "dh_advertiser_token",
  user: "dh_user_token",
};

const FALLBACK_COOKIE_NAME = "dh_token";
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function normalizeApp(app) {
  const key = String(app || "").trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(COOKIE_NAMES, key) ? key : null;
}

function cookieNameForApp(app) {
  const key = normalizeApp(app);
  return key ? COOKIE_NAMES[key] : FALLBACK_COOKIE_NAME;
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Safely parse a Cookie header into a plain key/value object without throwing
 * on malformed percent-encoded sequences.
 */
function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader || typeof cookieHeader !== "string") {
    return result;
  }

  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;

    const rawKey = part.slice(0, idx).trim();
    if (!rawKey) continue;

    const rawVal = part.slice(idx + 1).trim();
    const key = safeDecode(rawKey);
    const val = safeDecode(rawVal);
    result[key] = val;
  }

  return result;
}

function cookieOptions() {
  const isProd = process.env.NODE_ENV === "production";
  const sameSite = process.env.COOKIE_SAME_SITE || (isProd ? "none" : "lax");
  const secure = isProd || process.env.COOKIE_SECURE === "true" || sameSite === "none";

  return {
    httpOnly: true,
    secure,
    sameSite,
    path: "/",
    maxAge: THIRTY_DAYS_MS,
  };
}

function setAuthCookie(res, app, token) {
  if (!res || typeof res.cookie !== "function" || !token) return;
  const name = cookieNameForApp(app);
  res.cookie(name, token, cookieOptions());
}

function clearAuthCookie(res, app) {
  if (!res || typeof res.clearCookie !== "function") return;
  const name = cookieNameForApp(app);
  const { httpOnly, secure, sameSite, path } = cookieOptions();
  res.clearCookie(name, { httpOnly, secure, sameSite, path });
}

/**
 * Extract auth token from request cookies in priority order:
 * 1) preferredApp (e.g. "admin", "advertiser", "user")
 * 2) x-dh-app request header hint
 * 3) fallback order: dh_user_token, dh_advertiser_token, dh_admin_token, dh_token
 */
function getTokenFromCookies(req, preferredApp = null) {
  const cookies = parseCookies(req?.headers?.cookie);

  const preferred = normalizeApp(preferredApp);
  if (preferred && cookies[COOKIE_NAMES[preferred]]) {
    return cookies[COOKIE_NAMES[preferred]];
  }

  const headerHint = normalizeApp(req?.headers?.["x-dh-app"]);
  if (headerHint && cookies[COOKIE_NAMES[headerHint]]) {
    return cookies[COOKIE_NAMES[headerHint]];
  }

  const fallbackOrder = [
    COOKIE_NAMES.user,
    COOKIE_NAMES.advertiser,
    COOKIE_NAMES.admin,
    FALLBACK_COOKIE_NAME,
  ];
  for (const name of fallbackOrder) {
    if (cookies[name]) {
      return cookies[name];
    }
  }

  return null;
}

module.exports = {
  COOKIE_NAMES,
  FALLBACK_COOKIE_NAME,
  cookieNameForApp,
  parseCookies,
  cookieOptions,
  setAuthCookie,
  clearAuthCookie,
  getTokenFromCookies,
};
