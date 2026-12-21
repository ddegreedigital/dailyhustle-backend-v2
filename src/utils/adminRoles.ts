/**
 * DailyHustle staff roles and what each may do. Checked on the server for
 * every admin request (see isLoggedInAdmin); the admin app only hides what a
 * role can't use.
 */
const ALL = ["view", "staff.manage", "tasks.review", "tasks.manage", "users.manage", "finance.manage", "content.manage", "settings.manage", "appeals.decide", "export"];

const ROLES = {
  "Super Admin": ALL,
  Admin: ALL.filter((p) => p !== "staff.manage"),
  Finance: ["view", "finance.manage", "export"],
  Reviewer: ["view", "tasks.review", "appeals.decide"],
  Support: ["view", "users.manage", "appeals.decide"],
  Content: ["view", "content.manage"],
};

const DESCRIPTIONS = {
  "Super Admin": "Everything, including staff and roles.",
  Admin: "Everything except staff and roles.",
  Finance: "Withdrawals, money ledger, payout settings, exports.",
  Reviewer: "Approves campaigns and submissions, decides appeals.",
  Support: "Workers and employers: status, ID checks, appeals.",
  Content: "Policies and terms, broadcasts and messages.",
};

const can = (role, permission) => Boolean(ROLES[role] && ROLES[role].includes(permission));

/**
 * The permission an admin request needs, from its method and path. First
 * match wins; anything not listed needs only "view" for reads and
 * "settings.manage" for changes, so a new admin route is never open to all
 * roles by accident.
 */
const RULES = [
  [/\/admin\/staff/, null, "staff.manage"],
  [/\/admin\/me$/, null, "view"],
  [/\/admin\/exports/, null, "export"],
  [/\/dashboard\/details\/csv/, null, "export"],
  [/\/admin\/ledger/, null, "finance.manage"],
  [/\/admin\/funding/, null, "finance.manage"],
  [/\/admin\/privacy/, "GET", "view"],
  [/\/admin\/privacy/, null, "users.manage"],
  [/\/admin\/messages/, "GET", "view"],
  [/\/admin\/legal/, "GET", "view"],
  [/\/admin\/legal/, null, "content.manage"],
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
  [/\/advertisers\/[^/]+\/political\/letter\/admins/, "GET", "tasks.review"],
  [/\/advertisers\/[^/]+\/political\/admins/, "POST", "tasks.review"],
  [/\/tasks\/[^/]+\/bank-match/, null, "tasks.review"],
  [/\/tasks\/[^/]+\/(ugc\/dispute|creative\/misuse|creative\/remove|data\/review)\/admins/, "POST", "tasks.review"],
  [/\/tasks\/(admins\/approval|[^/]+\/admins\/approval|submissions\/admins|[^/]+\/exceptions\/admins)/, null, "tasks.review"],
  [/\/task-proof\/[^/]+\/appeal/, null, "appeals.decide"],
  [/\/tasks\//, "GET", "view"],
  [/\/tasks/, null, "tasks.manage"],
  [/\/notification-broadcast|\/notifications\/send/, "GET", "view"],
  [/\/notification-broadcast|\/notifications\/send/, null, "content.manage"],
  [/\/push\//, null, "view"],
];

const required = (method, url) => {
  const path = String(url || "").split("?")[0];
  const m = String(method || "GET").toUpperCase();
  for (const [re, verb, perm] of RULES) {
    if ((re as RegExp).test(path) && (!verb || verb === m)) return perm;
  }
  return m === "GET" ? "view" : "settings.manage";
};

module.exports = { ROLES, ALL, DESCRIPTIONS, can, required, ROLE_NAMES: Object.keys(ROLES) };
