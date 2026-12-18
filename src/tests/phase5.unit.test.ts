/** Phase 5 admin tools (no database). */
const chain = (v) => { const p = Promise.resolve(v) as Promise<unknown> & Record<string, unknown>; p.select = () => p; p.lean = () => p; p.sort = () => p; p.limit = () => p; p.populate = () => p; return p; };
jest.mock("../models", () => {
  const mk = () => ({ find: jest.fn(), findOne: jest.fn(), findById: jest.fn(), findOneAndUpdate: jest.fn(), findByIdAndUpdate: jest.fn(), countDocuments: jest.fn(), create: jest.fn(), deleteOne: jest.fn() });
  return { adminModel: mk(), catalogEntryModel: mk(), legalDocumentModel: mk(), messageLogModel: mk(), userModel: mk(), advertiserModel: mk(), taskModel: mk(), taskProofModel: mk(), transactionModel: mk(), walletModel: mk() };
});
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const M = require("../models");
const roles = require("../utils/adminRoles");
const staff = require("../services/staff");
const catalog = require("../services/platformCatalog");
const pricing = require("../utils/pricing");
const legal = require("../services/legal");
const exportsSvc = require("../services/exports");
const { mask } = require("../services/messageLog");
const ID = (n) => `64b00000000000000000000${n}`;
const SUPER = { _id: ID(1), name: "Ola D", role: "Super Admin" };

beforeEach(() => { jest.clearAllMocks(); pricing.setOverrides({}); });

describe("staff roles", () => {
  test.each([
    ["Finance", "PATCH", "/api/v1/users/withdrawals/9/complete/admins", true],
    ["Reviewer", "PATCH", "/api/v1/users/withdrawals/9/complete/admins", false],
    ["Reviewer", "POST", "/api/v1/tasks/1/admins/approval", true],
    ["Support", "PATCH", "/api/v1/users/1/kyc/status/admins", true],
    ["Content", "POST", "/api/v1/admin/legal/terms", true],
    ["Finance", "POST", "/api/v1/admin/legal/terms", false],
    ["Admin", "GET", "/api/v1/admin/staff", false],
    ["Super Admin", "DELETE", "/api/v1/admin/staff/1", true],
    ["Reviewer", "GET", "/api/v1/admin/exports/workers", false],
    ["Finance", "GET", "/api/v1/admin/ledger", true],
    ["Content", "PUT", "/api/v1/admin/catalog/Instagram", false],
    ["Support", "POST", "/api/v1/some/new/route/admins", false],
  ])("%s %s %s -> %s", (role, m, url, want) => {
    expect(roles.can(role, roles.required(m, url))).toBe(want);
  });
});

describe("staff management", () => {
  test("can't change yourself", async () => {
    await expect(staff.changeRole({ id: SUPER._id, role: "Admin" }, SUPER)).rejects.toThrow("your own access");
  });
  test("always one active Super Admin", async () => {
    M.adminModel.findById.mockResolvedValue({ _id: ID(2), role: "Super Admin", status: true });
    M.adminModel.countDocuments.mockResolvedValue(1);
    await expect(staff.setStatus({ id: ID(2), active: false }, SUPER)).rejects.toThrow("at least one active Super Admin");
    M.adminModel.countDocuments.mockResolvedValue(2);
    M.adminModel.findByIdAndUpdate.mockResolvedValue({ _id: ID(2), role: "Super Admin", status: false });
    await expect(staff.setStatus({ id: ID(2), active: false }, SUPER)).resolves.toMatchObject({ status: "suspended" });
  });
  test("invite: valid email and role; no password in the email", async () => {
    await expect(staff.invite({ first_name: "A", last_name: "B", email: "bad", role: "Finance" }, SUPER)).rejects.toThrow("valid email");
    await expect(staff.invite({ first_name: "A", last_name: "B", email: "a@b.co", role: "God" }, SUPER)).rejects.toThrow("Choose a role");
    M.adminModel.findOne.mockResolvedValue(null);
    M.adminModel.create.mockImplementation(async (d) => ({ _id: ID(3), ...d }));
    const mailer = jest.fn();
    const r = await staff.invite({ first_name: "Grace", last_name: "O", email: "Grace@Example.com", role: "Finance" }, SUPER, mailer);
    expect(r).toMatchObject({ email: "grace@example.com", role: "Finance", status: "active" });
    expect(mailer.mock.calls[0][0].message).toContain("Set or reset password");
    expect(mailer.mock.calls[0][0].message).not.toMatch(/password:\s*\S/i);
  });
});

