/**
 * Phase 4 (no database): campaign policy, AI brief writer, review deadline,
 * appeals, worker lists, bonuses and levels.
 */
const chain = (v) => { const p = Promise.resolve(v) as Promise<unknown> & Record<string, unknown>; p.select = () => p; p.lean = () => p; p.sort = () => p; p.skip = () => p; p.limit = () => p; p.populate = () => p; return p; };
jest.mock("../models", () => {
  const mk = () => ({ findById: jest.fn(), findOne: jest.fn(), find: jest.fn(), findOneAndUpdate: jest.fn(), findByIdAndUpdate: jest.fn(), updateOne: jest.fn(), create: jest.fn(), exists: jest.fn(), deleteOne: jest.fn() });
  return { taskModel: mk(), taskProofModel: mk(), walletModel: mk(), transactionModel: mk(), settingModel: mk(), workerListModel: mk(), userModel: mk(), creativeEntryModel: mk() };
});
jest.mock("../thirdParty/anthropic", () => ({ enabled: jest.fn(() => true), complete: jest.fn() }));
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const mongoose = require("mongoose");
const M = require("../models");
const anthropic = require("../thirdParty/anthropic");
const policy = require("../utils/policy");
const kit = require("../services/campaignKit");
const trust = require("../services/trust");

const ID = (n) => `64b00000000000000000000${n}`;
beforeEach(() => {
  jest.clearAllMocks();
  kit._usage.clear();
  M.settingModel.findOne.mockReturnValue(chain(null));
});

describe("campaign policy", () => {
  test("a normal brief passes", () => {
    const r = policy.check({ title: "Follow our Instagram page", instructions: ["Open the link", "Tap Follow", "Take a screenshot showing you follow the page"] });
    expect(r.ok).toBe(true);
  });
  test("creating a password on a site is fine; sending it is blocked", () => {
    expect(policy.check("Sign up on the website and create a strong password. Send a screenshot of your dashboard.").ok).toBe(true);
    expect(policy.check("Sign up, then send us your password and the OTP as proof.").ok).toBe(false);
  });
  test("pay-to-work, fixed ratings and harvesting data are blocked", () => {
    expect(policy.check("Pay a registration fee of 2000 before you start the task please").ok).toBe(false);
    expect(policy.check("Download the app and you must give 5 stars in your review of it").ok).toBe(false);
    expect(policy.check("Collect phone numbers of 20 people in your area and paste them here").ok).toBe(false);
  });
  test("deposits and betting are warnings, not blocks", () => {
    const r = policy.check("Download the betting app, sign up and make a minimum deposit of 100 naira, then screenshot");
    expect(r.ok).toBe(true);
    expect(r.issues.map((i) => i.id)).toEqual(expect.arrayContaining(["gambling", "deposit"]));
  });
});

describe("AI brief writer", () => {
  const reply = JSON.stringify({ options: [
    { style: "Simple", title: "Follow our page", description: "Follow us on Instagram.", instructions: ["Open the link", "Tap Follow", "Screenshot it"] },
    { style: "Detailed", title: "Bad one", description: "x", instructions: ["Send us your password as proof"] },
  ] });
  test("returns drafts that pass the policy, drops the rest", async () => {
    anthropic.complete.mockResolvedValue(`Here you go: ${reply}`);
    const r = await kit.writeBrief({ advertiser_id: ID(1), category: "Instagram", sub_category: "Follow" });
    expect(r.options).toHaveLength(1);
    expect(r.options[0].title).toBe("Follow our page");
    expect(anthropic.complete.mock.calls[0][0].user).toContain("Proof workers must send");
  });
  test("switched off without a key", async () => {
    anthropic.enabled.mockReturnValueOnce(false);
    await expect(kit.writeBrief({ advertiser_id: ID(1), category: "Instagram", sub_category: "Follow" })).rejects.toThrow("switched off");
  });
  test("daily limit per employer", async () => {
    anthropic.complete.mockResolvedValue(reply);
    for (let i = 0; i < 40; i++) await kit.writeBrief({ advertiser_id: ID(2), category: "Instagram", sub_category: "Follow" });
    await expect(kit.writeBrief({ advertiser_id: ID(2), category: "Instagram", sub_category: "Follow" })).rejects.toThrow("today's 40");
  });
  test("bad AI output gives a clear error", async () => {
    anthropic.complete.mockResolvedValue("sorry");
    await expect(kit.writeBrief({ advertiser_id: ID(3), category: "Instagram", sub_category: "Follow" })).rejects.toThrow("didn't answer");
  });
  test("catalog lists types with minimum pay and a workflow", () => {
    const c = kit.catalog();
    const app = c.categories.find((x) => x.category === "App Download");
    expect(app.types.find((t) => t.name === "Mobile App Download").min).toBe(150);
    expect(app.workflow.proof.length).toBeGreaterThan(0);
  });
});

