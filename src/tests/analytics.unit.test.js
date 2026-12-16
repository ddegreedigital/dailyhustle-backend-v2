/** Admin analytics: the corrected definitions behind the dashboard cards (no database). */
jest.mock("../models", () => {
  const mk = () => ({ countDocuments: jest.fn(async () => 0), distinct: jest.fn(async () => []), aggregate: jest.fn(async () => []) });
  return Object.fromEntries(["userModel", "advertiserModel", "taskModel", "taskProofModel", "transactionModel"].map((n) => [n, mk()]));
});
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
const M = require("../models");
const dash = require("../services/dashboard");
const ID = (n) => `64b00000000000000000000${n}`;
const calls = (fn) => fn.mock.calls.map((c) => c[0]);

beforeEach(() => jest.clearAllMocks());

describe("main dashboard", () => {
  test("returns all-time totals beside new sign-ups, open appeals as disputes, and money held for ID", async () => {
    M.userModel.countDocuments.mockImplementation(async (q) => (q.createdAt ? 51 : 487));
    M.advertiserModel.countDocuments.mockImplementation(async (q) => (q.createdAt ? 0 : 31));
    M.taskProofModel.countDocuments.mockImplementation(async (q) => (q["appeal.status"] === "open" ? 3 : 19));
    M.transactionModel.aggregate.mockImplementation(async (p) => (p[0].$match.status === "held_kyc" ? [{ count: 2, amount: 6000 }] : []));
    // posted in period: none; live campaigns from two employers
    M.taskModel.distinct.mockImplementation(async (field, q) => (q.createdAt ? [] : [ID(1), ID(2)]));
    const r = await dash.getTier1Stats({ period: "7d" });
    expect([r.total_workers, r.all_time_workers, r.total_employers, r.all_time_employers]).toEqual([51, 487, 0, 31]);
    expect(r.active_employers).toBe(2);
    expect(r.open_disputes).toEqual({ available: true, count: 3 });
    expect(r.held_for_id).toEqual({ count: 2, amount: 6000 });
  });
  test("finished campaigns leave out staff rejections", async () => {
    await dash.getTier1Stats({ period: "30d" });
    const finished = calls(M.taskModel.countDocuments).find((q) => q.completion_status === "Completed");
    expect(finished.admin_approval_status).toEqual({ $ne: "rejected" });
  });
});

describe("worker analytics", () => {
  test("completed means approved, and 'working now' excludes sent proof and expired starts", async () => {
    await dash.getWorkerAnalytics({ period: "7d" });
    const counts = calls(M.taskProofModel.countDocuments);
    expect(counts.some((q) => q.is_approved)).toBe(false); // the admin-only flag that showed 0
    expect(counts.some((q) => q.submission_progress === "UPLOADED_PROOF")).toBe(true);
    const working = M.taskProofModel.distinct.mock.calls.map((c) => c[1]).find((q) => q.submission_progress === "STARTED");
    expect(working.$or[1].expires_at.$gt).toBeInstanceOf(Date);
  });
  test("task views are counted", async () => {
    M.taskModel.aggregate.mockResolvedValue([{ views: 1234 }]);
    const r = await dash.getWorkerAnalytics({ period: "7d" });
    expect(r.activity.jobs_viewed).toEqual({ available: true, count: 1234, all_time: true });
  });
});

describe("employer analytics", () => {
  test("active includes employers with a live campaign; cancelled is counted", async () => {
    M.advertiserModel.countDocuments.mockResolvedValue(31);
    M.taskModel.distinct.mockImplementation(async (f, q) => (q.createdAt ? [ID(1)] : [ID(1), ID(3)]));
    M.taskModel.countDocuments.mockImplementation(async (q) => (q.$or ? 4 : 0));
    const r = await dash.getEmployerAnalytics({ period: "custom", from: "2026-12-01", to: "2026-12-14" });
    expect(r.registration.active_employers).toBe(2);
    expect(r.registration.inactive_employers).toBe(29);
    expect(r.activity.jobs_cancelled).toBe(4);
  });
  test("custom range needs both dates", async () => {
    await expect(dash.getEmployerAnalytics({ period: "custom", from: "2026-12-01" })).rejects.toThrow("from and to are required");
  });
});
