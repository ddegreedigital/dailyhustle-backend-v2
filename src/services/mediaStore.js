/**
 * Private media (voice recordings for data work). Files go to the private
 * bucket under a fixed key; people only ever get short-lived signed links.
 * Voices are personal data under the NDPA, so they are never public.
 */
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const { AppError } = require("../middleware/error");

let client = null;
const bucket = () => process.env.S3_PRIVATE_STORAGE_BUCKET_NAME;
const s3 = () => {
  if (client) return client;
  if (!process.env.S3_ENDPOINT || !bucket()) throw new AppError(500, "Private storage isn't set up.");
  client = new S3Client({
    region: "us-east-1",
    endpoint: process.env.S3_ENDPOINT,
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    credentials: { accessKeyId: process.env.S3_PRIVATE_STORAGE_KEY_ID, secretAccessKey: process.env.S3_PRIVATE_STORAGE_KEY_SECRET },
  });
  return client;
};

module.exports = {
  put: async (key, file) => {
    await s3().send(new PutObjectCommand({ Bucket: bucket(), Key: key, Body: file.buffer, ContentType: file.mimetype }));
    return key;
  },
  putBuffer: async (key, buffer, contentType) => {
    await s3().send(new PutObjectCommand({ Bucket: bucket(), Key: key, Body: buffer, ContentType: contentType }));
    return key;
  },
  remove: async (key) => {
    if (key) await s3().send(new DeleteObjectCommand({ Bucket: bucket(), Key: key }));
  },
  /** A link that works for a short time (default 15 minutes, at most 7 days). */
  link: async (key, seconds = 900, downloadName = null) => getSignedUrl(s3(), new GetObjectCommand({ Bucket: bucket(), Key: key, ...(downloadName && { ResponseContentDisposition: `attachment; filename="${String(downloadName).replace(/[^\w.-]/g, "_")}"` }) }), { expiresIn: Math.min(seconds, 604800) }),
};
