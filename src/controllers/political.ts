const political = require("../services/political");
const { sendResponse } = require("../utils/helpers");
const { asyncControllerWrapper } = require("../utils/wrappers");
const { AppError } = require("../middleware/error");
const multer = require("multer");

const one = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } }).single("letter");
const parse = (req, res) => new Promise<void>((ok, fail) => one(req, res, (e) => (e ? fail(new AppError(400, e.code === "LIMIT_FILE_SIZE" ? "The letter must be 10 MB or smaller." : e.message)) : ok())));
const me = (req) => req.user.currentUser;
const ok = (msg, fn) => asyncControllerWrapper(async (req, res) => sendResponse(200, msg, await fn(req))(req, res));

module.exports = {
  // Employers: political account
  mine: ok("OK.", (req) => political.mine(me(req)._id)),
  apply: asyncControllerWrapper(async (req, res) => {
    if (req.is("multipart/form-data")) await parse(req, res);
    sendResponse(200, "Application sent. DailyHustle will check it.", await political.apply(me(req)._id, req.body || {}, req.file))(req, res);
  }),
  // Staff
  list: ok("OK.", (req) => political.list({ status: req.query.status || "pending" })),
  letter: ok("OK.", (req) => political.letter(req.params.id)),
  decide: ok("Decided.", (req) => political.decide(req.params.id, me(req)._id, req.body || {})),
  // Workers: opt in or out
  consentOf: ok("OK.", (req) => political.consentOf(me(req)._id)),
  consent: ok("Saved.", (req) => political.consent(me(req)._id, (req.body || {}).on === true)),
  // Poll totals
  poll: (type) => ok("OK.", (req) => political.pollResults(req.params.id, { type, _id: me(req)._id })),
};
