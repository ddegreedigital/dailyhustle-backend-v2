/**
 * DailyHustle staff roles and what each may do. Checked on the server for
 * every admin request (see isLoggedInAdmin); the admin app only hides what a
 * role can't use.
 *
 * Six roles are built in and can't be changed. A Super Admin can make more
 * (services/adminRolesStore.ts); those are kept in memory here via
 * setCustom(), so the check on every request stays fast.
 */
const ALL = ["view", "staff.manage", "tasks.review", "tasks.manage", "spend.approve", "users.manage", "finance.manage", "content.manage", "settings.manage", "appeals.decide", "export", "records.delete"];

/** What each permission means, in plain words (shown when making a role). */
const PERMISSIONS: Record<string, string> = {
  view: "See the admin screens and reports (every role has this).",
  "staff.manage": "Invite and remove staff, change roles, make roles. Super Admin only.",
  "tasks.review": "Approve or reject campaigns, submissions and Special Task entries; match provider reports.",
  "tasks.manage": "Create and edit Special Tasks, campaigns and the price list.",
  "spend.approve": "Give the second approval for Special Tasks paid from DailyHustle's wallet, confirm money added to it, and release held payouts.",
  "users.manage": "Workers and employers: status, ID checks, privacy requests.",
  "finance.manage": "Withdrawals, money ledger, funding and payout settings.",
  "content.manage": "Policies and terms, broadcasts and messages.",
  "settings.manage": "Platform settings: fees, VAT, bundle rates, approval limits.",
  "appeals.decide": "Decide workers' and employers' appeals.",
  export: "Download data as CSV.",
  "records.delete": "Delete workers', employers' accounts and stopped campaigns for good. Super Admin only.",
};
/** Only built-in Super Admin may hold these; a made role never can (stops a role giving itself more power). */
const RESERVED = ["staff.manage", "records.delete"];

const BUILT_IN: Record<string, string[]> = {
  "Super Admin": ALL,
  Admin: ALL.filter((p) => !RESERVED.includes(p)),
  Finance: ["view", "finance.manage", "spend.approve", "export"],
  Reviewer: ["view", "tasks.review", "appeals.decide"],
  Support: ["view", "users.manage", "appeals.decide"],
  Content: ["view", "content.manage"],
};

const DESCRIPTIONS: Record<string, string> = {
  "Super Admin": "Everything, including staff and roles.",
  Admin: "Everything except staff, roles and deleting accounts.",
  Finance: "Withdrawals, money ledger, payout settings, second approvals, exports.",
  Reviewer: "Approves campaigns and submissions, decides appeals.",
  Support: "Workers and employers: status, ID checks, appeals.",
  Content: "Policies and terms, broadcasts and messages.",
};

let custom = new Map<string, { permissions: string[]; description: string }>();
const setCustom = (list: any[]) => {
  custom = new Map((list || []).map((r) => [r.name, { permissions: (r.permissions || []).filter((p: string) => ALL.includes(p) && !RESERVED.includes(p)), description: r.description || "" }]));
};
const isBuiltIn = (role: string) => Object.prototype.hasOwnProperty.call(BUILT_IN, role);
const permsOf = (role: string) => (isBuiltIn(role) ? BUILT_IN[role] : custom.has(role) ? custom.get(role)!.permissions : []);
const exists = (role: string) => isBuiltIn(role) || custom.has(role);
const can = (role: string, permission: string) => permsOf(role).includes(permission);
const all = () => [
  ...Object.keys(BUILT_IN).map((name) => ({ name, description: DESCRIPTIONS[name], permissions: BUILT_IN[name], built_in: true })),
  ...[...custom.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, r]) => ({ name, description: r.description, permissions: r.permissions, built_in: false })),
];

