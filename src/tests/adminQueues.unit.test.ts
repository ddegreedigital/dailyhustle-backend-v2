/**
 * 26 Dec 2026: one count of everything waiting for staff, so nothing a worker
 * or employer sends sits unseen. Each role sees only the queues it can act on.
 */
const counts: Record<string, unknown> = {};
const mk = (name: string) => ({
  countDocuments: jest.fn(async () => (counts[name] instanceof Error ? Promise.reject(counts[name]) : counts[name] ?? 0)),
});
jest.mock("../models", () => new Proxy({} as Record<string, unknown>, { get: (t, k: string) => (t[k] = t[k] || mk(k)) }));
const aq = require("../services/adminQueues");
const M = require("../models");

beforeEach(() => {
  for (const k of Object.keys(counts)) delete counts[k];
});

test("Super Admin sees every queue, with the total", async () => {
  counts.conversationModel = 2;
  counts.creativeEntryModel = 1;
  counts.ugcJobModel = 3;
  counts.unmatchedDepositModel = 1;
  const r = await aq.forRole("Super Admin");
  const by = Object.fromEntries(r.queues.map((q: { key: string; count: number }) => [q.key, q.count]));
  expect(r.queues.length).toBe(aq.QUEUES.length);
  expect(by).toMatchObject({ messages: 2, misuse: 1, ugc_disputes: 3, unmatched: 1 });
  expect(r.total).toBeGreaterThanOrEqual(7);
});

test("each role only sees what it can act on", async () => {
  const keys = async (role: string) => (await aq.forRole(role)).queues.map((q: { key: string }) => q.key);
  const fin = await keys("Finance");
  expect(fin).toEqual(expect.arrayContaining(["unmatched", "employer_withdrawals", "invoice_payments", "stuck_withdrawals", "special_approvals", "wallet_records"]));
  expect(fin).not.toContain("appeals");
  expect(fin).not.toContain("kyc");
  expect(fin).not.toContain("misuse");
  expect(fin).not.toContain("messages");
  const rev = await keys("Reviewer");
  expect(rev).toEqual(expect.arrayContaining(["campaigns", "appeals", "held_payouts"]));
  expect(rev).not.toContain("unmatched");
  expect(rev).not.toContain("data_requests");
  expect(rev).not.toContain("misuse");
  const adm = await keys("Admin");
  expect(adm).toEqual(expect.arrayContaining(["misuse", "ugc_disputes", "messages"]));
  const sup = await keys("Support");
  expect(sup).toEqual(expect.arrayContaining(["messages", "kyc", "data_requests", "appeals"]));
  expect(sup).not.toContain("employer_withdrawals");
});

test("a queue that can't be counted is left out, never shown as zero", async () => {
  counts.ugcJobModel = new Error("db down");
  const r = await aq.forRole("Super Admin");
  expect(r.queues.find((q: { key: string }) => q.key === "ugc_disputes")).toBeUndefined();
  expect(r.queues.length).toBe(aq.QUEUES.length - 1);
});

test("counts what is really waiting (open messages with unread staff replies; open misuse reports)", async () => {
  await aq.forRole("Super Admin");
  expect(M.conversationModel.countDocuments).toHaveBeenCalledWith({ status: "open", unread_staff: { $gt: 0 } });
  expect(M.creativeEntryModel.countDocuments).toHaveBeenCalledWith({ "misuse.status": "open" });
  expect(M.unmatchedDepositModel.countDocuments).toHaveBeenCalledWith({ status: "open" });
});

test("each queue's permission is the one its action needs", () => {
  const roles = require("../utils/adminRoles");
  const action: Record<string, [string, string]> = {
    messages: ["POST", "/api/v1/admin/conversations/x/messages"],
    misuse: ["POST", "/api/v1/tasks/x/creative/misuse/admins"],
    ugc_disputes: ["POST", "/api/v1/tasks/x/ugc/dispute/admins"],
    held_payouts: ["POST", "/api/v1/admin/held-payouts/release"],
    unmatched: ["POST", "/api/v1/admin/funding/unmatched/x/match"],
  };
  for (const [k, [m, u]] of Object.entries(action)) {
    expect(aq.QUEUES.find((q: { key: string; perm: string }) => q.key === k).perm).toBe(roles.required(m, u));
  }
});

test("every queue links to a real admin page", () => {
  const pages = ["/support", "/tasks", "/appeals", "/kyc", "/misuse-reports", "/ugc-disputes", "/approvals", "/held-payouts", "/funding", "/withdrawals", "/data-requests"];
  aq.QUEUES.forEach((q: { path: string }) => expect(pages).toContain(q.path));
});

test("the admin route needs only view (counts, no personal data)", () => {
  expect(require("../utils/adminRoles").required("GET", "/api/v1/admin/queues")).toBe("view");
});
