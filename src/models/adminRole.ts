const mongoose = require("mongoose");

/** A staff role a Super Admin made (the six built-in roles live in utils/adminRoles.ts). */
const adminRoleSchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true, trim: true, maxlength: 40 },
  key: { type: String, required: true, unique: true }, // lower-case name, so "finance lead" and "Finance Lead" can't both exist
  description: { type: String, default: "", maxlength: 200 },
  permissions: [{ type: String }],
  created_by: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
  updated_by: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
}, { timestamps: true });

module.exports = mongoose.model("AdminRole", adminRoleSchema);
