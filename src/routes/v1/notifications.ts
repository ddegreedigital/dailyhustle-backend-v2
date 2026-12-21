const router = require("express").Router();
const { isLoggedIn, isLoggedInAdvertiser, isLoggedInAdmin } = require("../../middleware/auth");
const notificationController = require("../../controllers/notifications");
const userNotificationController = require("../../controllers/notifications/users");
const advertiserNotificationController = require("../../controllers/notifications/advertisers");

// Notification routes (all require authentication)
router.get("/", isLoggedIn, notificationController.read);
router.delete(
  "/:notification_id",
  isLoggedIn,
  notificationController.deleteSingle,
);

router.post("/send", isLoggedInAdmin, notificationController.sendDirect);

// User notification routes
router.get("/users", isLoggedIn, userNotificationController.read);
router.get(
  "/users/unread-count",
  isLoggedIn,
  userNotificationController.unreadCount,
);

// Advertiser notification routes
router.get("/advertisers", isLoggedInAdvertiser, advertiserNotificationController.read);
router.get(
  "/advertisers/unread-count",
  isLoggedInAdvertiser,
  advertiserNotificationController.unreadCount,
);

module.exports = router;
