const mongoose = require("mongoose");

const AutoIncrement = require("mongoose-sequence")(mongoose);

const userModel = new mongoose.Schema(
  {
    num: {
      type: Number,
    },
    status: {
      type: Boolean,
      default: true,
      required: true,
    },
    // Staff hold: "paused" means signed in but can't take tasks (workers) or
    // run campaigns (employers). Suspension (status false) blocks sign-in.
    admin_hold: {
      state: { type: String, enum: ["none", "paused"], default: "none" },
      reason: { type: String, maxlength: 500 },
      by: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
      at: { type: Date },
    },
    suspension: {
      reason: { type: String, maxlength: 500 },
      by: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
      at: { type: Date },
    },
    is_deleted: {
      type: Boolean,
      default: false,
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
    },
    last_name: {
      type: String,
      trim: true,
    },
    username: {
      type: String,
      sparse: true,
      unique: true,
    },
    email: {
      type: String,
      lowercase: true,
      trim: true,
      required: true,
      unique: true,
    },

    phone: {
      type: String,
      trim: true,
      unique: true,
      sparse: true, // ensure unique but allows multiple nulls
    },
    password: {
      type: String,
      select: false,
      required: function () {
        return this.auth_provider === "email";
      },
      default: "",
    },
    type: {
      type: String,
      default: "User",
      required: true,
    },
    role: {
      type: String,
      default: "User",
      required: true,
    },
    device_id: {
      type: String,
    },
    my_referral_code: {
      type: String,
    },
    country: {
      type: String,
      default: "Nigeria",
    },
    // Work types whose qualification test this worker has passed.
    qualifications: {
      type: [String],
      default: [],
    },
    preferred_job_categories: {
      type: [String],
      default: [],
    },
    account_status: {
      type: String,
      enum: ["INCOMPLETE", "ACTIVE", "SUSPENDED"],
      default: "ACTIVE",
    },
    referrer: {
      type: mongoose.Schema.Types.ObjectId,
    },
    // Political Campaign jobs are shown only to workers who opt in. Taking
    // part reveals a political leaning (NDPA sensitive data): consent first.
    political_consent: {
      on: { type: Boolean, default: false },
      at: Date,
    },
    hustle_points: {
      type: Number,
      default: 0,
    },
    google_id: {
      type: String,
      sparse: true,
    },
    facebook_id: {
      type: String,
      sparse: true,
    },
    auth_provider: {
      type: String,
      enum: ["email", "google", "facebook"],
      default: "email",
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
      },
    },
    temp: [
      {
        type: {
          type: String,
          enum: ["CHANGE_EMAIL", "CHANGE_PHONE"],
        },
        value: {
          type: String,
        },
      },
    ],
    kyc: {
      full_name: {
        type: String,
      },
      DOB: {
        type: Date,
      },
      identification_number: {
        // this can be NIN or BVN
        type: String,
      },
      residential_address: {
        type: String,
      },
      id_src: {
        type: String,
      },
      utility_bill_src: {
        type: String,
      },
      is_approved: {
        type: Boolean,
        default: false,
      },
      status: {
        type: String,
        enum: ["submitted", "approved", "rejected"],
      },
      date_approved: {
        type: Date,
      },
      rejection_reason: {
        type: String,
      },
    },
    bank_accounts: [
      {
        bank_name: {
          type: String,
          required: true,
        },
        bank_code: {
          type: String,
          required: true,
        },
        account_number: {
          type: String,
          required: true,
        },
        account_name: {
          type: String,
          required: true,
        },
        recipient_code: {
          type: String,
        },
        is_default: {
          type: Boolean,
          default: false,
        },
      },
    ],
    is_bonus_claimed: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
  },
);

/**
 * This sets auto-increment numeric counter for the collection giving you 1, 2, 3...n
 */

userModel.plugin(AutoIncrement, {
  id: "user_seq",
  inc_field: "num",
});

userModel.index({
  num: "text",
  status: "text",
  first_name: "text",
  last_name: "text",
  email: "text",
  phone: "text",
  type: "text",
  role: "text",
  is_archived: "text",
  is_deleted: "text",
});

module.exports = mongoose.model("User", userModel);
