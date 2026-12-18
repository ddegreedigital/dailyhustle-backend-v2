/* UGC Creation: brief rules, the hire-and-deliver flow, money, disputes and timers, against an in-memory database. */
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
jest.mock("../models", () => {
  const { memoryModel } = require("./helpers/memoryModel");
  return {
    taskModel: memoryModel(),
    userModel: memoryModel(),
    walletModel: memoryModel(),
    transactionModel: memoryModel(),
    notificationModel: memoryModel(),
    adminModel: memoryModel(),
    ugcJobModel: memoryModel({ defaults: { drafts: [], history: [], revisions_used: 0, paid: 0, late: false, files_deleted: false, product: {} } }),
  };
});
jest.mock("../services/tasks", () => ({ _checkRequirements: jest.fn(async () => null) }));
jest.mock("../services/webhooks", () => ({ emit: jest.fn() }));
jest.mock("../services/ratings", () => ({ workerAverages: jest.fn(async () => new Map()) }));
const files = new Map();
jest.mock("../services/mediaStore", () => ({
  put: jest.fn(async (k) => { files.set(k, 1); return k; }),
  putBuffer: jest.fn(async (k) => { files.set(k, 1); return k; }),
  remove: jest.fn(async (k) => { files.delete(k); }),
  link: jest.fn(async (k) => `https://signed.example/${k}`),
}));
jest.mock("../services/mediaPreview", () => {
  const real = jest.requireActual("../services/mediaPreview");
  return { ...real, make: jest.fn(async (type) => ({ buffer: Buffer.from("p"), mime: type === "video" ? "video/mp4" : "image/jpeg", seconds: type === "video" ? 28 : null })) };
});

const mongoose = require("mongoose");

jest.spyOn(mongoose, "startSession").mockImplementation(async () => ({ withTransaction: async (fn) => fn(), endSession: async () => null }));

const M = require("../models");
const U = require("../utils/ugc");
const svc = require("../services/ugc");
const policy = require("../utils/policy");

const BRIEF = {
  product: { name: "Mango Fresh juice", about: "100% mango juice, no added sugar.", link: "https://example.com/mango" },
  brief: "A natural 30-second video of you enjoying Mango Fresh at home or at work, showing the pack clearly.",
  messages: ["No added sugar", "Made from Nigerian mangoes"],
  style: "testimonial", handling: "ship", seconds: 30, ratio: "9:16",
  rights: { use: "paid_ads", term: "12_months", territory: "nigeria" },
  confirmed: true,
};
const video = (name = "v.mp4") => ({ mimetype: "video/mp4", size: 5e6, buffer: Buffer.from("v"), originalname: name });
const photo = () => ({ mimetype: "image/jpeg", size: 2e5, buffer: Buffer.from("i"), originalname: "p.jpg" });
const PITCH = { pitch: "I make clean lifestyle videos and I drink juice every morning.", portfolio: ["https://tiktok.com/@ada"], consent: { honest: true, rights: true, deadline: true } };
const EMP = { type: "advertiser", _id: "emp1" };
const STAFF = { type: "admin", _id: "adm1" };

