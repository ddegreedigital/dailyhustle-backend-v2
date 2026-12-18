/**
 * Unit tests for workspaces, workflows and one-click approvals (no database):
 *  - role permissions and the workspace middleware
 *  - workflow defaults, employer limits, spot checks, country targeting, proof checks
 *  - start requirements (country, ID, approval rate, qualification) and time limits
 *  - review flags and "approve all clean" leaving flagged work alone
 */
const chain = (value) => {
  const p = Promise.resolve(value) as Promise<unknown> & Record<string, unknown>;
  p.session = () => p; p.sort = () => p; p.select = () => p; p.lean = () => p; p.limit = () => p; p.populate = () => p;
  return p;
};
jest.mock("../models", () => {
  const mk = () => ({
    findById: jest.fn(), findOne: jest.fn(), find: jest.fn(), findOneAndUpdate: jest.fn(), findByIdAndUpdate: jest.fn(),
    updateMany: jest.fn(), updateOne: jest.fn(), countDocuments: jest.fn(), create: jest.fn(), exists: jest.fn(), aggregate: jest.fn(), distinct: jest.fn(),
  });
  return {
    screeningResultModel: { findOne: jest.fn(() => ({ select: () => ({ lean: async () => null }) })) },
    workerListModel: { findOne: jest.fn(() => ({ select: () => ({ lean: async () => null }) })), find: jest.fn(() => ({ select: () => ({ lean: async () => [] }) })) },
    taskModel: mk(), taskProofModel: mk(), userModel: mk(), advertiserModel: mk(), adminModel: mk(), walletModel: mk(),
    transactionModel: mk(), bonusModel: mk(), referralModel: mk(), settingModel: mk(), membershipModel: mk(),
  };
});
jest.mock("../services/advertisers", () => ({ walletBalance: jest.fn() }));
jest.mock("../services/notifications", () => ({ notify: jest.fn() }));
jest.mock("../services/trails", () => ({ create: jest.fn() }));
jest.mock("../services/payments", () => ({ processTaskPayout: jest.fn(), processBulkTaskPayout: jest.fn() }));
jest.mock("../services/rollingJacket", () => ({ recordApproval: jest.fn(), recordRejection: jest.fn() }));
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const M = require("../models");
const wf = require("../utils/workflows");
const { can } = require("../utils/workspaceRoles");
const { inWorkspace } = require("../middleware/workspace");
const { flagSubmissions } = require("../utils/reviewFlags");
const tasks = require("../services/tasks");
const proofs = require("../services/taskProof");

const OWNER = "64b0000000000000000000a1";
const CLIENT = "64b0000000000000000000a2";
const ME = "64b0000000000000000000a3";
const TASK = "64b000000000000000000001";

beforeEach(() => {
  jest.clearAllMocks();
  tasks._notifyAdvertiserTaskStarted = jest.fn();
});

describe("workspace roles", () => {
  test("each role can do only its own work", () => {
    expect(can("Reviewer", "submissions.review")).toBe(true);
    expect(can("Reviewer", "wallet.view")).toBe(false);
    expect(can("Finance", "wallet.fund")).toBe(true);
    expect(can("Finance", "submissions.review")).toBe(false);
    expect(can("Campaign manager", "team.manage")).toBe(false);
    expect(can("Owner", "team.manage")).toBe(true);
    expect(can("Nobody", "campaigns.view")).toBe(false);
  });

  const run = async (mw, headers, membership) => {
    M.membershipModel.findOne.mockResolvedValue(membership);
    const req: { headers: Record<string, unknown>; user: { currentUser: Record<string, unknown> } } = { headers, user: { currentUser: { _id: ME, type: "Advertiser", email: "me@x.com" } } };
    let err = null;
    await mw(req, {}, (e) => { err = e || null; });
    return { req, err };
  };

  test("without a workspace header you work in your own workspace as Owner", async () => {
    const { req, err } = await run(inWorkspace("wallet.fund"), {}, null);
    expect(err).toBeNull();
    expect(req.user.currentUser.workspace_role).toBe("Owner");
    expect(String(req.user.currentUser._id)).toBe(ME);
  });

  test("a member acts as the workspace, keeping their own id", async () => {
    const { req, err } = await run(inWorkspace("submissions.review"), { "x-workspace-id": CLIENT }, { workspace_id: CLIENT, role: "Reviewer" });
    expect(err).toBeNull();
    expect(String(req.user.currentUser._id)).toBe(CLIENT);
    expect(String(req.user.currentUser.actor_id)).toBe(ME);
    expect(M.membershipModel.findOne).toHaveBeenCalledWith({ workspace_id: CLIENT, member_id: ME, status: "active" });
  });

  test("a Reviewer can't open the wallet", async () => {
    const { err } = await run(inWorkspace("wallet.view"), { "x-workspace-id": CLIENT }, { workspace_id: CLIENT, role: "Reviewer" });
    expect(err && err.status_code).toBe(403);
  });

  test("a non-member gets 403 and a bad id gets 400", async () => {
    let r = await run(inWorkspace("campaigns.view"), { "x-workspace-id": CLIENT }, null);
    expect(r.err.status_code).toBe(403);
    r = await run(inWorkspace("campaigns.view"), { "x-workspace-id": "nope" }, null);
    expect(r.err.status_code).toBe(400);
  });
});

