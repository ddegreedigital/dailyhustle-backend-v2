const mongoose = require("mongoose");

const validationModel = new mongoose.Schema(
  {
    email: {
      type: String,
      lowercase: true,
      trim: true,
      default: "",
    },
    password: {
      type: String,
    },
    is_verified: {
      token: {
        type: String,
        trim: true,
      },
      expires_in: {
        type: Date,
      },
      status: {
        type: Boolean,
        default: false,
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
      },
      status: {
        type: Boolean,
        default: false,
      },
    },
    role: {
      type: String,
      enum: ["User", "Advertiser"],
      default: "User",
      required: true,
    },
    country: {
      type: String,
      default: "Nigeria",
    },
  },
  {
    timestamps: true,
  }
);

validationModel.index({
  first_name: "text",
  last_name: "text",
  email: "text",
  phone: "text",
});

module.exports = mongoose.model("Validation", validationModel);
