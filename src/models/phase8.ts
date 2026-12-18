const mongoose = require("mongoose");
const { Schema } = mongoose;
const model = (name, schema) => mongoose.models[name] || mongoose.model(name, schema);

/** Fingerprint of an uploaded image, to spot the same screenshot sent twice. */
const ProofImage = model("ProofImage", new Schema({
  url: { type: String, required: true, unique: true, maxlength: 1000 },
  sha256: { type: String, index: true },
  dhash: { type: String, index: true }, // 64-bit look-alike hash, hex
  user_id: { type: Schema.Types.ObjectId, index: true },
}, { timestamps: true }));

/** A star rating after a submission is decided: worker -> employer, or employer -> worker. */
const Rating = model("Rating", new Schema({
  direction: { type: String, enum: ["worker_to_employer", "employer_to_worker"], required: true },
  proof_id: { type: Schema.Types.ObjectId, required: true },
  task_id: { type: Schema.Types.ObjectId, required: true },
  worker_id: { type: Schema.Types.ObjectId, required: true, index: true },
  advertiser_id: { type: Schema.Types.ObjectId, required: true, index: true },
  stars: { type: Number, min: 1, max: 5, required: true },
  tags: [{ type: String, maxlength: 40 }],
}, { timestamps: true }).index({ proof_id: 1, direction: 1 }, { unique: true }));

/** Where an employer wants events sent, and the secret used to sign them. */
const WebhookEndpoint = model("WebhookEndpoint", new Schema({
  advertiser_id: { type: Schema.Types.ObjectId, required: true, index: true },
  url: { type: String, required: true, maxlength: 500 },
  secret: { type: String, required: true },
  events: [{ type: String }],
  active: { type: Boolean, default: true },
  failures_in_row: { type: Number, default: 0 },
  last_success_at: { type: Date },
}, { timestamps: true }));

/** One event to one endpoint, retried with back-off. Kept 30 days. */
const WebhookDelivery = model("WebhookDelivery", new Schema({
  endpoint_id: { type: Schema.Types.ObjectId, required: true, index: true },
  advertiser_id: { type: Schema.Types.ObjectId, required: true },
  event: { type: String, required: true },
  payload: { type: Schema.Types.Mixed },
  status: { type: String, enum: ["pending", "sent", "failed"], default: "pending", index: true },
  attempts: { type: Number, default: 0 },
  next_at: { type: Date, default: Date.now, index: true },
  lock: { type: Date, default: null },
  response_code: { type: Number },
  last_error: { type: String, maxlength: 300 },
}, { timestamps: true }).index({ createdAt: 1 }, { expireAfterSeconds: 30 * 86400 }));

module.exports = { ProofImage, Rating, WebhookEndpoint, WebhookDelivery };
