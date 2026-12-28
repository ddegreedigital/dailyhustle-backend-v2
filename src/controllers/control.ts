/**
 * Staff controls (accounts and campaigns) and direct messages.
 */
const ac = require("../services/accountControl");
const conv = require("../services/conversations");
const { sendResponse } = require("../utils/helpers");
const { asyncControllerWrapper } = require("../utils/wrappers");
const { AppError } = require("../middleware/error");

interface Req {
  params: Record<string, string>;
  body: Record<string, unknown>;
  query: Record<string, unknown>;
  user: { currentUser: { _id: unknown; type?: string; name?: string } };
}

type Res = Record<string, unknown>;

const send = (msg: string, data: unknown) => (req: Req, res: Res) => sendResponse(200, msg, data)(req, res);
const ACCOUNT: Record<string, (args: Record<string, unknown>) => Promise<unknown>> = {
  pause: ac.pause,
  suspend: ac.suspend,
  reinstate: ac.reinstate,
  delete: ac.remove,
};
const CAMPAIGN: Record<string, (args: Record<string, unknown>) => Promise<unknown>> = {
  pause: ac.pauseTask,
  resume: ac.resumeTask,
  stop: ac.stopTask,
  delete: ac.deleteTask,
};
const DONE: Record<string, string> = {
  pause: "Put on hold.",
  suspend: "Suspended.",
  reinstate: "Reinstated.",
  delete: "Deleted.",
  resume: "Resumed.",
  stop: "Stopped.",
};
const partyOf = (u: { type?: string }) => (String(u.type || "").toLowerCase() === "user" ? "worker" : "employer");

module.exports = {
  submission: asyncControllerWrapper(async (req: Req, res: Res) => send("Submission.", await require("../services/workerProfile").submission(req.params.id))(req, res)),
  account: asyncControllerWrapper(async (req: Req, res: Res) => {
    const fn = ACCOUNT[req.params.action];
    if (!fn) throw new AppError(404, "Unknown action.");
    const data = await fn({ kind: req.params.kind, id: req.params.id, reason: req.body.reason, confirm: req.body.confirm, admin: req.user.currentUser });
    send(DONE[req.params.action], data)(req, res);
  }),
  accountCheck: asyncControllerWrapper(async (req: Req, res: Res) => {
    const blockers = await ac.deleteBlockers(req.params.kind, req.params.id);
    send("Checked.", { can_delete: blockers.length === 0, blockers })(req, res);
  }),
  campaign: asyncControllerWrapper(async (req: Req, res: Res) => {
    const fn = CAMPAIGN[req.params.action];
    if (!fn) throw new AppError(404, "Unknown action.");
    const data = await fn({ id: req.params.id, reason: req.body.reason, confirm: req.body.confirm, admin: req.user.currentUser });
    send(DONE[req.params.action], data)(req, res);
  }),

  // Staff side of messages.
  staffList: asyncControllerWrapper(async (req: Req, res: Res) => send("Messages.", await conv.staffList(req.query))(req, res)),
  staffForParty: asyncControllerWrapper(async (req: Req, res: Res) => send("Messages.", await conv.staffForParty({ party: req.params.party, id: req.params.id }))(req, res)),
  staffGet: asyncControllerWrapper(async (req: Req, res: Res) => send("Conversation.", await conv.staffGet({ id: req.params.id }))(req, res)),
  staffStart: asyncControllerWrapper(async (req: Req, res: Res) => send("Message sent.", await conv.staffStart({ ...req.body, admin: req.user.currentUser }))(req, res)),
  staffReply: asyncControllerWrapper(async (req: Req, res: Res) => send("Reply sent.", await conv.staffReply({ id: req.params.id, text: req.body.text, admin: req.user.currentUser }))(req, res)),
  staffStatus: asyncControllerWrapper(async (req: Req, res: Res) => send("Updated.", await conv.staffStatus({ id: req.params.id, status: req.body.status }))(req, res)),

  // Worker or employer side: they write to DailyHustle only.
  mine: asyncControllerWrapper(async (req: Req, res: Res) => send("Messages.", await conv.mine({ party: partyOf(req.user.currentUser), me: req.user.currentUser._id }))(req, res)),
  mineGet: asyncControllerWrapper(async (req: Req, res: Res) => send("Conversation.", await conv.mineGet({ party: partyOf(req.user.currentUser), me: req.user.currentUser._id, id: req.params.id }))(req, res)),
  mineStart: asyncControllerWrapper(async (req: Req, res: Res) => send("Message sent.", await conv.mineStart({ party: partyOf(req.user.currentUser), me: req.user.currentUser._id, subject: req.body.subject, text: req.body.text }))(req, res)),
  mineReply: asyncControllerWrapper(async (req: Req, res: Res) => send("Reply sent.", await conv.mineReply({ party: partyOf(req.user.currentUser), me: req.user.currentUser._id, id: req.params.id, text: req.body.text }))(req, res)),
};
