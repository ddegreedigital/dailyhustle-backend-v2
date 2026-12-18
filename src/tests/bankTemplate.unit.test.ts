/** Bank account opening template: settings, entries, one claim per account, starting again, report matching (no database). */
const chain = (value) => { const p = Promise.resolve(value); ["session", "sort", "select", "lean", "limit", "populate"].forEach((k) => { p[k] = () => p; }); return p; };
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
const bank = require("../utils/bankTemplate");
const tasks = require("../services/tasks");
const proofs = require("../services/taskProof");
const match = require("../services/bankMatch");
const roles = require("../utils/adminRoles");

const TASK = "64b000000000000000000001", ME = "64b0000000000000000000a3";
const SETTINGS = { bank_name: "PremiumTrust Bank", link: "https://accountopening.premiumtrustbank.com/", referral_code: "000300274", min_deposit: 2000, keep_days: 0, payout_days: 7, milestones: [{ rule: "opened_funded", label: "Account opened and funded", amount: 1500 }] };
const ECO = { ...require("../utils/bankTemplate").PRESETS.ecobank, link: "https://ecobank.example/open", referral_code: "ECO123" };
const bankTask = (over = {}) => ({
  _id: TASK, category: "Bank Account Opening & App Download (Special)", countries: [], admin_approval_status: "approved", status: true,
  completion_status: "Active", is_archived: false, slots: { max: 500, used: 3 }, workflow: bank.workflow(), bank: bank.clean(SETTINGS), exceptions: {},
  toObject() { return this; }, ...over,
});
const entry = (over = {}) => ({ customer_name: "Chiamaka Eze", account_last4: "4821", screenshot: "s.png", consent: "true", ...over });

beforeEach(() => { jest.clearAllMocks(); tasks._notifyAdvertiserTaskStarted = jest.fn(); });

describe("template settings and brief", () => {
  test("settings are checked", () => {
    expect(() => bank.clean({ ...SETTINGS, link: "http://phish.example" })).toThrow("official sign-up link");
    expect(() => bank.clean({ ...SETTINGS, referral_code: "<b>" })).toThrow("referral code");
    expect(() => bank.clean({ ...SETTINGS, milestones: [{ rule: "opened", amount: 0 }] })).toThrow("how much workers earn");
    expect(() => bank.clean({ ...SETTINGS, milestones: [{ rule: "funded_later", amount: 300 }] })).toThrow("needs an \"Opened and funded\"");
    expect(bank.clean({ ...SETTINGS, referral_code: "" }).referral_code).toBe("");
    expect(bank.clean({ ...SETTINGS, payout_days: 999 }).payout_days).toBe(60);
  });
  test("brief: one entry per customer, customers do every step themselves, no secrets", () => {
    const b = bank.brief(bank.clean(SETTINGS));
    expect(b.description).toContain("one entry for every customer");
    expect(b.description).toContain("₦1,500");
    expect(b.instructions).toContain("own phone");
    expect(b.instructions).toContain("Never type a customer's BVN");
    expect(b.instructions).toContain("₦2,000");
  });
  test("workflow: repeats allowed, staff review, consent required", () => {
    const w = bank.workflow();
    expect(w.repeat).toBe("multi"); expect(w.review).toBe("Platform");
    expect(w.proof.map((f) => f.key)).toEqual(["customer_name", "account_last4", "screenshot", "consent"]);
  });
});

describe("entries", () => {
  test("names match regardless of order, case and punctuation", () => {
    expect(bank.claimKey("EZE, Chiamaka", "0123454821")).toBe(bank.claimKey("chiamaka eze", "4821"));
  });
  test("an entry needs a full name, exactly 4 digits and consent", () => {
    expect(bank.checkEntry(entry({ customer_name: "Chiamaka" }))).toMatch("full name");
    expect(bank.checkEntry(entry({ account_last4: "12345" }))).toMatch("last 4 digits");
    expect(bank.checkEntry(entry({ consent: "" }))).toMatch("Confirm the customer");
    expect(bank.checkEntry(entry())).toBe("");
  });
  test("the same customer account can't be sent twice, even by another worker", async () => {
    M.taskProofModel.findById.mockResolvedValue({ _id: "p2", user_id: ME, task_id: TASK, submission_progress: "STARTED", approval_status: "pending" });
    M.taskModel.findById.mockResolvedValue(bankTask());
    M.taskProofModel.findOne.mockResolvedValue({ _id: "p1" });
    await expect(proofs.update({ id: "p2", src: entry({ customer_name: "eze chiamaka" }), user: { _id: ME, type: "User" } })).rejects.toThrow("already been sent");
    const q = M.taskProofModel.findOne.mock.calls.at(-1)[0];
    expect(q.identifiers).toBe(bank.claimKey("Chiamaka Eze", "4821"));
    expect(q.approval_status.$nin).toEqual(["expired", "rejected"]);
  });
  test("a new entry is accepted", async () => {
    M.taskProofModel.findById.mockResolvedValue({ _id: "p2", user_id: ME, task_id: TASK, submission_progress: "STARTED", approval_status: "pending" });
    M.taskModel.findById.mockResolvedValue(bankTask());
    M.taskProofModel.findOne.mockResolvedValue(null);
    M.taskProofModel.findOneAndUpdate.mockResolvedValue({ _id: "p2", src: entry() });
    await proofs.update({ id: "p2", src: entry(), user: { _id: ME, type: "User" } });
    const set = M.taskProofModel.findOneAndUpdate.mock.calls[0][1].$set;
    expect(set.identifiers).toContain(bank.claimKey("Chiamaka Eze", "4821"));
  });
});

