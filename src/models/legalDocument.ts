const mongoose = require("mongoose");

/**
 * Policies and terms, with every published version kept. Apps show the
 * current version; earlier versions stay for the record (what a person
 * agreed to, and when).
 */
const versionSchema = new mongoose.Schema(
  {
    version: { type: Number, required: true },
    body: { type: String, required: true, maxlength: 200000 },
    note: { type: String, maxlength: 300 },
    published_at: { type: Date, default: Date.now },
    published_by: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
  },
  { _id: false },
);

const legalDocumentModel = new mongoose.Schema(
  {
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 60 },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    audience: { type: String, enum: ["Everyone", "Workers", "Employers", "Staff"], default: "Everyone" },
    current_version: { type: Number, default: 0 },
    versions: [versionSchema],
  },
  { timestamps: true },
);

module.exports = mongoose.model("LegalDocument", legalDocumentModel);