describe("UGC brief rules", () => {
  test("cleans a brief and sets defaults", () => {
    const b = U.cleanBrief(BRIEF, "UGC Video");
    expect(b).toMatchObject({ template: "ugc", format: "video", seconds: 30, photos: 0, ratio: "9:16", style: "testimonial", handling: "ship", revisions: 1, apply_days: 5, deliver_days: 7, script_mode: "talking_points" });
    expect(U.rightsText(b)).toBe("Your pages, website and paid ads, Nigeria, for 12 months");
    expect(U.deliverables(b)).toBe("1 video, up to 30 seconds, 9:16");
  });
  test("refuses missing product, messages, confirmation; a testimonial without the product", () => {
    expect(() => U.cleanBrief({ ...BRIEF, product: {} }, "UGC Video")).toThrow("Name the product");
    expect(() => U.cleanBrief({ ...BRIEF, messages: [] }, "UGC Video")).toThrow("key message");
    expect(() => U.cleanBrief({ ...BRIEF, confirmed: false }, "UGC Video")).toThrow("UGC statement");
    expect(() => U.cleanBrief({ ...BRIEF, handling: "none" }, "UGC Video")).toThrow("really used the product");
    expect(() => U.cleanBrief({ ...BRIEF, handling: "reimburse" }, "UGC Video")).toThrow("pay back");
    expect(() => U.cleanBrief({ ...BRIEF, script_mode: "script", script: "" }, "UGC Video")).toThrow("script");
    expect(() => U.cleanBrief(BRIEF, "Something else")).toThrow("UGC task type");
  });
  test("minimum pay rises with length, photos, rights and add-ons", () => {
    const base = U.cleanBrief({ ...BRIEF, rights: { use: "organic", term: "3_months", territory: "nigeria" } }, "UGC Video");
    expect(U.minPay(base, 2500)).toBe(2500);
    const rich = U.cleanBrief({ ...BRIEF, seconds: 60, raw_footage: true }, "UGC Video");
    expect(U.minPay(rich, 2500)).toBeGreaterThan(5000);
    const photos = U.cleanBrief({ ...BRIEF, style: "lifestyle", handling: "owned", photos: 5, rights: { use: "organic", term: "3_months", territory: "nigeria" } }, "UGC Photo");
    expect(U.minPay(photos, 3000)).toBe(3900);
  });
  test("kill fee: a quarter before a draft, half after", () => {
    expect(U.killFee("concept", 10000)).toBe(2500);
    expect(U.killFee("draft_review", 10000)).toBe(5000);
    expect(U.killFee("applied", 10000)).toBe(0);
  });
  test("pitch and address checks", () => {
    const b = U.cleanBrief({ ...BRIEF, creator_post: true }, "UGC Video");
    expect(() => U.cleanPitch({ ...PITCH, portfolio: [] }, b)).toThrow("past photos or videos");
    expect(() => U.cleanPitch(PITCH, b)).toThrow("label your post as an ad");
    expect(U.cleanPitch({ ...PITCH, consent: { ...PITCH.consent, disclose: true } }, b).consent.disclose).toBe(true);
    expect(() => U.cleanAddress({ address: "Lagos" })).toThrow("full delivery address");
    expect(U.cleanAddress({ address: "12 Allen Avenue, Ikeja, Lagos", phone: "0803 000 0000" }).phone).toBe("08030000000");
  });
  test("policy still blocks fake reviews in a UGC brief", () => {
    expect(policy.check({ title: "UGC", description: "Pretend you bought it and write a fake review", instructions: [] }).ok).toBe(false);
  });
});