describe("starting the next customer", () => {
  test("entries waiting for the bank don't block a new one", async () => {
    M.userModel.findById.mockResolvedValue({ _id: ME, country: "Nigeria", kyc: { is_approved: true }, qualifications: [] });
    M.taskModel.findById.mockResolvedValue(bankTask());
    M.taskProofModel.aggregate.mockResolvedValue([]);
    // latest attempt: sent and waiting; no unsent attempt open
    M.taskProofModel.findOne.mockImplementation((q) => chain(q && q.submission_progress === "STARTED" ? null : { _id: "p1", approval_status: "pending", submission_progress: "UPLOADED_PROOF" }));
    M.taskProofModel.countDocuments.mockResolvedValue(3);
    M.taskModel.findOneAndUpdate.mockResolvedValue({ slots: { used: 4, max: 500 } });
    M.taskProofModel.create.mockImplementation(async (d) => ({ ...d, _id: "p9", toObject() { return this; } }));
    const out = await tasks.start({ task_id: TASK, user_id: ME });
    expect(out._id).toBe("p9");
  });
  test("at most 50 entries may wait at once", async () => {
    M.userModel.findById.mockResolvedValue({ _id: ME, country: "Nigeria", kyc: { is_approved: true }, qualifications: [] });
    M.taskModel.findById.mockResolvedValue(bankTask());
    M.taskProofModel.aggregate.mockResolvedValue([]);
    M.taskProofModel.findOne.mockImplementation(() => chain(null));
    M.taskProofModel.countDocuments.mockResolvedValue(50);
    await expect(tasks.start({ task_id: TASK, user_id: ME })).rejects.toThrow("50 entries waiting");
  });
});

describe("Ecobank milestones", () => {
  const eco = () => bank.clean(ECO);
  test("preset: ₦500 opened and funded, ₦150 card, paid monthly", () => {
    const b = eco();
    expect(b.milestones.map((m) => [m.rule, m.amount])).toEqual([["opened_funded", 500], ["flag", 150]]);
    expect(b.schedule).toBe("monthly");
    expect(bank.maxPerEntry(b)).toBe(650);
    const t = bank.brief(b);
    expect(t.description).toContain("₦500 for each account opened and funded with at least ₦2,000");
    expect(t.description).not.toContain("₦300");
    expect(t.description).toContain("₦150 extra for: Debit card issued");
    expect(t.title).toBe("Help customers open an Ecobank account");
    expect(t.description).toContain("first week of the following month");
  });
  const E = (id, name, d4, paid = {}) => ({ id, customer_name: name, account_last4: d4, paid });
  const R = (name, acct, deposit, opened, card) => ({ name, account: acct, deposit, opened, flags: { card } });
  test("funded = ₦500 in the month it is funded, whenever it was opened; card = ₦150; nothing twice", () => {
    const b = eco();
    const r = bank.compare([
      E("a", "Chiamaka Eze", "4821"),
      E("b", "Tunde Bakare", "1100"),
      E("c", "Musa Bello", "3030"),
      E("d", "Kemi Lawal", "5512", { opened_funded: true }),
      E("e", "Bola Ade", "9090", { opened_funded: true, card: true }),
    ], [
      R("EZE CHIAMAKA", "0123454821", "2,000.00", "03/12/2026", "Yes"),
      R("Bakare Tunde", "9999991100", "5000", "2026-11-20", ""),
      R("Bello Musa", "2222223030", "500", "05/12/2026", ""),
      R("Lawal Kemi", "1111115512", "2000", "02/11/2026", "Issued"),
      R("Ade Bola", "3333339090", "2000", "01/11/2026", "Yes"),
    ], b, { month: "2026-12" });
    const by = Object.fromEntries(r.entries.map((e) => [e.id, [e.status, e.due.map((m) => m.key)]]));
    expect(by.a).toEqual(["pay", ["opened_funded", "card"]]);
    expect(by.b).toEqual(["pay", ["opened_funded"]]);
    expect(by.c).toEqual(["not_funded", []]);
    expect(by.d).toEqual(["pay", ["card"]]);
    expect(by.e).toEqual(["nothing_new", []]);
  });
  test("a provider with a separate later-funding step pays that instead of the main step", () => {
    const b = bank.clean({ ...ECO, milestones: [...ECO.milestones.slice(0, 1), { key: "funded_later", rule: "funded_later", label: "Opened earlier, funded this month", amount: 300 }, ...ECO.milestones.slice(1)] });
    const r = bank.compare([E("b", "Tunde Bakare", "1100")], [R("Bakare Tunde", "9999991100", "5000", "2026-11-20", "")], b, { month: "2026-12" });
    expect(r.entries[0].due.map((m) => [m.key, m.amount])).toEqual([["funded_later", 300]]);
  });
  test("report dates are read day-first, as Nigerian banks write them", () => {
    expect(bank.monthOf("03/12/2026")).toBe("2026-12");
    expect(bank.monthOf("2026-11-20")).toBe("2026-11");
    expect(bank.monthOf("")).toBe(null);
  });
});

