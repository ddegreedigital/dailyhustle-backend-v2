/** Phase 5 admin tools: staff, Platform builder, legal library, exports, message log, ledger. */
const staff = require("../services/staff");
const rolesStore = require("../services/adminRolesStore");
const catalog = require("../services/platformCatalog");
const legal = require("../services/legal");
const exportsSvc = require("../services/exports");
const ledger = require("../services/ledger");
const messages = require("../services/messageLog");
const trailService = require("../services/trails");
const { sendResponse } = require("../utils/helpers");
const { asyncControllerWrapper } = require("../utils/wrappers");

const me = (req: any) => req.user.currentUser;
const ok = (msg = "Successfully.") => (data: any) => (req: any, res: any) => sendResponse(200, msg, data)(req, res);
const audit = (req: any, resource: string, action: string, meta?: any) => {
  try { Promise.resolve(trailService.create(req, resource, action, meta)).catch(() => null); } catch { /* ignore */ }
};

module.exports = {
  me: asyncControllerWrapper(async (req: any, res: any) => ok()(staff.me(me(req)))(req, res)),

  staffList: asyncControllerWrapper(async (req: any, res: any) => ok()(await staff.list())(req, res)),
  staffInvite: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await staff.invite(req.body || {}, me(req));
    audit(req, "Staff", "Invite", { email: data.email, role: data.role });
    ok("Invitation sent.")(data)(req, res);
  }),
  staffRole: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await staff.changeRole({ id: req.params.id, role: req.body && req.body.role }, me(req));
    audit(req, "Staff", "Change role", { staff_id: req.params.id, role: data.role });
    ok("Role changed.")(data)(req, res);
  }),
  staffStatus: asyncControllerWrapper(async (req: any, res: any) => {
    const active = Boolean(req.body && req.body.active);
    const data = await staff.setStatus({ id: req.params.id, active }, me(req));
    audit(req, "Staff", active ? "Reactivate" : "Suspend", { staff_id: req.params.id });
    ok(active ? "Reactivated." : "Suspended.")(data)(req, res);
  }),
  staffRemove: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await staff.remove({ id: req.params.id }, me(req));
    audit(req, "Staff", "Remove", { staff_id: req.params.id });
    ok("Removed.")(data)(req, res);
  }),

  rolesList: asyncControllerWrapper(async (req: any, res: any) => ok()(await rolesStore.list())(req, res)),
  roleCreate: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await rolesStore.create(req.body || {}, me(req));
    audit(req, "Staff roles", "Create role", { role: data.name, permissions: data.permissions });
    ok(`Role "${data.name}" created.`)(data)(req, res);
  }),
  roleUpdate: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await rolesStore.update(String(req.params.name || ""), req.body || {}, me(req));
    audit(req, "Staff roles", "Change role", { role: data.name, was: data.before, permissions: data.permissions, staff_moved: data.moved });
    ok("Role saved. Staff with this role have the new access now.")(data)(req, res);
  }),
  roleRemove: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await rolesStore.remove(String(req.params.name || ""));
    audit(req, "Staff roles", "Delete role", { role: data.deleted });
    ok("Role deleted.")(data)(req, res);
  }),

  catalogList: asyncControllerWrapper(async (req: any, res: any) => ok()(await catalog.list())(req, res)),
  catalogSave: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await catalog.save({ ...(req.body || {}), category: req.params.category || (req.body && req.body.category) }, me(req));
    audit(req, "Platform builder", "Save", { category: data.category });
    ok("Saved. Live for new campaigns now.")(data)(req, res);
  }),
  catalogBulk: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await catalog.saveMany(req.body || {}, me(req));
    audit(req, "Prices", "Bulk change", { categories: data.saved, count: ((req.body && req.body.changes) || []).length });
    ok(`Saved. ${data.saved.length} campaign ${data.saved.length === 1 ? "type" : "types"} changed; live for new campaigns now.`)(data)(req, res);
  }),
  feesGet: asyncControllerWrapper(async (req: any, res: any) => ok()(await catalog.fees())(req, res)),
  feesSave: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await catalog.saveFees(req.body || {}, me(req));
    audit(req, "Prices", "Fees", { vat_pct: data.vat_pct, bundle_fee_2: data.bundle_fee_2, bundle_fee_3: data.bundle_fee_3 });
    ok("Fees saved. New campaigns and bundles use them now.")(data)(req, res);
  }),
  catalogReset: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await catalog.reset({ category: req.params.category });
    audit(req, "Platform builder", "Reset", { category: req.params.category });
    ok("Back to the built-in settings.")(data)(req, res);
  }),

  legalList: asyncControllerWrapper(async (req: any, res: any) => ok()(await legal.list())(req, res)),
  legalGet: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await legal.get({ slug: req.params.slug, version: req.query.version });
    if (req.query.download) {
      return res.status(200).attachment(`${data.slug}-v${data.version || 0}.md`).type("text/markdown").send(`# ${data.title}\n\nVersion ${data.version || 0}\n\n${data.body}`);
    }
    return ok()(data)(req, res);
  }),
  legalPublish: asyncControllerWrapper(async (req: any, res: any) => {
    const data = await legal.publish({ ...(req.body || {}), slug: req.params.slug }, me(req));
    audit(req, "Policies", "Publish", data);
    ok(`Published as version ${data.version}.`)(data)(req, res);
  }),
  legalPublic: asyncControllerWrapper(async (req: any, res: any) => ok()(await legal.publicGet({ slug: req.params.slug }))(req, res)),

  exportKinds: asyncControllerWrapper(async (req: any, res: any) => ok()(exportsSvc.KINDS)(req, res)),
  exportRun: asyncControllerWrapper(async (req: any, res: any) => {
    const out = await exportsSvc.build({ kind: req.params.kind, from: req.query.from, to: req.query.to });
    audit(req, "Exports", "Download", { kind: req.params.kind, from: req.query.from, to: req.query.to, rows: out.count });
    res.status(200).attachment(out.filename).type("text/csv").send(out.csv);
  }),

  messages: asyncControllerWrapper(async (req: any, res: any) => ok()(await messages.list(req.query || {}))(req, res)),
  ledgerSummary: asyncControllerWrapper(async (req: any, res: any) => ok()(await ledger.summary(req.query || {}))(req, res)),
  ledgerEntries: asyncControllerWrapper(async (req: any, res: any) => ok()(await ledger.entries(req.query || {}))(req, res)),
};