const RULES: Array<[RegExp, string | null, string]> = [
  [/\/admin\/staff/, null, "staff.manage"],
  [/\/admin\/roles/, null, "staff.manage"],
  [/\/admin\/me$/, null, "view"],
  // Deleting for good: Super Admin only. Checking what blocks a delete is a read.
  [/\/admin\/accounts\/[^/]+\/[^/]+\/delete-check/, "GET", "view"],
  [/\/admin\/accounts\/[^/]+\/[^/]+\/delete$/, null, "records.delete"],
  [/\/admin\/campaigns\/[^/]+\/delete$/, null, "records.delete"],
  [/\/tasks\/[^/]+\/admins$/, "DELETE", "records.delete"],
  [/\/admin\/accounts/, "GET", "view"],
  [/\/admin\/accounts/, null, "users.manage"],
  [/\/admin\/campaigns/, null, "tasks.manage"],
  [/\/admin\/conversations/, "GET", "view"],
  [/\/admin\/conversations/, null, "users.manage"],
  [/\/admin\/exports/, null, "export"],
  [/\/dashboard\/details\/csv/, null, "export"],
  // VAT owed and reconciliation: anyone can view; Finance runs a check.
  [/\/admin\/vat/, "GET", "view"],
  [/\/admin\/reconcile/, "GET", "view"],
  [/\/admin\/reconcile/, null, "finance.manage"],
  // Adding DailyHustle's own money: Finance records, a second person confirms.
  [/\/admin\/platform-wallet/, null, "finance.manage"],
  [/\/admin\/employer-withdrawals/, null, "finance.manage"],
  [/\/admin\/company-account/, "GET", "finance.manage"],
  [/\/admin\/company-account/, null, "staff.manage"],
  [/\/admin\/held-payouts/, "GET", "view"],
  [/\/admin\/held-payouts/, null, "tasks.review"],
  [/\/admin\/platform-funding\/[^/]+\/decision/, null, "spend.approve"],
  [/\/admin\/platform-funding/, "GET", "view"],
  [/\/admin\/platform-funding/, null, "finance.manage"],
  [/\/admin\/ledger/, null, "finance.manage"],
  [/\/admin\/funding/, null, "finance.manage"],
  [/\/admin\/privacy/, "GET", "view"],
  [/\/admin\/privacy/, null, "users.manage"],
  [/\/admin\/messages/, "GET", "view"],
  [/\/admin\/legal/, "GET", "view"],
  [/\/admin\/legal/, null, "content.manage"],
  [/\/admin\/pricing-fees/, "GET", "view"],
  [/\/admin\/pricing-fees/, null, "settings.manage"],
  [/\/admin\/catalog/, "GET", "view"],
  [/\/admin\/catalog/, null, "tasks.manage"],
  [/\/withdrawals\//, null, "finance.manage"],
  [/\/settings/, "GET", "view"],
  [/\/settings/, null, "finance.manage"],
  [/\/appeal/, "GET", "view"],
  [/\/appeal/, null, "appeals.decide"],
  [/\/kyc\//, "GET", "view"],
  [/\/kyc\//, null, "users.manage"],
  [/\/(users|advertisers)\/[^/]+\/admins/, "PATCH", "users.manage"],
  [/\/tasks\/(spend-approvals|[^/]+\/spend-approval)\/admins/, "GET", "view"],
  [/\/tasks\/(spend-approvals|[^/]+\/spend-approval)\/admins/, null, "spend.approve"],
  [/\/tasks\/[^/]+\/entries\/(release|stop-payout)\/admins/, null, "spend.approve"],
  [/\/tasks\/[^/]+\/bank-match/, null, "tasks.review"],
  [/\/tasks\/[^/]+\/entries\/review\/admins/, null, "tasks.review"],
  [/\/tasks\/(admins\/approval|[^/]+\/admins\/approval|submissions\/admins|[^/]+\/exceptions\/admins)/, null, "tasks.review"],
  [/\/task-proof\/[^/]+\/appeal/, null, "appeals.decide"],
  [/\/tasks\//, "GET", "view"],
  [/\/tasks/, null, "tasks.manage"],
  [/\/notification-broadcast|\/notifications\/send/, "GET", "view"],
  [/\/notification-broadcast|\/notifications\/send/, null, "content.manage"],
  [/\/push\//, null, "view"],
];

const required = (method: string, url: string) => {
  const path = String(url || "").split("?")[0];
  const m = String(method || "GET").toUpperCase();
  for (const [re, verb, perm] of RULES) {
    if (re.test(path) && (!verb || verb === m)) return perm;
  }
  return m === "GET" ? "view" : "settings.manage";
};

module.exports = {
  ALL, PERMISSIONS, RESERVED, DESCRIPTIONS, BUILT_IN, ROLES: BUILT_IN, ROLE_NAMES: Object.keys(BUILT_IN),
  can, required, permsOf, exists, isBuiltIn, setCustom, all,
};
