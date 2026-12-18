/**
 * Employer workspaces.
 *
 * Use after isLoggedInAdvertiser. The client picks a workspace with the
 * "x-workspace-id" header; without it the employer works in their own
 * workspace as Owner. Inside another workspace, the request runs as that
 * workspace (req.user.currentUser._id becomes the workspace id, so every
 * existing campaign, wallet and payment query is scoped to it), and the
 * person's own id and role are kept as actor_id and workspace_role.
 */
const mongoose = require("mongoose");
const { AppError } = require("./error");
const { membershipModel } = require("../models");
const { can } = require("../utils/workspaceRoles");

const resolveWorkspace = async (req) => {
  const me = req.user.currentUser;
  const header = req.headers["x-workspace-id"];
  const wanted = header && String(header).trim();

  if (!wanted || wanted === String(me._id)) {
    return { ...me, actor_id: me._id, workspace_id: me._id, workspace_role: "Owner" };
  }
  if (!mongoose.isValidObjectId(wanted)) throw new AppError(400, "Unknown workspace.");

  const membership = await membershipModel.findOne({
    workspace_id: wanted,
    member_id: me._id,
    status: "active",
  });
  if (!membership) throw new AppError(403, "You are not a member of this workspace.");

  return {
    ...me,
    _id: membership.workspace_id,
    actor_id: me._id,
    workspace_id: membership.workspace_id,
    workspace_role: membership.role,
  };
};

/** Require a permission in the current workspace. */
const inWorkspace = (permission) => async (req, res, next) => {
  try {
    const current = await resolveWorkspace(req);
    if (permission && !can(current.workspace_role, permission)) {
      throw new AppError(403, `Your role (${current.workspace_role}) can't do this.`);
    }
    req.user.currentUser = current;
    next();
  } catch (error) {
    next(error);
  }
};

/** For routes shared by workers and employers: apply the workspace to employers only. */
const employerWorkspace = (permission) => {
  const check = inWorkspace(permission);
  return (req, res, next) =>
    req.user && req.user.currentUser && req.user.currentUser.type === "Advertiser" ? check(req, res, next) : next();
};

module.exports = { inWorkspace, employerWorkspace, resolveWorkspace };
