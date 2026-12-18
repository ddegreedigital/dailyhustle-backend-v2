/* Creative briefs: rules, watermarking, and the full flow against an in-memory database. */
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
jest.mock("../models", () => {
  const { memoryModel } = require("./helpers/memoryModel");
  return {
    taskModel: memoryModel(),
    userModel: memoryModel(),
    walletModel: memoryModel(),
    transactionModel: memoryModel(),
    notificationModel: memoryModel(),
    advertiserModel: memoryModel(),
    creativeEntryModel: memoryModel({ defaults: { status: "submitted", shared_pay: false, files_deleted: false, revision: {}, keep: null, misuse: [], late_pick: false } }),
  };
});
jest.mock("../services/tasks", () => ({ _checkRequirements: jest.fn(async () => null), closeCampaign: jest.fn(async () => ({ refunded: 0 })) }));
jest.mock("../services/webhooks", () => ({ emit: jest.fn() }));
const files = new Map();
jest.mock("../services/mediaStore", () => ({
  put: jest.fn(async (k) => { files.set(k, 1); return k; }),
  putBuffer: jest.fn(async (k) => { files.set(k, 1); return k; }),
  remove: jest.fn(async (k) => { files.delete(k); }),
  link: jest.fn(async (k) => `https://signed.example/${k}`),
}));
jest.mock("../services/mediaPreview", () => {
  const real = jest.requireActual("../services/mediaPreview");
  return { ...real, make: jest.fn(async (type) => ({ buffer: Buffer.from("p"), mime: type === "audio" ? "audio/mpeg" : "image/jpeg", seconds: type === "audio" ? 28 : null })) };
});

const mongoose = require("mongoose");

jest.spyOn(mongoose, "startSession").mockImplementation(async () => ({ withTransaction: async (fn) => fn(), endSession: async () => null }));

const M = require("../models");
const cr = require("../utils/creative");
const svc = require("../services/creative");
const policy = require("../utils/policy");

const VO = { brief: "A warm 30-second radio-style voice-over for our new jollof spice.", script: "Bring the party home with Nectar Jollof Spice. One sachet, a pot of joy.", usage: { media: ["online", "radio"], term: "1_year" }, voice: { gender: "female", accent: "Nigerian English", tone: "warm" }, content_confirmed: true };
const OK = { own_work: true, rights: true, not_ai: true, share: true };
const audio = { mimetype: "audio/mpeg", size: 200000, buffer: Buffer.from("x") };

