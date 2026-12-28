const mongoose = require("mongoose");

const AutoIncrement = require("mongoose-sequence")(mongoose);

const advertiserModel = new mongoose.Schema(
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
    email: {
      type: String,
      lowercase: true,
      trim: true,
      required: true,
      unique: true,
    },
    username: {
      type: String,
      sparse: true,
      unique: true,
    },
    phone: {
      type: String,
      trim: true,
      unique: true,
      sparse: true,
    },
    password: {
      type: String,
      select: false,
      required: function() {
        return this.auth_provider === "email";
      },
    },
    type: {
      type: String,
      default: "Advertiser",
      required: true,
    },
    role: {
      type: String,
      default: "Advertiser",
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
    account_identifier: {
      type: String,
      enum: ["Individual", "Organization"],
    },
    account_status: {
      type: String,
      enum: ["INCOMPLETE", "ACTIVE", "SUSPENDED"],
      default: "ACTIVE",
    },
    referrer: {
      type: mongoose.Schema.Types.ObjectId,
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
    // The employer's own Paystack account number. Transfers into it credit
    // the wallet automatically. This is DailyHustle's receiving account (held
    // at Paystack's partner bank), not the employer's own bank account.
    dedicated_account: {
      status: { type: String, enum: ["none", "creating", "active", "failed"], default: "none" },
      bank: { type: String, maxlength: 80 },
      bank_slug: { type: String, maxlength: 60 },
      account_number: { type: String, maxlength: 20 },
      account_name: { type: String, maxlength: 160 },
      customer_code: { type: String, maxlength: 60, index: true },
      dva_id: { type: String, maxlength: 40 },
      started_at: Date,
      created_at: Date,
      created_by_name: { type: String, maxlength: 120 },
      last_error: { type: String, maxlength: 200 },
      last_requery_at: Date,
    },
    // Details printed on invoices and receipts.
    billing: {
      company_name: { type: String, trim: true, maxlength: 120 },
      address: { type: String, trim: true, maxlength: 300 },
      tin: { type: String, trim: true, maxlength: 30 },
      email: { type: String, trim: true, lowercase: true, maxlength: 120 },
    },
    // Political Campaign jobs need a verified political account (staff decide).
    political: {
      status: { type: String, enum: ["none", "pending", "approved", "rejected"], default: "none" },
      org_type: { type: String, enum: ["party", "candidate", "campaign_org", "civic", null], default: null },
      org_name: { type: String, trim: true, maxlength: 160 },
      party: { type: String, trim: true, maxlength: 120 },
      office: { type: String, trim: true, maxlength: 160 },
      contact_role: { type: String, trim: true, maxlength: 120 },
      letter_key: String, // private storage: authorisation letter
      submitted_at: Date,
      decided_at: Date,
      decided_by: mongoose.Schema.Types.ObjectId,
      reason: { type: String, maxlength: 500 },
    },
    kyc: {
      full_name: {
        type: String,
      },
      DOB: {
        type: Date,
      },
      identification_number: {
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
  },
  {
    timestamps: true,
  }
);

/**
 * This sets auto-increment numeric counter for the collection giving you 1, 2, 3...n
 */

advertiserModel.plugin(AutoIncrement, {
  id: "advertiser_seq",
  inc_field: "num",
});

advertiserModel.index({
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

module.exports = mongoose.model("Advertiser", advertiserModel);