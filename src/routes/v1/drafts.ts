/**
 * Drafts: continue where you stopped.
 *   GET    /v1/drafts/{users|advertisers|admins}?kind=      your drafts (newest first)
 *   PUT    /v1/drafts/{users|advertisers|admins}            save { kind, key, title, step, route, data }
 *   DELETE /v1/drafts/{users|advertisers|admins}/:kind?key= discard one
 */
const router = require("express").Router();
const { isLoggedIn, isLoggedInAdvertiser, isLoggedInAdmin } = require("../../middleware/auth");
const { asyncControllerWrapper } = require("../../utils/wrappers");
const { sendResponse } = require("../../utils/helpers");
const drafts = require("../../services/drafts");

const ROLES: Record<string, [string, any]> = {
  users: ["user", isLoggedIn],
  advertisers: ["advertiser", isLoggedInAdvertiser],
  admins: ["admin", isLoggedInAdmin],
};
for (const [path, [type, guard]] of Object.entries(ROLES)) {
  const me = (req: any) => req.user.currentUser._id;
  router.get(`/${path}`, guard, asyncControllerWrapper(async (req: any, res: any) => {
    sendResponse(200, "Drafts.", await drafts.list(type, me(req), req.query.kind))(req, res);
  }));
  router.put(`/${path}`, guard, asyncControllerWrapper(async (req: any, res: any) => {
    sendResponse(200, "Draft saved.", await drafts.save(type, me(req), req.body || {}))(req, res);
  }));
  router.delete(`/${path}/:kind`, guard, asyncControllerWrapper(async (req: any, res: any) => {
    sendResponse(200, "Draft discarded.", await drafts.remove(type, me(req), req.params.kind, req.query.key))(req, res);
  }));
}
module.exports = router;
