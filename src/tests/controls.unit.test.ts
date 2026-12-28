/** Staff controls, direct messages, several links per task, and no contact details in employer notes. */
const chain = (v: unknown) => {
  const p = Promise.resolve(v) as Promise<unknown> & Record<string, () => unknown>;
  p.select = () => p; p.lean = () => p; p.sort = () => p; p.skip = () => p; p.limit = () => p; p.populate = () => p;
  return p;
};
jest.mock("../models", () => {
  const mk = () => ({ findById: jest.fn(), findOne: jest.fn(), find: jest.fn(), findByIdAndUpdate: jest.fn(), findOneAndUpdate: jest.fn(), updateOne: jest.fn(async () => ({})), updateMany: jest.fn(async () => ({})), aggregate: jest.fn(async () => []), countDocuments: jest.fn(async () => 0), create: jest.fn(async (d: Record<string, unknown>) => ({ ...d, _id: "c1", toObject() { return { ...d, _id: "c1" }; } })) });
  return { userModel: mk(), advertiserModel: mk(), walletModel: mk(), transactionModel: mk(), taskModel: mk(), taskProofModel: mk(), notificationModel: mk(), trailModel: mk(), conversationModel: mk() };
});
jest.mock("../services/tasks", () => ({ closeCampaign: jest.fn(async () => ({ refunded: 1150 })) }));
const M = require("../models");
const ac = require("../services/accountControl");
const conv = require("../services/conversations");
const links = require("../utils/taskLinks");
const guard = require("../utils/contactGuard");
const pricing = require("../utils/pricing");
const roles = require("../utils/adminRoles");
const ID = "64b000000000000000000001";
const ADMIN = { _id: "64b0000000000000000000aa", name: "Tola Staff" };

beforeEach(() => jest.clearAllMocks());

describe("accounts", () => {
  test("a reason is required", async () => {
    await expect(ac.pause({ kind: "worker", id: ID, reason: "", admin: ADMIN })).rejects.toThrow(/reason/);
  });
  test("pausing an employer holds their live campaigns; reinstating resumes only those", async () => {
    M.advertiserModel.findById.mockReturnValue(chain({ _id: ID, status: true }));
    await ac.pause({ kind: "employer", id: ID, reason: "Unpaid invoices", admin: ADMIN });
    expect(M.advertiserModel.updateOne.mock.calls[0][1].$set.admin_hold.state).toBe("paused");
    expect(M.taskModel.updateMany.mock.calls[0][1].$set).toMatchObject({ status: false, admin_pause: { by: "account" } });
    M.advertiserModel.findById.mockReturnValue(chain({ _id: ID, status: true, admin_hold: { state: "paused" } }));
    await ac.reinstate({ kind: "employer", id: ID, reason: "Invoices paid", admin: ADMIN });
    expect(M.taskModel.updateMany.mock.calls[1][0]).toMatchObject({ "admin_pause.by": "account" });
    expect(M.trailModel.create).toHaveBeenCalledTimes(2);
  });
  test("suspend blocks sign-in (status false) and tells the worker", async () => {
    M.userModel.findById.mockReturnValue(chain({ _id: ID, status: true }));
    await ac.suspend({ kind: "worker", id: ID, reason: "Copied proof on 9 tasks", admin: ADMIN });
    expect(M.userModel.updateOne.mock.calls[0][1].$set.status).toBe(false);
    expect(M.notificationModel.create.mock.calls[0][0]).toMatchObject({ user_id: ID, title: "Your account is suspended" });
  });
  test("delete needs DELETE typed and refuses while money or work is outstanding", async () => {
    M.userModel.findById.mockReturnValue(chain({ _id: ID, status: false }));
    await expect(ac.remove({ kind: "worker", id: ID, reason: "Asked to be deleted", confirm: "yes", admin: ADMIN })).rejects.toThrow(/Type DELETE/);
    M.walletModel.findOne.mockReturnValue(chain({ balance: 900 }));
    M.transactionModel.countDocuments.mockResolvedValue(1);
    await expect(ac.remove({ kind: "worker", id: ID, reason: "Asked to be deleted", confirm: "DELETE", admin: ADMIN })).rejects.toThrow(/₦900 is still in the wallet.*withdrawal is still in progress/);
    expect(M.userModel.updateOne).not.toHaveBeenCalled();
  });
  test("delete wipes personal details but keeps money records", async () => {
    M.userModel.findById.mockReturnValue(chain({ _id: ID, status: false }));
    M.walletModel.findOne.mockReturnValue(chain({ balance: 0 }));
    M.transactionModel.countDocuments.mockResolvedValue(0);
    M.taskProofModel.countDocuments.mockResolvedValue(0);
    await ac.remove({ kind: "worker", id: ID, reason: "Asked to be deleted (NDPA)", confirm: "DELETE", admin: ADMIN });
    const set = M.userModel.updateOne.mock.calls[0][1].$set;
    expect(set).toMatchObject({ is_deleted: true, status: false, first_name: "Deleted", phone: "", bank_accounts: [] });
    expect(set.email).toMatch(/@deleted\.invalid$/);
    expect(M.transactionModel.updateMany).not.toHaveBeenCalled();
  });
  test("a worker on hold can't take tasks; an active one can", async () => {
    M.userModel.findById.mockReturnValue(chain({ status: true, admin_hold: { state: "paused" } }));
    await expect(ac.assertNotOnHold("worker", ID)).rejects.toThrow(/on hold/);
    M.userModel.findById.mockReturnValue(chain({ status: true, admin_hold: { state: "none" } }));
    await expect(ac.assertNotOnHold("worker", ID)).resolves.toBeUndefined();
  });
  test("only Super Admin may delete", () => {
    expect(roles.can("Super Admin", "records.delete")).toBe(true);
    expect(roles.can("Admin", "records.delete")).toBe(false);
    expect(roles.required("POST", "/api/v1/admin/accounts/worker/x/delete")).toBe("records.delete");
    expect(roles.required("POST", "/api/v1/admin/accounts/worker/x/pause")).toBe("users.manage");
    expect(roles.required("DELETE", "/api/v1/tasks/x/admins")).toBe("records.delete");
  });
});

