const router = require("express").Router();
const multer = require("multer");
const path = require("path");
const { isLoggedIn } = require("../../middleware/auth");
const { AppError } = require("../../middleware/error");
const kycController = require("../../controllers/kyc");

const allowedTypes = /jpeg|jpg|png|webp|pdf/;

const kycUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB
    files: 2,
    fields: 10,
    fieldNameSize: 100,
    fieldSize: 1024 * 1024,
  },
  fileFilter: (req, file, cb) => {
    const extname = allowedTypes.test(
      path.extname(file.originalname || "").toLowerCase()
    );
    const mimetype = allowedTypes.test(String(file.mimetype || "").toLowerCase());

    if (mimetype && extname) {
      return cb(null, true);
    }

    return cb(
      new AppError(
        400,
        "File type not allowed. Allowed types: jpeg, jpg, png, webp, pdf."
      ),
      false
    );
  },
});

const handleKycUpload = (uploadMiddleware) => {
  return (req, res, next) => {
    uploadMiddleware(req, res, (err) => {
      if (err) {
        if (err instanceof multer.MulterError) {
          switch (err.code) {
            case "LIMIT_FILE_SIZE":
              return next(
                new AppError(400, "File too large. Maximum size is 10MB.")
              );
            case "LIMIT_FILE_COUNT":
              return next(
                new AppError(400, "Too many files. Maximum 2 files allowed.")
              );
            case "LIMIT_FIELD_COUNT":
              return next(new AppError(400, "Too many fields in the request."));
            case "LIMIT_UNEXPECTED_FILE":
              return next(
                new AppError(
                  400,
                  'Unexpected file field. Expected "idCard" or "utilityBill".'
                )
              );
            default:
              return next(new AppError(400, `Upload error: ${err.message}`));
          }
        }
        if (err instanceof AppError) {
          return next(err);
        }
        return next(new AppError(500, "Upload processing failed"));
      }
      return next();
    });
  };
};

router.post(
  "/submit",
  isLoggedIn,
  handleKycUpload(
    kycUpload.fields([
      { name: "idCard", maxCount: 1 },
      { name: "utilityBill", maxCount: 1 },
    ])
  ),
  kycController.submit
);

module.exports = router;
