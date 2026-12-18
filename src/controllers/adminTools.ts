/** Phase 5 admin tools: staff, Platform builder, legal library, exports, message log, ledger. */
const staff = require("../services/staff");
const catalog = require("../services/platformCatalog");
const legal = require("../services/legal");
const exportsSvc = require("../services/exports");
const ledger = require("../services/ledger");
const messages = require("../services/messageLog");
const trailService = require("../services/trails");
const { sendResponse } = require("../utils/helpers");
const { asyncControllerWrapper } = require("../utils/wrappers");

const me = (req) => req.user.currentUser;
const ok = (msg = "Successfully.") => (data) => (req, res) => sendResponse(200, msg, data)(req, res);
const audit = (req, resource, action, meta) => {
  // The audit trail must never break the action itself.
  try { Promise.resolve(trailService.create(req, resource, action, meta)).catch(() => null); } catch { /* ignore */ }
};

module.exports = {
  me: asyncControllerWrapper(async (req, res) => ok()(staff.me(me(req)))(req, res)),

  staffList: asyncControllerWrapper(async (req, res) => ok()(await staff.list())(req, res)),
  staffInvite: asyncControllerWrapper(async (req, res) => {
    const data = await staff.invite(req.body || {}, me(req));
    audit(req, "Staff", "Invite", { email: data.email, role: data.role });
    ok("Invitation sent.")(data)(req, res);
  }),
  staffRole: asyncControllerWrapper(async (req, res) => {
    const data = await staff.changeRole({ id: req.params.id, role: req.body && req.body.role }, me(req));
    audit(req, "Staff", "Change role", { staff_id: req.params.id, role: data.role });
    ok("Role changed.")(data)(req, res);
  }),
  staffStatus: asyncControllerWrapper(async (req, res) => {
    const active = Boolean(req.body && req.body.active);
    const data = await staff.setStatus({ id: req.params.id, active }, me(req));
    audit(req, "Staff", active ? "Reactivate" : "Suspend", { staff_id: req.params.id });
    ok(active ? "Reactivated." : "Suspended.")(data)(req, res);
  }),
  staffRemove: asyncControllerWrapper(async (req, res) => {
    const data = await staff.remove({ id: req.params.id }, me(req));
    audit(req, "Staff", "Remove", { staff_id: req.params.id });
    ok("Removed.")(data)(req, res);
  }),

  catalogList: asyncControllerWrapper(async (req, res) => ok()(await catalog.list())(req, res)),
  catalogSave: asyncControllerWrapper(async (req, res) => {
    const data = await catalog.save({ ...(req.body || {}), category: req.params.category || (req.body && req.body.category) }, me(req));
    audit(req, "Platform builder", "Save", { category: data.category });
    ok("Saved. Live for new campaigns now.")(data)(req, res);
  }),
  catalogReset: asyncControllerWrapper(async (req, res) => {
    const data = await catalog.reset({ category: req.params.category });
    audit(req, "Platform builder", "Reset", { category: req.params.category });
    ok("Back to the built-in settings.")(data)(req, res);
  }),

  legalList: asyncControllerWrapper(async (req, res) => ok()(await legal.list())(req, res)),
  legalGet: asyncControllerWrapper(async (req, res) => {
    const data = await legal.get({ slug: req.params.slug, version: req.query.version });
    if (req.query.download) {
      return res.status(200).attachment(`${data.slug}-v${data.version || 0}.md`).type("text/markdown").send(`# ${data.title}\n\nVersion ${data.version || 0}\n\n${data.body}`);
    }
    return ok()(data)(req, res);
  }),
  legalPublish: asyncControllerWrapper(async (req, res) => {
    const data = await legal.publish({ ...(req.body || {}), slug: req.params.slug }, me(req));
    audit(req, "Policies", "Publish", data);
    ok(`Published as version ${data.version}.`)(data)(req, res);
  }),
  legalPublic: asyncControllerWrapper(async (req, res) => ok()(await legal.publicGet({ slug: req.params.slug }))(req, res)),

  exportKinds: asyncControllerWrapper(async (req, res) => ok()(exportsSvc.KINDS)(req, res)),
  exportRun: asyncControllerWrapper(async (req, res) => {
    const out = await exportsSvc.build({ kind: req.params.kind, from: req.query.from, to: req.query.to });
    audit(req, "Exports", "Download", { kind: req.params.kind, from: req.query.from, to: req.query.to, rows: out.count });
    res.status(200).attachment(out.filename).type("text/csv").send(out.csv);
  }),

  messages: asyncControllerWrapper(async (req, res) => ok()(await messages.list(req.query || {}))(req, res)),
  ledgerSummary: asyncControllerWrapper(async (req, res) => ok()(await ledger.summary(req.query || {}))(req, res)),
  ledgerEntries: asyncControllerWrapper(async (req, res) => ok()(await ledger.entries(req.query || {}))(req, res)),
};
