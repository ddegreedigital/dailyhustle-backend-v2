/**
 * Security settings for the whole API (OWASP ASVS L2 / OWASP API Top 10):
 *  - headers: HSTS, no sniffing, no framing, no referrer leaks (helmet);
 *  - CORS: only DailyHustle's own sites (dailyhustle.fun, Vercel deploys, and
 *    any listed in CORS_ORIGINS / *_URL) may call the API from a browser;
 *    server-to-server calls (no Origin) pass;
 *  - authLimit: slows sign-in, one-time-code and password-reset attempts per
 *    IP address and per account, so codes and passwords can't be guessed.
 * Redis is used when available so limits hold across servers; otherwise an
 * in-memory counter keeps each server protected on its own.
 */
import type { NextFunction, Request, Response } from "express";

const helmet = require("helmet");
const cors = require("cors");
const { AppError } = require("./error");

// Read at call time, so settings changed after start-up (and in tests) apply.
const env = () => process.env.NODE_ENV;

// ---------- headers ----------
const headers = () =>
  helmet({
    // The API returns JSON only; nothing here should ever be framed or run.
    contentSecurityPolicy: {
      directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    },
    crossOriginResourcePolicy: { policy: "cross-origin" },
    hsts: { maxAge: 31536000, includeSubDomains: true, preload: false },
    referrerPolicy: { policy: "no-referrer" },
  });

// ---------- CORS ----------
const OWN_SITE = /^https:\/\/([a-z0-9-]+\.)*dailyhustle\.fun$/i;
const DEFAULT_DEPLOY_ORIGINS = [
  "https://dailyhustle-employer-app-v2.vercel.app",
  "https://www.dailyhustle-employer-app-v2.vercel.app",
  "https://dailyhustle-worker-app-v2.vercel.app",
  "https://www.dailyhustle-worker-app-v2.vercel.app",
  "https://dailyhustle-admin-app-v2-hl31.vercel.app",
  "https://www.dailyhustle-admin-app-v2-hl31.vercel.app",
];

const listed = (): string[] =>
  [
    ...DEFAULT_DEPLOY_ORIGINS,
    ...String(process.env.CORS_ORIGINS || "").split(","),
    process.env.FRONTEND_URL,
    process.env.EMPLOYER_APP_URL,
    process.env.ADMIN_APP_URL,
  ]
    .map((s) => String(s || "").trim().replace(/\/$/, ""))
    .filter(Boolean);

const originAllowed = (origin?: string): boolean => {
  if (!origin) return true; // apps, webhooks, server-to-server
  const normalized = String(origin).trim().replace(/\/$/, "");
  if (OWN_SITE.test(normalized) || listed().includes(normalized)) return true;
  // Local development only.
  return env() !== "production" && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(normalized);
};

const corsPolicy = () =>
  cors({
    credentials: true,
    origin: (origin: string | undefined, done: (err: Error | null, allow?: boolean) => void) =>
      done(null, originAllowed(origin)),
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "x-access-token",
      "x-api-key",
      "x-dh-app",
      "X-Requested-With",
      "Idempotency-Key",
    ],
    exposedHeaders: ["Content-Disposition", "X-Total-Count"],
    maxAge: 600,
  });

// ---------- rate limits for sign-in and codes ----------
const memory = new Map<string, { n: number; until: number }>();
const sweep = () => {
  const now = Date.now();
  for (const [k, v] of memory) if (v.until < now) memory.delete(k);
};
setInterval(sweep, 60 * 1000).unref();

async function hit(key: string, windowSec: number): Promise<number> {
  try {
    const redisConnection = require("../models/db/redisConnection");
    const client = redisConnection && redisConnection.getClient && redisConnection.getClient();
    if (client) {
      const n = await client.incr(key);
      if (n === 1) await client.expire(key, windowSec);
      return n;
    }
  } catch {
    /* fall back to memory */
  }
  const now = Date.now();
  const e = memory.get(key);
  if (!e || e.until < now) {
    memory.set(key, { n: 1, until: now + windowSec * 1000 });
    return 1;
  }
  e.n += 1;
  return e.n;
}

/** The account an attempt is about (email, phone or username), lower-cased. */
const who = (b: Record<string, unknown> = {}): string =>
  String(b.identifier || b.identity || b.email || b.phone || b.username || "")
    .trim()
    .toLowerCase()
    .slice(0, 120);

interface AuthLimitOptions {
  name: string;
  perIp?: number;
  perAccount?: number;
  windowSec?: number;
}

/**
 * authLimit({ name, perIp, perAccount, windowSec }): refuse with 429 once an
 * IP address or an account goes over its limit inside the window.
 */
const authLimit =
  ({ name, perIp = 20, perAccount = 5, windowSec = 15 * 60 }: AuthLimitOptions) =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (env() === "test") return next();
      const ipN = await hit(`auth:${name}:ip:${req.ip}`, windowSec);
      const acct = who(req.body);
      const acN = acct ? await hit(`auth:${name}:acct:${acct}`, windowSec) : 0;
      if (ipN > perIp || acN > perAccount) {
        res.set("Retry-After", String(windowSec));
        throw new AppError(
          429,
          `Too many attempts. Please wait ${Math.round(windowSec / 60)} minutes and try again.`
        );
      }
      next();
    } catch (e) {
      next(e);
    }
  };

const LIMITS = {
  login: authLimit({ name: "login", perIp: 30, perAccount: 10 }),
  otpSend: authLimit({ name: "otp-send", perIp: 20, perAccount: 5 }),
  otpVerify: authLimit({ name: "otp-verify", perIp: 30, perAccount: 5 }),
  reset: authLimit({ name: "reset", perIp: 20, perAccount: 5 }),
  register: authLimit({ name: "register", perIp: 10, perAccount: 5, windowSec: 60 * 60 }),
  lookup: authLimit({ name: "lookup", perIp: 60, perAccount: 30 }),
};

module.exports = { headers, corsPolicy, originAllowed, authLimit, LIMITS, _hit: hit };