describe("matching the provider's report", () => {
  const waiting = [
    { _id: "e1", user_id: ME, approval_status: "pending", src: { customer_name: "Chiamaka Eze", account_last4: "4821" } },
    { _id: "e2", user_id: ME, approval_status: "pending", src: { customer_name: "Tunde Bakare", account_last4: "1100" } },
    { _id: "e3", user_id: ME, approval_status: "pending", src: { customer_name: "Ngozi Adaeze Obi", account_last4: "7777" } },
    { _id: "e4", user_id: ME, approval_status: "approved", src: { customer_name: "Musa Bello", account_last4: "3030" }, milestones: { opened_funded: { amount: 500 } } },
  ];
  const report = [
    { name: "EZE CHIAMAKA", account: "0123454821", deposit: "2,000.00", opened: "03/12/2026", flags: { card: "yes" } },
    { name: "Obi Ngozi", account: "9988777777", deposit: "5000", opened: "04/12/2026", flags: { card: "" } },
    { name: "Bello Musa", account: "2222223030", deposit: "2500", opened: "01/12/2026", flags: { card: "Issued" } },
    { name: "Someone Else", account: "1234567890" },
  ];
  const setup = () => {
    M.taskModel.findById.mockReturnValue(chain(bankTask({ title: "Help customers open an Ecobank account", bank: bank.clean(ECO), reward: { amount_per_worker: 650 } })));
    M.taskProofModel.find.mockReturnValue(chain(waiting));
    M.userModel.find.mockReturnValue(chain([{ _id: ME, first_name: "Ada", last_name: "Okafor" }]));
  };
  test("preview lists what each entry is due, with totals", async () => {
    setup();
    const p = await match.preview(TASK, report, { month: "2026-12" });
    const st = Object.fromEntries(p.entries.map((e) => [e.id, [e.status, e.due.map((m) => m.key)]]));
    expect(st).toEqual({ e1: ["pay", ["opened_funded", "card"]], e2: ["not_found", []], e3: ["check", ["opened_funded"]], e4: ["pay", ["card"]] });
    expect(p.summary).toMatchObject({ entries: 4, pay: 2, check: 1, not_found: 1, unclaimed: 1, amount_confirmed: 800, amount_close: 500 });
  });
  test("apply pays each due milestone once, exact matches and ticked close matches only", async () => {
    setup();
    const pay = { processMilestonePayout: jest.fn(async () => ({ paid: true })) };
    const out = await match.apply(TASK, report, { month: "2026-12", approve_ids: ["e3", "e2"] }, pay);
    const calls = (pay.processMilestonePayout.mock.calls as unknown as Array<[{ _id: unknown }, unknown, { key: string; amount: number }]>).map((c) => `${String(c[0]._id)}:${c[2].key}:${c[2].amount}`).sort();
    expect(calls).toEqual(["e1:card:150", "e1:opened_funded:500", "e3:opened_funded:500", "e4:card:150"]);
    expect(out).toMatchObject({ payments: 4, amount: 1300 });
  });
  test("a bad month or an empty report is refused; only account opening tasks", async () => {
    await expect(match.preview(TASK, report, { month: "Dec" })).rejects.toThrow("month the report covers");
    M.taskModel.findById.mockReturnValue(chain({ _id: TASK, title: "x" }));
    await expect(match.preview(TASK, report)).rejects.toThrow("isn't an account opening task");
    setup();
    await expect(match.preview(TASK, [])).rejects.toThrow("no rows");
  });
  test("matching needs the reviewer permission", () => {
    expect(roles.required("POST", `/api/v1/tasks/${TASK}/bank-match/apply/admins`)).toBe("tasks.review");
    expect(roles.can("Support", "tasks.review")).toBe(false);
  });
});

