/**
 * Account opening tasks: compare entries with the provider's report and pay
 * the milestones it confirms (opened, funded, card issued and so on).
 *
 * Staff upload one report per month (the admin app reads the file and sends
 * rows of { name, account, deposit?, opened?, flags }). Preview shows what
 * would be paid; apply pays exact matches, plus any close matches a person
 * ticked, one payment per milestone per entry. Nothing the report doesn't
 * confirm is ever paid, and nothing is paid twice.
 */
const { taskModel, taskProofModel, userModel } = require("../models");
const { AppError } = require("../middleware/error");
const bank = require("../utils/bankTemplate");
const logger = require("../logger");

const MAX_ROWS = 20000;
const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ""));

const cleanRows = (rows, flagKeys) => {
  if (!Array.isArray(rows) || !rows.length) throw new AppError(400, "The report has no rows. Check the file and the columns you chose.");
  if (rows.length > MAX_ROWS) throw new AppError(400, `The report has more than ${MAX_ROWS.toLocaleString()} rows. Split it into smaller files.`);
  const str = (v, n) => (v === null || typeof v === "undefined" ? "" : String(v).slice(0, n));
  return rows.map((r) => ({
    name: str(r && r.name, 200), account: str(r && r.account, 40), deposit: str(r && r.deposit, 30), opened: str(r && r.opened, 40),
    flags: Object.fromEntries(flagKeys.map((k) => [k, str(r && r.flags && r.flags[k], 40)])),
  }));
};

const load = async (taskId) => {
  const task = await taskModel.findById(taskId).select("title bank reward category advertiser_id");
  if (!task || !task.bank || task.bank.template !== bank.KEY) throw new AppError(404, "This task isn't an account opening task.");
  if (task.bank.settled_at) throw new AppError(400, "This campaign is settled; its unused money went back to the employer, so no more entries can be paid.");
  if (!Array.isArray(task.bank.milestones) || !task.bank.milestones.length) {
    // Tasks made before milestones: one payment when opened and funded.
    task.bank.milestones = [{ key: "opened_funded", rule: task.bank.min_deposit > 0 ? "opened_funded" : "opened", label: "Account opened and funded", amount: (task.reward && task.reward.amount_per_worker) || 0 }];
  }
  const proofs = await taskProofModel.find({ task_id: taskId, submission_progress: "UPLOADED_PROOF", approval_status: { $in: ["pending", "approved"] }, is_archived: { $ne: true } })
    .select("_id user_id src date_submitted approval_status milestones").lean();
  const users = await userModel.find({ _id: { $in: [...new Set(proofs.map((p) => String(p.user_id)))] } }).select("first_name last_name username").lean();
  const who = Object.fromEntries(users.map((u) => [String(u._id), [u.first_name, u.last_name].filter(Boolean).join(" ") || u.username || "Worker"]));
  const entries = proofs.map((p) => ({
    id: String(p._id), user_id: String(p.user_id), worker: who[String(p.user_id)] || "Worker", approval_status: p.approval_status,
    customer_name: (p.src && p.src.customer_name) || "", account_last4: (p.src && p.src.account_last4) || "", sent: p.date_submitted,
    paid: Object.fromEntries(Object.keys(p.milestones || {}).map((k) => [k, true])),
  }));
  return { task, entries };
};

const preview = async (taskId, rows, { month }: { month?: string } = {}) => {
  if (month && !isMonth(month)) throw new AppError(400, "Choose the month the report covers.");
  const { task, entries } = await load(taskId);
  const ms = task.bank.milestones;
  const r = bank.compare(entries, cleanRows(rows, ms.filter((m) => m.rule === "flag").map((m) => m.key)), task.bank, { month });
  const count = (s) => r.entries.filter((e) => e.status === s).length;
  const sum = (list) => list.reduce((a, e) => a + e.due.reduce((b, m) => b + m.amount, 0), 0);
  return {
    task: { id: String(task._id), title: task.title, bank_name: task.bank.bank_name, schedule: task.bank.schedule, milestones: ms.map((m) => ({ key: m.key, rule: m.rule, label: m.label, amount: m.amount })) },
    month: month || null,
    summary: {
      entries: entries.length, pay: count("pay"), check: count("check"), not_funded: count("not_funded"), nothing_new: count("nothing_new"), not_found: count("not_found"), unclaimed: r.unclaimed.length,
      amount_confirmed: sum(r.entries.filter((e) => e.status === "pay")), amount_close: sum(r.entries.filter((e) => e.status === "check")),
    },
    entries: r.entries.map((e) => ({ id: e.id, worker: e.worker, approval_status: e.approval_status, customer_name: e.customer_name, account_last4: e.account_last4, sent: e.sent, status: e.status, bank_name: e.bank_name, deposit: e.deposit, opened_month: e.opened_month, already_paid: Object.keys(e.paid || {}), due: e.due.map((m) => ({ key: m.key, label: m.label, amount: m.amount })) })),
    unclaimed: r.unclaimed.slice(0, 500),
  };
};

/**
 * Pay the milestones due on exact matches, plus close matches listed in
 * approve_ids. Recomputes on the server, so only what the report supports is
 * paid.
 */
const apply = async (taskId, rows, { month, approve_ids = [] }: { month?: string; approve_ids?: unknown[] } = {}, paymentService) => {
  const p = await preview(taskId, rows, { month });
  const { task } = await load(taskId);
  const extra = new Set((Array.isArray(approve_ids) ? approve_ids : []).map(String));
  const proofs = await taskProofModel.find({ _id: { $in: p.entries.map((e) => e.id) } }).select("_id task_id user_id approval_status").lean();
  const byId = new Map(proofs.map((x) => [String(x._id), x]));
  let payments = 0, amount = 0;
  const failed = [];
  for (const e of p.entries.filter((x) => x.status === "pay" || (x.status === "check" && extra.has(x.id)))) {
    for (const m of e.due) {
      try {
        const doc = byId.get(e.id) as { approval_status?: string };
        const out = await paymentService.processMilestonePayout(doc, task, m, { month: month || null });
        if (out.paid) { payments++; amount += m.amount; doc.approval_status = "approved"; }
      } catch (err) {
        logger.error(err);
        failed.push({ id: e.id, milestone: m.key, reason: err.message });
        if (/doesn't have enough money/.test(err.message)) return { payments, amount, failed, stopped: err.message, summary: p.summary };
      }
    }
  }
  await taskModel.updateOne({ _id: taskId }, { $set: { "bank.last_match_at": new Date() } });
  return { payments, amount, failed, summary: p.summary };
};

/** Employers may match reports only on their own Account Opening campaigns. */
const assertOwner = async (taskId, advertiserId) => {
  const t = await taskModel.findById(taskId).select("advertiser_id bank").lean();
  if (!t || !t.bank || !t.bank.by_employer || String(t.advertiser_id) !== String(advertiserId)) throw new AppError(404, "Campaign not found.");
};

module.exports = { preview, apply, assertOwner, MAX_ROWS };
