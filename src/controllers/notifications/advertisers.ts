const notificationService = require("../../services/notifications");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");

const advertiserNotificationController = {
  read: asyncControllerWrapper(async (req, res) => {
    const advertiser_id = req.user.currentUser._id;

    // Get notifications for the advertiser
    const notifications = await notificationService.read({
      advertiser_id,
      ...req.query,
    });

    sendResponse(
      200,
      "Successfully",
      notifications[0]
    )(req, res);

    await notificationService.markAsRead({ advertiser_id });
  }),

  unreadCount: asyncControllerWrapper(async (req, res) => {
    const advertiser_id = req.user.currentUser._id;
    
    const data = await notificationService.unreadCount({ advertiser_id });
    
    sendResponse(200, "Successfully", data)(req, res);
  }),
};

module.exports = advertiserNotificationController;
