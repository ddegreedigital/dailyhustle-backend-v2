/**
 * DailyHustle staff (admin accounts): invite, change role, suspend,
 * reactivate, remove. Only a Super Admin can do this (enforced by the
 * staff.manage permission). Rules that keep the platform safe:
 * - nobody can change, suspend or remove themselves;
 * - there is always at least one active Super Admin.
 * Invited staff set their own password with the "Set or reset password"
 * screen on the admin login (email code). No password is ever emailed.
 */
const crypto = require("crypto");
const bcrypt = require("bcrypt");
const mongoose = require("mongoose");
const { adminModel } = require("../models");
const { AppError } = require("../middleware/error");
const adminRoles = require("../utils/adminRoles");
const logger = require("../logger");

const view = (a) => ({
  id: a._id, first_name: a.first_name, last_name: a.last_name, email: a.email, role: a.role,
  status: a.is_archived ? "removed" : a.status ? "active" : "suspended", joined: a.createdAt, suspended_at: a.suspended_at,
});

const list = async () => {
  await require("./adminRolesStore").ensureFresh();
  const rows = await adminModel.find({ is_archived: { $ne: true } }).sort({ createdAt: 1 }).lean();
  return { staff: rows.map(view), roles: adminRoles.all() };
};

const me = (current: any) => ({ id: current._id, name: current.name, email: current.email, role: current.role, permissions: adminRoles.permsOf(current.role) });

const activeSuperAdmins = () => adminModel.countDocuments({ role: "Super Admin", status: true, is_archived: { $ne: true } });

const invite = async ({ first_name, last_name, email, role }: any, actor: any, mailer?: any) => {
  await require("./adminRolesStore").ensureFresh();
  const e = String(email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new AppError(400, "Enter a valid email address.");
  if (!adminRoles.exists(role)) throw new AppError(400, "Choose a role.");
  const fn = String(first_name || "").trim().slice(0, 60);
  const ln = String(last_name || "").trim().slice(0, 60);
  if (!fn || !ln) throw new AppError(400, "Enter their first and last name.");
  const existing = await adminModel.findOne({ email: e });
  if (existing && !existing.is_archived) throw new AppError(400, "This person is already on the staff list.");
  // A random password nobody knows; they set their own with an email code.
  const password = await bcrypt.hash(crypto.randomBytes(24).toString("hex"), 10);
  let doc;
  if (existing) {
    doc = await adminModel.findByIdAndUpdate(existing._id, { $set: { first_name: fn, last_name: ln, role, status: true, is_archived: false, password, invited_by: actor._id, suspended_at: null } }, { new: true });
  } else {
    doc = await adminModel.create({ first_name: fn, last_name: ln, email: e, role, password, status: true, invited_by: actor._id });
  }
  // Email them how to get in (no password is ever sent).
  const adminUrl = String(process.env.ADMIN_APP_URL || "").replace(/\/$/, "");
  const { esc } = require("../utils/mailer");
  const sender = mailer || require("../utils/mailer").send;
  try {
    await sender({
      to: e,
      email: e,
      template: "staff_invitation",
      subject: "You've been added to the DailyHustle admin team",
      title: "Welcome to the DailyHustle admin team",
      paragraphs: [
        `Hello ${esc(fn)},`,
        `${esc(actor.name || "A Super Admin")} added you to DailyHustle as <b>${esc(role)}</b>.`,
        "To get started, open the admin login, choose <b>Set or reset password</b>, enter this email address and follow the code we send you.",
      ],
      message: `Hello ${esc(fn)},<br><br>${esc(actor.name || "A Super Admin")} added you to DailyHustle as <b>${esc(role)}</b>.<br><br>To get started, open the DailyHustle admin login, choose <b>Set or reset password</b>, enter this email address and follow the code we send you.<br><br>If you weren't expecting this, ignore this email.`,
      button: adminUrl ? { url: `${adminUrl}/login`, label: "Open the admin login" } : null,
    });
  } catch (err) {
    logger.error(err);
  }
  return view(doc);
};

const guard = async (id, actor) => {
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Staff member not found.");
  if (String(id) === String(actor._id)) throw new AppError(400, "You can't change your own access. Ask another Super Admin.");
  const doc = await adminModel.findById(id);
  if (!doc || doc.is_archived) throw new AppError(404, "Staff member not found.");
  return doc;
};

const ensureAnotherSuperAdmin = async (doc) => {
  if (doc.role === "Super Admin" && doc.status && (await activeSuperAdmins()) <= 1) {
    throw new AppError(400, "There must always be at least one active Super Admin.");
  }
};

const changeRole = async ({ id, role }: any, actor: any) => {
  await require("./adminRolesStore").ensureFresh();
  if (!adminRoles.exists(role)) throw new AppError(400, "Choose a role.");
  const doc = await guard(id, actor);
  if (doc.role !== role) await ensureAnotherSuperAdmin(doc);
  return view(await adminModel.findByIdAndUpdate(doc._id, { $set: { role } }, { new: true }));
};

const setStatus = async ({ id, active }, actor) => {
  const doc = await guard(id, actor);
  if (!active) await ensureAnotherSuperAdmin(doc);
  return view(await adminModel.findByIdAndUpdate(doc._id, { $set: { status: Boolean(active), suspended_at: active ? null : new Date() } }, { new: true }));
};

const remove = async ({ id }, actor) => {
  const doc = await guard(id, actor);
  await ensureAnotherSuperAdmin(doc);
  // Kept (archived) so the audit trail still shows who did what.
  await adminModel.findByIdAndUpdate(doc._id, { $set: { status: false, is_archived: true, suspended_at: new Date() } });
  return { removed: true };
};

module.exports = { list, me, invite, changeRole, setStatus, remove };