describe("workflows", () => {
  test("all 39 campaign types have a workflow; all but AI data work, creative briefs and UGC need a proof field", () => {
    const names = Object.keys(wf.LIBRARY);
    expect(names.length).toBe(39);
    // AI data work is done in the work player; briefs and UGC jobs on their own pages, not with proof.
    for (const n of names.filter((x) => !["AI Data Work", "Creative Briefs", "UGC"].includes(x))) expect(wf.LIBRARY[n].proof.some((f) => f.required)).toBe(true);
  });

  test("employers can tighten safety rules but not remove them", () => {
    const bank = wf.resolve("Bank Account Opening & App Download (Special)", { requirements: { kyc: false } });
    expect(bank.requirements.kyc).toBe(true);
    const review = wf.resolve("Review", { hold_days: 0, requirements: { min_approval_rate: 10 } });
    expect(review.hold_days).toBe(7);
    expect(review.requirements.min_approval_rate).toBe(80);
    expect(wf.resolve("Survey", { review: "Auto", spot_pct: 0 }).spot_pct).toBe(5);
    expect(wf.resolve("Instagram", { time_limit_minutes: 1 }).time_limit_minutes).toBe(10);
  });

  test("custom proof fields are cleaned and must include a required one", () => {
    const w = wf.resolve("Instagram", { proof: [{ label: "Handle", type: "handle" }, { label: "x", type: "script" }] });
    expect(w.proof).toEqual([{ key: "handle", label: "Handle", type: "handle", required: true }]);
    const keep = wf.resolve("Instagram", { proof: [{ label: "Optional", type: "text", required: false }] });
    expect(keep.proof).toEqual(wf.LIBRARY.Instagram.proof);
  });

  test("spot checks pick a stable share", () => {
    let hit = 0;
    for (let i = 0; i < 2000; i++) if (wf.isSpotChecked(`id${i}`, 10)) hit++;
    expect(hit).toBeGreaterThan(120);
    expect(hit).toBeLessThan(280);
    expect(wf.isSpotChecked("abc", 10)).toBe(wf.isSpotChecked("abc", 10));
    expect(wf.isSpotChecked("abc", 0)).toBe(false);
  });

  test("country targeting", () => {
    expect(wf.openToCountry({ countries: ["Ghana"] }, "Nigeria")).toBe(false);
    expect(wf.openToCountry({ countries: ["All"] }, "Kenya")).toBe(true);
    expect(wf.openToCountry({ countries: [], country: "Nigeria" }, "Nigeria")).toBe(true);
    expect(wf.openToCountry({ countries: [], country: "Nigeria" }, "Ghana")).toBe(false);
  });

  test("missing proof is named; a plain screenshot still works for old clients", () => {
    const w = wf.LIBRARY.Survey;
    expect(wf.missingProof(w, {})).toEqual(["Completion code shown at the end"]);
    expect(wf.missingProof(w, { [w.proof[0].key]: "AB12" })).toEqual([]);
    const ig = wf.LIBRARY.Instagram;
    const needs = ig.proof.filter((f) => f.required && f.type !== "shot").map((f) => f.label);
    expect(wf.missingProof(ig, "shot.png")).toEqual(needs);
  });
});