describe("review deadline", () => {
  const svc = { update: jest.fn(async () => ({})) };
  test("pays work older than the deadline, skips newer and staff-reviewed", async () => {
    const now = new Date("2026-12-14T12:00:00Z");
    const daysAgo = (d) => new Date(now.getTime() - d * 86400000);
    M.taskProofModel.find.mockReturnValue(chain([
      { _id: "p1", task_id: "t1", date_submitted: daysAgo(4) },
      { _id: "p2", task_id: "t1", date_submitted: daysAgo(2) },
      { _id: "p3", task_id: "t2", date_submitted: daysAgo(10) },
      { _id: "p4", task_id: "t3", date_submitted: daysAgo(2) },
    ]));
    M.taskModel.find.mockReturnValue(chain([
      { _id: "t1", workflow: { review: "Self" }, approval: {} },
      { _id: "t2", workflow: { review: "Platform" } },
      { _id: "t3", workflow: { review: "Self" }, approval: { num_days: 1 } },
    ]));
    const r = await trust.autoApproveOverdue(svc, { now });
    expect((svc.update.mock.calls as unknown as Array<[{ id: string }]>).map((c) => c[0].id)).toEqual(["p1", "p4"]);
    expect(r.approved).toBe(2);
  });
  test("a campaign set to 0 days uses the platform default, not 'now'", () => {
    expect(trust.deadlineFor({ approval: { num_days: 0 } }, 3)).toBe(3);
  });
});

describe("appeals", () => {
  const rejected = (over = {}) => ({ _id: ID(5), user_id: ID(9), task_id: ID(6), approval_status: "rejected", appeal: { status: "none" }, advertiser_approval_date: new Date(), ...over });
  test("a worker appeals their own rejection once, with a reason", async () => {
    M.taskProofModel.findById.mockResolvedValue(rejected());
    M.taskModel.findById.mockReturnValue(chain({ closed_at: null }));
    M.taskProofModel.findOneAndUpdate.mockResolvedValue({ ok: 1 });
    await trust.fileAppeal({ user_id: ID(9), id: ID(5), reason: "I followed the page, the screenshot shows it clearly." });
    expect(M.taskProofModel.findOneAndUpdate.mock.calls[0][1].$set.appeal.status).toBe("open");
    await expect(trust.fileAppeal({ user_id: ID(9), id: ID(5), reason: "short" })).rejects.toThrow("Explain");
  });
  test("not someone else's, not too late, not after close", async () => {
    M.taskProofModel.findById.mockResolvedValue(rejected());
    await expect(trust.fileAppeal({ user_id: ID(8), id: ID(5), reason: "x".repeat(20) })).rejects.toThrow("not found");
    M.taskProofModel.findById.mockResolvedValue(rejected({ advertiser_approval_date: new Date(Date.now() - 9 * 86400000) }));
    await expect(trust.fileAppeal({ user_id: ID(9), id: ID(5), reason: "x".repeat(20) })).rejects.toThrow("within 7 days");
    M.taskProofModel.findById.mockResolvedValue(rejected());
    M.taskModel.findById.mockReturnValue(chain({ closed_at: new Date() }));
    await expect(trust.fileAppeal({ user_id: ID(9), id: ID(5), reason: "x".repeat(20) })).rejects.toThrow("closed");
  });
  test("overturning pays the worker once", async () => {
    const pay = { processTaskPayout: jest.fn() };
    M.taskProofModel.findOneAndUpdate.mockResolvedValueOnce(rejected({ appeal: { status: "open" } })).mockResolvedValueOnce(null);
    M.taskProofModel.findByIdAndUpdate.mockResolvedValue({ appeal: { status: "overturned" } });
    await trust.decideAppeal({ id: ID(5), decision: "overturn", admin_id: ID(1) }, pay);
    expect(pay.processTaskPayout).toHaveBeenCalledTimes(1);
    expect(M.taskProofModel.findByIdAndUpdate.mock.calls[0][1].$set.approval_status).toBe("approved");
    await expect(trust.decideAppeal({ id: ID(5), decision: "overturn", admin_id: ID(1) }, pay)).rejects.toThrow("isn't open");
    expect(pay.processTaskPayout).toHaveBeenCalledTimes(1);
  });
});

