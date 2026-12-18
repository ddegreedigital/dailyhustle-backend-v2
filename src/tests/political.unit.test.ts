/* Political Campaign jobs: campaign window, location proof, polls, policy, accounts and opt-in. */
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
jest.mock("../models", () => {
  const { memoryModel } = require("./helpers/memoryModel");
  return {
    taskModel: memoryModel(),
    userModel: memoryModel(),
    advertiserModel: memoryModel(),
    taskProofModel: memoryModel(),
    notificationModel: memoryModel(),
  };
});
jest.mock("../services/tasks", () => ({ closeCampaign: jest.fn(async () => ({ refunded: 0 })) }));
const files = new Map();
jest.mock("../services/mediaStore", () => ({
  put: jest.fn(async (key, file) => { files.set(key, file.buffer); return key; }),
  remove: jest.fn(async (key) => { files.delete(key); }),
  link: jest.fn(async (key) => `https://signed.example/${key}`),
}));

const mongoose = require("mongoose");
const M = require("../models");
const rules = require("../utils/political");
const policy = require("../utils/policy");
const pricing = require("../utils/pricing");
const svc = require("../services/political");

const DAY = 864e5;
const now = new Date("2026-12-17T12:00:00Z");
const election = { name: "2027 Presidential and National Assembly", date: "2027-01-16T08:00:00Z" };
const ikeja = { name: "Ikeja LGA", lat: 6.6018, lng: 3.3515, radius_km: 3 };
const reading = (lat, lng, acc = 20, at = now.getTime()) => `${lat},${lng},${acc},${at}`;

describe("campaign window (Electoral Act 2026, s.98)", () => {
  test("open from 150 days before polling day until 24 hours before", () => {
    expect(rules.windowState(election.date, now).ok).toBe(true);
    expect(rules.windowState(election.date, new Date("2027-01-15T07:59:00Z")).ok).toBe(true);
    const late = rules.windowState(election.date, new Date("2027-01-15T08:00:00Z"));
    expect(late.ok).toBe(false);
    expect(late.reason).toMatch(/24 hours before polling day/);
    const early = rules.windowState(election.date, new Date("2026-08-01T00:00:00Z"));
    expect(early.ok).toBe(false);
    expect(early.reason).toMatch(/150 days/);
  });
});

describe("cleaning a political campaign", () => {
  const base = { election, sponsor: "Paid for by the Example Party Campaign Council", areas: [ikeja], confirmed: true };
  test("Ward Reach needs areas inside Nigeria, a sponsor and confirmation", () => {
    const c = rules.cleanPolitical(base, "Ward Reach", { now });
    expect(c).toMatchObject({ type: "Ward Reach", sponsor: base.sponsor, areas: [ikeja] });
    expect(c.cutoff_at.toISOString()).toBe("2027-01-15T08:00:00.000Z");
    expect(() => rules.cleanPolitical({ ...base, areas: [] }, "Ward Reach", { now })).toThrow("target area");
    expect(() => rules.cleanPolitical({ ...base, areas: [{ name: "London", lat: 51.5, lng: -0.1, radius_km: 2 }] }, "Ward Reach", { now })).toThrow("inside Nigeria");
    expect(() => rules.cleanPolitical({ ...base, areas: [{ ...ikeja, radius_km: 80 }] }, "Ward Reach", { now })).toThrow("radius");
    expect(() => rules.cleanPolitical({ ...base, sponsor: "" }, "Ward Reach", { now })).toThrow("Paid for by");
    expect(() => rules.cleanPolitical({ ...base, confirmed: false }, "Ward Reach", { now })).toThrow("Confirm");
    expect(() => rules.cleanPolitical(base, "Popularity Vote", { now })).toThrow("task type");
  });
  test("polls need 1 to 8 questions with 2 to 6 different answers", () => {
    const poll = { questions: [{ question: "Which issue matters most in your area?", options: ["Roads", "Power", "Schools"] }] };
    const c = rules.cleanPolitical({ ...base, poll }, "Opinion Poll", { now });
    expect(c.poll.questions[0]).toMatchObject({ key: "q1", options: ["Roads", "Power", "Schools"] });
    expect(() => rules.cleanPolitical({ ...base, poll: { questions: [] } }, "Opinion Poll", { now })).toThrow("1 to 8");
    expect(() => rules.cleanPolitical({ ...base, poll: { questions: [{ question: "Pick one please", options: ["Yes"] }] } }, "Opinion Poll", { now })).toThrow("2 to 6");
    expect(() => rules.cleanPolitical({ ...base, poll: { questions: [{ question: "Pick one please", options: ["Yes", "yes"] }] } }, "Opinion Poll", { now })).toThrow("same answer");
    const fields = rules.proofFor("Opinion Poll", c);
    expect(fields[0]).toMatchObject({ key: "q1", type: "choice", options: ["Roads", "Power", "Schools"], required: true });
    expect(fields[1]).toMatchObject({ key: "own_view", type: "check" });
  });
  test("every task type has a price and the gps types ask for a location", () => {
    for (const t of Object.keys(rules.TYPES)) expect(pricing.minimumPrice ? pricing.minimumPrice(rules.CATEGORY, t) : pricing.PRICES[rules.CATEGORY][t]).toBeGreaterThan(0);
    expect(rules.proofFor("Ward Reach").some((f) => f.type === "gps")).toBe(true);
    expect(rules.proofFor("Content Share").some((f) => f.key === "disclosure")).toBe(true);
  });
});

