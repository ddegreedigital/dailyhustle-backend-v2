/** Phase 6 employer extras: billing, invoices, bank-transfer funding, API keys, bundles, public API. */
const billing = require("../services/billing");
const apiKeys = require("../services/apiKeys");
const bundles = require("../services/bundles");
const TaskService = require("../services/tasks");
const taskProofService = require("../services/taskProof");
const { taskModel } = require("../models");
const mongoose = require("mongoose");
const { AppError } = require("../middleware/error");
const { sendResponse } = require("../utils/helpers");
const { asyncControllerWrapper } = require("../utils/wrappers");

const me = (req: any) => req.user.currentUser;
const ok = (req: any, res: any, data: any, msg = "Successfully.", code = 200) => sendResponse(code, msg, data)(req, res);
const w = (fn: any) => asyncControllerWrapper(fn);

const PUBLIC_FIELDS = "title description category sub_category reward.amount_per_worker reward.amount slots admin_approval_status status closed_at countries audience bundle_id createdAt";

const ew = () => require("../services/employerWithdrawals");
const trail = (req: unknown, what: string, meta: Record<string, unknown>) => { try { Promise.resolve(require("../services/trails").create(req, "Wallet", what, meta)).catch(() => null); } catch { /* audit is best effort */ } };
const ea = () => require("../services/employerAccounts");

