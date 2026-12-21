const notificationBroadcastModel = require("../models/notificationBroadcast");
const validation = require("./validation/notificationBroadcast");
const BaseService = require("./base");
const helpers = require("../utils/helpers");
const { asyncLibWrapper } = require("../utils/wrappers");
const { AppError } = require("../middleware/error");
const notificationService = require("./notifications");
const { userModel, advertiserModel } = require("../models");
const logger = require("../logger");

class NotificationBroadcastService extends BaseService {
  constructor() {
    super(notificationBroadcastModel, validation);
  }

  create = asyncLibWrapper(async (params) => {
    const { error } = this.validation.create(params);
    if (error) throw new AppError(400, error.details[0].message);

    // Calculate next_send_date based on scheduling_strategy
    params.next_send_date = this._calculateNextSendDate(
      params.scheduling_strategy,
      params.interval_days,
    );

    const doc = await this.model.create(params);
    if (!doc) throw new AppError(500, "Internal server error.");

    // Check if should send immediately (if next_send_date is now or in the past)
    const now = new Date();
    if (doc.next_send_date <= now) {
      await this._sendBroadcast(doc);

      // Update after sending
      const updates: Record<string, unknown> = {
        status: "Active",
        last_sent_date: now,
      };

      // Calculate next send date for recurring broadcasts
      if (doc.scheduling_strategy !== "Once") {
        updates.next_send_date = this._calculateNextSendDate(
          doc.scheduling_strategy,
          doc.interval_days,
          now,
        );
      } else {
        updates.status = "Ended";
        updates.is_active = false;
      }

      await this.model.findByIdAndUpdate(doc._id, { $set: updates });
    }

    return doc;
  });

