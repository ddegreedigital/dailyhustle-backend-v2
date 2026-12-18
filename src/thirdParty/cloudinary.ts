"use strict";

const cloudinary = require("cloudinary").v2;
const path = require("path");
const mime = require("mime-types");
const crypto = require("crypto");
const logger = require("../logger");

// Configure Cloudinary from env vars
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true,
});

// upload many to Cloudinary
const uploadManyToCloudinary = async (files, folder = "uploads") => {
  const results = [];

  for (const file of files) {
    try {
      const randomString = crypto.randomBytes(16).toString("hex"); // unique prefix
      const publicId = `${randomString}_${path.parse(file.originalname).name}`;

      // detect mime type
      let mime_type = file.mimetype;
      const streamMimeTypes = [
        "application/octet-stream",
        "application/stream+xml",
        "application/stream",
      ];

      if (streamMimeTypes.includes(file.mimetype)) {
        const file_extension = path.extname(file.originalname);
        mime_type = mime.lookup(file_extension) || "N/A";
      }

      let type;
      if (mime_type.startsWith("image/")) {
        type = "image";
      } else if (mime_type.startsWith("audio/")) {
        type = "audio";
      } else if (mime_type.startsWith("video/")) {
        type = "video";
      } else {
        type = mime_type;
      }

      // Upload via buffer stream
      const result = await new Promise<{ secure_url?: string; public_id?: string }>((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          {
            folder,
            public_id: publicId,
            resource_type: "auto", // auto-detect (image, video, audio, pdf, etc.)
            use_filename: true,
            unique_filename: false,
            overwrite: false,
          },
          (error, result) => {
            if (error) return reject(error);
            resolve(result);
          }
        );
        stream.end(file.buffer);
      });

      results.push({
        src: result.secure_url,
        public_id: result.public_id,
        title: file.originalname,
        type,
        size: (file.size / (1024 * 1024)).toFixed(2) + " MB",
      });
    } catch (err) {
      logger.error("Cloudinary upload error:", err);
    }
  }

  return results;
};

// delete single from Cloudinary
const deleteSingleFromCloudinary = async (publicId, resourceType = "image") => {
  try {
    const result = await cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType,
    });
    return result;
  } catch (err) {
    logger.error("Cloudinary delete error:", err);
  }
};

// delete many from Cloudinary
const deleteManyFromCloudinary = async (publicIds, resourceType = "image") => {
  try {
    const result = await cloudinary.api.delete_resources(publicIds, {
      resource_type: resourceType,
    });
    return result;
  } catch (err) {
    logger.error("Cloudinary bulk delete error:", err);
  }
};

module.exports = {
  uploadManyToCloudinary,
  deleteSingleFromCloudinary,
  deleteManyFromCloudinary,
};
