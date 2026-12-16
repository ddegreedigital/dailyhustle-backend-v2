const NotificationBroadcastService = require("../../services/notificationBroadcast");
const { sendResponse } = require("../../utils/helpers");
const { asyncControllerWrapper } = require("../../utils/wrappers");

const notificationBroadcastController = {
  create: asyncControllerWrapper(async (req, res) => {
    const params = {
      ...req.body,
    };

    await NotificationBroadcastService.create(params);
    sendResponse(201, "Broadcast created successfully.")(req, res);
  }),

  read: asyncControllerWrapper(async (req, res) => {
    const params = req.query;

    const data = await NotificationBroadcastService.read(params);

    if (req.query.download) {
      return res
        .status(200)
        .attachment("broadcasts.csv")
        .type("text/csv")
        .send(data);
    }

    sendResponse(200, "Successfully.", data[0])(req, res);
  }),

  readSingle: asyncControllerWrapper(async (req, res) => {
    const data = await NotificationBroadcastService.readSingle(req.params);
    sendResponse(200, "Successfully.", data)(req, res);
  }),

  update: asyncControllerWrapper(async (req, res) => {
    await NotificationBroadcastService.update({
      ...req.body,
      id: req.params.id,
    });
    sendResponse(200, "Broadcast updated successfully.")(req, res);
  }),

  delete: asyncControllerWrapper(async (req, res) => {
    await NotificationBroadcastService.delete(req.params);
    sendResponse(200, "Broadcast deleted successfully.")(req, res);
  }),
};

module.exports = notificationBroadcastController;
