/**
 * Campaign wizard (catalog, price, policy, AI writer) and trust features
 * (appeals, worker lists, bonuses). Thin handlers; rules live in the services.
 */
const kit = require("../services/campaignKit");
const trust = require("../services/trust");
const screening = require("../services/screening");
const taskProofService = require("../services/taskProof");
const paymentService = require("../services/payments");
const { sendResponse } = require("../utils/helpers");
const { asyncControllerWrapper } = require("../utils/wrappers");

const me = (req) => req.user.currentUser;

module.exports = {
  catalog: asyncControllerWrapper(async (req, res) => sendResponse(200, "Successfully.", kit.catalog())(req, res)),

  quote: asyncControllerWrapper(async (req, res) => sendResponse(200, "Successfully.", kit.quote(req.body || {}))(req, res)),

  policyCheck: asyncControllerWrapper(async (req, res) => sendResponse(200, "Successfully.", kit.policyCheck(req.body || {}))(req, res)),

  writeScript: asyncControllerWrapper(async (req, res) => {
    const b = req.body || {};
    const data = await kit.writeScript({
      advertiser_id: me(req).actor_id || me(req)._id,
      kind: b.kind, product: b.product, audience: b.audience, message: b.message, seconds: b.seconds, language: b.language, tone: b.tone,
    });
    sendResponse(200, "Successfully.", data)(req, res);
  }),
  writeBrief: asyncControllerWrapper(async (req, res) => {
    const b = req.body || {};
    const data = await kit.writeBrief({
      advertiser_id: me(req).actor_id || me(req)._id,
      category: b.category, sub_category: b.sub_category, link: b.link, goal: b.goal, audience: b.audience, notes: b.notes,
    });
    sendResponse(200, "Successfully.", data)(req, res);
  }),

  fileAppeal: asyncControllerWrapper(async (req, res) => {
    if (me(req).type !== "User") return sendResponse(403, "For workers only.")(req, res);
    const data = await trust.fileAppeal({ user_id: me(req)._id, id: req.params.id, reason: req.body && req.body.reason });
    sendResponse(200, "Appeal sent. DailyHustle staff will look at it.", data)(req, res);
  }),

  listAppeals: asyncControllerWrapper(async (req, res) => {
    sendResponse(200, "Successfully.", await trust.listAppeals(req.query || {}))(req, res);
  }),

  decideAppeal: asyncControllerWrapper(async (req, res) => {
    const b = req.body || {};
    const data = await trust.decideAppeal({ id: req.params.id, decision: b.decision, note: b.note, admin_id: me(req)._id }, paymentService);
    sendResponse(200, "Decision saved.", data)(req, res);
  }),

  listWorkers: asyncControllerWrapper(async (req, res) => {
    sendResponse(200, "Successfully.", await trust.listWorkers({ advertiser_id: me(req)._id, list: req.query.list }))(req, res);
  }),

  setWorker: asyncControllerWrapper(async (req, res) => {
    const b = req.body || {};
    const data = await trust.setWorker({ advertiser_id: me(req)._id, user_id: b.user_id, list: b.list, note: b.note });
    sendResponse(200, "Saved.", data)(req, res);
  }),

  removeWorker: asyncControllerWrapper(async (req, res) => {
    sendResponse(200, "Removed.", await trust.removeWorker({ advertiser_id: me(req)._id, user_id: req.params.userId }))(req, res);
  }),

  bonus: asyncControllerWrapper(async (req, res) => {
    const b = req.body || {};
    const data = await trust.giveBonus({ advertiser_id: me(req)._id, id: req.params.id, amount: b.amount, note: b.note });
    sendResponse(200, "Bonus sent.", data)(req, res);
  }),

  screeningStatus: asyncControllerWrapper(async (req, res) => {
    sendResponse(200, "Successfully.", await screening.status({ task_id: req.params.id, user_id: me(req)._id }))(req, res);
  }),

  screeningSubmit: asyncControllerWrapper(async (req, res) => {
    if (me(req).type !== "User") return sendResponse(403, "For workers only.")(req, res);
    const data = await screening.submit({ task_id: req.params.id, user_id: me(req)._id, answers: req.body && req.body.answers });
    sendResponse(200, data.passed ? "Passed. You can start the task." : "Not passed.", data)(req, res);
  }),

  runOverdue: asyncControllerWrapper(async (req, res) => {
    sendResponse(200, "Successfully.", await trust.autoApproveOverdue(taskProofService))(req, res);
  }),
};