describe("campaigns", () => {
  test("stop refunds unused places through the normal close", async () => {
    M.taskModel.findById.mockReturnValue(chain({ _id: ID, title: "Follow Nova", advertiser_id: "64b0000000000000000000ee", closed_at: null }));
    const r = await ac.stopTask({ id: ID, reason: "Breaks the content policy", admin: ADMIN });
    expect(require("../services/tasks").closeCampaign).toHaveBeenCalledWith(expect.objectContaining({ id: ID, system: true }));
    expect(r.refunded).toBe(1150);
  });
  test("delete needs a stopped campaign with nothing waiting", async () => {
    M.taskModel.findById.mockReturnValue(chain({ _id: ID, closed_at: null }));
    await expect(ac.deleteTask({ id: ID, reason: "Duplicate campaign", confirm: "DELETE", admin: ADMIN })).rejects.toThrow(/Stop the campaign first/);
    M.taskModel.findById.mockReturnValue(chain({ _id: ID, closed_at: new Date() }));
    M.taskProofModel.countDocuments.mockResolvedValue(2);
    await expect(ac.deleteTask({ id: ID, reason: "Duplicate campaign", confirm: "DELETE", admin: ADMIN })).rejects.toThrow(/2 submissions are still waiting/);
  });
  test("resume refuses while the employer's account is on hold", async () => {
    M.taskModel.findById.mockReturnValue(chain({ _id: ID, advertiser_id: "64b0000000000000000000ee", closed_at: null, admin_pause: { by: "campaign" } }));
    M.advertiserModel.findById.mockReturnValue(chain({ status: true, admin_hold: { state: "paused" } }));
    await expect(ac.resumeTask({ id: ID, reason: "Fixed the brief", admin: ADMIN })).rejects.toThrow(/Reinstate the account first/);
  });
});

