const fs = require("fs").promises;
const path = require("path");
const { notificationModel, userModel, advertiserModel } = require("../models");
const validation = require("./validation/notification");
const BaseService = require("./base");
const helpers = require("../utils/helpers");
const { asyncLibWrapper, wrapper } = require("../utils/wrappers");
const { PROJECT_TITLE = "DailyHustle", SUPPORT_EMAIL = "support@dailyhustle.fun" } = process.env;
const sendMail = require("../thirdParty/sendMail");
const { sendSMS } = require("../thirdParty/termii");
const logger = require("../logger");
// const sendPush = require("../thirdParty/firebase");
const mongoose = require("mongoose");
const { AppError } = require("../middleware/error");

class NotificationService extends BaseService {
  constructor() {
    super(notificationModel, validation);
  }

  notify = wrapper(
    async (
      template,
      target, // { email, phone, device_id, user_id, type: ("SINGLE | BROADCAST")}
      options = { email: false, sms: false, inapp: false, push: false },
      params = {},
    ) => {
      if (options.email) {
        await this.sendEmail({ email: target.email, template }, params);
      }

      if (options.sms) {
        this.SMS({ phone: target.phone, template }, params);
      }

      if (options.push) {
        if (typeof this.sendPush === "function") {
          this.sendPush({ device_id: target.device_id, template }, params);
        } else if (target.user_id || target.advertiser_id) {
          logger.warn("Legacy push channel disabled; using web push on in-app notifications");
        }
      }

      if (options.inapp) {
        this.sendInApp(
          {
            user_id: target.user_id,
            advertiser_id: target.advertiser_id,
            push_to: target.user_id || target.advertiser_id,
            type: target.type,
            template,
          },
          params,
        );
      }
    },
  );

  notifyOrThrow = async (template, target, params = {}) => {
    await this.sendEmail({ email: target.email, template }, params);
  };

  sendEmail = async (headers, params) => {
    params.project_title = PROJECT_TITLE;
    params.support_email = SUPPORT_EMAIL;
    const log = require("./messageLog");
    try {
      await this._sendEmailNow(headers, params);
      log.record({ channel: "email", template: headers.template, to: headers.email, status: "sent" });
    } catch (err) {
      log.record({ channel: "email", template: headers.template, to: headers.email, status: "failed", error: err && err.message });
      throw err;
    }
  };

  _sendEmailNow = async (headers, params) => {
    await sendMail({
      email: headers.email,
      subject: await this._getTemplateString(
        `email/${headers.template}.json`,
        "subject",
        params,
      ),
      message: await this._getTemplateString(
        `email/${headers.template}.json`,
        "body",
        params,
      ),
    });
  };

  SMS = wrapper(async (headers, params) => {
    params.project_title = PROJECT_TITLE;
    const log = require("./messageLog");
    try {
      await this._sendSMSNow(headers, params);
      log.record({ channel: "sms", template: headers.template, to: headers.phone, status: "sent" });
    } catch (err) {
      log.record({ channel: "sms", template: headers.template, to: headers.phone, status: "failed", error: err && err.message });
      throw err;
    }
  });

  _sendSMSNow = async (headers, params) => {
    await sendSMS({
      phone: headers.phone,
      message: await this._getTemplateString(
        `sms/${headers.template}.json`,
        "body",
        params,
      ),
    });
  };

  // sendPush = wrapper(async (headers, params) => {
  //   params.project_title = PROJECT_TITLE;

  //   const title = await this._getTemplateString(
  //     `push/${headers.template}.json`,
  //     "title",
  //     params
  //   );

  //   const description = await this._getTemplateString(
  //     `push/${headers.template}.json`,
  //     "description",
  //     params
  //   );

  //   sendPush(title, description, headers.device_id, params.metadata);
  // });

  sendInApp = wrapper(async (headers, params) => {
    params.project_title = PROJECT_TITLE;

    const title = await this._getTemplateString(
      `inapps/${headers.template}.json`,
      "title",
      params,
    );

    const description = await this._getTemplateString(
      `inapps/${headers.template}.json`,
      "description",
      params,
    );

    await notificationModel.create({
      user_id: headers.user_id,
      advertiser_id: headers.advertiser_id,
      title,
      description,
      type: headers.type,
      metadata: params.metadata,
    });

    // Same message as a push alert on the person's phone, if they turned
    // alerts on. Never blocks or fails the in-app notification.
    if (headers.push_to) {
      require("./push").fromInApp(headers.push_to, headers.template, title, description);
    }
  });

