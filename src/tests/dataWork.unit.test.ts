/* AI data work: rules, and the full flow against an in-memory database. */
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));
jest.mock("../models", () => {
  const { memoryModel } = require("./helpers/memoryModel");
  return {
    taskModel: memoryModel(),
    userModel: memoryModel(),
    walletModel: memoryModel(),
    transactionModel: memoryModel(),
    dataItemModel: memoryModel({ hidden: ["gold"], defaults: { taken: 0, leases: [], answers: [], status: "open", is_gold: false } }),
    dataWorkerModel: memoryModel({ defaults: { gold_answered: 0, gold_correct: 0, gold_seen: [], paid_tests: [], since_gold: 0, answered: 0, too_fast: 0, paid_count: 0, earned: 0, current_gold: null } }),
  };
});
jest.mock("../services/tasks", () => ({ _checkRequirements: jest.fn(async () => null) }));
jest.mock("../services/mediaStore", () => ({ put: jest.fn(async (k) => k), link: jest.fn(async (k) => `https://signed.example/${k}`) }));

const mongoose = require("mongoose");

jest.spyOn(mongoose, "startSession").mockImplementation(async () => ({ withTransaction: async (fn) => fn(), endSession: async () => null }));

const M = require("../models");
const dw = require("../utils/dataWork");
const svc = require("../services/dataWork");

const SUB = { label: "Label images or text", rate: "Rate AI answers", transcribe: "Transcribe short audio", record: "Record voice clips" };
const base = { question: "Is there a car in this photo?", labels: ["Car", "No car"], consent_confirmed: true };

describe("settings and items", () => {
  test("settings: kind from the task type, sensible defaults, limits", () => {
    const s = dw.cleanSettings(base, SUB.label);
    expect(s).toMatchObject({ kind: "label", overlap: 3, gold_every: 10, min_accuracy: 80, min_seconds: 2, labels: ["Car", "No car"] });
    expect(dw.cleanSettings({ ...base, overlap: 9, gold_every: 2, min_accuracy: 10 }, SUB.label)).toMatchObject({ overlap: 5, gold_every: 5, min_accuracy: 50 });
    expect(dw.cleanSettings({ ...base, labels: "Car, No car, Car" }, SUB.label).labels).toEqual(["Car", "No car"]);
    expect(dw.cleanSettings({ question: "Read this sentence aloud clearly.", consent_confirmed: true }, SUB.record)).toMatchObject({ kind: "record", overlap: 1, gold_every: 0 });
  });
  test("settings: refuses missing question, too few labels, no data confirmation", () => {
    expect(() => dw.cleanSettings({ ...base, question: "" }, SUB.label)).toThrow("question");
    expect(() => dw.cleanSettings({ ...base, labels: ["Car"] }, SUB.label)).toThrow("two labels");
    expect(() => dw.cleanSettings({ ...base, consent_confirmed: false }, SUB.label)).toThrow("personal data");
    expect(() => dw.cleanSettings(base, "Something else")).toThrow("Choose what workers will do");
  });
  test("items: tests need known answers; at least 3 tests; links must be https", () => {
    const s = dw.cleanSettings(base, SUB.label);
    const rows = [{ text: "a" }, { text: "b" }, { text: "t1", answer: "car" }, { text: "t2", answer: "No car" }, { text: "t3", answer: "Car", test: "yes" }];
    const { items, tests } = dw.cleanItems(rows, s);
    expect(items).toHaveLength(2);
    expect(tests.map((t) => t.gold)).toEqual(["Car", "No car", "Car"]);
    expect(() => dw.cleanItems(rows.slice(0, 4), s)).toThrow("at least 3 test items");
    expect(() => dw.cleanItems([...rows, { image_url: "http://x.example/a.jpg" }], s)).toThrow("https");
    expect(() => dw.cleanItems([...rows, { text: "x", answer: "Bus" }], s)).toThrow("Choose one of the labels");
  });
  test("budget: items x overlap plus the test answers mixed in", () => {
    const s = dw.cleanSettings(base, SUB.label);
    expect(dw.answersNeeded(s, 90)).toEqual({ real: 270, tests: 30, total: 300 });
    expect(dw.answersNeeded(dw.cleanSettings({ question: "Read this aloud", consent_confirmed: true }, SUB.record), 50)).toEqual({ real: 50, tests: 0, total: 50 });
  });
});

