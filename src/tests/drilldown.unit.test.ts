/** Analytics drill-down lists: same filters as the cards, paging, CSV (no database). */
const chain = (v) => { const p = Promise.resolve(v) as Promise<unknown> & Record<string, unknown>; ["select", "sort", "skip", "limit", "lean"].forEach((k) => { p[k] = () => p; }); return p; };
jest.mock("../models", () => {
  const mk = () => ({ countDocuments: jest.fn(async () => 0), distinct: jest.fn(async () => []), aggregate: jest.fn(async () => []), find: jest.fn() });
  return Object.fromEntries(["userModel", "advertiserModel", "taskModel", "taskProofModel", "transactionModel"].map((n) => [n, mk()]));
});
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
const M = require("../models");
const drill = require("../services/drilldown");
const roles = require("../utils/adminRoles");
const ID = (n) => `64b00000000000000000000${n}`;

beforeEach(() => {
  jest.clearAllMocks();
  Object.values(M as Record<string, { find: { mockReturnValue: (v: unknown) => unknown } }>).forEach((m) => m.find.mockReturnValue(chain([])));
});

describe("analytics drill-downs", () => {
  test("inactive workers excludes everyone active this month, with last-active dates", async () => {
    M.taskProofModel.distinct.mockResolvedValue([ID(1)]);
    M.userModel.countDocuments.mockResolvedValue(1);
    M.userModel.find.mockReturnValue(chain([{ _id: ID(2), first_name: "Ada", last_name: "Okafor", email: "a@x.ng", createdAt: new Date("2026-01-02") }]));
    M.taskProofModel.aggregate.mockResolvedValue([{ _id: ID(2), at: new Date("2026-10-01") }]);
    const r = await drill.list({ metric: "inactive_workers", period: "7d" });
    const filter = M.userModel.countDocuments.mock.calls[0][0];
    expect(filter._id.$nin.map(String)).toEqual([ID(1)]);
    expect(r).toMatchObject({ total: 1, kind: "worker", label: "Inactive workers (nothing this month)" });
    expect(r.rows[0]).toMatchObject({ name: "Ada Okafor", last_active: "2026-10-01T00:00:00.000Z", link: `/users/${ID(2)}` });
  });
  test("active employers = posted this month or a live campaign, deduplicated", async () => {
    M.taskModel.distinct.mockImplementation(async (f, q) => (q.createdAt ? [ID(1)] : [ID(1), ID(3)]));
    await drill.list({ metric: "active_employers" });
    expect(M.advertiserModel.countDocuments.mock.calls[0][0]._id.$in.map(String).sort()).toEqual([ID(1), ID(3)]);
  });
  test("custom date range and paging", async () => {
    M.taskModel.countDocuments.mockResolvedValue(60);
    const r = await drill.list({ metric: "campaigns_posted", period: "custom", from: "2026-12-01", to: "2026-12-14", page: "2", limit: "25" });
    const f = M.taskModel.countDocuments.mock.calls[0][0].createdAt;
    expect(f.$gte.getDate()).toBe(1); expect(f.$lte.getDate()).toBe(14);
    expect([r.page, r.pages]).toEqual([2, 3]);
  });
  test("category list needs a value, and unknown lists are refused", async () => {
    await expect(drill.list({ metric: "category" })).rejects.toThrow("Choose which one");
    await expect(drill.list({ metric: "nope" })).rejects.toThrow("Unknown analytics list");
    const r = await drill.list({ metric: "category", value: "Survey" });
    expect(M.taskModel.countDocuments.mock.calls[0][0].category).toBe("Survey");
    expect(r.label).toBe("Campaigns in category: Survey");
  });
  test("held-for-ID withdrawals link to the ID check queue; CSV protects against formulas", async () => {
    M.transactionModel.find.mockReturnValue(chain([{ _id: ID(5), user_id: ID(2), amount: 3000, status: "held_kyc", reference: "=HYPERLINK(1)", createdAt: new Date() }]));
    M.userModel.find.mockReturnValue(chain([{ _id: ID(2), first_name: "Ada" }]));
    const out = await drill.csv({ metric: "held_for_id" });
    expect(out.csv.split("\n")[1]).toContain("'=HYPERLINK(1)");
    expect(out.csv).toContain("Held for ID check");
    expect(out.filename).toMatch(/^dailyhustle-held_for_id-\d{4}-\d{2}-\d{2}\.csv$/);
  });
  test("the CSV needs the export permission; the list needs only view", () => {
    expect(roles.required("GET", "/api/v1/dashboard/details/csv?metric=all_workers")).toBe("export");
    expect(roles.required("GET", "/api/v1/dashboard/details?metric=all_workers")).toBe("view");
    expect(roles.can("Reviewer", "export")).toBe(false);
  });
});
