const router = require("express").Router();

const { sendResponse } = require("../utils/helpers");
const health = require("./v1/health");
const example = require("./v1/example");
const users = require("./v1/users");
const auths = require("./v1/auth");
const tasks = require("./v1/tasks");
const taskProof = require("./v1/taskProof");
const files = require("./v1/files");
const payments = require("./v1/payments");
const advertisers = require("./v1/advertisers");
const transactions = require("./v1/transactions");
const referrals = require("./v1/referrals");
const notifications = require("./v1/notifications");
const trails = require("./v1/trails");
const notificationBroadcast = require("./v1/notificationBroadcast");
const settings = require("./v1/settings");
const dashboard = require("./v1/dashboard");
const push = require("./v1/push");
const adminTools = require("./v1/admin");
const legal = require("./v1/legal");
const publicApi = require("./v1/publicApi");
const privacy = require("./v1/privacy");
const kyc = require("./v1/kyc");
const drafts = require("./v1/drafts");

router.use("/v1/users/health", health);

if (process.env.NODE_ENV !== "production") {
  router.use("/v1/example", example);
}
router.use("/v1/users", users);
router.use("/v1/health", health);
router.use("/v1/auths", auths);
router.use("/v1/tasks", tasks);
router.use("/v1/task-proof", taskProof);
router.use("/v1/files", files);
router.use("/v1/payments", payments);
router.use("/v1/advertisers", advertisers);
router.use("/v1/transactions", transactions);
router.use("/v1/referrals", referrals);
router.use("/v1/notifications", notifications);
router.use("/v1/trails", trails);
router.use("/v1/notification-broadcast", notificationBroadcast);
router.use("/v1/settings", settings);
router.use("/v1/dashboard", dashboard);
router.use("/v1/push", push);
router.use("/v1/admin", adminTools);
router.use("/v1/legal", legal);
router.use("/v1/api", publicApi);
router.use("/v1/privacy", privacy);
router.use("/v1/kyc", kyc);
router.use("/v1/drafts", drafts);

// handling route 404 errors
router.use((req, res) => {
  sendResponse(404, `Cannot ${req.method} ${req.originalUrl}`)(req, res);
});

module.exports = router;
