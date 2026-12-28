const mongoose = require("mongoose");

/** Running numbers for invoices and receipts (one counter per series and year). */
const counterModel = new mongoose.Schema({ _id: String, seq: { type: Number, default: 0 } });
const Counter = mongoose.models.Counter || mongoose.model("Counter", counterModel);

/**
 * A request to fund an employer wallet by bank transfer (for amounts too
 * large for card or for companies that pay against an invoice). Finance marks
 * it paid when the money arrives; only then is the wallet credited.
 */
const fundingRequestModel = new mongoose.Schema(
  {
    advertiser_id: { type: mongoose.Schema.Types.ObjectId, ref: "Advertiser", required: true, index: true },
    amount: { type: Number, required: true },
    reference: { type: String, required: true, unique: true },
    invoice_no: { type: String },
    status: { type: String, enum: ["awaiting_payment", "paid", "cancelled"], default: "awaiting_payment" },
    paid_at: { type: Date },
    confirmed_by: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
    bank_reference: { type: String, maxlength: 120 },
    note: { type: String, maxlength: 300 },
    // Large transfers need two staff: the first check is recorded here and a
    // different person confirms (services/billing.ts confirmTransfer).
    first_check: {
      by: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
      by_name: String,
      at: Date,
      bank_reference: String,
    },
  },
  { timestamps: true },
);
const FundingRequest = mongoose.models.FundingRequest || mongoose.model("FundingRequest", fundingRequestModel);

/**
 * An employer API key. Only a hash is stored; the full key is shown once.
 */
const apiKeyModel = new mongoose.Schema(
  {
    advertiser_id: { type: mongoose.Schema.Types.ObjectId, ref: "Advertiser", required: true, index: true },
    name: { type: String, required: true, maxlength: 60 },
    prefix: { type: String, required: true },
    hash: { type: String, required: true, unique: true },
    scopes: [{ type: String, enum: ["campaigns:read", "campaigns:write", "submissions:read", "submissions:review"] }],
    created_by: { type: mongoose.Schema.Types.ObjectId },
    last_used_at: { type: Date },
    revoked_at: { type: Date, default: null },
  },
  { timestamps: true },
);
const ApiKey = mongoose.models.ApiKey || mongoose.model("ApiKey", apiKeyModel);

module.exports = { Counter, FundingRequest, ApiKey };