describe("agreement and test scoring", () => {
  const L = dw.cleanSettings(base, SUB.label);
  const R = dw.cleanSettings({ question: "How good is this answer?", consent_confirmed: true }, SUB.rate);
  const T = dw.cleanSettings({ question: "Type what is said", consent_confirmed: true }, SUB.transcribe);
  test("labels: majority wins; a split asks one more worker, then marks it unsure", () => {
    expect(dw.resolve(L, ["Car", "Car", "No car"], 3)).toMatchObject({ done: true, final: "Car", agree: [true, true, false], agreement: 67 });
    expect(dw.resolve(L, ["Car", "No car"], 2)).toEqual({ done: false, more: true });
    const r = dw.resolve(L, ["Car", "No car", "Car", "No car", "Car", "No car"].slice(0, 5), 5);
    expect(r).toMatchObject({ done: true, final: "Car" });
    expect(dw.resolve({ ...L, overlap: 2 }, ["Car", "No car", "Car", "No car"], 4)).toMatchObject({ done: true, final: null, unsure: true });
  });
  test("ratings: the middle score; within 1 point agrees", () => {
    expect(dw.resolve(R, [4, 5, 2], 3)).toMatchObject({ final: 4, agree: [true, true, false] });
  });
  test("transcripts: the one closest to the others; similar ones agree", () => {
    expect(dw.similarity("Good morning, how are you?", "good morning how are you")).toBe(1);
    expect(dw.similarity("I dey come now", "I dey come")).toBeCloseTo(0.75);
    const r = dw.resolve(T, ["I am going to the market today", "I am going to the market today.", "something else entirely"], 3);
    expect(r).toMatchObject({ done: true, final: "I am going to the market today", agree: [true, true, false] });
  });
  test("tests: labels exact, ratings within 1, transcripts 80% similar", () => {
    expect(dw.passes(L, "car", "Car")).toBe(true);
    expect(dw.passes(R, 3, 5)).toBe(false);
    expect(dw.passes(T, "the boy is going home now", "The boy is going home now.")).toBe(true);
  });
  test("standing: checked after 3 tests; new workers see tests sooner", () => {
    expect(dw.standing(L, { gold_answered: 2, gold_correct: 0 })).toBe("trial");
    expect(dw.standing(L, { gold_answered: 3, gold_correct: 3 })).toBe("trusted");
    expect(dw.standing(L, { gold_answered: 5, gold_correct: 3 })).toBe("blocked");
    expect(dw.testDue(L, { answered: 0, since_gold: 0, gold_answered: 0 })).toBe(true);
    expect(dw.testDue(L, { answered: 4, since_gold: 1, gold_answered: 2 })).toBe(true);
    expect(dw.testDue(L, { answered: 40, since_gold: 3, gold_answered: 3 })).toBe(false);
    expect(dw.testDue(L, { answered: 40, since_gold: 9, gold_answered: 3 })).toBe(true);
  });
  test("results file: no spreadsheet formulas", () => {
    expect(dw.csv([{ ref: "=HYPERLINK(1)", status: "done", final: "Car", agreement: 100, answers: 3 }])).toContain("'=HYPERLINK(1)");
  });
});

