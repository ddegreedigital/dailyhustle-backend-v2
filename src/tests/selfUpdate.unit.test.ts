/* People can change only their own profile details: status, level, points, role, referral and approvals are refused. */
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
jest.mock("../services/users", () => ({ update: jest.fn(async (p) => p) }));
jest.mock("../services/advertisers", () => ({ update: jest.fn(async (p) => p) }));
jest.mock("../services/auths", () => ({ changePassword: jest.fn(async () => true) }));
const users = require("../services/users");
const advertisers = require("../services/advertisers");
const userCtl = require("../controllers/users");
const advCtl = require("../controllers/advertisers");

const run = (fn, body) => new Promise<{ ok: boolean; x?: unknown; err?: { message?: string; status_code?: number } }>((resolve) => {
  const req = { body, user: { currentUser: { _id: "me1", type: "user" } } };
  const res = { status() { return this; }, json(x) { resolve({ ok: true, x }); }, send(x) { resolve({ ok: true, x }); } };
  fn(req, res, (err) => resolve({ ok: false, err }));
});

describe("self-service profile updates", () => {
  beforeEach(() => jest.clearAllMocks());
  test("a worker can change their name, photo, phone and ID details", async () => {
    const r = await run(userCtl.update, { first_name: "Ada", photo: "https://x/p.jpg", kyc: { full_name: "Ada O" } });
    expect(r.ok).toBe(true);
    expect(users.update).toHaveBeenCalledWith(expect.objectContaining({ first_name: "Ada", user_id: "me1" }), expect.anything(), expect.anything());
  });
  test.each([["account_status", "ACTIVE"], ["status", true], ["hustle_points", 99999], ["role", "admin"], ["referrer", "x"], ["password", "hash"], ["is_bonus_claimed", false], ["country", "US"], ["email", "new@x.com"]])("a worker can't set %s", async (k, v) => {
    const r = await run(userCtl.update, { first_name: "Ada", [k]: v });
    expect(r.ok).toBe(false);
    expect(r.err.message).toMatch(k);
    expect(users.update).not.toHaveBeenCalled();
  });
  test("an employer can't unsuspend themselves or approve their own KYC", async () => {
    const r = await run(advCtl.update, { account_status: "ACTIVE" });
    expect(r.ok).toBe(false);
    const r2 = await run(advCtl.update, { kyc: { full_name: "Nectar Ltd", is_approved: true } });
    expect(r2.ok).toBe(true);
    expect(advertisers.update.mock.calls[0][0].kyc.is_approved).toBe(false);
  });
});

describe("change password", () => {
  test("passes the passwords and the signed-in person to the service", async () => {
    const auths = require("../services/auths");
    const ctl = require("../controllers/auth");
    const r = await run(ctl.changePassword, { current_password: "old", new_password: "NewPass1!", role: "admin" });
    expect(r.ok).toBe(true);
    expect(auths.changePassword).toHaveBeenCalledWith({ current_password: "old", new_password: "NewPass1!" }, expect.objectContaining({ _id: "me1", type: "user" }));
  });
});
