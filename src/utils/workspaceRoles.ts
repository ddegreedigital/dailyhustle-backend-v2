/**
 * What each workspace role may do. Checked on the server for every employer
 * request; the dashboards only hide what a role can't use.
 */
const PERMISSIONS = {
  // Only the Owner can take money out of the wallet.
  Owner: ["campaigns.view", "campaigns.edit", "submissions.review", "wallet.view", "wallet.fund", "wallet.withdraw", "analytics.view", "team.manage", "settings.edit"],
  "Campaign manager": ["campaigns.view", "campaigns.edit", "submissions.review", "analytics.view"],
  Reviewer: ["campaigns.view", "submissions.review"],
  Finance: ["campaigns.view", "wallet.view", "wallet.fund", "analytics.view"],
};

const can = (role, permission) => Boolean(PERMISSIONS[role] && PERMISSIONS[role].includes(permission));

module.exports = { PERMISSIONS, can };
