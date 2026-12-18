jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
jest.mock("../models", () => {
  const { memoryModel } = require("./helpers/memoryModel");
  return {
    userModel: memoryModel(),
    advertiserModel: memoryModel(),
  };
});
jest.mock("../thirdParty/cloudinary", () => ({
  uploadManyToCloudinary: jest.fn(),
}));

const M = require("../models");
const { uploadManyToCloudinary } = require("../thirdParty/cloudinary");
const {
  parseCookies,
  getTokenFromCookies,
  setAuthCookie,
  clearAuthCookie,
  cookieOptions,
} = require("../utils/authCookies");
const queue = require("../queue");
const kycController = require("../controllers/kyc");

interface RunKycResult {
  ok: boolean;
  statusCode?: number;
  body?: { data?: { kyc?: Record<string, unknown>; [key: string]: unknown }; message?: string; [key: string]: unknown };
  err?: { status_code?: number; message?: string };
}

const runKyc = (reqOverrides: Record<string, unknown> = {}) =>
  new Promise<RunKycResult>((resolve) => {
    const req = {
      body: {},
      files: {},
      user: { currentUser: { _id: "u1", type: "User" } },
      ...reqOverrides,
    };
    const res = {
      headersSent: false,
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        resolve({ ok: true, statusCode: this.statusCode, body });
      },
    };
    kycController.submit(req, res, (err) => resolve({ ok: false, err }));
  });

describe("authCookies", () => {
  test("parseCookies parses cookies safely including malformed encoding", () => {
    expect(parseCookies("")).toEqual({});
    expect(parseCookies(null)).toEqual({});
    expect(
      parseCookies("dh_user_token=abc%20123; dh_admin_token=tok=en; bad=%E0%A4%A; empty=")
    ).toEqual({
      dh_user_token: "abc 123",
      dh_admin_token: "tok=en",
      bad: "%E0%A4%A",
      empty: "",
    });
  });

  test("getTokenFromCookies isolates simultaneous app sessions on localhost", () => {
    const cookieHeader =
      "dh_user_token=user-jwt; dh_advertiser_token=adv-jwt; dh_admin_token=adm-jwt; dh_token=fallback-jwt";

    expect(getTokenFromCookies({ headers: { cookie: cookieHeader } }, "admin")).toBe("adm-jwt");
    expect(getTokenFromCookies({ headers: { cookie: cookieHeader } }, "advertiser")).toBe("adv-jwt");
    expect(getTokenFromCookies({ headers: { cookie: cookieHeader } }, "user")).toBe("user-jwt");

    // Respects x-dh-app hint when preferredApp is not passed
    expect(
      getTokenFromCookies({ headers: { cookie: cookieHeader, "x-dh-app": "admin" } }, null)
    ).toBe("adm-jwt");
    expect(
      getTokenFromCookies({ headers: { cookie: cookieHeader, "x-dh-app": "advertiser" } }, null)
    ).toBe("adv-jwt");

    // Fallback order: dh_user_token -> dh_advertiser_token -> dh_admin_token -> dh_token
    expect(getTokenFromCookies({ headers: { cookie: cookieHeader } }, null)).toBe("user-jwt");
    expect(
      getTokenFromCookies(
        { headers: { cookie: "dh_advertiser_token=adv-jwt; dh_admin_token=adm-jwt; dh_token=fb" } },
        null
      )
    ).toBe("adv-jwt");
    expect(
      getTokenFromCookies(
        { headers: { cookie: "dh_admin_token=adm-jwt; dh_token=fb" } },
        null
      )
    ).toBe("adm-jwt");
    expect(getTokenFromCookies({ headers: { cookie: "dh_token=fb" } }, null)).toBe("fb");
    expect(getTokenFromCookies({ headers: {} }, null)).toBeNull();
  });

  test("setAuthCookie and clearAuthCookie use matching cookie names and options", () => {
    const res = {
      cookie: jest.fn(),
      clearCookie: jest.fn(),
    };
    const opts = cookieOptions();
    expect(opts.httpOnly).toBe(true);
    expect(opts.path).toBe("/");

    setAuthCookie(res, "admin", "adm-jwt");
    expect(res.cookie).toHaveBeenCalledWith("dh_admin_token", "adm-jwt", opts);

    clearAuthCookie(res, "admin");
    expect(res.clearCookie).toHaveBeenCalledWith("dh_admin_token", {
      httpOnly: opts.httpOnly,
      secure: opts.secure,
      sameSite: opts.sameSite,
      path: opts.path,
    });
  });
});

describe("queue.enqueue", () => {
  test("executes inlineFallback directly when queue is disabled in test environment", async () => {
    expect(queue.isQueueEnabled()).toBe(false);
    const fallback = jest.fn(async (payload) => ({ processed: payload.value * 2 }));
    const out = await queue.enqueue("proof-fingerprint", { value: 21 }, fallback);

    expect(out).toEqual({ queued: false, result: { processed: 42 } });
    expect(fallback).toHaveBeenCalledWith({ value: 21 });
  });
});

