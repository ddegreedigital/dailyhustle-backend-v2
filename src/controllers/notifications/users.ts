const notificationService = require("../../services/notifications");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");

const userNotificationController = {
  read: asyncControllerWrapper(async (req, res) => {
    const user_id = req.user.currentUser._id;
    
    // Get notifications for the user
    const notifications = await notificationService.read({
      user_id,
      ...req.query,
    });

    sendResponse(
      200,
      "Successfully",
      notifications[0]
    )(req, res);

    await notificationService.markAsRead({ user_id });
  }),

  unreadCount: asyncControllerWrapper(async (req, res) => {
    const user_id = req.user.currentUser._id;
    
    const data = await notificationService.unreadCount({ user_id });
    
    sendResponse(200, "Successfully", data)(req, res);
  }),
};

module.exports = userNotificationController;
