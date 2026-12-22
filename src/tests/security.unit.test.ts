/* Security settings: CORS allow-list, sign-in/code rate limits, headers. */
jest.mock("../models/db/redisConnection", () => ({ getClient: () => null }));
const request = require("supertest");
const express = require("express");

describe("security", () => {
  const OLD = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = OLD;
    delete process.env.CORS_ORIGINS;
  });

  test("CORS lets only DailyHustle's own sites (and listed ones) call from a browser", () => {
    process.env.NODE_ENV = "production";
    process.env.CORS_ORIGINS = "https://partner.example";
    const { originAllowed } = require("../middleware/security");
    expect(originAllowed("https://employer.dailyhustle.fun")).toBe(true);
    expect(originAllowed("https://dailyhustle.fun")).toBe(true);
    expect(originAllowed("https://partner.example")).toBe(true);
    expect(originAllowed(undefined)).toBe(true); // apps, webhooks
    expect(originAllowed("https://evil.example")).toBe(false);
    expect(originAllowed("https://dailyhustle.fun.evil.example")).toBe(false);
    expect(originAllowed("http://localhost:5173")).toBe(false);
  });

  test("sign-in codes: the sixth try on one account in 15 minutes is refused", async () => {
    process.env.NODE_ENV = "production";
    const { authLimit } = require("../middleware/security");
    const { handleError } = require("../middleware/error");
    const app = express();
    app.use(express.json());
    app.post("/verify", authLimit({ name: "t1", perIp: 100, perAccount: 5 }), (_req: any, res: any) =>
      res.json({ ok: true })
    );
    app.use((err: any, req: any, res: any, _next: any) => handleError(err, req, res));
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) {
      codes.push(
        (await request(app).post("/verify").send({ identifier: "Ada@Example.com", otp: "00000" + i })).status
      );
    }
    expect(codes.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(codes[5]).toBe(429);
    // Another account from the same place is not blocked by Ada's limit.
    expect((await request(app).post("/verify").send({ identifier: "tunde@example.com" })).status).toBe(200);
  });

  test("security headers are set on API responses", async () => {
    const { headers } = require("../middleware/security");
    const app = express();
    app.use(headers());
    app.get("/x", (_req: any, res: any) => res.json({}));
    const r = await request(app).get("/x");
    expect(r.headers["strict-transport-security"]).toMatch(/max-age=31536000/);
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(r.headers["content-security-policy"]).toMatch(/frame-ancestors 'none'/);
  });

  test("unexpected errors don't show internal details to users", async () => {
    const { handleError, AppError } = require("../middleware/error");
    const app = express();
    app.get("/boom", () => {
      throw new Error("E11000 duplicate key in dailyhustle.users index email_1");
    });
    app.get("/mine", () => {
      throw new AppError(400, "Pay at least 15");
    });
    app.use((err: any, req: any, res: any, _next: any) => handleError(err, req, res));
    const a = await request(app).get("/boom");
    const b = await request(app).get("/mine");
    expect(a.status).toBe(500);
    expect(JSON.stringify(a.body)).not.toMatch(/E11000|dailyhustle/);
    expect(b.status).toBe(400);
    expect(JSON.stringify(b.body)).toMatch(/Pay at least 15/);
  });
});
