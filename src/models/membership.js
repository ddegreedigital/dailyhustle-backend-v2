const mongoose = require("mongoose");

/**
 * A person's place in an employer workspace.
 *
 * A workspace is an employer account: its wallet and campaigns. The account
 * holder is always its Owner. Other employer accounts join as team members
 * with a role. An agency is simply an account that is a member of several
 * client workspaces.
 */
const ROLES = ["Owner", "Campaign manager", "Reviewer", "Finance"];

const membershipModel = new mongoose.Schema(
  {
    workspace_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Advertiser",
      required: true,
      index: true,
    },
    email: {
      type: String,
      lowercase: true,
      trim: true,
      required: true,
    },
    member_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Advertiser",
      default: null,
      index: true,
    },
    role: {
      type: String,
      enum: ROLES,
      required: true,
    },
    status: {
      type: String,
      enum: ["invited", "active", "removed"],
      default: "invited",
    },
    invited_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Advertiser",
    },
    accepted_at: {
      type: Date,
    },
  },
  { timestamps: true },
);

membershipModel.index({ workspace_id: 1, email: 1 }, { unique: true });

module.exports = mongoose.model("Membership", membershipModel);
module.exports.ROLES = ROLES;
