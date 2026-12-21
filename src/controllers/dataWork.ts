const dataWork = require("../services/dataWork");
const { sendResponse } = require("../utils/helpers");
const { asyncControllerWrapper } = require("../utils/wrappers");
const { AppError } = require("../middleware/error");
const multer = require("multer");

const one = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024, files: 1 } }).single("file");
const me = (req) => req.user.currentUser;
const actor = (req, type) => ({ type, _id: me(req)._id });

module.exports = {
  // Workers
  me: asyncControllerWrapper(async (req, res) => sendResponse(200, "OK.", await dataWork.me(req.params.id, me(req)))(req, res)),
  next: asyncControllerWrapper(async (req, res) => sendResponse(200, "OK.", await dataWork.next(req.params.id, me(req)))(req, res)),
  answer: asyncControllerWrapper(async (req, res) => sendResponse(200, "Saved.", await dataWork.answer(req.params.id, me(req), req.body || {}))(req, res)),
  consent: asyncControllerWrapper(async (req, res) => sendResponse(200, "Thank you.", await dataWork.consent(req.params.id, me(req)))(req, res)),
  upload: asyncControllerWrapper(async (req, res) => {
    await new Promise<void>((ok, fail) => one(req, res, (e) => (e ? fail(new AppError(400, e.code === "LIMIT_FILE_SIZE" ? "That file is too big (3 MB max)." : e.message)) : ok())));
    sendResponse(200, "Uploaded.", await dataWork.upload(req.params.id, me(req), req.file))(req, res);
  }),
  // Employers and staff
  results: (type) => asyncControllerWrapper(async (req, res) => {
    const csv = req.query.format === "csv";
    const data = await dataWork.results(req.params.id, actor(req, type), { format: csv ? "csv" : "json", page: req.query.page });
    if (csv) return res.status(200).attachment("data-results.csv").type("text/csv").send(data);
    return sendResponse(200, "OK.", data)(req, res);
  }),
  review: (type) => asyncControllerWrapper(async (req, res) => sendResponse(200, "OK.", await dataWork.review(req.params.id, actor(req, type)))(req, res)),
  decide: (type) => asyncControllerWrapper(async (req, res) => sendResponse(200, "Saved.", await dataWork.decide(req.params.id, actor(req, type), req.body || {}))(req, res)),
};
