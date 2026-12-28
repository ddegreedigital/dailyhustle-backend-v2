/**
 * Direct messages between DailyHustle staff and a worker or an employer.
 * Staff can start a conversation with anyone; a worker or employer can write
 * to DailyHustle. Workers and employers never message each other.
 */
const mongoose = require("mongoose");
const { conversationModel, userModel, advertiserModel, notificationModel } = require("../models");
const { AppError } = require("../middleware/error");
const logger = require("../logger");

interface MessageDoc {
  _id?: unknown;
  from?: string;
  staff_name?: string;
  text?: string;
  at?: Date;
}

interface PartyInfo {
  _id?: unknown;
  first_name?: string;
  last_name?: string;
  username?: string;
  company_name?: string;
  is_deleted?: boolean;
}

interface ConversationDoc {
  _id?: unknown;
  party: string;
  user_id?: unknown;
  advertiser_id?: unknown;
  subject: string;
  status: string;
  started_by: string;
  messages?: MessageDoc[];
  last_at?: Date;
  unread_party?: number;
  unread_staff?: number;
  who?: string;
}

interface StaffActor {
  _id?: unknown;
  name?: string;
}

const MAX_TEXT = 2000;
const PER_HOUR = 20; // messages a worker or employer may send in an hour

const keyOf = (party: string) => (party === "worker" ? "user_id" : "advertiser_id");
const clean = (t: unknown, max = MAX_TEXT) => String(t || "").replace(/<[^>]*>/g, "").replace(/\r\n/g, "\n").trim().slice(0, max);
const isId = (id: unknown) => mongoose.Types.ObjectId.isValid(String(id || ""));

const view = (c: ConversationDoc, side: string) => ({
  _id: c._id,
  party: c.party,
  subject: c.subject,
  status: c.status,
  started_by: c.started_by,
  last_at: c.last_at,
  unread: side === "staff" ? c.unread_staff : c.unread_party,
  // Staff names show to staff; workers and employers see "DailyHustle".
  messages: (c.messages || []).map((m) => ({ _id: m._id, from: m.from, by: m.from === "staff" ? (side === "staff" ? (m.staff_name || "Staff") : "DailyHustle") : "", text: m.text, at: m.at })),
  ...(side === "staff" && { user_id: c.user_id, advertiser_id: c.advertiser_id, who: c.who }),
});
const summary = (c: ConversationDoc, side: string) => {
  const msgs = c.messages || [];
  const last = msgs[msgs.length - 1] || {};
  return { _id: c._id, party: c.party, subject: c.subject, status: c.status, last_at: c.last_at, unread: side === "staff" ? c.unread_staff : c.unread_party, last: clean(last.text, 140), last_from: last.from, ...(side === "staff" && { user_id: c.user_id, advertiser_id: c.advertiser_id, who: c.who }) };
};

async function partyDoc(party: string, id: unknown): Promise<PartyInfo> {
  if (!isId(id)) throw new AppError(400, "Choose who to message.");
  const m = party === "worker" ? userModel : party === "employer" ? advertiserModel : null;
  if (!m) throw new AppError(400, "Choose a worker or an employer.");
  const doc = await m.findById(id).select("first_name last_name username company_name is_deleted").lean();
  if (!doc || doc.is_deleted) throw new AppError(404, "Account not found.");
  return doc;
}
const nameOf = (d: PartyInfo) => [d.first_name, d.last_name].filter(Boolean).join(" ") || d.company_name || d.username || "Account";

const notify = (party: string, id: unknown, title: string, description: string, cid: unknown) =>
  notificationModel.create({ [keyOf(party)]: id, title, description, metadata: { conversation_id: String(cid) } }).catch((e: unknown) => logger.error(e));

/* ---------- Staff ---------- */