describe("starting a task", () => {
  const task = (over = {}) => ({
    _id: TASK, advertiser_id: OWNER, category: "Review", countries: ["Nigeria"], admin_approval_status: "approved",
    status: true, completion_status: "Active", is_archived: false, slots: { max: 10, used: 1 },
    workflow: wf.resolve("Review"), toObject() { return this; }, ...over,
  });
  const worker = (over = {}) => ({ _id: ME, country: "Nigeria", kyc: { is_approved: true }, qualifications: [], ...over });

  test("closed to other countries", async () => {
    M.userModel.findById.mockResolvedValue(worker({ country: "Ghana" }));
    M.taskModel.findById.mockResolvedValue(task());
    await expect(tasks.start({ task_id: TASK, user_id: ME })).rejects.toThrow("isn't open in your country");
  });

  test("needs a verified ID where the workflow asks", async () => {
    M.userModel.findById.mockResolvedValue(worker({ kyc: {} }));
    M.taskModel.findById.mockResolvedValue(task({ category: "Mystery Shopping", workflow: wf.resolve("Mystery Shopping") }));
    await expect(tasks.start({ task_id: TASK, user_id: ME })).rejects.toThrow("Verify your ID");
  });

  test("approval rate applies after 5 reviewed tasks", async () => {
    M.userModel.findById.mockResolvedValue(worker());
    M.taskModel.findById.mockResolvedValue(task());
    M.taskProofModel.aggregate.mockResolvedValue([{ done: 10, ok: 5 }]);
    await expect(tasks.start({ task_id: TASK, user_id: ME })).rejects.toThrow("approval rate of 80%");
  });

  test("qualification test is required for skilled work", async () => {
    M.userModel.findById.mockResolvedValue(worker());
    M.taskModel.findById.mockResolvedValue(task({ category: "Translation", workflow: wf.resolve("Translation") }));
    M.taskProofModel.aggregate.mockResolvedValue([]);
    await expect(tasks.start({ task_id: TASK, user_id: ME })).rejects.toThrow("qualification test");
  });

  test("a start gets a deadline from the time limit", async () => {
    M.userModel.findById.mockResolvedValue(worker());
    M.taskModel.findById.mockResolvedValue(task());
    M.taskProofModel.aggregate.mockResolvedValue([{ done: 10, ok: 9 }]);
    M.taskProofModel.findOne.mockReturnValue(chain(null));
    M.taskModel.findOneAndUpdate.mockResolvedValue({ slots: { used: 2, max: 10 } });
    M.taskProofModel.create.mockImplementation(async (d) => ({ ...d, toObject() { return this; } }));
    const before = Date.now();
    const out = await tasks.start({ task_id: TASK, user_id: ME });
    expect(out.expires_at.getTime()).toBeGreaterThanOrEqual(before + 60 * 60000 - 1000);
  });

  test("expired starts give their slot back once", async () => {
    M.taskProofModel.find.mockReturnValue(chain([{ _id: "p1", task_id: TASK }, { _id: "p2", task_id: TASK }]));
    M.taskProofModel.findOneAndUpdate.mockResolvedValueOnce({ _id: "p1" }).mockResolvedValueOnce(null);
    M.taskModel.findOneAndUpdate.mockResolvedValue({});
    const r = await tasks.releaseExpiredStarts();
    expect(r.released).toBe(1);
    expect(M.taskModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });

  test("proof sent after the deadline is refused", async () => {
    M.taskProofModel.findById.mockResolvedValue({ _id: "p1", user_id: ME, task_id: TASK, submission_progress: "STARTED", approval_status: "pending", expires_at: new Date(Date.now() - 1000) });
    M.taskModel.findById.mockResolvedValue(task());
    const w = wf.resolve("Review");
    const src = Object.fromEntries(w.proof.map((f) => [f.key, "x"]));
    await expect(proofs.update({ id: "p1", src, user: { _id: ME, type: "User" } })).rejects.toThrow("Time ran out");
  });
});

describe("one-click approvals", () => {
  const p = (id, user, over = {}) => ({ _id: id, task_id: TASK, user_id: user, src: `shot-${id}.png`, createdAt: new Date(0), date_submitted: new Date(120000), ...over });

  test("flags duplicates, shared accounts, very fast work and spot checks", () => {
    const f = flagSubmissions([
      p("a", "u1", { src: "same.png" }), p("b", "u2", { src: "same.png" }),
      p("c", "u3", { account_number: "0123456789" }), p("d", "u4", { account_number: "0123-456-789" }),
      p("e", "u5", { date_submitted: new Date(5000) }), p("f", "u6", { spot_check: true }), p("g", "u7"),
    ]);
    expect(f.get("a")).toContain("Same proof as another worker");
    expect(f.get("c")).toContain("Same bank account as another worker");
    expect(f.get("e")).toContain("Sent very fast after starting");
    expect(f.get("f")).toContain("Picked for a spot check");
    expect(f.get("g")).toEqual([]);
  });

  test("two entries with the same proof from one worker (repeatable task) are flagged, not called another worker's", () => {
    // A resubmission updates the same entry; two entries only exist on repeatable tasks.
    const f = flagSubmissions([p("a", "u1", { src: "x.png" }), p("b", "u1", { src: "x.png" })]);
    expect(f.get("a")).toEqual(["Same proof sent twice by this worker"]);
  });

  test("approve all clean pays only clean work", async () => {
    M.taskModel.find.mockReturnValue(chain([{ _id: TASK, title: "Reviews", category: "Review", reward: { amount_per_worker: 50 } }]));
    M.taskProofModel.find
      .mockReturnValueOnce(chain([p("a", "u1", { src: "dup.png" }), p("b", "u2", { src: "dup.png" }), p("c", "u3"), p("d", "u4")]))
      .mockReturnValueOnce(chain([]));
    const spy = jest.spyOn(proofs, "bulkAdvertiserApprove").mockResolvedValue({ approved_count: 2, total_paid: 100 });
    const r = await tasks.approveClean({ advertiser_id: OWNER, task_id: TASK });
    expect(spy).toHaveBeenCalledWith({ task_proof_ids: ["c", "d"], advertiser_id: OWNER }, null);
    expect(r).toEqual({ approved: 2, paid: 100, flagged_left: 2 });
    spy.mockRestore();
  });
});

describe("compatibility with the current employer app", () => {
  test("an approval mode sent without a workflow is kept", () => {
    expect(wf.resolve("Instagram", { review: "Platform" }).review).toBe("Platform");
  });
});

describe("repeats and repeated details", () => {
  test("only Special Tasks repeat unless an admin approved it", () => {
    expect(wf.resolve("Data Labelling").repeat).toBe("once");
    expect(wf.resolve("Instagram", { repeat: "multi" }).repeat).toBe("once");
    expect(wf.resolve("Instagram", {}, { exceptions: { repeat: "approved" } }).repeat).toBe("multi");
    expect(wf.resolve("Bank Account Opening & App Download (Special)").repeat).toBe("multi");
    expect(wf.resolve("Instagram", { repeat: "multi" }, { admin: true }).repeat).toBe("multi");
  });

  test("identifiers are normalised so variants match", () => {
    const w = { proof: [{ key: "handle", type: "handle" }, { key: "email", type: "email" }, { key: "phone", type: "phone" }] };
    expect(wf.identifiersOf(w, { handle: "@Ada", email: " Ada@X.com ", phone: "+234 803 123 4567" }, "0123-456-789"))
      .toEqual(["user:ada", "id:ada@x.com", "tel:8031234567", "acct:0123456789"]);
    expect(wf.allowsReuse({ category: "Instagram" })).toBe(false);
    expect(wf.allowsReuse({ category: "Instagram", exceptions: { reuse: "approved" } })).toBe(true);
    expect(wf.allowsReuse({ category: "Bank Account Opening & App Download (Special)" })).toBe(true);
  });

  test("a username already used on the task is refused", async () => {
    const w = wf.resolve("Instagram");
    const src = Object.fromEntries(w.proof.filter((f) => f.type !== "shot").map((f) => [f.key, "@ada"]));
    M.taskProofModel.findById.mockResolvedValue({ _id: "p2", user_id: ME, task_id: TASK, submission_progress: "STARTED", approval_status: "pending" });
    M.taskModel.findById.mockResolvedValue({ _id: TASK, category: "Instagram", workflow: w, exceptions: {} });
    M.taskProofModel.findOne.mockResolvedValue({ _id: "p1" });
    await expect(proofs.update({ id: "p2", src: { ...src, [w.proof.find((f) => f.type === "shot").key]: "s.png" }, user: { _id: ME, type: "User" } })).rejects.toThrow("already been used");
  });

  test("the same worker can't start a non-special task twice", async () => {
    M.userModel.findById.mockResolvedValue({ _id: ME, country: "Nigeria", kyc: { is_approved: true } });
    M.taskModel.findById.mockResolvedValue({ _id: TASK, category: "Instagram", countries: ["Nigeria"], admin_approval_status: "approved", status: true, completion_status: "Active", is_archived: false, slots: { max: 10, used: 1 }, workflow: wf.resolve("Instagram"), exceptions: {}, toObject() { return this; } });
    M.taskProofModel.aggregate.mockResolvedValue([]);
    M.taskProofModel.findOne.mockReturnValue(chain({ _id: "old" }));
    await expect(tasks.start({ task_id: TASK, user_id: ME })).rejects.toThrow();
  });
});

describe("proof sent with the start call", () => {
  test("is submitted through the normal checks, so it reaches review", async () => {
    M.userModel.findById.mockResolvedValue({ _id: ME, country: "Nigeria", kyc: { is_approved: true } });
    M.taskModel.findById.mockResolvedValue({ _id: TASK, category: "Instagram", countries: ["Nigeria"], admin_approval_status: "approved", status: true, completion_status: "Active", is_archived: false, slots: { max: 10, used: 1 }, workflow: wf.resolve("Instagram"), exceptions: {}, toObject() { return this; } });
    M.taskProofModel.aggregate.mockResolvedValue([]);
    M.taskProofModel.findOne.mockReturnValue(chain(null));
    M.taskModel.findOneAndUpdate.mockResolvedValue({ slots: { used: 2, max: 10 } });
    M.taskProofModel.create.mockImplementation(async (d) => ({ _id: "p9", submission_progress: "STARTED", approval_status: "pending", ...d, toObject() { return this; } }));
    const spy = jest.spyOn(proofs, "update").mockResolvedValue({ _id: "p9", submission_progress: "UPLOADED_PROOF", toObject() { return this; } });
    const out = await tasks.start({ task_id: TASK, user_id: ME, src: "shot.png" });
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ id: "p9", src: "shot.png", user: { _id: ME, type: "User" } }));
    expect(out.submission_progress).toBe("UPLOADED_PROOF");
    spy.mockRestore();
  });
});

describe("price list and workflows stay in step", () => {
  const pricing = require("../utils/pricing");
  const wf = require("../utils/workflows");
  test("every campaign type with a workflow has prices, and every priced type has a workflow", () => {
    const priced = Object.keys(pricing.PRICES).sort();
    const withWorkflow = Object.keys(wf.LIBRARY).sort();
    expect(withWorkflow.filter((c) => !priced.includes(c))).toEqual([]);
    expect(priced.filter((c) => !withWorkflow.includes(c))).toEqual([]);
  });
  test("skilled and field work minimums are set (competitor-based, Dec 2026)", () => {
    expect(pricing.minimumPrice("Translation", "Short text (100 words)")).toBe(1500);
    expect(pricing.minimumPrice("Audio Transcription", "1-minute clip")).toBe(400);
    expect(pricing.minimumPrice("App & Website Testing", "Usability test with screen recording")).toBe(5000);
    expect(pricing.minimumPrice("Mystery Shopping", "Visit and report")).toBe(5000);
    expect(pricing.minimumPrice("Lead Research", "Find 20 public business contacts")).toBe(1000);
    expect(pricing.minimumPrice("FMCG", "Shelf Check")).toBe(600);
  });
});
