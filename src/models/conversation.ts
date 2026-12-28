const mongoose = require("mongoose");

/**
 * Messages between DailyHustle staff and one worker or employer. Workers can
 * only talk to DailyHustle here: employers never message workers directly.
 */
const messageSchema = new mongoose.Schema(
  {
    from: { type: String, enum: ["staff", "party"], required: true },
    staff_id: { type: mongoose.Schema.Types.ObjectId, ref: "Admin" },
    staff_name: { type: String, maxlength: 80 },
    text: { type: String, required: true, maxlength: 2000 },
    at: { type: Date, default: Date.now },
  },
  { _id: true },
);

const conversationModel = new mongoose.Schema(
  {
    party: { type: String, enum: ["worker", "employer"], required: true },
    user_id: { type: mongoose.Schema.Types.ObjectId, ref: "User", index: true },
    advertiser_id: { type: mongoose.Schema.Types.ObjectId, ref: "Advertiser", index: true },
    subject: { type: String, required: true, maxlength: 120 },
    status: { type: String, enum: ["open", "closed"], default: "open", index: true },
    started_by: { type: String, enum: ["staff", "party"], required: true },
    messages: { type: [messageSchema], default: [] },
    last_at: { type: Date, default: Date.now, index: true },
    unread_party: { type: Number, default: 0 },
    unread_staff: { type: Number, default: 0 },
  },
  { timestamps: true },
);

module.exports = mongoose.model("Conversation", conversationModel);
