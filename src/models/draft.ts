/**
 * Unfinished work saved as people go (a campaign being set up, a proof being
 * filled in, an admin form), so they can continue where they stopped on any
 * device. One draft per owner, kind and key. Drafts expire after 30 days and
 * never hold passwords, codes, card or bank numbers, BVN or NIN (see
 * services/drafts.ts).
 */
const mongoose = require("mongoose");

const DAYS = 30;
const draftSchema = new mongoose.Schema(
  {
    owner_type: { type: String, enum: ["user", "advertiser", "admin"], required: true },
    owner_id: { type: mongoose.Schema.Types.ObjectId, required: true },
    kind: { type: String, required: true, maxlength: 40 },
    key: { type: String, default: "default", maxlength: 80 },
    title: { type: String, default: "", maxlength: 120 },
    step: { type: Number, default: 0 },
    route: { type: String, default: "", maxlength: 200 },
    data: { type: mongoose.Schema.Types.Mixed, default: {} },
    expires_at: { type: Date, default: () => new Date(Date.now() + DAYS * 24 * 3600 * 1000) },
  },
  { timestamps: true, minimize: false },
);
draftSchema.index({ owner_type: 1, owner_id: 1, kind: 1, key: 1 }, { unique: true });
draftSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model("Draft", draftSchema);
module.exports.DAYS = DAYS;