async function staffList({ party, status, q, page = 1, limit = 20 }: { party?: string; status?: string; q?: string; page?: number; limit?: number }) {
  const match: Record<string, unknown> = {};
  if (party && ["worker", "employer"].includes(party)) match.party = party;
  if (status && ["open", "closed"].includes(status)) match.status = status;
  if (q) match.subject = { $regex: String(q).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").slice(0, 80), $options: "i" };
  const lim = Math.min(100, Math.max(1, Number(limit) || 20));
  const pg = Math.max(1, Number(page) || 1);
  const [rows, total, unread] = await Promise.all([
    conversationModel.find(match).sort({ last_at: -1 }).skip((pg - 1) * lim).limit(lim).populate("user_id", "first_name last_name username").populate("advertiser_id", "first_name last_name company_name").lean(),
    conversationModel.countDocuments(match),
    conversationModel.countDocuments({ unread_staff: { $gt: 0 } }),
  ]);
  return {
    rows: (rows as Array<ConversationDoc & { user_id?: PartyInfo; advertiser_id?: PartyInfo }>).map((c) =>
      summary({ ...c, who: nameOf(c.user_id || c.advertiser_id || {}), user_id: c.user_id && c.user_id._id, advertiser_id: c.advertiser_id && c.advertiser_id._id }, "staff")),
    total, unread, page: pg, limit: lim,
  };
}

async function staffForParty({ party, id }: { party: string; id: unknown }) {
  await partyDoc(party, id);
  const rows = await conversationModel.find({ [keyOf(party)]: id }).sort({ last_at: -1 }).limit(50).lean();
  return (rows as ConversationDoc[]).map((c) => summary(c, "staff"));
}

async function staffGet({ id }: { id: unknown }) {
  if (!isId(id)) throw new AppError(404, "Conversation not found.");
  const c = await conversationModel.findByIdAndUpdate(id, { $set: { unread_staff: 0 } }, { new: true }).lean() as ConversationDoc | null;
  if (!c) throw new AppError(404, "Conversation not found.");
  const who = await partyDoc(c.party, c.user_id || c.advertiser_id).catch(() => ({ first_name: "Deleted" }));
  return view({ ...c, who: nameOf(who) }, "staff");
}

async function staffStart({ party, party_id, subject, text, admin }: { party: string; party_id: unknown; subject?: unknown; text?: unknown; admin?: StaffActor }) {
  const doc = await partyDoc(party, party_id);
  const sub = clean(subject, 120);
  const body = clean(text);
  if (sub.length < 3) throw new AppError(400, "Add a subject.");
  if (body.length < 2) throw new AppError(400, "Write a message.");
  const c = await conversationModel.create({
    party, [keyOf(party)]: party_id, subject: sub, started_by: "staff", last_at: new Date(), unread_party: 1,
    messages: [{ from: "staff", staff_id: admin && admin._id, staff_name: admin && admin.name, text: body }],
  });
  notify(party, party_id, "New message from DailyHustle", sub, c._id);
  return view({ ...c.toObject(), who: nameOf(doc) }, "staff");
}

async function staffReply({ id, text, admin }: { id: unknown; text?: unknown; admin?: StaffActor }) {
  const body = clean(text);
  if (body.length < 2) throw new AppError(400, "Write a message.");
  if (!isId(id)) throw new AppError(404, "Conversation not found.");
  const c = await conversationModel.findByIdAndUpdate(id, {
    $push: { messages: { from: "staff", staff_id: admin && admin._id, staff_name: admin && admin.name, text: body, at: new Date() } },
    $set: { last_at: new Date(), status: "open", unread_staff: 0 }, $inc: { unread_party: 1 },
  }, { new: true }).lean() as ConversationDoc | null;
  if (!c) throw new AppError(404, "Conversation not found.");
  notify(c.party, c.user_id || c.advertiser_id, "New reply from DailyHustle", c.subject, c._id);
  return view(c, "staff");
}

async function staffStatus({ id, status }: { id: unknown; status: string }) {
  if (!["open", "closed"].includes(status)) throw new AppError(400, "Choose open or closed.");
  if (!isId(id)) throw new AppError(404, "Conversation not found.");
  const c = await conversationModel.findByIdAndUpdate(id, { $set: { status } }, { new: true }).lean() as ConversationDoc | null;
  if (!c) throw new AppError(404, "Conversation not found.");
  return summary(c, "staff");
}

/* ---------- Worker or employer ---------- */

async function rateCheck(party: string, me: unknown) {
  const since = new Date(Date.now() - 3600e3);
  const rows = await conversationModel.aggregate([
    { $match: { [keyOf(party)]: new mongoose.Types.ObjectId(String(me)) } },
    { $project: { n: { $size: { $filter: { input: "$messages", as: "m", cond: { $and: [{ $eq: ["$$m.from", "party"] }, { $gte: ["$$m.at", since] }] } } } } } },
    { $group: { _id: null, n: { $sum: "$n" } } },
  ]);
  if (((rows[0] && rows[0].n) || 0) >= PER_HOUR) throw new AppError(429, "You've sent a lot of messages in the last hour. Please wait a little before sending more.");
}

async function mine({ party, me }: { party: string; me: unknown }) {
  const rows = await conversationModel.find({ [keyOf(party)]: me }).sort({ last_at: -1 }).limit(50).lean() as ConversationDoc[];
  return { rows: rows.map((c) => summary(c, "party")), unread: rows.reduce((s, c) => s + (c.unread_party || 0), 0) };
}

async function mineGet({ party, me, id }: { party: string; me: unknown; id: unknown }) {
  if (!isId(id)) throw new AppError(404, "Conversation not found.");
  const c = await conversationModel.findOneAndUpdate({ _id: id, [keyOf(party)]: me }, { $set: { unread_party: 0 } }, { new: true }).lean() as ConversationDoc | null;
  if (!c) throw new AppError(404, "Conversation not found.");
  return view(c, "party");
}

async function mineStart({ party, me, subject, text }: { party: string; me: unknown; subject?: unknown; text?: unknown }) {
  const sub = clean(subject, 120);
  const body = clean(text);
  if (sub.length < 3) throw new AppError(400, "Add a subject.");
  if (body.length < 2) throw new AppError(400, "Write a message.");
  await rateCheck(party, me);
  const c = await conversationModel.create({ party, [keyOf(party)]: me, subject: sub, started_by: "party", last_at: new Date(), unread_staff: 1, messages: [{ from: "party", text: body }] });
  return view(c.toObject(), "party");
}

async function mineReply({ party, me, id, text }: { party: string; me: unknown; id: unknown; text?: unknown }) {
  const body = clean(text);
  if (body.length < 2) throw new AppError(400, "Write a message.");
  if (!isId(id)) throw new AppError(404, "Conversation not found.");
  await rateCheck(party, me);
  const c = await conversationModel.findOneAndUpdate({ _id: id, [keyOf(party)]: me }, {
    $push: { messages: { from: "party", text: body, at: new Date() } },
    $set: { last_at: new Date(), status: "open", unread_party: 0 }, $inc: { unread_staff: 1 },
  }, { new: true }).lean() as ConversationDoc | null;
  if (!c) throw new AppError(404, "Conversation not found.");
  return view(c, "party");
}

module.exports = { staffList, staffForParty, staffGet, staffStart, staffReply, staffStatus, mine, mineGet, mineStart, mineReply, MAX_TEXT };
