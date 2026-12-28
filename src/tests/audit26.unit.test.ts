/** 26 Dec 2026 audit: staff can see workers' ratings of an employer; leftover example route is off; referral terms are sent to the app. */
import fs from "fs";
import path from "path";

jest.mock("../models", () => ({
  ratingModel: { aggregate: jest.fn() },
  taskModel: { find: jest.fn(() => ({ distinct: jest.fn(async () => []) })) },
  taskProofModel: { aggregate: jest.fn(async () => []) },
}));
const M = require("../models");
const ratings = require("../services/ratings");

describe("workers' ratings of an employer, for staff", () => {
  test("recent summary: count, low ratings and top tags, no worker names", async () => {
    M.ratingModel.aggregate
      .mockResolvedValueOnce([{ _id: null, n: 5, low: 3, avg: 2.4 }])
      .mockResolvedValueOnce([{ _id: "Unfair rejection", n: 3 }, { _id: "Slow review", n: 2 }]);
    const r = await ratings.recentForEmployer("0123456789abcdef01234567");
    expect(r).toEqual({ days: 90, ratings: 5, low: 3, stars: 2.4, tags: [{ tag: "Unfair rejection", n: 3 }, { tag: "Slow review", n: 2 }] });
    expect(JSON.stringify(r)).not.toMatch(/user_id|worker|name/);
    const match = M.ratingModel.aggregate.mock.calls[0][0][0].$match;
    expect(match.direction).toBe("worker_to_employer");
  });
  test("no ratings: zeros", async () => {
    M.ratingModel.aggregate.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    expect(await ratings.recentForEmployer("0123456789abcdef01234567")).toMatchObject({ ratings: 0, low: 0, stars: null, tags: [] });
  });
});

describe("routes", () => {
  test("the leftover /v1/example route is no longer mounted", () => {
    const s = fs.readFileSync(path.join(__dirname, "../routes/index.ts"), "utf8");
    expect(s).not.toMatch(/router\.use\(\s*["']\/v1\/example/);
  });
  test("staff route for an employer's ratings exists and needs a staff sign-in", () => {
    const s = fs.readFileSync(path.join(__dirname, "../routes/v1/advertisers.ts"), "utf8");
    expect(s).toMatch(/router\.get\("\/:id\/record\/admins", isLoggedInAdmin/);
    expect(require("../utils/adminRoles").required("GET", "/api/v1/advertisers/x/record/admins")).toBe("view");
  });
  test("referral stats carry today's terms", () => {
    const s = fs.readFileSync(path.join(__dirname, "../controllers/referrals/index.ts"), "utf8");
    expect(s).toMatch(/stats\.terms = \{ pct: inc\.referral_pct, days: inc\.referral_days, cap: inc\.referral_cap \}/);
  });
});