  update = asyncLibWrapper(async (params, selectFields = null) => {
    const { error } = this.validation.update(params);
    if (error) throw new AppError(400, error.details[0].message);

    const doc = await this.model.findById(params.id);
    if (!doc) throw new AppError(404, "Record not found.");

    // // Calculate next_send_date based on scheduling_strategy
    // params.next_send_date = this._calculateNextSendDate(
    //   params.scheduling_strategy,
    //   params.interval_days,
    // );

    // const now = new Date();

    // // Determine initial status based on next_send_date
    // if (params.next_send_date > now) {
    //   // Future date = Scheduled
    //   params.status = "Scheduled";
    // } else if (params.next_send_date <= now) {
    //   // Past/current date = will send immediately, status set after sending
    //   params.status = "Active";
    // }

    if (params.status === "Ended") {
      params.is_active = false;
    }

    const update_query = this.model.findByIdAndUpdate(
      params.id,
      { $set: params },
      { new: true },
    );

    // Apply select fields if provided
    if (selectFields) {
      update_query.select(selectFields);
    }

    const updated = await update_query;

    if (!updated) throw new AppError(500, "Internal server error.");

    // // Check if should send immediately (if next_send_date is now or in the past)
    // if (updated.next_send_date <= now) {
    //   await this._sendBroadcast(updated);

    //   // Update after sending
    //   const updates = {
    //     last_sent_date: now,
    //   };

    //   // Calculate next send date for recurring broadcasts
    //   if (updated.scheduling_strategy !== "Once") {
    //     // Recurring broadcast
    //     updates.next_send_date = this._calculateNextSendDate(
    //       updated.scheduling_strategy,
    //       updated.interval_days,
    //       now,
    //     );
    //     updates.status = "Scheduled"; // Next occurrence scheduled
    //   } else {
    //     // One-time broadcast - end it
    //     updates.status = "Ended";
    //     updates.is_active = false;
    //     updates.next_send_date = null;
    //   }

    //   await this.model.findByIdAndUpdate(updated._id, { $set: updates });
    // }

    return updated;
  });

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
      title: 1,
      message: 1,
      target_app: 1,
      notification_type: 1,
      status: 1,
      scheduling_strategy: 1,
      interval_days: 1,
      last_sent_date: 1,
      next_send_date: 1,
      is_active: 1,
    };
  }

  _getDefaultQuery() {
    return {};
  }

  _buildSearchStage(searchTerm) {
    const searchRegex = new RegExp(helpers.escapeRegex(searchTerm), "i");
    return {
      $match: {
        $or: [
          { title: searchRegex },
          { message: searchRegex },
          { status: searchRegex },
        ],
      },
    };
  }

  sendScheduledBroadcasts = asyncLibWrapper(async () => {
    const now = new Date();

    // Find broadcasts that are due to be sent
    const broadcasts = await this.model.find({
      is_active: true,
      next_send_date: { $lte: now },
    });

    for (const broadcast of broadcasts) {
      try {
        await this._sendBroadcast(broadcast);

        const updates: Record<string, unknown> = {
          status: "Active",
          last_sent_date: now,
        };

        // Calculate next send date for recurring broadcasts
        if (broadcast.scheduling_strategy !== "Once") {
          updates.next_send_date = this._calculateNextSendDate(
            broadcast.scheduling_strategy,
            broadcast.interval_days,
            now,
          );
        } else {
          updates.status = "Ended";
          updates.is_active = false;
        }

        await this.model.findByIdAndUpdate(broadcast._id, { $set: updates });
      } catch (error) {
        logger.error(`Error sending broadcast ${broadcast._id}:`, error);
      }
    }

    return { sent: broadcasts.length };
  });

  endExpiredBroadcasts = asyncLibWrapper(async () => {
    // Find broadcasts that are still active but have no next_send_date
    // or broadcasts with "Once" strategy that have already been sent
    const result = await this.model.updateMany(
      {
        is_active: true,
        $or: [
          { next_send_date: null },
          {
            scheduling_strategy: "Once",
            last_sent_date: { $ne: null },
          },
        ],
      },
      {
        $set: {
          status: "Ended",
          is_active: false,
        },
      },
    );

    logger.info(`Ended ${result.modifiedCount} expired broadcasts`);

    return {
      ended: result.modifiedCount,
      message: `Successfully ended ${result.modifiedCount} expired broadcasts`,
    };
  });

  _sendBroadcast = asyncLibWrapper(async (broadcast) => {
    let recipients = [];

    if (broadcast.target_app.includes("Worker")) {
      const workers = await userModel.find({
        status: true,
        is_deleted: false,
        is_archived: false,
      });
      recipients = [...recipients, ...workers];
    }

    if (broadcast.target_app.includes("Employer")) {
      const employers = await advertiserModel.find({
        status: true,
        is_deleted: false,
        is_archived: false,
      });
      recipients = [...recipients, ...employers];
    }

    for (const recipient of recipients) {
      const notificationChannels = {
        email: broadcast.notification_type.includes("Email"),
        inapp: broadcast.notification_type.includes("Inapp"),
        push: broadcast.notification_type.includes("Push"),
        sms: broadcast.notification_type.includes("SMS"),
      };

      const recipientData: Record<string, unknown> = {
        email: recipient.email,
        type: "SINGLE",
      };

      if (recipient.role === "User" || !recipient.role) {
        recipientData.user_id = recipient._id;
      } else {
        recipientData.advertiser_id = recipient._id;
      }

      await notificationService.notify(
        "broadcast_notification",
        recipientData,
        notificationChannels,
        {
          title: broadcast.title,
          message: broadcast.message,
          first_name: recipient.first_name,
          last_name: recipient.last_name,
        },
      );
    }
  });

  _calculateNextSendDate(strategy, intervalDays = null, fromDate = null) {
    const baseDate = fromDate || new Date();
    const nextDate = new Date(baseDate);

    // Set to 9 AM
    nextDate.setHours(9, 0, 0, 0);

    switch (strategy) {
      case "Once":
        // If fromDate is provided, it means we're calculating after sending
        // For "Once", there's no next date
        return fromDate ? null : nextDate;

      case "Every Day":
        // Next day at 9 AM
        nextDate.setDate(nextDate.getDate() + 1);
        break;

      case "Every New Week": {
        // Next Monday at 9 AM
        const daysUntilMonday = (8 - nextDate.getDay()) % 7 || 7;
        nextDate.setDate(nextDate.getDate() + daysUntilMonday);
        break;
      }

      case "Every Monday":
        nextDate.setDate(
          nextDate.getDate() + ((8 - nextDate.getDay()) % 7 || 7),
        );
        break;

      case "Every Tuesday":
        nextDate.setDate(
          nextDate.getDate() + ((9 - nextDate.getDay()) % 7 || 7),
        );
        break;

      case "Every Wednesday":
        nextDate.setDate(
          nextDate.getDate() + ((10 - nextDate.getDay()) % 7 || 7),
        );
        break;

      case "Every Thursday":
        nextDate.setDate(
          nextDate.getDate() + ((11 - nextDate.getDay()) % 7 || 7),
        );
        break;

      case "Every Friday":
        nextDate.setDate(
          nextDate.getDate() + ((12 - nextDate.getDay()) % 7 || 7),
        );
        break;

      case "Every Saturday":
        nextDate.setDate(
          nextDate.getDate() + ((13 - nextDate.getDay()) % 7 || 7),
        );
        break;

      case "Every Sunday":
        nextDate.setDate(
          nextDate.getDate() + ((14 - nextDate.getDay()) % 7 || 7),
        );
        break;

      case "Every X Days":
        if (!intervalDays)
          throw new Error("interval_days is required for 'Every X Days'");
        nextDate.setDate(nextDate.getDate() + intervalDays);
        break;

      case "Every New Month":
        // First day of next month at 9 AM
        nextDate.setMonth(nextDate.getMonth() + 1, 1);
        break;

      default:
        throw new Error(`Unknown scheduling strategy: ${strategy}`);
    }

    return nextDate;
  }
}

module.exports = new NotificationBroadcastService();
