/** Data requests, ratings, webhooks. */
const privacy = require("../services/privacy");
const ratings = require("../services/ratings");
const webhooks = require("../services/webhooks");
const { AppError } = require("../middleware/error");
const { sendResponse } = require("../utils/helpers");
const { asyncControllerWrapper: w } = require("../utils/wrappers");

const me = (req) => req.user.currentUser;
const ok = (req, res, data, msg = "Successfully.", code = 200) => sendResponse(code, msg, data)(req, res);
const personOnly = (req) => { if (!["User", "Advertiser"].includes(me(req).type)) throw new AppError(403, "For workers and employers."); };

module.exports = {
  exportMine: w(async (req, res) => {
    personOnly(req);
    const data = await privacy.exportMine(me(req));
    res.status(200).attachment(`dailyhustle-my-data-${new Date().toISOString().slice(0, 10)}.json`).type("application/json").send(JSON.stringify(data, null, 2));
  }),
  requestMine: w(async (req, res) => { personOnly(req); ok(req, res, await privacy.request(me(req), req.body || {}), "Request received. We'll answer within 30 days.", 201); }),
  myRequests: w(async (req, res) => { personOnly(req); ok(req, res, await privacy.mine(me(req))); }),
  adminRequests: w(async (req, res) => ok(req, res, await privacy.list(req.query || {}))),
  adminEmployerRecord: w(async (req, res) => {
    if (!require("mongoose").isValidObjectId(req.params.id)) throw new AppError(400, "Unknown employer.");
    ok(req, res, { ...(await ratings.employerRecord(req.params.id)), recent: await ratings.recentForEmployer(req.params.id) });
  }),
  adminDecide: w(async (req, res) => ok(req, res, await privacy.decide({ id: req.params.id, decision: req.body && req.body.decision, response: req.body && req.body.response }, me(req)), "Saved.")),

  rateEmployer: w(async (req, res) => {
    if (me(req).type !== "User") throw new AppError(403, "For workers only.");
    ok(req, res, await ratings.rateEmployer({ user_id: me(req)._id, proof_id: req.params.id, stars: req.body && req.body.stars, tags: req.body && req.body.tags }), "Thanks for rating.", 201);
  }),
  rateWorker: w(async (req, res) => ok(req, res, await ratings.rateWorker({ advertiser_id: me(req)._id, proof_id: req.params.id, stars: req.body && req.body.stars, tags: req.body && req.body.tags }), "Thanks for rating.", 201)),
  ratingTags: w(async (req, res) => ok(req, res, { worker: ratings.WORKER_TAGS, employer: ratings.EMPLOYER_TAGS })),

  webhooksList: w(async (req, res) => ok(req, res, await webhooks.list(me(req)._id))),
  webhooksCreate: w(async (req, res) => ok(req, res, await webhooks.create(me(req)._id, req.body || {}), "Webhook added.", 201)),
  webhooksRemove: w(async (req, res) => ok(req, res, await webhooks.remove(me(req)._id, req.params.id), "Removed.")),
  webhooksToggle: w(async (req, res) => ok(req, res, await webhooks.setActive(me(req)._id, req.params.id, req.body && req.body.active), "Saved.")),
  webhooksTest: w(async (req, res) => ok(req, res, await webhooks.test(me(req)._id, req.params.id), "Test event queued; it arrives within a minute.")),
};
