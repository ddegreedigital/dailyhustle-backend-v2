const TeamService = require("../../services/team");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");

const ws = (req) => req.user.currentUser;

module.exports = {
  list: asyncControllerWrapper(async (req, res) => {
    const data = await TeamService.list({ workspace_id: ws(req).workspace_id });
    sendResponse(200, "Successfully.", data)(req, res);
  }),
  invite: asyncControllerWrapper(async (req, res) => {
    const data = await TeamService.invite({
      workspace_id: ws(req).workspace_id,
      actor_id: ws(req).actor_id,
      email: req.body.email,
      role: req.body.role,
    });
    sendResponse(201, "Invitation created.", data)(req, res);
  }),
  changeRole: asyncControllerWrapper(async (req, res) => {
    const data = await TeamService.changeRole({ workspace_id: ws(req).workspace_id, id: req.params.id, role: req.body.role });
    sendResponse(200, "Role updated.", data)(req, res);
  }),
  remove: asyncControllerWrapper(async (req, res) => {
    const data = await TeamService.remove({ workspace_id: ws(req).workspace_id, id: req.params.id });
    sendResponse(200, "Removed from the team.", data)(req, res);
  }),
  invitations: asyncControllerWrapper(async (req, res) => {
    const data = await TeamService.invitations({ email: req.user.currentUser.email });
    sendResponse(200, "Successfully.", data)(req, res);
  }),
  accept: asyncControllerWrapper(async (req, res) => {
    const data = await TeamService.accept({ id: req.params.id, member_id: req.user.currentUser._id, email: req.user.currentUser.email });
    sendResponse(200, "You have joined the workspace.", data)(req, res);
  }),
  workspaces: asyncControllerWrapper(async (req, res) => {
    const data = await TeamService.workspaces({ member_id: req.user.currentUser._id });
    sendResponse(200, "Successfully.", data)(req, res);
  }),
};
