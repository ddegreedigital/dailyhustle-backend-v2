/** Look-alike screenshot checks. Uses the sharp image library, so it runs in its own Jest process (sharp can crash Jest at exit when shared with other suites). */
const chain = (v) => { const p = Promise.resolve(v) as Promise<unknown> & Record<string, unknown>; p.select = () => p; p.lean = () => p; p.sort = () => p; p.limit = () => p; p.populate = () => p; return p; };
jest.mock("../models", () => {
  const mk = () => ({ find: jest.fn(), findOne: jest.fn(), findById: jest.fn(), findOneAndUpdate: jest.fn(), findOneAndDelete: jest.fn(), updateOne: jest.fn(async () => ({})), updateMany: jest.fn(async () => ({})), deleteMany: jest.fn(async () => ({})), countDocuments: jest.fn(), create: jest.fn(), insertMany: jest.fn(), exists: jest.fn(), aggregate: jest.fn() });
  const names = ["userModel", "advertiserModel", "taskModel", "taskProofModel", "transactionModel", "walletModel", "dataRequestModel", "pushSubscriptionModel", "workerListModel", "membershipModel", "apiKeyModel", "ratingModel", "webhookEndpointModel", "webhookDeliveryModel", "proofImageModel", "settingModel", "messageLogModel"];
  return Object.fromEntries(names.map((n) => [n, mk()]));
});
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const M = require("../models");
const pricing = require("../utils/pricing");
const pacing = require("../services/pacing");
const privacy = require("../services/privacy");
const ratings = require("../services/ratings");
const webhooks = require("../services/webhooks");
const checks = require("../services/proofChecks");
const { isPrivate, assertPublicHttps } = require("../utils/netGuard");
const ID = (n) => `64b00000000000000000000${n}`;

beforeEach(() => { jest.clearAllMocks(); });

describe("automatic proof checks", () => {
  const sharp = require("sharp");
  const img = (fill, w = 400, h = 300) => sharp({ create: { width: w, height: h, channels: 3, background: fill } })
    .composite([{ input: Buffer.from(`<svg width="${w}" height="${h}"><rect x="20" y="20" width="${w / 2}" height="${h / 3}" fill="black"/><circle cx="${w * 0.75}" cy="${h * 0.7}" r="40" fill="white"/></svg>`), top: 0, left: 0 }]).png().toBuffer();
  test("re-saved or resized copies look alike; different pictures don't", async () => {
    const a = await img("#c62828");
    const resized = await sharp(a).resize(300, 225).jpeg({ quality: 60 }).toBuffer();
    const other = await sharp({ create: { width: 400, height: 300, channels: 3, background: "#ffffff" } }).composite([{ input: Buffer.from('<svg width="400" height="300"><rect x="250" y="150" width="120" height="120" fill="black"/></svg>'), top: 0, left: 0 }]).png().toBuffer();
    const [fa, fb, fc] = (await Promise.all([a, resized, other].map(checks.fingerprint))) as Array<{ sha256: string; dhash: string }>;
    expect(fa.sha256).not.toBe(fb.sha256);
    expect(checks.hamming(fa.dhash, fb.dhash)).toBeLessThanOrEqual(checks.LOOKALIKE_BITS);
    expect(checks.hamming(fa.dhash, fc.dhash)).toBeGreaterThan(checks.LOOKALIKE_BITS);
  });
  test("flags a worker whose screenshot matches another worker's", async () => {
    M.proofImageModel.find.mockReturnValue(chain([
      { url: "https://res.cloudinary.com/a.png", sha256: "s1", dhash: "ffffffff00000000" },
      { url: "https://res.cloudinary.com/b.png", sha256: "s2", dhash: "ffffffff00000001" },
      { url: "https://res.cloudinary.com/c.png", sha256: "s3", dhash: "0f0f0f0f0f0f0f0f" },
    ]));
    const pool = [
      { _id: "p1", user_id: "u1", src: { screenshot: "https://res.cloudinary.com/a.png" } },
      { _id: "p2", user_id: "u2", src: { screenshot: "https://res.cloudinary.com/b.png" } },
      { _id: "p3", user_id: "u3", src: { screenshot: "https://res.cloudinary.com/c.png" } },
    ];
    const f = await checks.imageFlags(pool);
    expect(f.get("p1")).toEqual(["Screenshot looks like another worker's"]);
    expect(f.get("p3")).toBeUndefined();
  });
});