describe("brief rules", () => {
  test("voice-over brief: defaults, voice details, usage", () => {
    const b = cr.cleanBrief(VO, "Voice-over");
    expect(b).toMatchObject({ kind: "voice_over", max_entries: 30, deadline_days: 5, review_days: 7, guaranteed: false, revision: true, target_seconds: 30 });
    expect(b.voice).toMatchObject({ gender: "female", age: "any", pace: "natural", accent: "Nigerian English" });
    expect(cr.usageText(b)).toBe("Online and social media, Radio, for 1 year");
  });
  test("refuses a brief with no script, no usage or no confirmation", () => {
    expect(() => cr.cleanBrief({ ...VO, script: "" }, "Voice-over")).toThrow("script");
    expect(() => cr.cleanBrief({ ...VO, usage: { media: [] } }, "Voice-over")).toThrow("where the work will be used");
    expect(() => cr.cleanBrief({ ...VO, content_confirmed: false }, "Voice-over")).toThrow("imitate a real person");
    expect(() => cr.cleanBrief({ ...VO, script: "Hello world text", language: "" }, "Translation")).toThrow("language");
  });
  test("consents: voice and video need 'my own natural voice'; text doesn't", () => {
    expect(() => cr.cleanConsent("voice_over", { own_work: true, rights: true })).toThrow("natural voice");
    expect(cr.cleanConsent("writing", { own_work: true, rights: true })).toMatchObject({ own_work: true, rights: true });
  });
  test("a guaranteed fee is shared without paying out more than one fee", () => {
    expect(cr.shares(3000, 7).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(3000);
    expect(cr.shares(3000, 3)).toEqual([1000, 1000, 1000]);
  });
  test("policy blocks impersonation and voice cloning", () => {
    expect(policy.check({ title: "Ad", description: "Impersonate Davido in this ad", instructions: [] }).ok).toBe(false);
    expect(policy.check({ title: "Ad", description: "Use a voice clone of the CEO", instructions: [] }).ok).toBe(false);
    expect(policy.check({ title: "Ad", description: "A warm, friendly female voice", instructions: [] }).ok).toBe(true);
  });
});

const hasFfmpeg = (() => { try { require("child_process").execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
(hasFfmpeg ? describe : describe.skip)("watermarked previews (needs ffmpeg)", () => {
  const real = jest.requireActual("../services/mediaPreview");
  test("audio gets a beep track and stays the same length", async () => {
    const tmp = require("os").tmpdir() + "/dh-test.wav";
    require("child_process").execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=220:duration=6", tmp]);
    const p = await real.make("audio", { mimetype: "audio/wav", buffer: require("fs").readFileSync(tmp) });
    expect(p.mime).toBe("audio/mpeg");
    expect(p.seconds).toBeGreaterThan(5.5);
    expect(p.buffer.length).toBeGreaterThan(1000);
  }, 60000);
  test("images are resized and covered with the stripe mark", async () => {
    const sharp = require("sharp");
    const src = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: { r: 10, g: 10, b: 10 } } }).png().toBuffer();
    const p = await real.make("image", { mimetype: "image/png", buffer: src });
    const m = await sharp(p.buffer).metadata();
    expect([m.width, m.height]).toEqual([1200, 600]);
    const { data } = await sharp(p.buffer).raw().toBuffer({ resolveWithObject: true });
    let top = 0; for (const v of data) if (v > top) top = v;
    expect(top).toBeGreaterThan(60); // stripes lighten a black picture
  }, 30000);
});

describe("a voice-over brief, end to end", () => {
  let task;
  const users: Record<string, Record<string, unknown>> = {};
  const wallet = (u) => M.walletModel.rows.find((w) => w.user_id === String(u._id));
  const emp = { type: "advertiser", _id: "emp1" };
  beforeEach(() => {
    Object.values(M as Record<string, { rows?: unknown[] }>).forEach((m) => m.rows && m.rows.splice(0));
    files.clear();
    M.walletModel.insert({ account: "Admin", balance: 50000 });
    const b = cr.cleanBrief({ ...VO, max_entries: 3 }, "Voice-over");
    const d = cr.dates(b, new Date());
    task = M.taskModel.insert({ title: "Jollof spice radio ad", category: cr.CATEGORY, sub_category: "Voice-over", advertiser_id: "emp1", admin_approval_status: "approved", status: true, closed_at: null, reward: { amount_per_worker: 3000, spent: 0 }, slots: { max: 2, used: 0, submissions: 0 }, creative: { ...b, entries: 0, ...d, settled_at: null } });
    M.taskModel.rows[0].creative.max_entries = 3; // the rules allow 5 at least; 3 keeps the test short
    ["Ada", "Bayo", "Chi", "Dele"].forEach((n) => { const u = M.userModel.insert({ first_name: n, last_name: "Okafor" }); M.walletModel.insert({ user_id: u._id, balance: 0 }); users[n] = u; });
  });

  test("workers enter; the cap holds; consents are required", async () => {
    await expect(svc.submit(task._id, users.Ada, { file: audio, consent: { own_work: true, rights: true } })).rejects.toThrow("natural voice");
    const a = await svc.submit(task._id, users.Ada, { file: audio, consent: OK });
    expect(a).toMatchObject({ n: 1, status: "submitted" });
    await svc.submit(task._id, users.Bayo, { file: audio, consent: OK });
    await svc.submit(task._id, users.Chi, { file: audio, consent: OK });
    await expect(svc.submit(task._id, users.Dele, { file: audio, consent: OK })).rejects.toThrow("all the entries");
    // Ada replaces her entry: same number, old files deleted, still 3 entries.
    const before = M.creativeEntryModel.rows.find((e) => e.user_id === String(users.Ada._id)).file.key;
    await svc.submit(task._id, users.Ada, { file: audio, consent: OK });
    expect(files.has(before)).toBe(false);
    expect(M.taskModel.rows[0].creative.entries).toBe(3);
    // Withdrawing frees a place for Dele.
    await svc.withdraw(task._id, users.Bayo);
    await svc.submit(task._id, users.Dele, { file: audio, consent: OK });
    expect(M.taskModel.rows[0].creative.entries).toBe(3);
  });

  test("employers see watermarked previews; choosing pays once and unlocks the clean file", async () => {
    for (const n of ["Ada", "Bayo", "Chi"]) await svc.submit(task._id, users[n], { file: audio, consent: OK });
    const list = await svc.entries(task._id, emp);
    expect(list.rows).toHaveLength(3);
    expect(list.rows[0].preview).toMatch(/-preview\.mp3$/);
    expect(list.rows[0].watermarked).toBe(true);
    await expect(svc.entries(task._id, { type: "advertiser", _id: "emp2" })).rejects.toThrow("not found");
    const ada = list.rows.find((r) => r.worker.name.startsWith("Ada"));
    await expect(svc.download(task._id, emp, { entry_id: ada.id })).rejects.toThrow("Choose this entry first");
    await svc.shortlist(task._id, emp, { entry_id: ada.id, on: true });
    const r = await svc.choose(task._id, emp, { entry_id: ada.id });
    expect(r.download).toMatch(/-original\.mp3$/);
    expect(wallet(users.Ada).balance).toBe(3000);
    expect(M.walletModel.rows.find((w) => w.account === "Admin").balance).toBe(47000);
    expect(M.taskModel.rows[0].slots.used).toBe(1);
    await expect(svc.choose(task._id, emp, { entry_id: ada.id })).rejects.toThrow("already chosen");
    // A second pick is allowed (2 paid for); a third isn't.
    const bayo = list.rows.find((r2) => r2.worker.name.startsWith("Bayo"));
    const chi = list.rows.find((r2) => r2.worker.name.startsWith("Chi"));
    await svc.choose(task._id, emp, { entry_id: bayo.id });
    await expect(svc.choose(task._id, emp, { entry_id: chi.id })).rejects.toThrow("used all the picks");
    expect(wallet(users.Chi).balance).toBe(0);
    expect(M.transactionModel.rows.filter((t) => t.type === "Credit")).toHaveLength(2);
    // Staff can look but not spend the employer's money.
    await expect(svc.choose(task._id, { type: "admin", _id: "staff" }, { entry_id: chi.id })).rejects.toThrow("Only the employer");
  });

  test("one free revision on a chosen entry", async () => {
    await svc.submit(task._id, users.Ada, { file: audio, consent: OK });
    const id = M.creativeEntryModel.rows[0]._id;
    await svc.choose(task._id, emp, { entry_id: id });
    await svc.requestRevision(task._id, emp, { entry_id: id, note: "Slower on the last line, please." });
    await expect(svc.requestRevision(task._id, emp, { entry_id: id, note: "Again please" })).rejects.toThrow("already asked");
    await svc.deliverRevision(task._id, users.Ada, { file: audio });
    const d = await svc.download(task._id, emp, { entry_id: id });
    expect(d.revision.download).toMatch(/-revision-original\.mp3$/);
    expect(M.notificationModel.rows.map((n) => n.title)).toEqual(expect.arrayContaining(["Your entry was chosen!", "Revision requested", "Revision delivered"]));
  });

  test("entries close at the deadline; no choosing after the review deadline", async () => {
    M.taskModel.rows[0].creative.deadline_at = new Date(Date.now() - 1000);
    await expect(svc.submit(task._id, users.Ada, { file: audio, consent: OK })).rejects.toThrow("Entries for this brief have closed");
    M.taskModel.rows[0].creative.deadline_at = new Date(Date.now() + 864e5);
    await svc.submit(task._id, users.Ada, { file: audio, consent: OK });
    M.taskModel.rows[0].creative.review_until = new Date(Date.now() - 1000);
    await expect(svc.choose(task._id, emp, { entry_id: M.creativeEntryModel.rows[0]._id })).rejects.toThrow("time to choose has passed");
  });

  test("guaranteed brief with nobody chosen: one fee shared, closed, settled, files deleted later", async () => {
    M.taskModel.rows[0].creative.guaranteed = true;
    for (const n of ["Ada", "Bayo", "Chi"]) await svc.submit(task._id, users[n], { file: audio, consent: OK });
    M.taskModel.rows[0].creative.review_until = new Date(Date.now() - 1000);
    const tasks = require("../services/tasks");
    tasks.closeCampaign.mockImplementation(async ({ id }) => { M.taskModel.rows.find((t) => t._id === String(id)).closed_at = new Date(); return {}; });
    const out = await svc.tick();
    expect(out).toMatchObject({ closed: 1, shared: 3, settled: 1 });
    expect(["Ada", "Bayo", "Chi"].map((n) => wallet(users[n]).balance)).toEqual([1000, 1000, 1000]);
    expect(M.taskModel.rows[0].slots.used).toBe(1); // one pick's worth used; the other comes back on close
    expect(tasks.closeCampaign).toHaveBeenCalledWith(expect.objectContaining({ system: true }));
    // The same run settled the entries as not chosen, due for deletion in 30 days.
    expect(M.creativeEntryModel.rows.every((e) => e.status === "not_chosen" && e.delete_after)).toBe(true);
    // 31 days later the files go.
    const keys = M.creativeEntryModel.rows.map((e) => e.file.key);
    const out3 = await svc.tick(new Date(Date.now() + 31 * 864e5));
    expect(out3.deleted).toBe(3);
    expect(keys.some((k) => files.has(k))).toBe(false);
    // Running it all again pays nobody twice.
    await svc.tick(new Date(Date.now() + 32 * 864e5));
    expect(M.transactionModel.rows.filter((t) => t.type === "Credit")).toHaveLength(3);
  });

  test("text briefs: the same words as another entry are refused", async () => {
    const b = cr.cleanBrief({ brief: "Short catchy taglines for a Lagos bakery opening.", usage: { media: ["online"] }, content_confirmed: true }, "Writing");
    const t = M.taskModel.insert({ title: "Bakery tagline", category: cr.CATEGORY, advertiser_id: "emp1", admin_approval_status: "approved", status: true, closed_at: null, reward: { amount_per_worker: 1000, spent: 0 }, slots: { max: 1, used: 0 }, creative: { ...b, entries: 0, ...cr.dates(b, new Date()) } });
    await svc.submit(t._id, users.Ada, { text: "Fresh from Lagos ovens", consent: { own_work: true, rights: true } });
    await expect(svc.submit(t._id, users.Bayo, { text: "fresh from LAGOS ovens!", consent: { own_work: true, rights: true } })).rejects.toThrow("same as another entry");
  });
  /* ---- After closing: what happens to entries that weren't chosen ---- */
  const closeAll = async () => {
    const tasks = require("../services/tasks");
    tasks.closeCampaign.mockImplementation(async ({ id }) => { M.taskModel.rows.find((t) => t._id === String(id)).closed_at = new Date(); return {}; });
    M.taskModel.rows[0].creative.review_until = new Date(Date.now() - 1000);
    await svc.tick();
  };
  const entryOf = (n) => M.creativeEntryModel.rows.find((e) => e.user_id === String(users[n]._id));

  test("after closing: the employer sees entries not chosen only during the late-pick window, then never", async () => {
    for (const n of ["Ada", "Bayo"]) await svc.submit(task._id, users[n], { file: audio, consent: OK });
    await svc.shortlist(task._id, emp, { entry_id: entryOf("Bayo")._id, on: true });
    await closeAll();
    let list = await svc.entries(task._id, emp);
    expect(list.rows.map((r) => r.status)).toEqual(["not_chosen", "not_chosen"]);
    expect(list.summary.late_open).toBe(true);
    expect(list.rows[0].worker.id).toBeTruthy();
    M.taskModel.rows[0].closed_at = new Date(Date.now() - 8 * 864e5);
    list = await svc.entries(task._id, emp);
    expect(list.rows).toHaveLength(0);
    // Staff still see them, with the fingerprint kept as evidence.
    const staff = await svc.entries(task._id, { type: "admin", _id: "s1" });
    expect(staff.rows).toHaveLength(2);
    expect(staff.rows[0].fingerprint).toMatch(/^[a-f0-9]{64}$/);
    // Being shortlisted is remembered for the worker's profile.
    expect(entryOf("Bayo").shortlisted_at).toBeTruthy();
  });

  test("late pick: a fresh charge from the employer's wallet pays the worker and unlocks the file", async () => {
    M.walletModel.insert({ advertiser_id: "emp1", balance: 3000 });
    await svc.submit(task._id, users.Ada, { file: audio, consent: OK });
    await expect(svc.latePick(task._id, emp, { entry_id: entryOf("Ada")._id })).rejects.toThrow("still open");
    await closeAll();
    const total = require("../utils/pricing").quote({ category: cr.CATEGORY, subCategory: "Voice-over", perWorker: 3000, workers: 1, minWorkers: 1 }).total;
    await expect(svc.latePick(task._id, emp, { entry_id: entryOf("Ada")._id })).rejects.toThrow("Fund your wallet");
    expect(entryOf("Ada").status).toBe("not_chosen");
    M.walletModel.rows.find((w) => w.advertiser_id === "emp1").balance = 10000;
    const r = await svc.latePick(task._id, emp, { entry_id: entryOf("Ada")._id });
    expect(r.charged).toBe(total);
    expect(r.download).toMatch(/-original\.mp3$/);
    expect(wallet(users.Ada).balance).toBe(3000);
    expect(M.walletModel.rows.find((w) => w.advertiser_id === "emp1").balance).toBeCloseTo(10000 - total, 2);
    expect(entryOf("Ada")).toMatchObject({ status: "chosen", late_pick: true });
    await expect(svc.latePick(task._id, emp, { entry_id: entryOf("Ada")._id })).rejects.toThrow("isn't available");
    // After the window, no more late picks.
    M.taskModel.rows[0].closed_at = new Date(Date.now() - 8 * 864e5);
    await expect(svc.latePick(task._id, emp, { entry_id: entryOf("Ada")._id })).rejects.toThrow("only for 7 days");
  });

  test("the worker keeps an entry (private or public), deletes it, or lets it expire", async () => {
    for (const n of ["Ada", "Bayo", "Chi"]) await svc.submit(task._id, users[n], { file: audio, consent: OK });
    await expect(svc.keep(task._id, users.Ada, { mode: "public" })).rejects.toThrow("once the brief has closed");
    await closeAll();
    await svc.keep(task._id, users.Ada, { mode: "public" });
    await svc.keep(task._id, users.Bayo, { mode: "private" });
    const chiKey = entryOf("Chi").file.key;
    await svc.keep(task._id, users.Chi, { mode: "delete" });
    expect(files.has(chiKey)).toBe(false);
    expect(entryOf("Chi").files_deleted).toBe(true);
    // Kept entries survive the 30-day purge.
    const out = await svc.tick(new Date(Date.now() + 31 * 864e5));
    expect(out.deleted).toBe(0);
    expect(files.has(entryOf("Ada").file.key)).toBe(true);
    // Portfolio: others see only public; the worker sees both of theirs.
    const pub = await svc.portfolio(String(users.Ada._id), { type: "advertiser", _id: "emp9" });
    expect(pub.items).toHaveLength(1);
    expect(pub.items[0]).toMatchObject({ kind: "voice_over", type: "Voice-over" });
    expect(pub.items[0].title).toBeUndefined(); // no brief or brand shown to others
    expect(pub.items[0].preview).toMatch(/-preview\.mp3$/);
    expect((await svc.portfolio(String(users.Bayo._id), { type: "advertiser", _id: "emp9" })).items).toHaveLength(0);
    expect((await svc.portfolio(String(users.Bayo._id), { type: "user", _id: users.Bayo._id })).items).toHaveLength(1);
    // Going back to "none" puts the deletion date back; the next run deletes it.
    await svc.keep(task._id, users.Bayo, { mode: "none" });
    const out2 = await svc.tick(new Date(Date.now() + 31 * 864e5));
    expect(out2.deleted).toBe(1);
  });

  test("confidential briefs can't go in a public portfolio", async () => {
    M.taskModel.rows[0].creative.confidential = true;
    await svc.submit(task._id, users.Ada, { file: audio, consent: OK });
    await closeAll();
    await expect(svc.keep(task._id, users.Ada, { mode: "public" })).rejects.toThrow("confidential");
    await svc.keep(task._id, users.Ada, { mode: "private" });
    expect((await svc.mine(task._id, users.Ada)).entry).toMatchObject({ keep: "private", can_public: false });
  });

  test("misuse: the worker reports, staff confirm, the employer pays the fee plus 50% to the worker", async () => {
    M.walletModel.insert({ advertiser_id: "emp1", balance: 10000 });
    M.advertiserModel.insert({ _id: "emp1", account_status: "ACTIVE" });
    await svc.submit(task._id, users.Ada, { file: audio, consent: OK });
    await expect(svc.reportMisuse(task._id, users.Ada, { note: "Heard it on the radio" })).rejects.toThrow("wasn't chosen");
    await closeAll();
    await expect(svc.reportMisuse(task._id, users.Ada, { note: "short" })).rejects.toThrow("Say where");
    await expect(svc.reportMisuse(task._id, users.Ada, { note: "Heard it on Cool FM at 8am", link: "javascript:alert(1)" })).rejects.toThrow("http");
    await svc.reportMisuse(task._id, users.Ada, { note: "Heard it on Cool FM at 8am on Monday", link: "https://example.com/ad" });
    await expect(svc.reportMisuse(task._id, users.Ada, { note: "And again on Tuesday morning" })).rejects.toThrow("one report at a time");
    expect(await svc.misuseReports()).toHaveLength(1);
    await expect(svc.decideMisuse(task._id, emp, { entry_id: entryOf("Ada")._id, decision: "confirmed", note: "Matched" })).rejects.toThrow("Only staff");
    const r = await svc.decideMisuse(task._id, { type: "admin", _id: "s1" }, { entry_id: entryOf("Ada")._id, decision: "confirmed", note: "The aired ad matches entry #1.", suspend: true });
    expect(r).toMatchObject({ charged: 4500, suspended: true });
    expect(wallet(users.Ada).balance).toBe(4500);
    expect(M.walletModel.rows.find((w) => w.advertiser_id === "emp1").balance).toBe(5500);
    expect(M.advertiserModel.rows[0].account_status).toBe("SUSPENDED");
    expect(await svc.misuseReports()).toHaveLength(0);
    expect((await svc.mine(task._id, users.Ada)).entry.misuse[0]).toMatchObject({ status: "confirmed", charged: 4500 });
  });

  test("misuse dismissed: nothing is charged", async () => {
    M.walletModel.insert({ advertiser_id: "emp1", balance: 10000 });
    await svc.submit(task._id, users.Ada, { file: audio, consent: OK });
    await closeAll();
    await svc.reportMisuse(task._id, users.Ada, { note: "I think a similar voice is on TV" });
    await svc.decideMisuse(task._id, { type: "admin", _id: "s1" }, { entry_id: entryOf("Ada")._id, decision: "dismissed", note: "A different recording." });
    expect(M.walletModel.rows.find((w) => w.advertiser_id === "emp1").balance).toBe(10000);
    expect(wallet(users.Ada).balance).toBe(0);
  });
});

