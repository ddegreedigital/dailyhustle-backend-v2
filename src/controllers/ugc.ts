const ugc = require("../services/ugc");
const { sendResponse } = require("../utils/helpers");
const { asyncControllerWrapper } = require("../utils/wrappers");
const { AppError } = require("../middleware/error");
const multer = require("multer");

// A draft or final: one video (up to 200 MB) and up to 10 photos; utils/ugc.js checks each.
const many = multer({ storage: multer.memoryStorage(), limits: { fileSize: 200 * 1024 * 1024, files: 11 } }).array("files", 11);
const one = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } }).single("file");
const run = (mw, req, res) => new Promise<void>((ok, fail) => mw(req, res, (e) => (e ? fail(new AppError(400, e.code === "LIMIT_FILE_SIZE" ? "That file is too big." : e.code === "LIMIT_FILE_COUNT" || e.code === "LIMIT_UNEXPECTED_FILE" ? "Too many files." : e.message)) : ok())));
const me = (req) => req.user.currentUser;
const actor = (req, type) => ({ type, _id: me(req)._id });
const parseList = (v) => {
  if (Array.isArray(v)) return v;
  try { const x = JSON.parse(v || "[]"); return Array.isArray(x) ? x : []; } catch { return String(v || "").split("\n"); }
};
const parseObj = (v) => {
  if (v && typeof v === "object") return v;
  try { return JSON.parse(v || "{}"); } catch { return {}; }
};
const ok = (msg, fn) => asyncControllerWrapper(async (req, res) => sendResponse(200, msg, await fn(req))(req, res));

module.exports = {
  // Creators
  apply: ok("Application sent.", (req) => ugc.apply(req.params.id, me(req), { pitch: (req.body || {}).pitch, portfolio: parseList((req.body || {}).portfolio), consent: parseObj((req.body || {}).consent) })),
  mine: ok("OK.", (req) => ugc.mine(req.params.id, me(req))),
  withdraw: ok("Withdrawn.", (req) => ugc.withdraw(req.params.id, me(req))),
  address: ok("Address saved.", (req) => ugc.address(req.params.id, me(req), req.body || {})),
  received: ok("Thanks. Your delivery time has started.", (req) => ugc.received(req.params.id, me(req))),
  receipt: asyncControllerWrapper(async (req, res) => {
    if (req.is("multipart/form-data")) await run(one, req, res);
    sendResponse(200, "Receipt saved.", await ugc.receipt(req.params.id, me(req), { file: req.file, amount: (req.body || {}).amount }))(req, res);
  }),
  concept: ok("Concept sent.", (req) => ugc.concept(req.params.id, me(req), req.body || {})),
  draft: asyncControllerWrapper(async (req, res) => {
    if (req.is("multipart/form-data")) await run(many, req, res);
    sendResponse(200, "Draft sent.", await ugc.draft(req.params.id, me(req), { files: req.files, note: (req.body || {}).note }))(req, res);
  }),
  final: asyncControllerWrapper(async (req, res) => {
    if (req.is("multipart/form-data")) await run(many, req, res);
    const b = req.body || {};
    sendResponse(200, "Final files sent.", await ugc.final(req.params.id, me(req), { files: req.files, caption: b.caption, raw_link: b.raw_link, post_link: b.post_link }))(req, res);
  }),
  // Employers (and staff, read-only plus disputes)
  jobs: (type) => ok("OK.", (req) => ugc.jobs(req.params.id, actor(req, type))),
  hire: ok("Hired.", (req) => ugc.hire(req.params.id, actor(req, "advertiser"), req.body || {})),
  decline: ok("Declined.", (req) => ugc.decline(req.params.id, actor(req, "advertiser"), req.body || {})),
  shipped: ok("Marked as sent.", (req) => ugc.shipped(req.params.id, actor(req, "advertiser"), req.body || {})),
  concept_: ok("Saved.", (req) => ugc.conceptDecision(req.params.id, actor(req, "advertiser"), req.body || {})),
  draft_: ok("Saved.", (req) => ugc.draftDecision(req.params.id, actor(req, "advertiser"), req.body || {})),
  accept: ok("Accepted and paid.", (req) => ugc.accept(req.params.id, actor(req, "advertiser"), req.body || {})),
  reject: ok("Sent to DailyHustle for a decision.", (req) => ugc.reject(req.params.id, actor(req, "advertiser"), req.body || {})),
  cancel: ok("Job cancelled.", (req) => ugc.cancel(req.params.id, actor(req, "advertiser"), req.body || {})),
  extend: ok("Deadline extended.", (req) => ugc.extend(req.params.id, actor(req, "advertiser"), req.body || {})),
  release: ok("Creator released.", (req) => ugc.release(req.params.id, actor(req, "advertiser"), req.body || {})),
  download: (type) => ok("OK.", (req) => ugc.download(req.params.id, actor(req, type), { job_id: req.params.job })),
  disputes: ok("OK.", () => ugc.disputes()),
  decide: ok("Dispute decided.", (req) => ugc.decideDispute(req.params.id, actor(req, "admin"), req.body || {})),
};
