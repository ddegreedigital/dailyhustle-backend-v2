const mongoose = require("mongoose");

/**
 * Admin changes to a campaign type: pause it, change task types and minimum
 * pay, change its default workflow, or add a brand-new type. Anything not
 * changed here comes from the built-in list in code.
 */
const catalogEntryModel = new mongoose.Schema(
  {
    category: { type: String, required: true, unique: true, trim: true, maxlength: 80 },
    active: { type: Boolean, default: true },
    types: [{ name: { type: String, trim: true, maxlength: 120 }, min: Number, active: { type: Boolean, default: true }, _id: false }],
    workflow: { type: mongoose.Schema.Types.Mixed },
    // Price changes, newest first (the last 50): who, when, what moved.
    history: [{ at: Date, by: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" }, by_name: String, note: String, changes: [{ name: String, from: Number, to: Number, was_on: Boolean, now_on: Boolean, _id: false }], _id: false }],
    updated_by: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
  },
  { timestamps: true },
);

module.exports = mongoose.model("CatalogEntry", catalogEntryModel);
