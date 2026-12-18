const fmcg = require("../services/fmcg");
const { sendResponse } = require("../utils/helpers");
const { asyncControllerWrapper } = require("../utils/wrappers");

module.exports = {
  results: (type) => asyncControllerWrapper(async (req, res) => sendResponse(200, "OK.", await fmcg.results(req.params.id, { type, _id: req.user.currentUser._id }))(req, res)),
};
