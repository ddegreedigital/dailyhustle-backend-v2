const multer = require("multer");
const { AppError } = require("../middleware/error");

const multerStorage = multer.memoryStorage();

const multerMiddleware = (req, res, fn) => {
  return new Promise<void>((resolve, reject) => {
    fn(req, res, (err) => {
      if (err) {
        return reject(err);
      }
      resolve();
    });
  });
};

const upload = multer({
  storage: multerStorage,
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB per file
    files: 5, // Maximum 5 files
    fieldSize: 5 * 1024 * 1024, // 5MB for non-file fields
    headerPairs: 20, // Limit number of headers
  },
  fileFilter: (req, file, cb) => {
    // Allow only specific file types
    const allowedTypes = [
      "image/jpeg",
      "image/png",
      "image/heif",  // iPhone image
      "image/heic",  // iPhone image

      "text/csv", // .csv
      "text/plain", // .txt
      "application/pdf",
      "application/msword", // .doc
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document", // .docx
      "application/vnd.ms-excel", // .xls
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", // .xlsx
      "application/vnd.ms-powerpoint", // .ppt
      "application/vnd.openxmlformats-officedocument.presentationml.presentation", // .pptx

      // Audio
      "audio/mpeg", // .mp3
      "audio/wav", // .wav
      "audio/ogg", // .ogg
      "audio/aac", // .aac
      "audio/webm", // .weba
      "audio/mp4",    // .m4a (iPhone voice memo, stored as MP4 audio)
      "audio/m4a",    // explicit alias for iPhone
      "audio/x-caf",  // iPhone Core Audio Format (rare, but safe to allow)

      // Video
      "video/mp4", // .mp4
      "video/x-msvideo", // .avi
      "video/x-matroska", // .mkv
      "video/webm", // .webm
      "video/quicktime", // .mov (iPhone default, uses HEVC inside)
      "video/hevc",      // iPhone HEVC format
    ];
    if (allowedTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new AppError(400, "Unsupported file type."), false);
    }
  },
});

const uploadManyToMulter = upload.array("files");

module.exports = { multerMiddleware, uploadManyToMulter };
