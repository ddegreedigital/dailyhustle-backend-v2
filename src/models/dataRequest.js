const mongoose = require("mongoose");

/**
 * A person's request about their personal data (NDPA): delete my account,
 * correct my details, or stop a use of my data. Copies of data are downloaded
 * straight away and only logged here. Answered within 30 days.
 */
const dataRequestModel = new mongoose.Schema(
  {
    owner_type: { type: String, enum: ["User", "Advertiser"], required: true },
    owner_id: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
    kind: { type: String, enum: ["copy", "deletion", "correction", "objection"], required: true },
    details: { type: String, maxlength: 2000 },
    status: { type: String, enum: ["open", "done", "refused"], default: "open", index: true },
    due_at: { type: Date, required: true },
    decided_at: { type: Date },
    decided_by: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
    response: { type: String, maxlength: 2000 },
  },
  { timestamps: true },
);

module.exports = mongoose.model("DataRequest", dataRequestModel);
