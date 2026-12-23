/**
 * Staff roles a Super Admin makes, on top of the six built-in ones.
 *
 * Rules:
 * - built-in roles can't be changed, renamed or deleted, and their names
 *   (in any letter case) can't be reused;
 * - a made role always has "view" and can never have "staff.manage", so no
 *   role but Super Admin can add staff or make roles;
 * - a role that staff still hold can't be deleted (move them first);
 * - renaming a role moves everyone who holds it to the new name.
 *
 * Roles are cached in memory (utils/adminRoles) and re-read from the
 * database at most every 30 seconds, or at once after a change here.
 */
const { adminRoleModel, adminModel } = require("../models");
const { AppError } = require("../middleware/error");
const adminRoles = require("../utils/adminRoles");
const logger = require("../logger");

const MAX_ROLES = 30;
const FRESH_MS = 30 * 1000;
let loadedAt = 0;
let loading: Promise<any> | null = null;

const refresh = async () => {
  const rows = await adminRoleModel.find({}).lean();
  adminRoles.setCustom(rows || []);
  loadedAt = Date.now();
  return rows || [];
};

/** Make sure made roles are loaded and recent. A failed read keeps the last good list. */
const ensureFresh = async () => {
  if (Date.now() - loadedAt < FRESH_MS) return;
  if (!loading) loading = refresh().catch((err: any) => { logger.error(err); loadedAt = Date.now() - FRESH_MS + 5000; }).finally(() => { loading = null; });
  await loading;
};

const cleanName = (s: any) => String(s || "").replace(/\s+/g, " ").trim();
const keyOf = (s: any) => cleanName(s).toLowerCase();
const cleanPerms = (list: any) => {
  if (!Array.isArray(list)) throw new AppError(400, "Choose what this role can do.");
  const bad = list.filter((p) => !adminRoles.ALL.includes(p));
  if (bad.length) throw new AppError(400, `Unknown permission: ${bad.join(", ")}.`);
  if (list.some((p) => adminRoles.RESERVED.includes(p))) throw new AppError(400, "Only the Super Admin role can manage staff and roles.");
  const out = ["view", ...list.filter((p) => p !== "view")];
  if (out.length < 2) throw new AppError(400, "Choose at least one thing this role can do besides viewing.");
  return [...new Set(out)];
};
const check = ({ name, description }: any) => {
  const n = cleanName(name);
  if (n.length < 3 || n.length > 40) throw new AppError(400, "Give the role a name of 3 to 40 characters.");
  if (!/^[\p{L}\p{N} &'()-]+$/u.test(n)) throw new AppError(400, "Use letters, numbers, spaces and & ' ( ) - in the role name.");
  if (Object.keys(adminRoles.BUILT_IN).some((b) => b.toLowerCase() === n.toLowerCase())) throw new AppError(400, `"${n}" is a built-in role. Choose another name.`);
  const d = String(description || "").trim();
  if (d.length > 200) throw new AppError(400, "Keep the description to 200 characters.");
  return { name: n, description: d };
};

const holders = async (name: string) => adminModel.countDocuments({ role: name, is_archived: { $ne: true } });

const list = async () => {
  await refresh().catch((err: any) => logger.error(err));
  const rows = adminRoles.all();
  const counts = await adminModel.aggregate([{ $match: { is_archived: { $ne: true } } }, { $group: { _id: "$role", n: { $sum: 1 } } }]).catch(() => []);
  const by = new Map((counts || []).map((c: any) => [c._id, c.n]));
  return {
    roles: rows.map((r: any) => ({ ...r, staff: by.get(r.name) || 0 })),
    permissions: adminRoles.ALL.map((k: string) => ({ key: k, label: adminRoles.PERMISSIONS[k], super_admin_only: adminRoles.RESERVED.includes(k) })),
    max: MAX_ROLES,
  };
};

const create = async (body: any = {}, actor: any = {}) => {
  const { name, description } = check(body);
  const permissions = cleanPerms(body.permissions);
  if ((await adminRoleModel.countDocuments({})) >= MAX_ROLES) throw new AppError(400, `You can have up to ${MAX_ROLES} roles of your own. Delete one you no longer use.`);
  if (await adminRoleModel.findOne({ key: keyOf(name) })) throw new AppError(400, `A role called "${name}" already exists.`);
  const doc = await adminRoleModel.create({ name, key: keyOf(name), description, permissions, created_by: actor._id, updated_by: actor._id });
  await refresh();
  return { name: doc.name, description: doc.description, permissions: doc.permissions, built_in: false };
};

const update = async (oldName: string, body: any = {}, actor: any = {}) => {
  if (adminRoles.isBuiltIn(oldName)) throw new AppError(400, "Built-in roles can't be changed. Make a new role instead.");
  const doc = await adminRoleModel.findOne({ name: oldName });
  if (!doc) throw new AppError(404, "Role not found.");
  const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k);
  const { name, description } = check({ name: has("name") ? body.name : doc.name, description: has("description") ? body.description : doc.description });
  const permissions = has("permissions") ? cleanPerms(body.permissions) : doc.permissions;
  if (name !== doc.name && (await adminRoleModel.findOne({ key: keyOf(name), _id: { $ne: doc._id } }))) throw new AppError(400, `A role called "${name}" already exists.`);
  await adminRoleModel.updateOne({ _id: doc._id }, { $set: { name, key: keyOf(name), description, permissions, updated_by: actor._id } });
  let moved = 0;
  if (name !== doc.name) {
    const r = await adminModel.updateMany({ role: doc.name }, { $set: { role: name } });
    moved = (r && (r.modifiedCount || r.nModified)) || 0;
  }
  await refresh();
  return { name, description, permissions, built_in: false, moved, before: { name: doc.name, permissions: doc.permissions } };
};

const remove = async (name: string) => {
  if (adminRoles.isBuiltIn(name)) throw new AppError(400, "Built-in roles can't be deleted.");
  const doc = await adminRoleModel.findOne({ name });
  if (!doc) throw new AppError(404, "Role not found.");
  const n = await holders(name);
  if (n > 0) throw new AppError(400, `${n} staff member${n === 1 ? "" : "s"} still ${n === 1 ? "has" : "have"} this role. Give them another role first.`);
  await adminRoleModel.deleteOne({ _id: doc._id });
  await refresh();
  return { deleted: name };
};

module.exports = { list, create, update, remove, ensureFresh, refresh, MAX_ROLES };