describe("UGC flow", () => {
  let task;
  const users: Record<string, Record<string, unknown>> = {};
  const wallet = (u) => (M.walletModel.rows.find((w) => w.user_id === String(u._id)) || {}).balance || 0;
  const adminBal = () => M.walletModel.rows.find((w) => w.account === "Admin").balance;
  const empBal = () => M.walletModel.rows.find((w) => w.advertiser_id === "emp1").balance;
  const job = (u) => M.ugcJobModel.rows.find((j) => j.user_id === String(u._id));
  const T = () => M.taskModel.rows[0];
  const setup = (over: Record<string, unknown> = {}) => {
    Object.values(M as Record<string, { rows?: unknown[] }>).forEach((m) => m.rows && m.rows.splice(0));
    files.clear();
    M.walletModel.insert({ account: "Admin", balance: 100000 });
    M.walletModel.insert({ advertiser_id: "emp1", balance: 0 });
    M.adminModel.insert({ status: true, is_archived: false, email: "a@x" });
    const b = U.cleanBrief({ ...BRIEF, ...over }, over.sub || "UGC Video");
    task = M.taskModel.insert({ title: "Mango Fresh UGC", category: "UGC", sub_category: over.sub || "UGC Video", advertiser_id: "emp1", admin_approval_status: "approved", status: true, closed_at: null, refunded_amount: 0, reward: { amount_per_worker: 10000, spent: 0, vat_rate: 7.5 }, slots: { max: 2, used: 0, submissions: 0 }, ugc: { ...b, applications: 0, apply_until: null, settled_at: null, hold: { per: b.reimburse_cap, total: b.reimburse_cap * 2, used: 0, refunded: 0 } } });
    ["Ada", "Bayo", "Chi"].forEach((n) => { const u = M.userModel.insert({ first_name: n, last_name: "Okafor" }); M.walletModel.insert({ user_id: u._id, balance: 0 }); users[n] = u; });
  };

  test("apply, hire, ship, concept, draft, revision, final, accept and pay", async () => {
    setup();
    await svc.apply(task._id, users.Ada, PITCH);
    await svc.apply(task._id, users.Bayo, PITCH);
    await expect(svc.apply(task._id, users.Ada, PITCH)).rejects.toThrow("already applied");
    expect(T().ugc.applications).toBe(2);
    expect(T().ugc.apply_until).toBeTruthy();

    // Before hiring, the employer sees no address; the creator can't send a concept.
    const a = job(users.Ada);
    await expect(svc.concept(task._id, users.Ada, { text: "x".repeat(40) })).rejects.toThrow("stage");
    await svc.hire(task._id, EMP, { job_id: a._id });
    expect(job(users.Ada).status).toBe("awaiting_product");
    expect(T().slots.used).toBe(1);

    await expect(svc.shipped(task._id, EMP, { job_id: a._id })).rejects.toThrow("delivery address");
    await svc.address(task._id, users.Ada, { address: "12 Allen Avenue, Ikeja, Lagos", phone: "08030000000" });
    let view = await svc.jobs(task._id, EMP);
    expect(view.jobs.find((j) => j.id === String(a._id)).product.address).toContain("Allen");
    expect(view.jobs.find((j) => j.n === 2).product).toEqual(expect.objectContaining({ address: null }));
    await svc.shipped(task._id, EMP, { job_id: a._id, tracking: "GIG123" });
    await svc.received(task._id, users.Ada);
    expect(job(users.Ada).status).toBe("concept");
    expect(job(users.Ada).due_at).toBeTruthy();

    await svc.concept(task._id, users.Ada, { text: "Hook: 'I quit sugary drinks.' Then I pour Mango Fresh and show the pack." });
    await expect(svc.conceptDecision(task._id, EMP, { job_id: a._id, decision: "changes", note: "" })).rejects.toThrow("what should change");
    await svc.conceptDecision(task._id, EMP, { job_id: a._id, decision: "changes", note: "Show the label more." });
    expect(job(users.Ada).status).toBe("concept");
    await svc.concept(task._id, users.Ada, { text: "Hook: 'I quit sugary drinks.' Close-up of the label, then I pour it." });
    await svc.conceptDecision(task._id, EMP, { job_id: a._id, decision: "approve" });
    expect(job(users.Ada).status).toBe("drafting");

    await expect(svc.draft(task._id, users.Ada, { files: [photo()] })).rejects.toThrow();
    await svc.draft(task._id, users.Ada, { files: [video()], note: "First cut" });
    expect(job(users.Ada).status).toBe("draft_review");
    view = await svc.jobs(task._id, EMP);
    expect(view.jobs[0].draft.files[0].preview).toMatch(/preview/);
    await svc.draftDecision(task._id, EMP, { job_id: a._id, decision: "revise", note: "Hold the pack still for two seconds." });
    expect(job(users.Ada).status).toBe("revising");
    await svc.draft(task._id, users.Ada, { files: [video("v2.mp4")] });
    await expect(svc.draftDecision(task._id, EMP, { job_id: a._id, decision: "revise", note: "One more change please" })).rejects.toThrow("revisions included");
    await svc.draftDecision(task._id, EMP, { job_id: a._id, decision: "approve" });
    expect(job(users.Ada).status).toBe("final");

    // No clean files before acceptance.
    await svc.final(task._id, users.Ada, { files: [video("final.mp4")], caption: "No added sugar 🥭" });
    await expect(svc.download(task._id, EMP, { job_id: a._id })).rejects.toThrow("unlock");
    const before = adminBal();
    await svc.accept(task._id, EMP, { job_id: a._id });
    expect(job(users.Ada).status).toBe("accepted");
    expect(wallet(users.Ada)).toBe(10000);
    expect(adminBal()).toBe(before - 10000);
    expect(job(users.Ada).licence.text).toBe("Your pages, website and paid ads, Nigeria, for 12 months");
    expect(T().slots.submissions).toBe(1);
    const dl = await svc.download(task._id, EMP, { job_id: a._id });
    expect(dl.files[0].download).toMatch(/original/);
    // Only the owner.
    await expect(svc.jobs(task._id, { type: "advertiser", _id: "emp2" })).rejects.toThrow("not found");
    await expect(svc.hire(task._id, STAFF, { job_id: job(users.Bayo)._id })).rejects.toThrow("Only the employer");
  });

  test("buy and pay back: receipt amount up to the cap is paid on acceptance; unused product money returns", async () => {
    setup({ handling: "reimburse", reimburse_cap: 3000 });
    await svc.apply(task._id, users.Ada, PITCH);
    await svc.hire(task._id, EMP, { job_id: job(users.Ada)._id });
    await svc.receipt(task._id, users.Ada, { file: { mimetype: "image/jpeg", size: 1000, buffer: Buffer.from("r") }, amount: 3500 });
    expect(job(users.Ada).status).toBe("concept");
    Object.assign(M.ugcJobModel.rows[0], { status: "final_review", final: { files: [], at: new Date() } });
    await svc.accept(task._id, EMP, { job_id: job(users.Ada)._id });
    expect(wallet(users.Ada)).toBe(13000);
    expect(T().ugc.hold.used).toBe(3000);
    // Close the campaign: the second place's product money (3,000) comes back when settled.
    T().closed_at = new Date();
    const emp = empBal();
    await svc.tick(new Date());
    expect(empBal()).toBe(emp + 3000);
    expect(T().ugc.settled_at).toBeTruthy();
  });

  test("cancel pays the kill fee and returns the rest of the place", async () => {
    setup({ handling: "owned" });
    await svc.apply(task._id, users.Ada, PITCH);
    await svc.hire(task._id, EMP, { job_id: job(users.Ada)._id });
    expect(job(users.Ada).status).toBe("concept");
    await expect(svc.cancel(task._id, EMP, { job_id: job(users.Ada)._id, reason: "" })).rejects.toThrow("reason");
    const r = await svc.cancel(task._id, EMP, { job_id: job(users.Ada)._id, reason: "Campaign paused" });
    expect(r.kill_fee).toBe(2500);
    expect(wallet(users.Ada)).toBe(2500);
    // 7,500 of pay plus its 15% fee and 7.5% VAT on the fee.
    expect(r.refunded).toBe(8709.38);
    expect(empBal()).toBe(8709.38);
    expect(T().slots.used).toBe(1); // the place stays used: its money is settled
  });

  test("withdraw frees the place; release only after a missed deadline", async () => {
    setup({ handling: "owned" });
    await svc.apply(task._id, users.Ada, PITCH);
    await svc.apply(task._id, users.Bayo, PITCH);
    await svc.hire(task._id, EMP, { job_id: job(users.Ada)._id });
    await svc.hire(task._id, EMP, { job_id: job(users.Bayo)._id });
    await expect(svc.apply(task._id, users.Chi, PITCH)).rejects.toThrow("hired all");
    await svc.withdraw(task._id, users.Ada);
    expect(T().slots.used).toBe(1);
    await expect(svc.release(task._id, EMP, { job_id: job(users.Bayo)._id })).rejects.toThrow("miss their deadline");
    M.ugcJobModel.rows.find((j) => j.user_id === String(users.Bayo._id)).due_at = new Date(Date.now() - 1000);
    await svc.tick(new Date());
    expect(job(users.Bayo).late).toBe(true);
    await svc.extend(task._id, EMP, { job_id: job(users.Bayo)._id, days: 2 });
    expect(job(users.Bayo).late).toBe(false);
    M.ugcJobModel.rows.find((j) => j.user_id === String(users.Bayo._id)).due_at = new Date(Date.now() - 1000);
    await svc.tick(new Date());
    await svc.release(task._id, EMP, { job_id: job(users.Bayo)._id });
    expect(job(users.Bayo).status).toBe("released");
    expect(T().slots.used).toBe(0);
    expect(wallet(users.Bayo)).toBe(0);
  });

  test("a place freed after closing is refunded instead", async () => {
    setup({ handling: "owned" });
    await svc.apply(task._id, users.Ada, PITCH);
    await svc.hire(task._id, EMP, { job_id: job(users.Ada)._id });
    T().closed_at = new Date();
    await svc.withdraw(task._id, users.Ada);
    expect(empBal()).toBe(11612.5);
  });

  test("dispute: staff pay part; the rest returns to the employer", async () => {
    setup({ handling: "owned" });
    await svc.apply(task._id, users.Ada, PITCH);
    await svc.hire(task._id, EMP, { job_id: job(users.Ada)._id });
    Object.assign(M.ugcJobModel.rows[0], { status: "final_review", final: { files: [], at: new Date() } });
    await expect(svc.reject(task._id, EMP, { job_id: job(users.Ada)._id, reason: "bad" })).rejects.toThrow("Explain");
    await svc.reject(task._id, EMP, { job_id: job(users.Ada)._id, reason: "The pack never appears and the key messages are missing." });
    expect(job(users.Ada).status).toBe("dispute");
    expect((await svc.disputes()).length).toBe(1);
    expect(M.notificationModel.rows.some((n) => n.admin_id && /dispute/.test(n.title))).toBe(true);
    await expect(svc.decideDispute(task._id, STAFF, { job_id: job(users.Ada)._id, decision: "pay_part", amount: 10000, note: "Checked against the brief." })).rejects.toThrow("part payment");
    await svc.decideDispute(task._id, STAFF, { job_id: job(users.Ada)._id, decision: "pay_part", amount: 5000, note: "Video follows the concept but misses the second message." });
    expect(wallet(users.Ada)).toBe(5000);
    expect(empBal()).toBe(5806.25);
    expect(job(users.Ada).status).toBe("resolved");
  });

  test("timers: auto-approve concept and draft, auto-accept final, close applications, purge addresses", async () => {
    setup();
    await svc.apply(task._id, users.Ada, PITCH);
    await svc.apply(task._id, users.Bayo, PITCH);
    await svc.hire(task._id, EMP, { job_id: job(users.Ada)._id });
    await svc.address(task._id, users.Ada, { address: "12 Allen Avenue, Ikeja, Lagos" });
    await svc.shipped(task._id, EMP, { job_id: job(users.Ada)._id });
    await svc.received(task._id, users.Ada);
    await svc.concept(task._id, users.Ada, { text: "Hook, close-up of the pack, then the taste and the key messages." });
    const later = (d) => new Date(Date.now() + d * 864e5 + 60000);
    await svc.tick(later(U.CONCEPT_AUTO_DAYS));
    expect(job(users.Ada).status).toBe("drafting");
    await svc.draft(task._id, users.Ada, { files: [video()] });
    await svc.tick(later(U.DRAFT_AUTO_DAYS));
    expect(job(users.Ada).status).toBe("final");
    await svc.final(task._id, users.Ada, { files: [video()] });
    await svc.tick(later(U.FINAL_AUTO_DAYS));
    expect(job(users.Ada).status).toBe("accepted");
    expect(job(users.Ada).auto_accepted).toBe(true);
    expect(wallet(users.Ada)).toBe(10000);
    // Applications left open expire a week after the window; addresses go 30 days after the job ends.
    await svc.tick(new Date(Date.now() + (T().ugc.apply_days + 8) * 864e5));
    expect(job(users.Bayo).status).toBe("expired");
    await svc.tick(new Date(Date.now() + (U.ADDRESS_KEEP_DAYS + 1) * 864e5));
    expect(job(users.Ada).product.address).toBeUndefined();
  });

  test("photo jobs need exactly the photos asked for", async () => {
    setup({ sub: "UGC Photo", style: "lifestyle", handling: "owned", photos: 2 });
    await svc.apply(task._id, users.Ada, PITCH);
    await svc.hire(task._id, EMP, { job_id: job(users.Ada)._id });
    await svc.concept(task._id, users.Ada, { text: "Two bright kitchen shots with the pack on the counter, morning light." });
    await svc.conceptDecision(task._id, EMP, { job_id: job(users.Ada)._id, decision: "approve" });
    await expect(svc.draft(task._id, users.Ada, { files: [photo()] })).rejects.toThrow("exactly 2 photos");
    await expect(svc.draft(task._id, users.Ada, { files: [photo(), video()] })).rejects.toThrow("JPG");
    await svc.draft(task._id, users.Ada, { files: [photo(), photo()] });
    expect(job(users.Ada).status).toBe("draft_review");
  });
});
