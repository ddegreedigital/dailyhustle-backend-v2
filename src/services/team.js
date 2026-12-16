/**
 * Workspace team: invite people, change roles, remove them, accept invites,
 * and list the workspaces a person can work in (an agency sees its clients).
 */
const mongoose = require("mongoose");
const { membershipModel, advertiserModel } = require("../models");
const { ROLES } = require("../models/membership");
const { AppError } = require("../middleware/error");
const { asyncLibWrapper } = require("../utils/wrappers");

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INVITABLE = ROLES; // a workspace may have more than one Owner

class TeamService {
  list = asyncLibWrapper(async ({ workspace_id }) => {
    const owner = await advertiserModel.findById(workspace_id).select("first_name last_name email");
    const members = await membershipModel
      .find({ workspace_id, status: { $ne: "removed" } })
      .populate("member_id", "first_name last_name email")
      .sort({ createdAt: 1 });
    return {
      account_holder: owner && {
        name: `${owner.first_name || ""} ${owner.last_name || ""}`.trim(),
        email: owner.email,
        role: "Owner",
      },
      members: members.map((m) => ({
        _id: m._id,
        email: m.email,
        name: m.member_id ? `${m.member_id.first_name || ""} ${m.member_id.last_name || ""}`.trim() : "",
        role: m.role,
        status: m.status,
        accepted_at: m.accepted_at,
      })),
    };
  });

  invite = asyncLibWrapper(async ({ workspace_id, actor_id, email, role }) => {
    const clean = String(email || "").toLowerCase().trim();
    if (!EMAIL.test(clean)) throw new AppError(400, "Enter a valid email address.");
    if (!INVITABLE.includes(role)) throw new AppError(400, `Role must be one of: ${INVITABLE.join(", ")}.`);

    const owner = await advertiserModel.findById(workspace_id).select("email");
    if (owner && owner.email === clean) throw new AppError(400, "This person already owns the workspace.");

    const account = await advertiserModel.findOne({ email: clean }).select("_id");
    const existing = await membershipModel.findOne({ workspace_id, email: clean });
    if (existing && existing.status !== "removed") throw new AppError(400, "This person is already on the team or invited.");

    const set = { role, status: "invited", invited_by: actor_id, member_id: account ? account._id : null, accepted_at: null };
    const doc = existing
      ? await membershipModel.findByIdAndUpdate(existing._id, { $set: set }, { new: true })
      : await membershipModel.create({ workspace_id, email: clean, ...set });
    // Tell them by email (best effort; the invitation also shows when they sign in).
    const ws = await advertiserModel.findById(workspace_id).select("company_name first_name last_name billing.company_name").lean();
    const company = (ws && (ws.billing?.company_name || ws.company_name || `${ws.first_name || ""} ${ws.last_name || ""}`.trim())) || "a company";
    const app = String(process.env.EMPLOYER_APP_URL || process.env.FRONTEND_URL || "").replace(/\/$/, "");
    const { send, esc } = require("../utils/mailer");
    send({
      to: clean,
      template: "team_invitation",
      subject: `You're invited to ${company} on DailyHustle`,
      title: `Join ${company} on DailyHustle`,
      paragraphs: [
        `You've been invited to help run ${esc(company)}'s campaigns on DailyHustle as <b>${esc(role)}</b>.`,
        account ? "Log in with this email address and accept the invitation at the top of your dashboard." : "Create a free employer account with this email address, then accept the invitation at the top of your dashboard.",
      ],
      button: app ? { url: `${app}/${account ? "login" : "signup"}`, label: account ? "Log in to accept" : "Create your account" } : null,
    });
    return doc;
  });

  changeRole = asyncLibWrapper(async ({ workspace_id, id, role }) => {
    if (!INVITABLE.includes(role)) throw new AppError(400, `Role must be one of: ${INVITABLE.join(", ")}.`);
    if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Team member not found.");
    const doc = await membershipModel.findOneAndUpdate(
      { _id: id, workspace_id, status: { $ne: "removed" } },
      { $set: { role } },
      { new: true },
    );
    if (!doc) throw new AppError(404, "Team member not found.");
    return doc;
  });

  remove = asyncLibWrapper(async ({ workspace_id, id }) => {
    if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Team member not found.");
    const doc = await membershipModel.findOneAndUpdate(
      { _id: id, workspace_id, status: { $ne: "removed" } },
      { $set: { status: "removed" } },
      { new: true },
    );
    if (!doc) throw new AppError(404, "Team member not found.");
    return { removed: true };
  });

  /** Invitations waiting for the signed-in person. */
  invitations = asyncLibWrapper(async ({ email }) => {
    const rows = await membershipModel
      .find({ email: String(email).toLowerCase(), status: "invited" })
      .populate("workspace_id", "first_name last_name email");
    return rows.map((m) => ({
      _id: m._id,
      role: m.role,
      workspace_id: m.workspace_id && m.workspace_id._id,
      workspace_name: m.workspace_id ? `${m.workspace_id.first_name || ""} ${m.workspace_id.last_name || ""}`.trim() : "",
    }));
  });

  accept = asyncLibWrapper(async ({ id, member_id, email }) => {
    if (!mongoose.isValidObjectId(id)) throw new AppError(404, "Invitation not found.");
    const doc = await membershipModel.findOneAndUpdate(
      { _id: id, email: String(email).toLowerCase(), status: "invited" },
      { $set: { status: "active", member_id, accepted_at: new Date() } },
      { new: true },
    );
    if (!doc) throw new AppError(404, "Invitation not found.");
    return doc;
  });

  /** Own workspace first, then every workspace the person is an active member of. */
  workspaces = asyncLibWrapper(async ({ member_id }) => {
    const me = await advertiserModel.findById(member_id).select("first_name last_name");
    const rows = await membershipModel
      .find({ member_id, status: "active" })
      .populate("workspace_id", "first_name last_name");
    return [
      { workspace_id: member_id, name: me ? `${me.first_name || ""} ${me.last_name || ""}`.trim() : "My workspace", role: "Owner", own: true },
      ...rows
        .filter((m) => m.workspace_id)
        .map((m) => ({
          workspace_id: m.workspace_id._id,
          name: `${m.workspace_id.first_name || ""} ${m.workspace_id.last_name || ""}`.trim(),
          role: m.role,
          own: false,
        })),
    ];
  });
}

module.exports = new TeamService();
