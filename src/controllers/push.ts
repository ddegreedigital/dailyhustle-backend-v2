const push = require("../services/push");
const { sendResponse } = require("../utils/helpers");
const { asyncControllerWrapper } = require("../utils/wrappers");

module.exports = {
  key: asyncControllerWrapper(async (req, res) => sendResponse(200, "Successfully.", push.publicKey())(req, res)),
  subscribe: asyncControllerWrapper(async (req, res) => {
    await push.subscribe({ owner: req.user.currentUser, subscription: req.body && req.body.subscription });
    sendResponse(200, "Alerts are on.")(req, res);
  }),
  unsubscribe: asyncControllerWrapper(async (req, res) => {
    await push.unsubscribe({ owner: req.user.currentUser, endpoint: req.body && req.body.endpoint });
    sendResponse(200, "Alerts are off.")(req, res);
  }),
  test: asyncControllerWrapper(async (req, res) => {
    const r = await push.send(req.user.currentUser._id, { title: "Alerts are working", body: "You'll hear from DailyHustle here.", url: "/", tag: "test" });
    sendResponse(200, r.sent ? "Test alert sent." : "No device got the alert.", r)(req, res);
  }),
};
