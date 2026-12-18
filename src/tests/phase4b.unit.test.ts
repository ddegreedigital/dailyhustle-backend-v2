/** Push alerts and screening questions (no database). */
const chain = (v) => { const p = Promise.resolve(v) as Promise<unknown> & Record<string, unknown>; p.select = () => p; p.lean = () => p; p.limit = () => p; return p; };
jest.mock("../models", () => {
  const mk = () => ({ findById: jest.fn(), findOne: jest.fn(), find: jest.fn(), findOneAndUpdate: jest.fn(), updateOne: jest.fn(() => Promise.resolve()), deleteOne: jest.fn(), aggregate: jest.fn() });
  return { taskModel: mk(), screeningResultModel: mk(), pushSubscriptionModel: mk(), taskProofModel: mk(), settingModel: mk(), workerListModel: mk(), walletModel: mk(), transactionModel: mk() };
});
jest.mock("web-push", () => ({ setVapidDetails: jest.fn(), sendNotification: jest.fn() }));
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

const M = require("../models");
const webpush = require("web-push");
const push = require("../services/push");
const screening = require("../services/screening");
const ID = (n) => `64b00000000000000000000${n}`;

beforeEach(() => { jest.clearAllMocks(); process.env.VAPID_PUBLIC_KEY = "pub"; process.env.VAPID_PRIVATE_KEY = "priv"; });

describe("push alerts", () => {
  test("off without keys, and never throws", async () => {
    delete process.env.VAPID_PUBLIC_KEY;
    expect(push.publicKey().enabled).toBe(false);
    expect(await push.send(ID(1), { title: "x" })).toEqual({ sent: 0 });
    await expect(push.subscribe({ owner: { _id: ID(1), type: "User" }, subscription: {} })).rejects.toThrow("not switched on");
  });
  test("only https endpoints with keys are saved", async () => {
    await expect(push.subscribe({ owner: { _id: ID(1), type: "User" }, subscription: { endpoint: "http://x", keys: { p256dh: "a", auth: "b" } } })).rejects.toThrow("isn't valid");
    M.pushSubscriptionModel.findOneAndUpdate.mockResolvedValue({});
    await push.subscribe({ owner: { _id: ID(1), type: "Advertiser" }, subscription: { endpoint: "https://fcm.example/x", keys: { p256dh: "a", auth: "b" } } });
    expect(M.pushSubscriptionModel.findOneAndUpdate.mock.calls[0][1].$set.app).toBe("employer");
  });
  test("sends to every device; drops dead ones; a failure doesn't throw", async () => {
    M.pushSubscriptionModel.find.mockReturnValue(chain([{ _id: "s1", endpoint: "https://a", keys: {} }, { _id: "s2", endpoint: "https://b", keys: {} }, { _id: "s3", endpoint: "https://c", keys: {} }]));
    webpush.sendNotification.mockResolvedValueOnce({}).mockRejectedValueOnce({ statusCode: 410 }).mockRejectedValueOnce({ statusCode: 500 });
    const r = await push.send(ID(1), { title: "Paid", body: "₦20", url: "/dashboard/tasks" });
    expect(r.sent).toBe(1);
    expect(M.pushSubscriptionModel.deleteOne).toHaveBeenCalledWith({ _id: "s2" });
  });
  test("new-task alerts are limited per person", async () => {
    M.pushSubscriptionModel.find.mockReturnValue(chain([{ _id: "s1", endpoint: "https://a", keys: {} }]));
    webpush.sendNotification.mockResolvedValue({});
    await push.fromInApp(ID(7), "new_task_created", "New task", "x");
    const second = await push.fromInApp(ID(7), "new_task_created", "New task", "y");
    expect(second.throttled).toBe(true);
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
  });
});

describe("screening questions", () => {
  const input = { questions: [{ q: "What colour is our logo?", options: ["Red", "Blue"], answer: 0 }, { q: "Which app do you open?", options: ["Instagram", "TikTok", "X"], answer: 2 }] };
  test("answers are split from the questions workers see", () => {
    const r = screening.prepare(input);
    expect(r.screening.questions[0]).toEqual({ q: "What colour is our logo?", options: ["Red", "Blue"] });
    expect(r.screening_key).toEqual([0, 2]);
    expect(screening.prepare({ questions: [] })).toBeNull();
  });
  test("bad questions are refused", () => {
    expect(() => screening.prepare({ questions: [{ q: "x", options: ["a"], answer: 0 }] })).toThrow("2 to 4");
    expect(() => screening.prepare({ questions: [{ q: "x", options: ["a", "b"], answer: 5 }] })).toThrow("right answer");
    expect(() => screening.prepare({ questions: Array(6).fill(input.questions[0]) })).toThrow("at most 5");
    expect(() => screening.prepare({ questions: [{ q: "Send us your password and OTP to join", options: ["ok", "no"], answer: 0 }] })).toThrow("passwords");
  });
  test("grading on the server, two tries", async () => {
    M.taskModel.findById.mockReturnValue(chain({ screening: { questions: input.questions, pass_pct: 100 }, screening_key: [0, 2] }));
    M.screeningResultModel.findOneAndUpdate.mockReturnValue(Promise.resolve({ _id: "r1", attempts: 1 }));
    const fail = await screening.submit({ task_id: ID(5), user_id: ID(9), answers: [0, 1] });
    expect(fail).toEqual({ passed: false, score: 50, attempts_left: 1 });
    M.screeningResultModel.findOneAndUpdate.mockReturnValue(Promise.resolve({ _id: "r1", attempts: 2 }));
    const pass = await screening.submit({ task_id: ID(5), user_id: ID(9), answers: [0, 2] });
    expect(pass.passed).toBe(true);
    M.screeningResultModel.findOneAndUpdate.mockReturnValue(Promise.resolve(null));
    M.screeningResultModel.findOne.mockReturnValue(chain({ passed: false, attempts: 2 }));
    await expect(screening.submit({ task_id: ID(5), user_id: ID(9), answers: [0, 2] })).rejects.toThrow("both tries");
  });
  test("starting needs a pass", async () => {
    const task = { _id: ID(5), screening: { questions: input.questions } };
    M.screeningResultModel.findOne.mockReturnValue(chain(null));
    await expect(screening.assertPassed(task, ID(9))).rejects.toThrow("screening questions first");
    M.screeningResultModel.findOne.mockReturnValue(chain({ passed: true }));
    await expect(screening.assertPassed(task, ID(9))).resolves.toBeUndefined();
    await expect(screening.assertPassed({ _id: ID(5) }, ID(9))).resolves.toBeUndefined();
  });
});