describe("the work player, end to end", () => {
  let task;
  const users: Record<string, Record<string, unknown>> = {};
  const wallet = (u) => M.walletModel.rows.find((w) => w.user_id === String(u._id));
  const admin = () => M.walletModel.rows.find((w) => w.account === "Admin");
  const user = (name) => {
    const u = M.userModel.insert({ first_name: name, country: "Nigeria" });
    M.walletModel.insert({ user_id: u._id, balance: 0 });
    users[name] = u;
    return u;
  };
  // Answer whatever comes next: tests right (or wrong), items with `pick`.
  const work = async (u, pick, { wrongTests = false, ms = 5000 } = {}) => {
    const n = await svc.next(task._id, u);
    if (!n.item) return n;
    const it = M.dataItemModel.rows.find((r) => r._id === n.item.item_id);
    const value = it.is_gold ? (wrongTests ? (it.gold === "Car" ? "No car" : "Car") : it.gold) : pick(it);
    return { ...(await svc.answer(task._id, u, { item_id: n.item.item_id, value, ms })), was_test: it.is_gold };
  };

  beforeEach(async () => {
    Object.values(M as Record<string, { rows?: unknown[] }>).forEach((m) => m.rows && m.rows.splice(0));
    M.walletModel.insert({ account: "Admin", balance: 10000 });
    const s = dw.cleanSettings({ ...base, overlap: 3, gold_every: 5 }, SUB.label);
    const rows = [
      ...Array.from({ length: 4 }, (_, i) => ({ ref: `photo-${i + 1}`, image_url: `https://img.example/${i + 1}.jpg` })),
      ...Array.from({ length: 4 }, (_, i) => ({ ref: `test-${i + 1}`, image_url: `https://img.example/t${i + 1}.jpg`, answer: i % 2 ? "No car" : "Car" })),
    ];
    const { items, tests } = dw.cleanItems(rows, s);
    const need = dw.answersNeeded(s, items.length);
    task = M.taskModel.insert({
      title: "Spot the car", category: dw.CATEGORY, sub_category: SUB.label, admin_approval_status: "approved", status: true,
      reward: { amount_per_worker: 10, spent: 0 }, slots: { max: need.total, used: 0, submissions: 0 },
      data: { ...s, items_total: items.length, tests_total: tests.length, counts: { real: 0, test: 0 } },
    });
    await svc.saveItems(task, items, tests);
    ["Ada", "Bayo", "Chi", "Dele"].forEach(user);
  });

  test("workers are checked with tests, agree on items, and only agreeing answers are paid", async () => {
    const say = { "photo-1": "Car", "photo-2": "No car", "photo-3": "Car", "photo-4": "Car" };
    // Ada, Bayo and Chi answer honestly; on photo-3 Chi disagrees.
    for (const name of ["Ada", "Bayo", "Chi"]) {
      for (let i = 0; i < 12; i++) {
        const r = await work(users[name], (it) => (name === "Chi" && it.ref === "photo-3" ? "No car" : say[it.ref]));
        if (r.done) break;
      }
    }
    const items = M.dataItemModel.rows.filter((r) => !r.is_gold);
    expect(items.map((r) => [r.ref, r.status])).toEqual(items.map((r) => [r.ref, "resolved"]));
    expect(items.find((r) => r.ref === "photo-3")).toMatchObject({ final: "Car", agreement: 67 });
    const chi = await svc.me(task._id, users.Chi);
    expect(chi.status).toBe("trusted");
    // Every worker: 4 items; Chi lost photo-3. Plus correct test answers after the first 3 (qualifying, unpaid).
    const paidItems = (u) => items.flatMap((r) => r.answers).filter((a) => a.user_id === String(u._id) && a.paid).length;
    expect(paidItems(users.Ada)).toBe(4);
    expect(paidItems(users.Chi)).toBe(3);
    const tests = (u) => M.dataWorkerModel.rows.find((w) => w.user_id === String(u._id)).gold_answered;
    expect(wallet(users.Ada).balance).toBe((4 + tests(users.Ada) - 3) * 10);
    expect(wallet(users.Chi).balance).toBe((3 + tests(users.Chi) - 3) * 10);
    // Money moved from the platform wallet, with one pair of transactions per payment.
    const paid = M.walletModel.rows.filter((w) => w.user_id).reduce((a, w) => a + w.balance, 0);
    expect(admin().balance).toBe(10000 - paid);
    expect(M.transactionModel.rows.filter((t) => t.type === "Credit")).toHaveLength(paid / 10);
    expect(M.taskModel.rows[0].slots.used).toBe(paid / 10);
    // Nothing is paid twice, even if the settle step runs again.
    for (const it of items) await svc._settle(task, it._id);
    expect(M.transactionModel.rows.filter((t) => t.type === "Credit")).toHaveLength(paid / 10);
  });

  test("a worker who fails the tests is stopped and their unfinished answers stop counting", async () => {
    const r1 = [];
    for (let i = 0; i < 8; i++) {
      const r = await work(users.Dele, () => "Car", { wrongTests: true }).catch((e) => ({ error: e.message }));
      r1.push(r);
      if (r.error) break;
    }
    const me = await svc.me(task._id, users.Dele);
    expect(me.status).toBe("blocked");
    expect(r1.find((r) => r.feedback && r.feedback.includes("quality check"))).toBeTruthy();
    await expect(svc.next(task._id, users.Dele)).rejects.toThrow("closed for you");
    const answers = M.dataItemModel.rows.flatMap((r) => r.answers).filter((a) => a.user_id === String(users.Dele._id));
    expect(answers.length).toBeGreaterThan(0);
    expect(answers.every((a) => a.state === "void" && !a.paid)).toBe(true);
    expect(wallet(users.Dele).balance).toBe(0);
    // Their places went back, so honest workers can still finish every item.
    expect(M.dataItemModel.rows.filter((r) => !r.is_gold).every((r) => r.taken === 0)).toBe(true);
  });

  test("answers given too fast don't count; tests aren't revealed in what workers receive", async () => {
    const n = await svc.next(task._id, users.Ada);
    expect(n.item).not.toHaveProperty("gold");
    expect(Object.keys(n.item).sort()).toEqual(["item_id", "kind", "labels", "language", "min_seconds", "payload", "question"]);
    const r = await svc.answer(task._id, users.Ada, { item_id: n.item.item_id, value: "Car", ms: 500 });
    expect(r.correct === false || r.counted === false).toBe(true);
    expect(wallet(users.Ada).balance).toBe(0);
  });

  test("a held item can't be answered by someone else, nor twice", async () => {
    // Get Ada past her first test so she holds a real item.
    let n = await svc.next(task._id, users.Ada);
    let it = M.dataItemModel.rows.find((r) => r._id === n.item.item_id);
    while (it.is_gold) {
      await svc.answer(task._id, users.Ada, { item_id: it._id, value: it.gold, ms: 5000 });
      n = await svc.next(task._id, users.Ada);
      it = M.dataItemModel.rows.find((r) => r._id === n.item.item_id);
    }
    await svc.next(task._id, users.Bayo); // creates Bayo's record
    M.dataWorkerModel.rows.find((w) => w.user_id === String(users.Bayo._id)).current_gold = null;
    await expect(svc.answer(task._id, users.Bayo, { item_id: it._id, value: "Car", ms: 5000 })).rejects.toThrow("timed out or was already answered");
    await svc.answer(task._id, users.Ada, { item_id: it._id, value: "Car", ms: 5000 });
    await expect(svc.answer(task._id, users.Ada, { item_id: it._id, value: "Car", ms: 5000 })).rejects.toThrow("timed out or was already answered");
  });

  test("the budget is never exceeded", async () => {
    M.taskModel.rows[0].slots.max = 2;
    for (const name of ["Ada", "Bayo", "Chi"]) {
      for (let i = 0; i < 12; i++) { const r = await work(users[name], () => "Car").catch(() => ({ done: true })); if (r.done) break; }
    }
    expect(M.transactionModel.rows.filter((t) => t.type === "Credit").length).toBeLessThanOrEqual(2);
    expect(M.taskModel.rows[0].slots.used).toBeLessThanOrEqual(2);
  });

  test("recordings: consent first, private upload key, paid only when accepted", async () => {
    const s = dw.cleanSettings({ question: "Read the sentence aloud", consent_confirmed: true, min_seconds: 1 }, SUB.record);
    const { items, tests } = dw.cleanItems([{ ref: "s1", text: "Ẹ káàárọ̀" }], s);
    const rt = M.taskModel.insert({ title: "Yoruba voices", category: dw.CATEGORY, admin_approval_status: "approved", status: true, advertiser_id: "emp1", reward: { amount_per_worker: 40, spent: 0 }, slots: { max: 1, used: 0 }, data: { ...s, items_total: 1, tests_total: 0, counts: { real: 0, test: 0 } } });
    await svc.saveItems(rt, items, tests);
    expect(await svc.next(rt._id, users.Ada)).toMatchObject({ needs_consent: true });
    await svc.consent(rt._id, users.Ada);
    const n = await svc.next(rt._id, users.Ada);
    expect(n.item.payload.text).toBe("Ẹ káàárọ̀");
    const { key } = await svc.upload(rt._id, users.Ada, { mimetype: "audio/webm", size: 2000, buffer: Buffer.from("x") });
    expect(key).toMatch(new RegExp(`^datawork/${rt._id}/${users.Ada._id}/`));
    await expect(svc.answer(rt._id, users.Ada, { item_id: n.item.item_id, value: `datawork/${rt._id}/someone-else/x.webm`, ms: 3000, duration: 3 })).rejects.toThrow("Record your voice");
    const r = await svc.answer(rt._id, users.Ada, { item_id: n.item.item_id, value: key, ms: 3000, duration: 3 });
    expect(r.feedback).toContain("checked");
    expect(wallet(users.Ada).balance).toBe(0);
    // Another employer can't see it; the owner can, through a signed link.
    await expect(svc.review(rt._id, { type: "advertiser", _id: "emp2" })).rejects.toThrow("not found");
    const list = await svc.review(rt._id, { type: "advertiser", _id: "emp1" });
    expect(list[0].url).toBe(`https://signed.example/${key}`);
    await svc.decide(rt._id, { type: "advertiser", _id: "emp1" }, { item_id: list[0].item_id, user_id: list[0].user_id, decision: "accept" });
    expect(require("../logger").error.mock.calls.map((c) => String(c[0] && c[0].stack || c[0]).slice(0, 400))).toEqual([]);
    expect(wallet(users.Ada).balance).toBe(40);
    await expect(svc.decide(rt._id, { type: "advertiser", _id: "emp1" }, { item_id: list[0].item_id, user_id: list[0].user_id, decision: "accept" })).rejects.toThrow("already checked");
    expect(M.dataItemModel.rows.find((x) => x.ref === "s1").status).toBe("resolved");
  });
});