  _getTemplateString = wrapper(async (fileName, key, data) => {
    const filePath = path.join(__dirname, "../templates", fileName);

    const content = await fs.readFile(filePath, "utf8");
    const json = JSON.parse(content);

    const template = key.split(".").reduce((acc, k) => acc?.[k], json);
    if (!template) throw new Error(`Key '${key}' not found in '${fileName}'`);

    return helpers.parseTemplate(template, data);
  });

  // You can still override other methods as needed
  _getProjectionFields(download) {
    return {
      date: download
        ? {
          $dateToString: {
            date: "$createdAt",
            format: "%d-%m-%Y %H:%M",
          },
        }
        : "$createdAt",
      createdAt: 1,
      title: 1,
      description: 1,
      user_id: 1,
      advertiser_id: 1,
      is_read: 1,
      metadata: 1,
    };
  }

  // Example usage of update with selectFields parameter
  updateExample = asyncLibWrapper(async (params) => {
    const selectFields = "title description user_id"; // Only select specific fields
    return this.update(params, selectFields);
  });

  _getDefaultQuery() {
    return {};
  }

  _buildSearchStage(searchTerm) {
    const searchRegex = new RegExp(helpers.escapeRegex(searchTerm), "i");
    return {
      $match: {
        $or: [
          { name: searchRegex },
          { email: searchRegex },
          { role: searchRegex },
        ],
      },
    };
  }

  _getLookups() {
    return []; // By default, no lookups
  }

  unreadCount = asyncLibWrapper(async (params) => {
    const count = await this.model.countDocuments({
      ...params,
      is_read: false,
    });
    return { count };
  });

  markAsRead = asyncLibWrapper(async (params) => {
    await this.model.updateMany(
      { ...params, is_read: false },
      { $set: { is_read: true } },
    );
  });

  sendDirect = asyncLibWrapper(async (params) => {
    const { error } = validation.sendDirect(params);
    if (error) throw new AppError(400, error.details[0].message);

    const { title, description, target_app, notification_type, recipient_ids } =
      params;

    // Fetch recipients based on target_app
    let recipients = [];
    const recipientObjectIds = recipient_ids.map(
      (id) => new mongoose.Types.ObjectId(`${id}`),
    );

    if (target_app === "Worker") {
      recipients = await userModel.find({
        _id: { $in: recipientObjectIds },
        status: true,
        is_deleted: false,
        is_archived: false,
      });
    } else if (target_app === "Employer") {
      recipients = await advertiserModel.find({
        _id: { $in: recipientObjectIds },
        status: true,
        is_deleted: false,
        is_archived: false,
      });
    }

    if (recipients.length === 0) {
      throw new AppError(404, "No valid recipients found");
    }

    // Send notifications to all recipients
    const sentCount = { success: 0, failed: 0 };

    for (const recipient of recipients) {
      try {
        const notificationChannels = {
          email: notification_type.includes("Email"),
          inapp: notification_type.includes("Inapp"),
          push: notification_type.includes("Push"),
          sms: notification_type.includes("SMS"),
        };

        const recipientData: Record<string, unknown> = {
          email: recipient.email,
          type: "SINGLE",
        };

        if (target_app === "Worker") {
          recipientData.user_id = recipient._id;
        } else {
          recipientData.advertiser_id = recipient._id;
        }

        await this.notify(
          "direct_notification",
          recipientData,
          notificationChannels,
          {
            title,
            message: description,
            first_name: recipient.first_name,
            last_name: recipient.last_name,
          },
        );

        sentCount.success++;
      } catch (error) {
        logger.error(`Failed to send notification to ${recipient._id}:`, error);
        sentCount.failed++;
      }
    }

    return {
      total_recipients: recipients.length,
      sent: sentCount.success,
      failed: sentCount.failed,
    };
  });
}

module.exports = new NotificationService();
