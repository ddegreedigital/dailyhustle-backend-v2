const { uploadManyToCloudinary } = require("../../thirdParty/cloudinary");

const { asyncControllerWrapper } = require("../../utils/wrappers");
const { sendResponse } = require("../../utils/helpers");
const { multerMiddleware, uploadManyToMulter } = require("../../utils/multer");
const queue = require("../../queue");
const proofChecks = require("../../services/proofChecks");

const controllers = {
  upload: asyncControllerWrapper(async (req, res) => {
    await multerMiddleware(req, res, uploadManyToMulter);

    if (!req.files) {
      return sendResponse(
        400,
        "File not found. Please select a file to upload."
      )(req, res);
    }

    const results = await uploadManyToCloudinary(req.files);
    // Fingerprint images so the same screenshot sent twice can be spotted.
    const files = [...req.files];
    const items = results.map((r) => {
      const i = files.findIndex((f) => f.originalname === r.title);
      const f = i >= 0 ? files.splice(i, 1)[0] : null;
      return f ? { src: r.src, buffer: f.buffer, mimetype: f.mimetype } : null;
    }).filter(Boolean);
    const userId = req.user && req.user.currentUser && req.user.currentUser._id;
    queue
      .enqueue(
        "proof-fingerprint",
        {
          userId,
          items: items.map((i) => ({
            src: i.src,
            mimetype: i.mimetype,
            bufferBase64: i.buffer.toString("base64"),
          })),
        },
        () => proofChecks.recordUploads(items, userId)
      )
      .catch(() => null);

    return sendResponse(200, "Successful.", results)(req, res);
  }),
};

module.exports = controllers;
