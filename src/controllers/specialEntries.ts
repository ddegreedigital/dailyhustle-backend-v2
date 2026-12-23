/** Special Tasks: workers send many entries; staff review them by worker. */
const TaskService = require("../services/tasks");
const { sendResponse } = require("../utils/helpers");
const { asyncControllerWrapper: w } = require("../utils/wrappers");

const me = (req: any) => req.user.currentUser;

module.exports = {
  submit: w(async (req: any, res: any) => {
    const r = await TaskService.submitEntries({ task_id: req.params.id, user_id: me(req)._id, entries: req.body && req.body.entries });
    const msg = r.failed.length ? `${r.sent} ${r.sent === 1 ? "entry" : "entries"} sent; ${r.failed.length} not sent.` : `${r.sent} ${r.sent === 1 ? "entry" : "entries"} sent for review.`;
    sendResponse(r.sent ? 201 : 400, msg, r)(req, res);
  }),
  mine: w(async (req: any, res: any) => sendResponse(200, "Successfully.", await TaskService.myEntries({ task_id: req.params.id, user_id: me(req)._id }))(req, res)),
  staffList: w(async (req: any, res: any) => sendResponse(200, "Successfully.", await TaskService.specialEntries({ task_id: req.params.id, status: req.query.status }))(req, res)),
  staffDecide: w(async (req: any, res: any) => {
    const b = req.body || {};
    const r = await TaskService.decideEntries({ task_id: req.params.id, ids: b.ids, decision: b.decision, reason: b.reason, admin_id: me(req)._id });
    sendResponse(200, `${r.decided} ${r.decided === 1 ? "entry" : "entries"} updated.${r.failed.length ? ` ${r.failed.length} couldn't be changed.` : ""}`, r)(req, res);
  }),
  /** Pay held entries now. */
  staffRelease: w(async (req: any, res: any) => {
    const b = req.body || {};
    const r = await require("../services/payoutHold").release({ task_id: req.params.id, ids: b.ids });
    try { require("../services/trails").create(req, "Special Tasks", "Released held payouts", { task_id: req.params.id, paid: r.paid }); } catch { /* audit must not block */ }
    sendResponse(200, `${r.paid} ${r.paid === 1 ? "payout" : "payouts"} paid.${r.failed.length ? ` ${r.failed.length} couldn't be paid.` : ""}`, r)(req, res);
  }),
  /** Stop held payouts: the entries become rejected with a reason. */
  staffStop: w(async (req: any, res: any) => {
    const b = req.body || {};
    const r = await require("../services/payoutHold").stop({ task_id: req.params.id, ids: b.ids, reason: b.reason }, me(req));
    try { require("../services/trails").create(req, "Special Tasks", "Stopped held payouts", { task_id: req.params.id, stopped: r.stopped, reason: b.reason }); } catch { /* audit must not block */ }
    sendResponse(200, `${r.stopped} ${r.stopped === 1 ? "payout" : "payouts"} stopped. Nothing was paid for ${r.stopped === 1 ? "it" : "them"}.`, r)(req, res);
  }),
};