describe("kycController.submit", () => {
  const prevCloud = {
    name: process.env.CLOUDINARY_CLOUD_NAME,
    key: process.env.CLOUDINARY_API_KEY,
    secret: process.env.CLOUDINARY_API_SECRET,
  };

  beforeEach(() => {
    M.userModel.rows.splice(0);
    M.advertiserModel.rows.splice(0);
    jest.clearAllMocks();
    process.env.CLOUDINARY_CLOUD_NAME = "test-cloud";
    process.env.CLOUDINARY_API_KEY = "test-key";
    process.env.CLOUDINARY_API_SECRET = "test-secret";
  });

  afterAll(() => {
    process.env.CLOUDINARY_CLOUD_NAME = prevCloud.name;
    process.env.CLOUDINARY_API_KEY = prevCloud.key;
    process.env.CLOUDINARY_API_SECRET = prevCloud.secret;
  });

  test("validates required fields and ID card file", async () => {
    const r1 = await runKyc({ body: { dob: "1995-05-01", address: "12 Lagos St" } });
    expect(r1.ok).toBe(false);
    expect(r1.err.status_code).toBe(400);

    const r2 = await runKyc({
      body: { fullName: "Ada Okafor", dob: "not-a-date", address: "12 Lagos St" },
    });
    expect(r2.ok).toBe(false);
    expect(r2.err.status_code).toBe(400);

    const r3 = await runKyc({
      body: { fullName: "Ada Okafor", dob: "1995-05-01", address: "" },
    });
    expect(r3.ok).toBe(false);
    expect(r3.err.status_code).toBe(400);

    const r4 = await runKyc({
      body: { fullName: "Ada Okafor", dob: "1995-05-01", address: "12 Lagos St" },
      files: {},
    });
    expect(r4.ok).toBe(false);
    expect(r4.err.status_code).toBe(400);
    expect(uploadManyToCloudinary).not.toHaveBeenCalled();
  });

  test("returns 503 when Cloudinary env vars are missing", async () => {
    delete process.env.CLOUDINARY_CLOUD_NAME;
    const r = await runKyc({
      body: { fullName: "Ada Okafor", dob: "1995-05-01", address: "12 Lagos St" },
      files: {
        idCard: [{ originalname: "id.png", mimetype: "image/png", buffer: Buffer.from("x"), size: 10 }],
      },
    });
    expect(r.ok).toBe(false);
    expect(r.err.status_code).toBe(503);
  });

  test("updates user KYC fields, sets submitted status, and clears rejection_reason", async () => {
    const user = M.userModel.insert({
      email: "ada@example.com",
      type: "User",
      kyc: { is_approved: true, status: "rejected", rejection_reason: "Blurry photo" },
    });

    uploadManyToCloudinary.mockResolvedValue([
      { src: "https://res.cloudinary.com/demo/image/upload/id.png" },
      { src: "https://res.cloudinary.com/demo/image/upload/bill.pdf" },
    ]);

    const r = await runKyc({
      user: { currentUser: { _id: user._id, type: "User" } },
      body: { fullName: "Ada Okafor", dob: "1995-05-01", address: "12 Lagos St" },
      files: {
        idCard: [{ originalname: "id.png", mimetype: "image/png", buffer: Buffer.from("id"), size: 10 }],
        utilityBill: [{ originalname: "bill.pdf", mimetype: "application/pdf", buffer: Buffer.from("bill"), size: 10 }],
      },
    });

    expect(r.ok).toBe(true);
    expect(r.statusCode).toBe(200);
    expect(r.body.data.kyc).toMatchObject({
      full_name: "Ada Okafor",
      residential_address: "12 Lagos St",
      id_src: "https://res.cloudinary.com/demo/image/upload/id.png",
      utility_bill_src: "https://res.cloudinary.com/demo/image/upload/bill.pdf",
      is_approved: false,
      status: "submitted",
    });
    expect(r.body.data.kyc.rejection_reason).toBeUndefined();
  });

  test("updates advertiser KYC fields when currentUser is an Advertiser", async () => {
    const adv = M.advertiserModel.insert({
      email: "brand@example.com",
      type: "Advertiser",
      kyc: { is_approved: false },
    });

    uploadManyToCloudinary.mockResolvedValue([
      { src: "https://res.cloudinary.com/demo/image/upload/adv-id.jpg" },
    ]);

    const r = await runKyc({
      user: { currentUser: { _id: adv._id, type: "Advertiser" } },
      body: { fullName: "Nectar Brand", dob: "1990-01-15", address: "5 Allen Ave" },
      files: {
        idCard: [{ originalname: "adv-id.jpg", mimetype: "image/jpeg", buffer: Buffer.from("id"), size: 10 }],
      },
    });

    expect(r.ok).toBe(true);
    expect(r.statusCode).toBe(200);
    expect(r.body.data.kyc).toMatchObject({
      full_name: "Nectar Brand",
      residential_address: "5 Allen Ave",
      id_src: "https://res.cloudinary.com/demo/image/upload/adv-id.jpg",
      is_approved: false,
      status: "submitted",
    });
  });
});