describe("worker lists", () => {
  test("blocked workers and non-favourites can't start", async () => {
    M.workerListModel.findOne.mockReturnValue(chain({ list: "blocked" }));
    await expect(trust.assertCanWork({ advertiser_id: ID(1) }, ID(9))).rejects.toThrow("isn't available");
    M.workerListModel.findOne.mockReturnValue(chain(null));
    await expect(trust.assertCanWork({ advertiser_id: ID(1), audience: "favourites" }, ID(9))).rejects.toThrow("chosen workers");
    M.workerListModel.findOne.mockReturnValue(chain({ list: "favourite" }));
    await expect(trust.assertCanWork({ advertiser_id: ID(1), audience: "favourites" }, ID(9))).resolves.toBeUndefined();
  });
  test("task list filter", async () => {
    M.workerListModel.find.mockReturnValue(chain([{ advertiser_id: "A", list: "blocked" }, { advertiser_id: "B", list: "favourite" }]));
    const f = await trust.visibilityFilter(ID(9));
    expect(f.advertiser_id).toEqual({ $nin: ["A"] });
    expect(f.$or[1]).toEqual({ advertiser_id: { $in: ["B"] } });
  });
  test("employers can only list workers who did their tasks", async () => {
    M.taskModel.find.mockReturnValue({ distinct: async () => [ID(6)] });
    M.taskProofModel.exists.mockResolvedValue(null);
    await expect(trust.setWorker({ advertiser_id: ID(1), user_id: ID(9), list: "favourite" })).rejects.toThrow("done your tasks");
  });
});

describe("bonuses", () => {
  beforeEach(() => {
    jest.spyOn(mongoose, "startSession").mockResolvedValue({ withTransaction: async (fn) => fn(), endSession: async () => {} });
  });
  test("only on approved work of your own campaign, at least N50", async () => {
    await expect(trust.giveBonus({ advertiser_id: ID(1), id: ID(5), amount: 20 })).rejects.toThrow("at least");
    M.taskProofModel.findById.mockResolvedValue({ _id: ID(5), approval_status: "pending" });
    await expect(trust.giveBonus({ advertiser_id: ID(1), id: ID(5), amount: 100 })).rejects.toThrow("approved work only");
    M.taskProofModel.findById.mockResolvedValue({ _id: ID(5), approval_status: "approved", task_id: ID(6), user_id: ID(9) });
    M.taskModel.findById.mockReturnValue(chain({ _id: ID(6), advertiser_id: ID(2), title: "T" }));
    await expect(trust.giveBonus({ advertiser_id: ID(1), id: ID(5), amount: 100 })).rejects.toThrow("not found");
  });
  test("moves money from employer to worker with two records", async () => {
    M.taskProofModel.findById.mockResolvedValue({ _id: ID(5), approval_status: "approved", task_id: ID(6), user_id: ID(9), bonus_total: 0 });
    M.taskModel.findById.mockReturnValue(chain({ _id: ID(6), advertiser_id: ID(1), title: "T" }));
    M.walletModel.findOneAndUpdate.mockResolvedValue({ balance: 900 });
    M.taskProofModel.findOneAndUpdate.mockResolvedValue({ bonus_total: 100 });
    await trust.giveBonus({ advertiser_id: ID(1), id: ID(5), amount: 100, note: "great work" });
    expect(M.walletModel.findOneAndUpdate.mock.calls[0][0]).toEqual({ advertiser_id: ID(1), balance: { $gte: 100 } });
    expect(M.transactionModel.create.mock.calls[0][0]).toHaveLength(2);
  });
  test("an empty wallet stops it", async () => {
    M.taskProofModel.findById.mockResolvedValue({ _id: ID(5), approval_status: "approved", task_id: ID(6), user_id: ID(9) });
    M.taskModel.findById.mockReturnValue(chain({ _id: ID(6), advertiser_id: ID(1), title: "T" }));
    M.walletModel.findOneAndUpdate.mockResolvedValue(null);
    await expect(trust.giveBonus({ advertiser_id: ID(1), id: ID(5), amount: 100 })).rejects.toThrow("Not enough");
    expect(M.transactionModel.create).not.toHaveBeenCalled();
  });
});

describe("levels", () => {
  test("from approved work and approval rate", () => {
    expect(trust.levelOf(0, null).name).toBe("Starter");
    expect(trust.levelOf(12, 75).name).toBe("Bronze");
    expect(trust.levelOf(60, 85).name).toBe("Silver");
    expect(trust.levelOf(60, 70).name).toBe("Bronze");
    expect(trust.levelOf(250, 95).name).toBe("Gold");
    expect(trust.levelOf(12, 75).next).toEqual({ name: "Silver", approved_needed: 38, rate_needed: 80 });
  });
});