describe("Platform builder", () => {
  test("pausing, repricing and adding change what employers can buy", () => {
    expect(pricing.minimumPrice("App Download", "Mobile App Download")).toBe(150);
    pricing.setOverrides({
      "App Download": { active: true, types: { "Mobile App Download": { min: 200, active: true }, "Mobile Web Sign-Up": { min: 100, active: false } } },
      "Artist Engagement": { active: false, types: {} },
      "Podcast": { active: true, types: { "Follow a podcast": { min: 40, active: true } } },
    });
    expect(pricing.minimumPrice("App Download", "Mobile App Download")).toBe(200);
    expect(pricing.minimumPrice("App Download", "Mobile Web Sign-Up")).toBeNull();
    expect(() => pricing.quote({ category: "Artist Engagement", subCategory: "Spotify Follow", perWorker: 50, workers: 20 })).toThrow("isn't available");
    expect(pricing.quote({ category: "Podcast", subCategory: "Follow a podcast", perWorker: 40, workers: 10 }).total).toBe(464.5);
    expect(pricing.catalogView().find((c) => c.category === "Podcast").built_in).toBe(false);
  });
  test("save checks prices and keeps built-in task types (paused, not deleted)", async () => {
    await expect(catalog.save({ category: "Podcast", types: [{ name: "Follow", min: 0 }] }, SUPER)).rejects.toThrow("between");
    await expect(catalog.save({ category: "Podcast", types: [{ name: "A", min: 5 }, { name: "a", min: 6 }] }, SUPER)).rejects.toThrow("twice");
    M.catalogEntryModel.findOneAndUpdate.mockResolvedValue({ category: "App Download" });
    M.catalogEntryModel.find.mockReturnValue(chain([]));
    await catalog.save({ category: "App Download", types: [{ name: "Mobile App Download", min: 180 }] }, SUPER);
    const set = M.catalogEntryModel.findOneAndUpdate.mock.calls[0][1].$set;
    expect(set.types.find((t) => t.name === "Mobile Gameplay")).toMatchObject({ active: false });
    expect(set.types.find((t) => t.name === "Mobile App Download").min).toBe(180);
  });
  test("only built-in types can be reset", async () => {
    await expect(catalog.reset({ category: "Podcast" })).rejects.toThrow("Only built-in");
  });
});

describe("policies library", () => {
  test("publishing checks and versions", async () => {
    await expect(legal.publish({ slug: "Terms Of Use!", body: "x".repeat(60) }, SUPER)).rejects.toThrow("web name");
    await expect(legal.publish({ slug: "terms", body: "short" }, SUPER)).rejects.toThrow("too short");
    await expect(legal.publish({ slug: "terms", body: "x".repeat(60) + "<script>alert(1)</script>" }, SUPER)).rejects.toThrow("Scripts");
    M.legalDocumentModel.findOne.mockReturnValue(chain({ current_version: 2 }));
    M.legalDocumentModel.findOneAndUpdate.mockResolvedValue({ slug: "terms" });
    const r = await legal.publish({ slug: "terms", body: "These are the DailyHustle terms. ".repeat(3) }, SUPER);
    expect(r.version).toBe(3);
    expect(M.legalDocumentModel.findOneAndUpdate.mock.calls[0][0]).toEqual({ slug: "terms", current_version: 2 });
  });
  test("staff-only documents are not public", async () => {
    M.legalDocumentModel.findOne.mockReturnValue(chain({ slug: "data-retention", title: "Data Retention", audience: "Staff", current_version: 1, versions: [{ version: 1, body: "x" }] }));
    await expect(legal.publicGet({ slug: "data-retention" })).rejects.toThrow("not found");
  });
});

describe("exports and message log", () => {
  test("CSV escapes quotes and stops spreadsheet formulas", () => {
    expect(exportsSvc.cell('He said "hi", ok')).toBe('"He said ""hi"", ok"');
    expect(exportsSvc.cell("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(exportsSvc.cell("-5")).toBe("'-5");
  });
  test("exports are capped and never include passwords", async () => {
    M.userModel.find.mockReturnValue(chain(Array(3).fill({ first_name: "A", email: "a@b.co" })));
    const r = await exportsSvc.build({ kind: "workers" });
    expect(r.count).toBe(3);
    expect(r.csv).not.toMatch(/password/i);
    await expect(exportsSvc.build({ kind: "passwords" })).rejects.toThrow("Choose what");
  });
  test("addresses are masked in the log", () => {
    expect(mask("adaeze@example.com")).toBe("ad***@example.com");
    expect(mask("+2349019855495")).toBe("+234•••495");
    expect(mask("https://fcm.googleapis.com/fcm/send/abc")).toBe("fcm.googleapis.com");
  });
});
