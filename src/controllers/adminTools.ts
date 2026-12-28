/** Phase 5 admin tools: staff, Platform builder, legal library, exports, message log, ledger. */
const staff = require("../services/staff");
const rolesStore = require("../services/adminRolesStore");
const catalog = require("../services/platformCatalog");
const legal = require("../services/legal");
const exportsSvc = require("../services/exports");
const ledger = require("../services/ledger");
const messages = require("../services/messageLog");
const trailService = require("../services/trails");
const { sendResponse } = require("../utils/helpers");
const { asyncControllerWrapper } = require("../utils/wrappers");

const me = (req: any) => req.user.currentUser;
const ok = (msg = "Successfully.") => (data: any) => (req: any, res: any) => sendResponse(200, msg, data)(req, res);
const audit = (req: any, resource: string, action: string, meta?: any) => {
  try { Promise.resolve(trailService.create(req, resource, action, meta)).catch(() => null); } catch { /* ignore */ }
};

module.exports = {
  me: asyncControllerWrapper(async (req: any, res: any) => ok()(staff.me(me(req)))(req, res)),
  queues: asyncControllerWrapper(async (req: any, res: any) => ok()(await require("../services/adminQueues").forRole(me(req).role))(req, res)),

  staffList: asyncControllerWrapper(async (req: any, res: any) => ok()(await staff.list())(req, res)),
  staffInvite: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await staff.invite(req.body || {}, me(req));
    audit(req, "Staff", "Invite", { email: data.email, role: data.role });
    ok("Invitation sent.")(data)(req, res);
  }),
  staffRole: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await staff.changeRole({ id: req.params.id, role: req.body && req.body.role }, me(req));
    audit(req, "Staff", "Change role", { staff_id: req.params.id, role: data.role });
    ok("Role changed.")(data)(req, res);
  }),
  staffStatus: asyncControllerWrapper(async (req: any, res: any) => {
    const active = Boolean(req.body && req.body.active);
    const data = await staff.setStatus({ id: req.params.id, active }, me(req));
    audit(req, "Staff", active ? "Reactivate" : "Suspend", { staff_id: req.params.id });
    ok(active ? "Reactivated." : "Suspended.")(data)(req, res);
  }),
  staffRemove: asyncControllerWrapper(async (req, res) => {
    const data = await staff.remove({ id: req.params.id }, me(req));
    audit(req, "Staff", "Remove", { staff_id: req.params.id });
    ok("Removed.")(data)(req, res);
  }),

  fundingList: asyncControllerWrapper(async (req, res) => ok()(await require("../services/platformFunding").list())(req, res)),
  fundingRecord: asyncControllerWrapper(async (req, res) => {
    const d = await require("../services/platformFunding").record(req.body || {}, me(req));
    if (d.kind === "revenue_transfer") {
      audit(req, "Platform wallet", "Recorded a revenue transfer", { id: d._id, amount: d.amount, bank_reference: d.bank_reference });
      return ok("Revenue transfer recorded. Another staff member must confirm it against the statement; then it comes off DailyHustle's wallet.")(d)(req, res);
    }
    const vat = d.kind === "vat_payment";
    audit(req, "Platform wallet", vat ? "Recorded a VAT payment" : "Recorded a deposit", { id: d._id, amount: d.amount, sent_to: d.sent_to, bank_reference: d.bank_reference, period: d.period });
    ok(vat ? "VAT payment recorded. Another staff member must confirm it against the receipt; then it comes off DailyHustle's wallet." : "Deposit recorded. Another staff member must confirm it against the statement before the wallet goes up.")({ id: d._id, status: d.status })(req, res);
  }),
  fundingDecide: asyncControllerWrapper(async (req, res) => {
    const d = await require("../services/platformFunding").decide({ id: req.params.id, decision: req.body && req.body.decision, reason: req.body && req.body.reason }, me(req));
    const vat = d.kind === "vat_payment";
    if (d.kind === "revenue_transfer") {
      audit(req, "Platform wallet", `${d.status === "confirmed" ? "Confirmed" : "Rejected"} a revenue transfer`, d);
      return ok(d.status === "confirmed" ? "Confirmed. The revenue transfer has come off DailyHustle's wallet." : "Rejected. The wallet is unchanged.")(d)(req, res);
    }
    audit(req, "Platform wallet", `${d.status === "confirmed" ? "Confirmed" : "Rejected"} a ${vat ? "VAT payment" : "deposit"}`, d);
    ok(d.status === "confirmed" ? (vat ? "Confirmed. The VAT payment has come off DailyHustle's wallet." : "Confirmed. DailyHustle's wallet has gone up.") : "Rejected. The wallet is unchanged.")(d)(req, res);
  }),
  // Admin wallet page: where the money is promised, what's free, DailyHustle's earnings, queued rewards, automatic deposits.
  platformWallet: asyncControllerWrapper(async (req, res) => {
    const pm = require("../services/platformMoney");
    const [position, statement, queued, funding] = await Promise.all([pm.position(), pm.statement(req.query || {}), pm.listQueued(), require("../services/platformFunding").list()]);
    ok()({ position, statement, queued, funding, dedicated_account: pm.dedicatedAccount(), transfer_charges: { small: pm.transferCharge(5000), medium: pm.transferCharge(50000), large: pm.transferCharge(50001) } })(req, res);
  }),
  platformTopup: asyncControllerWrapper(async (req, res) => {
    const d = await require("../services/platformMoney").startTopup({ amount: req.body && req.body.amount, callback_url: req.body && req.body.callback_url }, me(req));
    audit(req, "Platform wallet", "Started a Paystack top-up", { amount: d.amount, reference: d.reference });
    ok("Opening Paystack. The wallet goes up as soon as Paystack confirms the payment.")(d)(req, res);
  }),
  platformTopupVerify: asyncControllerWrapper(async (req, res) => {
    const { transactionModel } = require("../models");
    const t = await transactionModel.findOne({ reference: String(req.params.reference || ""), description: "platform_topup" });
    if (!t) return sendResponse(404, "Top-up not found.")(req, res);
    if (t.status === "pending") {
      const v = await require("../thirdParty/paystack").verifyTransaction(t.reference);
      if (v && v.data && v.data.status === "success") await require("../services/platformMoney").topupPaid(t, v.data);
    }
    const now = await transactionModel.findById(t._id).lean();
    ok(now.status === "success" ? "Paid. DailyHustle's wallet has gone up." : "Not paid yet.")({ reference: now.reference, status: now.status, amount: now.amount })(req, res);
  }),
  platformPayQueued: asyncControllerWrapper(async (req, res) => {
    const d = await require("../services/platformMoney").payQueued();
    audit(req, "Platform wallet", "Paid queued rewards", d);
    ok(d.paid ? `Paid ${d.paid} queued reward${d.paid === 1 ? "" : "s"}.` : "Nothing could be paid yet: DailyHustle's free money is too low.")(d)(req, res);
  }),
  platformCancelQueued: asyncControllerWrapper(async (req, res) => {
    const d = await require("../services/platformMoney").cancelQueued({ id: req.params.id, reason: req.body && req.body.reason }, me(req));
    audit(req, "Platform wallet", "Cancelled a queued reward", { id: req.params.id, reason: req.body && req.body.reason });
    ok("Cancelled. It won't be paid.")(d)(req, res);
  }),
  heldPayouts: asyncControllerWrapper(async (req, res) => ok()(await require("../services/payoutHold").listHeld())(req, res)),
  heldRelease: asyncControllerWrapper(async (req, res) => {
    const d = await require("../services/payoutHold").releaseAny({ ids: req.body && req.body.ids });
    audit(req, "Held payouts", "Paid early", d);
    ok(`Paid ${d.paid}.`)(d)(req, res);
  }),
  heldStop: asyncControllerWrapper(async (req, res) => {
    const d = await require("../services/payoutHold").stopAny({ ids: req.body && req.body.ids, reason: req.body && req.body.reason }, me(req));
    audit(req, "Held payouts", "Stopped (fraud or rule break)", { ...d, reason: req.body && req.body.reason });
    ok(`Stopped ${d.stopped}. Nothing was paid, and the places go back to the campaigns.`)(d)(req, res);
  }),
  vatSummary: asyncControllerWrapper(async (req, res) => ok()(await require("../services/vat").byMonth())(req, res)),
  reconcileRun: asyncControllerWrapper(async (req, res) => {
    const d = await require("../services/reconcile").run(req.body || {}, me(req));
    audit(req, "Ledger", "Ran a reconciliation", { status: d.status, difference: d.difference });
    ok(d.status === "matches" ? "Balances match." : d.status === "short" ? "Money is missing: real balances are below what DailyHustle owes." : "Real balances are above what DailyHustle owes.")(d)(req, res);
  }),
  reconcileHistory: asyncControllerWrapper(async (req, res) => ok()(await require("../services/reconcile").history())(req, res)),

  rolesList: asyncControllerWrapper(async (req: any, res: any) => ok()(await rolesStore.list())(req, res)),
  roleCreate: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await rolesStore.create(req.body || {}, me(req));
    audit(req, "Staff roles", "Create role", { role: data.name, permissions: data.permissions });
    ok(`Role "${data.name}" created.`)(data)(req, res);
  }),
  roleUpdate: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await rolesStore.update(String(req.params.name || ""), req.body || {}, me(req));
    audit(req, "Staff roles", "Change role", { role: data.name, was: data.before, permissions: data.permissions, staff_moved: data.moved });
    ok("Role saved. Staff with this role have the new access now.")(data)(req, res);
  }),
  roleRemove: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await rolesStore.remove(String(req.params.name || ""));
    audit(req, "Staff roles", "Delete role", { role: data.deleted });
    ok("Role deleted.")(data)(req, res);
  }),

  catalogList: asyncControllerWrapper(async (req: any, res: any) => ok()(await catalog.list())(req, res)),
  catalogSave: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await catalog.save({ ...(req.body || {}), category: req.params.category || (req.body && req.body.category) }, me(req));
    audit(req, "Platform builder", "Save", { category: data.category });
    ok("Saved. Live for new campaigns now.")(data)(req, res);
  }),
  catalogBulk: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await catalog.saveMany(req.body || {}, me(req));
    audit(req, "Prices", "Bulk change", { categories: data.saved, count: ((req.body && req.body.changes) || []).length });
    ok(`Saved. ${data.saved.length} campaign ${data.saved.length === 1 ? "type" : "types"} changed; live for new campaigns now.`)(data)(req, res);
  }),
  feesGet: asyncControllerWrapper(async (req: any, res: any) => ok()(await catalog.fees())(req, res)),
  feesSave: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await catalog.saveFees(req.body || {}, me(req));
    audit(req, "Prices", "Fees", { vat_pct: data.vat_pct, bundle_fee_2: data.bundle_fee_2, bundle_fee_3: data.bundle_fee_3 });
    ok("Fees saved. New campaigns and bundles use them now.")(data)(req, res);
  }),
  catalogReset: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await catalog.reset({ category: req.params.category });
    audit(req, "Platform builder", "Reset", { category: req.params.category });
    ok("Back to the built-in settings.")(data)(req, res);
  }),

  legalList: asyncControllerWrapper(async (req: any, res: any) => ok()(await legal.list())(req, res)),
  legalGet: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await legal.get({ slug: req.params.slug, version: req.query.version });
    if (req.query.download) {
      return res.status(200).attachment(`${data.slug}-v${data.version || 0}.md`).type("text/markdown").send(`# ${data.title}\n\nVersion ${data.version || 0}\n\n${data.body}`);
    }
    return ok()(data)(req, res);
  }),
  legalPublish: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await legal.publish({ ...(req.body || {}), slug: req.params.slug }, me(req));
    audit(req, "Policies", "Publish", data);
    ok(`Published as version ${data.version}.`)(data)(req, res);
  }),
  legalPublic: asyncControllerWrapper(async (req: any, res: any) => ok()(await legal.publicGet({ slug: req.params.slug }))(req, res)),

  exportKinds: asyncControllerWrapper(async (req: any, res: any) => ok()(exportsSvc.KINDS)(req, res)),
  exportRun: asyncControllerWrapper(async (req: any, res: any) => {
    const out = await exportsSvc.build({ kind: req.params.kind, from: req.query.from, to: req.query.to });
    audit(req, "Exports", "Download", { kind: req.params.kind, from: req.query.from, to: req.query.to, rows: out.count });
    res.status(200).attachment(out.filename).type("text/csv").send(out.csv);
  }),

  messages: asyncControllerWrapper(async (req: any, res: any) => ok()(await messages.list(req.query || {}))(req, res)),
  ledgerSummary: asyncControllerWrapper(async (req: any, res: any) => ok()(await ledger.summary(req.query || {}))(req, res)),
  ledgerEntries: asyncControllerWrapper(async (req: any, res: any) => ok()(await ledger.entries(req.query || {}))(req, res)),
};
