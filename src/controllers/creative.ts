const creative = require("../services/creative");
const { sendResponse } = require("../utils/helpers");
const { asyncControllerWrapper } = require("../utils/wrappers");
const { AppError } = require("../middleware/error");
const multer = require("multer");

// Up to 80 MB (short videos); each kind has its own smaller limit in utils/creative.js.
const one = multer({ storage: multer.memoryStorage(), limits: { fileSize: 80 * 1024 * 1024, files: 1 } }).single("file");
const parse = (req, res) => new Promise<void>((ok, fail) => one(req, res, (e) => (e ? fail(new AppError(400, e.code === "LIMIT_FILE_SIZE" ? "That file is too big." : e.message)) : ok())));
const me = (req) => req.user.currentUser;
const actor = (req, type) => ({ type, _id: me(req)._id });
const consentOf = (b) => {
  if (b.consent && typeof b.consent === "object") return b.consent;
  try { return JSON.parse(b.consent || "{}"); } catch { return {}; }
};
const ok = (msg, fn) => asyncControllerWrapper(async (req, res) => sendResponse(200, msg, await fn(req))(req, res));

module.exports = {
  // Workers
  submit: asyncControllerWrapper(async (req, res) => {
    if (req.is("multipart/form-data")) await parse(req, res);
    const b = req.body || {};
    sendResponse(200, "Entry sent.", await creative.submit(req.params.id, me(req), { file: req.file, text: b.text, consent: consentOf(b) }))(req, res);
  }),
  mine: ok("OK.", (req) => creative.mine(req.params.id, me(req))),
  withdraw: ok("Entry withdrawn.", (req) => creative.withdraw(req.params.id, me(req))),
  revision: asyncControllerWrapper(async (req, res) => {
    if (req.is("multipart/form-data")) await parse(req, res);
    sendResponse(200, "Revision sent.", await creative.deliverRevision(req.params.id, me(req), { file: req.file, text: (req.body || {}).text }))(req, res);
  }),
  keep: ok("Saved.", (req) => creative.keep(req.params.id, me(req), req.body || {})),
  reportMisuse: ok("Report sent. DailyHustle will look into it.", (req) => creative.reportMisuse(req.params.id, me(req), req.body || {})),
  portfolio: (type) => ok("OK.", (req) => creative.portfolio(req.params.userId || me(req)._id, actor(req, type))),
  // Employers (and staff, read-only plus removing entries)
  entries: (type) => ok("OK.", (req) => creative.entries(req.params.id, actor(req, type), { status: req.query.status, page: req.query.page })),
  shortlist: ok("Saved.", (req) => creative.shortlist(req.params.id, actor(req, "advertiser"), req.body || {})),
  choose: ok("Chosen and paid.", (req) => creative.choose(req.params.id, actor(req, "advertiser"), req.body || {})),
  download: (type) => ok("OK.", (req) => creative.download(req.params.id, actor(req, type), { entry_id: req.params.entry })),
  requestRevision: ok("Revision requested.", (req) => creative.requestRevision(req.params.id, actor(req, "advertiser"), req.body || {})),
  latePick: ok("Bought and paid.", (req) => creative.latePick(req.params.id, actor(req, "advertiser"), req.body || {})),
  misuseReports: ok("OK.", (req) => creative.misuseReports({ status: req.query.status || "open" })),
  decideMisuse: ok("Decided.", (req) => creative.decideMisuse(req.params.id, actor(req, "admin"), req.body || {})),
  remove: ok("Entry removed.", (req) => creative.remove(req.params.id, actor(req, "admin"), req.body || {})),
};