describe("milestone payout", () => {
  const payments = jest.requireActual("../services/payments");
  test("is skipped when the milestone was already paid (claim fails), so nothing is paid twice", async () => {
    const session = { withTransaction: async (fn) => fn(), endSession: jest.fn() };
    jest.spyOn(require("mongoose"), "startSession").mockResolvedValue(session);
    M.taskProofModel.findOneAndUpdate.mockResolvedValue(null);
    const out = await payments.processMilestonePayout({ _id: "e1", task_id: TASK, user_id: ME }, bankTask(), { key: "card", label: "Debit card issued", amount: 150 });
    expect(out.paid).toBe(false);
    expect(M.walletModel.findOneAndUpdate).not.toHaveBeenCalled();
    const claim = M.taskProofModel.findOneAndUpdate.mock.calls[0][0];
    expect(claim["milestones.card"]).toEqual({ $exists: false });
  });
  test("pays from the platform wallet with a unique reference and marks the entry approved", async () => {
    const session = { withTransaction: async (fn) => fn(), endSession: jest.fn() };
    jest.spyOn(require("mongoose"), "startSession").mockResolvedValue(session);
    M.taskProofModel.findOneAndUpdate.mockResolvedValue({ _id: "e1", approval_status: "pending" });
    M.walletModel.findOneAndUpdate.mockResolvedValueOnce({ balance: 1000 }).mockResolvedValueOnce({});
    M.transactionModel.create.mockResolvedValue([]);
    M.taskModel.findByIdAndUpdate.mockResolvedValue({});
    M.taskProofModel.updateOne.mockResolvedValue({});
    const out = await payments.processMilestonePayout({ _id: "e1", task_id: TASK, user_id: ME, approval_status: "pending" }, bankTask({ bank: bank.clean(ECO) }), { key: "opened_funded", label: "Account opened and funded", amount: 500 }, { month: "2026-12" });
    expect(out.paid).toBe(true);
    expect(M.walletModel.findOneAndUpdate.mock.calls[0][0]).toEqual({ account: "Admin", balance: { $gte: 500 } });
    const refs = M.transactionModel.create.mock.calls[0][0].map((t) => t.reference);
    expect(refs).toEqual(["ADMIN-MILESTONE-e1-opened_funded", "MILESTONE-e1-opened_funded"]);
    expect(M.taskProofModel.updateOne.mock.calls[0][1].$set.approval_status).toBe("approved");
  });
  test("stops when the platform wallet can't cover it", async () => {
    const session = { withTransaction: async (fn) => fn(), endSession: jest.fn() };
    jest.spyOn(require("mongoose"), "startSession").mockResolvedValue(session);
    M.taskProofModel.findOneAndUpdate.mockResolvedValue({ _id: "e1", approval_status: "pending" });
    M.walletModel.findOneAndUpdate.mockResolvedValue(null);
    await expect(payments.processMilestonePayout({ _id: "e1", task_id: TASK, user_id: ME }, bankTask(), { key: "card", label: "Card", amount: 150 })).rejects.toThrow("doesn't have enough money");
  });
});

describe("account opening entries can't be approved one by one", () => {
  test("the review path refuses approval, so nothing is paid", async () => {
    const m = require("../models");
    const pay = require("../services/payments");
    pay.processTaskPayout.mockClear();
    m.taskProofModel.findById.mockResolvedValue({ _id: "p1", task_id: "t1", user_id: "u1", approval_status: "pending", submission_progress: "UPLOADED_PROOF" });
    m.taskModel.findById.mockResolvedValue({ _id: "t1", advertiser_id: "a1", bank: { template: "bank_account" } });
    m.taskProofModel.findOneAndUpdate.mockClear();
    const svc = require("../services/taskProof");
    await expect(svc.update({ id: "p1", approval_status: "approved", user: { type: "system" } })).rejects.toThrow(/provider's report/);
    expect(m.taskProofModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(pay.processTaskPayout).not.toHaveBeenCalled();
  });
});
