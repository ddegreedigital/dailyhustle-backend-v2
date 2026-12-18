/**
 * Bundle step details are passed to taskService.create under this key. A
 * Symbol can't come from a request body, so only the bundles service can set
 * a campaign's step and its rule.
 */
module.exports = Symbol("bundle");
