const mongoose = require("mongoose");

const AutoIncrement = require("mongoose-sequence")(mongoose);

const adminModel = new mongoose.Schema(
  {
    num: {
      type: Number,
    },
    status: {
      type: Boolean,
      default: true,
      required: true,
    },
    is_archived: {
      type: Boolean,
      default: false,
      required: true,
    },
    photo: {
      type: String,
      trim: true,
      default:
        "https://uatdrive.s3.us-west-002.backblazeb2.com/587228_profile_photo.png",
    },
    first_name: {
      type: String,
      trim: true,
      required: true,
    },
    last_name: {
      type: String,
      trim: true,
      required: true,
    },
    email: {
      type: String,
      lowercase: true,
      trim: true,
      required: true,
      unique: true,
    },
    password: {
      type: String,
      select: false,
      required: true,
    },
    type: {
      type: String,
      default: "Admin",
      required: true,
    },
    role: {
      type: String,
      enum: ["Super Admin", "Admin", "Finance", "Reviewer", "Support", "Content"],
      default: "Admin",
      required: true,
    },
    // Who invited or last changed this staff member, for the audit trail.
    invited_by: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
    suspended_at: { type: Date },
    reset_password: {
      token: {
        type: String,
        select: false,
      },
      expires_in: {
        type: Date,
        select: false,
      },
      reset_password_at: {
        type: Date,
        select: false,
      },
    },
    totp: {
      type: {
        type: String,
        enum: [
          "CREATE_ACCOUNT",
          "LOGIN",
          "RESET_PASSWORD",
          "CHANGE_EMAIL",
          "CHANGE_PHONE",
        ],
      },
      secret: {
        type: String,
        select: false,
      },
    },
  },
  {
    timestamps: true,
  }
);

/**
 * This sets auto-increment numeric counter for the collection giving you 1, 2, 3...n
 */

adminModel.plugin(AutoIncrement, {
  id: "admin_seq",
  inc_field: "num",
});

adminModel.index({
  num: "text",
  status: "text",
  first_name: "text",
  last_name: "text",
  email: "text",
  type: "text",
  role: "text",
  is_archived: "text",
});

module.exports = mongoose.model("Admin", adminModel);