module.exports = {
  // The employer's own account number: bank transfers credit the wallet automatically.
  myAccountNumber: w(async (req: any, res: any) => ok(req, res, await ea().mine(me(req)._id))),
  createAccountNumber: w(async (req: any, res: any) => { const d = await ea().create(me(req)._id, me(req)); trail(req, "Created wallet account number", {}); ok(req, res, d, "Your account number is ready. Transfers to it are added to your wallet automatically."); }),
  requeryAccountNumber: w(async (req: any, res: any) => ok(req, res, await ea().requery(me(req)._id), "We've asked the bank to check again. If the money arrived, it will show within a few minutes.")),
  adminUnmatched: w(async (req: any, res: any) => ok(req, res, await ea().unmatched({ status: req.query.status || "open" }))),
  adminMatchUnmatched: w(async (req: any, res: any) => { const b = req.body || {}; const d = await ea().matchUnmatched({ id: req.params.id, advertiser_id: b.advertiser_id, confirm: Boolean(b.confirm) }, me(req)); trail(req, b.confirm ? "Confirmed unmatched deposit" : "Picked employer for unmatched deposit", { id: req.params.id }); ok(req, res, d, b.confirm ? "Confirmed. The employer's wallet has been credited." : "Saved. Another staff member must confirm before the wallet is credited."); }),
  adminReturnUnmatched: w(async (req: any, res: any) => { const d = await ea().markReturned({ id: req.params.id, note: req.body && req.body.note }, me(req)); trail(req, "Marked unmatched deposit as returned", { id: req.params.id }); ok(req, res, d, "Marked as returned."); }),
  // Employer withdrawals to their business bank account.
  withdrawSummary: w(async (req: any, res: any) => ok(req, res, await ew().summary(me(req)._id))),
  withdrawQuote: w(async (req: any, res: any) => ok(req, res, ew().feeFor(Number(req.query.amount) || 0))),
  payoutAccount: w(async (req: any, res: any) => { const d = await ew().setAccount(me(req)._id, req.body || {}); trail(req, "Set payout bank account", { last4: d.last4 }); ok(req, res, d, d.name_match ? "Bank account checked and saved." : "Saved. The account name doesn't match your company, so Finance checks each withdrawal first."); }),
  withdraw: w(async (req: any, res: any) => { const d = await ew().request(me(req)._id, req.body || {}, me(req)); trail(req, "Asked to withdraw", { amount: d.amount, status: d.status }); ok(req, res, d, d.message); }),
  adminEmployerWithdrawals: w(async (req: any, res: any) => ok(req, res, await ew().waiting())),
  adminDecideEmployerWithdrawal: w(async (req: any, res: any) => { const d = await ew().decide({ id: req.params.id, decision: req.body && req.body.decision, reason: req.body && req.body.reason }, me(req)); trail(req, "Employer withdrawal " + (d.status === "refused" ? "refused" : "approved"), { id: req.params.id }); ok(req, res, d, d.status === "refused" ? "Refused. The money is back in the employer's wallet." : "Approved and sent to Paystack."); }),
  companyAccount: w(async (req: any, res: any) => ok(req, res, await require("../services/platformFunding").companyAccount())),
  setCompanyAccount: w(async (req: any, res: any) => { const d = await require("../services/platformFunding").setCompanyAccount(req.body || {}, me(req)); trail(req, "Set company bank account", { last4: d && d.last4 }); ok(req, res, d, "Saved. For safety it can be used for payouts 24 hours from now."); }),
  getBilling: w(async (req: any, res: any) => ok(req, res, await billing.getBilling(me(req)._id))),
  updateBilling: w(async (req: any, res: any) => ok(req, res, await billing.updateBilling(me(req)._id, req.body || {}), "Billing details saved.")),
  documents: w(async (req: any, res: any) => ok(req, res, await billing.listDocuments(me(req)._id, req.query || {}))),
  document: w(async (req: any, res: any) => ok(req, res, await billing.getDocument(me(req)._id, req.params.id))),
  exportDocuments: w(async (req: any, res: any) => {
    const q = req.query || {};
    const opts = { advertiser_id: me(req)._id, from: q.from, to: q.to, kind: q.kind };
    if (q.format === "csv") { const out = await billing.exportCsv(opts); return res.status(200).attachment(out.filename).type("text/csv; charset=utf-8").send(out.csv); }
    return ok(req, res, await billing.exportRows(opts));
  }),
  requestTransfer: w(async (req: any, res: any) => ok(req, res, await billing.requestTransfer(me(req)._id, req.body || {}), "Invoice created. Pay into the account shown, using the reference.")),
  myTransfers: w(async (req: any, res: any) => ok(req, res, await billing.myTransfers(me(req)._id))),
  cancelTransfer: w(async (req: any, res: any) => ok(req, res, await billing.cancelTransfer(me(req)._id, req.params.id), "Cancelled.")),

  adminTransfers: w(async (req: any, res: any) => ok(req, res, await billing.allTransfers(req.query || {}))),
  adminConfirmTransfer: w(async (req: any, res: any) => {
    const d = await billing.confirmTransfer({ id: req.params.id, bank_reference: req.body && req.body.bank_reference, note: req.body && req.body.note }, me(req));
    try { Promise.resolve(require("../services/trails").create(req, "Funding", "Confirm bank transfer", { id: req.params.id, amount: d.amount })).catch(() => null); } catch { /* audit is best effort */ }
    ok(req, res, d, d.needs_second ? "First check recorded. Another staff member must confirm it with the same bank reference; then the wallet is credited." : "Confirmed. The employer's wallet has been credited.");
  }),

  listKeys: w(async (req: any, res: any) => ok(req, res, { keys: await apiKeys.list(me(req)._id), scopes: apiKeys.SCOPES })),
  createKey: w(async (req: any, res: any) => ok(req, res, await apiKeys.create(me(req)._id, req.body || {}, me(req).actor_id || me(req)._id), "Key created.", 201)),
  revokeKey: w(async (req: any, res: any) => ok(req, res, await apiKeys.revoke(me(req)._id, req.params.id), "Key revoked.")),

  bundle: w(async (req: any, res: any) => {
    const r = await bundles.launch({ advertiser_id: me(req)._id, items: req.body && req.body.items, ordered: Boolean(req.body && req.body.ordered === true), name: req.body && req.body.name }, me(req), req, TaskService);
    if ("undone" in r) return ok(req, res, r, `Nothing was launched: campaign ${r.failed[0].index + 1} couldn't be created (${r.failed[0].error}). The steps depend on each other, so the others were undone and refunded.`, 400);
    ok(req, res, r, r.failed.length ? `${r.created.length} of ${r.created.length + r.failed.length} campaigns created.` : "Bundle created. DailyHustle checks each campaign, then it goes live.", r.created.length ? 201 : 400);
  }),

  bundleList: w(async (req: any, res: any) => ok(req, res, await bundles.list(me(req)._id))),
  bundleSteps: w(async (req: any, res: any) => ok(req, res, await bundles.steps(req.params.bundleId, me(req)._id))),
  bundleStepsAdmin: w(async (req: any, res: any) => ok(req, res, await bundles.steps(req.params.bundleId))),

  apiCampaigns: w(async (req: any, res: any) => {
    const rows = await taskModel.find({ advertiser_id: me(req)._id, is_archived: false }).select(PUBLIC_FIELDS).sort({ createdAt: -1 }).limit(Math.min(100, Number(req.query.limit) || 50)).lean();
    ok(req, res, rows);
  }),
  apiCampaign: w(async (req: any, res: any) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw new AppError(404, "Campaign not found.");
    const t = await taskModel.findOne({ _id: req.params.id, advertiser_id: me(req)._id }).select(`${PUBLIC_FIELDS} instructions workflow`).lean();
    if (!t) throw new AppError(404, "Campaign not found.");
    ok(req, res, t);
  }),
  apiCreateCampaign: w(async (req: any, res: any) => {
    const doc = await TaskService.create({ ...(req.body || {}), advertiser_id: me(req)._id }, me(req), req);
    ok(req, res, { id: doc._id, status: "awaiting_admin_approval" }, "Campaign created and waiting for DailyHustle approval.", 201);
  }),
  apiSubmissions: w(async (req: any, res: any) => {
    if (!mongoose.isValidObjectId(req.params.id)) throw new AppError(404, "Campaign not found.");
    const owned = await taskModel.exists({ _id: req.params.id, advertiser_id: me(req)._id });
    if (!owned) throw new AppError(404, "Campaign not found.");
    const [row] = await TaskService.pendingSummary({ advertiser_id: me(req)._id, task_id: req.params.id, include_items: true });
    ok(req, res, { waiting: row ? row.items.map((p: any) => ({ id: p._id, sent: p.date_submitted || p.createdAt, proof: p.src, flags: p.flags })) : [], auto_approve_at: row && row.auto_approve_at });
  }),
  apiReview: w(async (req: any, res: any) => {
    const d = req.body || {};
    const map: Record<string, string> = { approve: "approved", reject: "rejected", resubmit: "resubmit" };
    if (!map[d.decision]) throw new AppError(400, "decision must be approve, reject or resubmit.");
    const r = await taskProofService.update({ id: req.params.id, approval_status: map[d.decision], rejection_reason: d.reason, user: { _id: me(req)._id, type: "Advertiser" } }, null, req);
    ok(req, res, { id: r._id, status: r.approval_status }, "Saved.");
  }),
};