describe("location proof", () => {
  test("inside a target area passes; the employer sees the area and distance", () => {
    const r = rules.checkLocation([ikeja], reading(6.61, 3.36), now.getTime());
    expect(r).toMatchObject({ ok: true, area: "Ikeja LGA" });
    expect(r.km).toBeLessThan(3);
  });
  test("outside, too rough, too old or missing readings are refused", () => {
    expect(rules.checkLocation([ikeja], reading(6.45, 3.39), now.getTime()).reason).toMatch(/not inside/); // Lagos Island, ~17 km away
    expect(rules.checkLocation([ikeja], reading(6.61, 3.36, 900), now.getTime()).reason).toMatch(/too rough/);
    expect(rules.checkLocation([ikeja], reading(6.61, 3.36, 20, now.getTime() - 30 * 60e3), now.getTime()).reason).toMatch(/too old/);
    expect(rules.checkLocation([ikeja], "", now.getTime()).reason).toMatch(/Check my location/);
  });
});

describe("poll totals", () => {
  const p = { poll: { questions: [{ key: "q1", question: "Issue?", options: ["Roads", "Power"] }] } };
  test("hidden below 10 answers, then totals only", () => {
    const nine = Array.from({ length: 9 }, () => ({ q1: "Roads" }));
    expect(rules.pollResults(p, nine)).toMatchObject({ responses: 9, shown: false });
    const r = rules.pollResults(p, [...nine, { q1: "Power" }, { q1: "Power" }]);
    expect(r.shown).toBe(true);
    expect(r.questions[0].options).toEqual([{ option: "Roads", count: 9, pct: 81.8 }, { option: "Power", count: 2, pct: 18.2 }]);
    expect(r.note).toMatch(/Not a representative sample/);
  });
});

describe("policy rules for political content", () => {
  const blocked = (t) => policy.check(t).issues.filter((i) => i.level === "block").map((i) => i.id);
  test.each([
    ["Send a photo of your PVC and get ₦500", "vote_buying"],
    ["We pay you to vote for our candidate", "vote_buying"],
    ["Share your voter card number", "vote_buying"],
    ["Send us your PVC details to get paid", "vote_buying"],
    ["Bring your PVC to the office for ₦2,000", "vote_buying"],
    ["We are buying votes in Ward 5", "vote_buying"],
    ["Submit your VIN", "vote_buying"],
    ["Snap your ballot after voting", "vote_buying"],
    ["Don't vote for him, he is a Muslim", "religion_tribe"],
    ["Our Igbo candidate deserves your support", "religion_tribe"],
    ["Vote for her because she is a Christian", "religion_tribe"],
    ["We pay people to attend the rally", "paid_crowd"],
    ["Help us fill the stadium for the rally", "paid_crowd"],
  ])("blocks: %s", (t, id) => expect(blocked(t)).toContain(id));
  test.each([
    "Translate the manifesto into Yoruba, Hausa and Igbo",
    "Share our plan for roads and power in Ikeja",
    "Usher at the town hall and help with registration",
    "Tell people where to collect their permanent voter card from INEC",
    "Collect your PVC at the INEC office before the deadline",
    "Share INEC's notice on PVC collection points in Ikeja",
  ])("allows: %s", (t) => expect(blocked(t)).toEqual([]));
  test("polling units: a warning, not a block", () => {
    const v = policy.check("Share how to find your polling unit on the INEC website");
    expect(v.ok).toBe(true);
    expect(v.issues.map((i) => i.id)).toContain("polling_day");
  });
});

