/** Worker profile: money in, out, waiting and held; job states; filters; no identity numbers. */
const chain = (v: unknown) => {
  const p = Promise.resolve(v) as Promise<unknown> & Record<string, () => unknown>;
  p.select = () => p; p.lean = () => p; p.sort = () => p; p.skip = () => p; p.limit = () => p;
  return p;
};
jest.mock("../models", () => {
  const mk = () => ({ findById: jest.fn(), findOne: jest.fn(), find: jest.fn(), aggregate: jest.fn(async () => []), countDocuments: jest.fn(async () => 0) });
  return { userModel: mk(), walletModel: mk(), transactionModel: mk(), taskProofModel: mk() };
});
const M = require("../models");
const wp = require("../services/workerProfile");
const ID = "64b000000000000000000001";

beforeEach(() => jest.clearAllMocks());

test("summary adds up earnings, payouts, waiting and held money, and never returns identity numbers", async () => {
  M.userModel.findById.mockReturnValue(chain({ _id: ID, first_name: "Ada", last_name: "Okafor", email: "ada@x.example", status: true, account_status: "ACTIVE", createdAt: new Date("2026-01-03"), kyc: { status: "approved" } }));
  M.walletModel.findOne.mockReturnValue(chain({ balance: 4200 }));
  M.transactionModel.aggregate.mockResolvedValue([
    { _id: { d: "task_reward_received", t: "Credit", s: "success" }, n: 30, a: 9000 },
    { _id: { d: "referral_reward_received", t: "Credit", s: "success" }, n: 2, a: 400 },
    { _id: { d: "Welcome bonus", t: "Credit", s: "success" }, n: 1, a: 500 },
    { _id: { d: "wallet_withdrawal", t: "Debit", s: "success" }, n: 2, a: 5000 },
    { _id: { d: "wallet_withdrawal", t: "Debit", s: "pending" }, n: 1, a: 600 },
    { _id: { d: "wallet_withdrawal", t: "Debit", s: "failed" }, n: 1, a: 300 },
    { _id: { d: "cashout_airtime", t: "Debit", s: "success" }, n: 1, a: 100 },
  ]);
  M.taskProofModel.aggregate.mockResolvedValue([
    { _id: "approved", n: 30, value: 9000, appealed: 1 }, { _id: "held", n: 2, value: 400, appealed: 0 },
    { _id: "waiting", n: 3, value: 600, appealed: 0 }, { _id: "rejected", n: 4, value: 800, appealed: 2 }, { _id: "started", n: 1, value: 200, appealed: 0 },
  ]);
  const s = await wp.summary(ID);
  expect(s.worker).toMatchObject({ name: "Ada Okafor", active: true, kyc: { status: "approved" } });
  expect(JSON.stringify(s)).not.toMatch(/identification_number|residential_address|password|id_src/);
  expect(s.money).toMatchObject({ wallet: 4200, earned_total: 9900, paid_out: 5100, withdrawn: 5000, airtime_data: 100, withdrawals_waiting: 600, withdrawals_failed: 300, held_payouts: 400, held_payouts_n: 2, waiting_review: 600, waiting_review_n: 3 });
  expect(s.money.earned).toEqual({ "Task pay": 9000, "Referral rewards": 400, "Welcome bonus": 500 });
  expect(s.jobs).toMatchObject({ total: 40, approved: 30, held: 2, waiting: 3, rejected: 4, started: 1, appeals: 3, approval_rate: 89 });
  const userSelect = M.userModel.findById.mock.results[0].value;
  expect(userSelect).toBeDefined();
});

test("jobs list filters by state, category, search and dates, and pages", async () => {
  M.taskProofModel.aggregate.mockResolvedValue([{ rows: [{ title: "Follow Nova", state: "approved", pay: 50 }], total: [{ n: 41 }], value: [{ v: 2050 }], cats: [{ _id: "Instagram" }, { _id: null }] }]);
  const r = await wp.jobs(ID, { state: "approved", category: "Instagram", search: "nova (1)", from: "2026-12-01", to: "2026-12-31", page: 2, limit: 20 });
  expect(r).toMatchObject({ total: 41, value: 2050, categories: ["Instagram"], page: 2 });
  const pipe = M.taskProofModel.aggregate.mock.calls[0][0];
  const filter = pipe.find((s: { $match?: { state?: string } }) => s.$match && s.$match.state);
  expect(filter.$match).toMatchObject({ state: "approved", "task.category": "Instagram" });
  expect(filter.$match["task.title"].$regex).toBe("nova \\(1\\)");
  expect(pipe[0].$match.createdAt.$gte).toEqual(new Date("2026-12-01"));
  expect(pipe.find((s: { $facet?: unknown }) => s.$facet).$facet.rows[0]).toEqual({ $skip: 20 });
  await wp.jobs(ID, { state: "nonsense" });
  expect(M.taskProofModel.aggregate.mock.calls[1][0].find((s: { $match?: { state?: string } }) => s.$match && s.$match.state)).toBeUndefined();
});

test("money list labels each movement and filters by type and status", async () => {
  M.transactionModel.find.mockReturnValue(chain([{ description: "wallet_withdrawal", amount: 600, type: "Debit", status: "pending" }]));
  M.transactionModel.countDocuments.mockResolvedValue(1);
  const r = await wp.money(ID, { type: "Debit", status: "pending" });
  expect(r.rows[0].label).toBe("Withdrawal to bank");
  expect(M.transactionModel.find.mock.calls[0][0]).toMatchObject({ type: "Debit", status: "pending" });
});

test("a bad worker id is a clear 404", async () => {
  await expect(wp.summary("not-an-id")).rejects.toThrow("Worker not found");
});