describe("messages", () => {
  test("workers see replies as DailyHustle, never the staff member's name", async () => {
    M.conversationModel.findOneAndUpdate.mockReturnValue(chain({ _id: "c1", party: "worker", user_id: ID, subject: "Your payout", messages: [{ from: "staff", staff_name: "Tola Staff", text: "Hello", at: new Date() }] }));
    const c = await conv.mineGet({ party: "worker", me: ID, id: "64b0000000000000000000cc" });
    expect(c.messages[0].by).toBe("DailyHustle");
    expect(JSON.stringify(c)).not.toMatch(/Tola/);
  });
  test("staff start a conversation; the worker is told", async () => {
    M.userModel.findById.mockReturnValue(chain({ first_name: "Ada", last_name: "Okafor" }));
    const c = await conv.staffStart({ party: "worker", party_id: ID, subject: "About your ID check", text: "Please upload a clearer photo.", admin: ADMIN });
    expect(c.messages[0]).toMatchObject({ from: "staff", by: "Tola Staff" });
    expect(M.notificationModel.create.mock.calls[0][0]).toMatchObject({ user_id: ID, title: "New message from DailyHustle" });
  });
  test("HTML is stripped and empty messages refused", async () => {
    await expect(conv.mineStart({ party: "worker", me: ID, subject: "Help", text: "<b></b>" })).rejects.toThrow(/Write a message/);
  });
  test("a worker sending too many messages in an hour is slowed down", async () => {
    M.conversationModel.aggregate.mockResolvedValue([{ n: 20 }]);
    await expect(conv.mineStart({ party: "worker", me: ID, subject: "Help", text: "Hello there" })).rejects.toThrow(/wait/);
  });
});

describe("several links in one task", () => {
  test("tidy: https only, no duplicates, at most 10, only on link-based types", () => {
    expect(links.clean([{ url: "https://instagram.com/a" }, { url: "https://instagram.com/b", label: "Brand B" }], "Instagram")).toEqual([{ url: "https://instagram.com/a", label: "" }, { url: "https://instagram.com/b", label: "Brand B" }]);
    expect(links.clean([{ url: "https://instagram.com/a" }], "Instagram")).toEqual([]);
    expect(() => links.clean(["https://x.com/a", "https://x.com/a/"], "Twitter [X]")).toThrow(/twice/);
    expect(() => links.clean(["javascript:alert(1)", "https://x.com"], "Twitter [X]")).toThrow(/web address/);
    expect(() => links.clean(Array.from({ length: 11 }, (_, i) => `https://x.com/${i}`), "Twitter [X]")).toThrow(/at most 10/);
    expect(() => links.clean(["https://a.com", "https://b.com"], "Online Vote")).toThrow(/one link/);
  });
  test("one screenshot per link, in order", () => {
    const task = { links: [{ url: "https://a.com", label: "A" }, { url: "https://b.com" }] };
    expect(() => links.proofs(task, ["s1"])).toThrow(/each of the 2 links/);
    expect(() => links.proofs(task, ["s1", " "])).toThrow(/link 2/);
    expect(links.proofs(task, ["s1", "s2"])).toEqual([{ url: "https://a.com", label: "A", shot: "s1" }, { url: "https://b.com", label: "", shot: "s2" }]);
    expect(links.proofs({ links: [] }, ["s1"])).toBeNull();
  });
  test("the minimum pay is for each link", () => {
    const one = pricing.minimumPrice("Instagram", "Follow");
    expect(one).toBeGreaterThan(0);
    expect(() => pricing.quote({ category: "Instagram", subCategory: "Follow", perWorker: one * 2, workers: 20, links: 3 })).toThrow(/each of the 3 links/);
    expect(pricing.quote({ category: "Instagram", subCategory: "Follow", perWorker: one * 3, workers: 20, links: 3 }).perWorker).toBe(one * 3);
  });
});

describe("no contact details in employer notes", () => {
  test.each([
    ["Call me on 0803 123 4567", /phone/],
    ["email ade@brand.ng for the file", /email/],
    ["WhatsApp me after", /outside DailyHustle/],
    ["https://wa.me/2348031234567", /outside DailyHustle|phone/],
  ])("%s is refused", (text, why) => { expect(guard.problem(text)).toMatch(why); });
  test("ordinary reasons and amounts pass", () => {
    expect(guard.problem("Screenshot doesn't show the follow button. Please retake it.")).toBeNull();
    expect(guard.problem("Bonus of ₦1,000,000 for great work")).toBeNull();
  });
});