describe("political accounts and worker opt-in", () => {
  const advId = new mongoose.Types.ObjectId();
  const letter = { buffer: Buffer.from("%PDF-1.4"), mimetype: "application/pdf", size: 8 };
  beforeEach(() => {
    for (const m of Object.values(M as Record<string, { rows: unknown[] }>)) m.rows.length = 0;
    M.advertiserModel.insert({ _id: advId, first_name: "Ife", political: { status: "none" } });
  });
  test("apply with a letter, then staff approve; rejection needs a reason", async () => {
    await expect(svc.apply(advId, { org_type: "party", org_name: "Example Party, Lagos", party: "EP", contact_role: "Media director" })).rejects.toThrow("authorisation letter");
    await expect(svc.apply(advId, { org_type: "sponsor", org_name: "X" }, letter)).rejects.toThrow("Choose what you are");
    const r = await svc.apply(advId, { org_type: "party", org_name: "Example Party, Lagos", party: "EP", contact_role: "Media director" }, letter);
    expect(r.status).toBe("pending");
    expect([...files.keys()][0]).toMatch(/^political\//);
    await expect(svc.apply(advId, { org_type: "party", org_name: "Again", party: "EP", contact_role: "x" }, letter)).rejects.toThrow("being checked");
    expect((await svc.list()).map((a) => a.org_name)).toEqual(["Example Party, Lagos"]);
    expect((await svc.list())[0].letter_key).toBeUndefined();
    await expect(svc.decide(advId, "s1", { decision: "rejected", reason: "" })).rejects.toThrow("reason");
    await svc.decide(advId, "s1", { decision: "approved" });
    expect((await svc.mine(advId)).status).toBe("approved");
    expect(M.notificationModel.rows[0].title).toBe("Political account verified");
  });
  test("workers opt in and out", async () => {
    const u = new mongoose.Types.ObjectId();
    M.userModel.insert({ _id: u });
    expect((await svc.consentOf(u)).on).toBe(false);
    await svc.consent(u, true);
    expect((await svc.consentOf(u)).on).toBe(true);
    await svc.consent(u, false);
    expect((await svc.consentOf(u)).on).toBe(false);
  });
});

describe("poll results and the hourly job", () => {
  const advId = new mongoose.Types.ObjectId();
  const taskId = new mongoose.Types.ObjectId();
  beforeEach(() => {
    for (const m of Object.values(M as Record<string, { rows: unknown[] }>)) m.rows.length = 0;
    M.taskModel.insert({ _id: taskId, advertiser_id: advId, category: rules.CATEGORY, sub_category: "Opinion Poll", title: "Issues poll", closed_at: null, political: { election, cutoff_at: new Date("2027-01-15T08:00:00Z"), poll: { questions: [{ key: "q1", question: "Issue?", options: ["Roads", "Power"] }] } } });
  });
  test("owner or staff only; totals only", async () => {
    for (let i = 0; i < 12; i += 1) M.taskProofModel.insert({ task_id: taskId, user_id: new mongoose.Types.ObjectId(), submission_progress: "UPLOADED_PROOF", approval_status: "approved", src: { q1: i < 8 ? "Roads" : "Power", own_view: "yes" } });
    await expect(svc.pollResults(String(taskId), { type: "advertiser", _id: new mongoose.Types.ObjectId() })).rejects.toThrow("not found");
    const r = await svc.pollResults(String(taskId), { type: "advertiser", _id: advId });
    expect(r).toMatchObject({ responses: 12, shown: true });
    expect(JSON.stringify(r)).not.toMatch(/user_id/);
  });
  test("closes campaigns at the cut-off and deletes exact locations 30 days after review", async () => {
    const tasks = require("../services/tasks");
    M.taskProofModel.insert({ task_id: taskId, approval_status: "approved", updatedAt: new Date(now.getTime() - 31 * DAY), location: { lat: 6.6, lng: 3.35, accuracy_m: 20, area: "Ikeja LGA", km: 0.4 } });
    M.taskProofModel.insert({ task_id: taskId, approval_status: "pending", updatedAt: new Date(now.getTime() - 31 * DAY), location: { lat: 6.6, lng: 3.35, accuracy_m: 20, area: "Ikeja LGA", km: 0.4 } });
    const early = await svc.tick(now);
    expect(early.closed).toBe(0);
    expect(early.purged).toBe(1);
    const [done, waiting] = M.taskProofModel.rows;
    expect(done.location.lat).toBeUndefined();
    expect(done.location.area).toBe("Ikeja LGA");
    expect(waiting.location.lat).toBe(6.6);
    const at = await svc.tick(new Date("2027-01-15T09:00:00Z"));
    expect(at.closed).toBe(1);
    expect(tasks.closeCampaign).toHaveBeenCalledWith(expect.objectContaining({ system: true }));
    expect(M.notificationModel.rows.at(-1).title).toBe("Campaign closed for polling day");
  });
});

describe("what employers see of political submissions", () => {
  const rules = require("../utils/political");
  const rows = [{ _id: "a", src: { q1: "Power", own_view: "yes" }, location: { lat: 6.6, lng: 3.35, accuracy_m: 12, area: "Ikeja", km: 0.4 } }];
  test("poll answers are hidden, location cut to area and distance", () => {
    const t = { category: "Political Campaign", political: { poll: { questions: [{ k: "q1" }] } } };
    expect(rules.hasPoll(t)).toBe(true);
    const [r] = rules.forEmployer(t, rows);
    expect(r.src).toBeUndefined();
    expect(r.location).toEqual({ area: "Ikeja", km: 0.4 });
  });
  test("non-poll political jobs keep the screenshot, never the exact spot", () => {
    const t = { category: "Political Campaign", political: { poll: { questions: [] } } };
    const [r] = rules.forEmployer(t, [{ ...rows[0], src: { shot: "x.png" } }]);
    expect(r.src).toEqual({ shot: "x.png" });
    expect(r.location.lat).toBeUndefined();
  });
  test("other campaigns are untouched", () => {
    expect(rules.forEmployer({ category: "Social Media" }, rows)).toBe(rows);
  });
});
