const { advertiserModel, referralModel, walletModel } = require("../models");
const validation = require("./validation/user");
const BaseService = require("./base");
const helpers = require("../utils/helpers");
const { asyncLibWrapper } = require("../utils/wrappers");
const { listToCsv } = require("../utils/listToCsv");

const { AppError } = require("../middleware/error");
const mongoose = require("mongoose");

class AdvertiserService extends BaseService {
  constructor() {
    super(advertiserModel, validation);
  }

  update = asyncLibWrapper(
    async (params, currentUser: { _id?: unknown } = {}, selectFields = null) => {
      if (
        params.user_id &&
        params.user_id.toString() === currentUser._id.toString()
      ) {
        const { error } = validation.update(params);
        if (error) throw new AppError(400, error.details[0].message);
      }
      // else {
      //   const { error } = validation.updateStatus(params);
      //   if (error) throw new AppError(400, error.details[0].message);
      // }

      // check if the advertiser exists
      const doc = await this.model.findById(params.user_id);
      if (!doc) throw new AppError(404, "Record not found.");

      // check for existing email
      if ("email" in params) {
        const existingUser = await this.model.findOne({
          email: params.email,
          status: true,
          _id: { $ne: currentUser._id },
        });

        if (
          existingUser &&
          existingUser._id.toString() !== params.user_id.toString()
        )
          throw new AppError(
            409,
            "Advertiser with this email address already exists.",
          );
      }

      // check for existing phone number
      if ("phone" in params) {
        params.phone = helpers.formatPhoneNumber(params.phone.trim());

        const existingUser = await this.model.findOne({
          phone: params.phone,
          status: true,
          _id: { $ne: currentUser._id },
        });

        if (
          existingUser &&
          existingUser._id.toString() !== params.user_id.toString()
        )
          throw new AppError(
            409,
            "Advertiser with this phone number already exists.",
          );
      }

      if ("account_status" in params) {
        params["status"] = params.account_status == "active";
      }

      const update_query = this.model.findByIdAndUpdate(
        params.user_id,
        { $set: params },
        { new: true },
      );

      // Apply select fields if provided
      if (selectFields) {
        update_query.select(selectFields);
      }

      const updated = await update_query;

      if (!updated) throw new AppError(500, "Internal server error.");

      return updated;
    },
  );

  userExist = asyncLibWrapper(async (id, selectProperties = null) => {
    if (!id) throw new Error("Invalid advertiser identifier");

    const orConditions = helpers.buildIdentifierConditions(id);
    if (orConditions.length === 0) {
      throw new Error("No valid identifier format provided");
    }

    let query = this.model.findOne({ $or: orConditions, role: "Advertiser" });
    if (selectProperties) query = query.select(selectProperties);
    return query;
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
      _id: 1,
      first_name: 1,
      last_name: 1,
      email: 1,
      phone: 1,
    };
  }

  referralHistory = asyncLibWrapper(async (params) => {
    /* eslint-disable prefer-const */
    let {
      pageNo,
      limitNo,
      filter = "createdAt",
      order = "-1",
      search,
      user_id,
    } = params;
    /* eslint-disable prefer-const */

    pageNo = pageNo ? +pageNo : 1;
    limitNo = limitNo ? +limitNo : 10;

    const sort = { $sort: { date: -1 } };

    if (filter) {
      if (!order) order = 1;
      sort["$sort"][filter] = parseInt(order);
    }

    const pipeline = [
      {
        $match: {
          referrer: new mongoose.Types.ObjectId(user_id),
          status: true,
          is_deleted: false,
          role: "Advertiser",
        },
      },
      {
        $lookup: {
          from: "referrals",
          foreignField: "referred.friend",
          localField: "_id",
          as: "referral",
        },
      },
      {
        $unwind: {
          path: "$referral",
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $project: {
          _id: 1,
          date: params.download
            ? {
                $dateToString: {
                  date: "$createdAt",
                  format: "%d-%m-%Y %H:%M",
                  timezone: "Africa/Lagos",
                },
              }
            : "$createdAt",
          first_name: 1,
          last_name: 1,
          email: 1,
          earnings: "$referral.referred.earnings",
        },
      },
    ];

    let results;

    if (params.download) {
      results = await listToCsv(params, this.model, pipeline);
      return results;
    }

    results = await this.model.aggregate([
      ...pipeline,
      ...(search
        ? [
            {
              $match: {
                $or: [
                  { first_name: { $regex: search, $options: "i" } },
                  { last_name: { $regex: search, $options: "i" } },
                  { name: { $regex: search, $options: "i" } },
                  { email: { $regex: search, $options: "i" } },
                ],
              },
            },
          ]
        : []),
      sort,
      {
        $facet: {
          metadata: [
            { $count: "total" },
            {
              $addFields: {
                page: pageNo,
                limit: limitNo,
                pages: { $ceil: { $divide: ["$total", limitNo] } },
              },
            },
          ],
          data: [{ $skip: pageNo * limitNo - limitNo }, { $limit: limitNo }],
        },
      },
      {
        $addFields: {
          metadata: { $arrayElemAt: ["$metadata", 0] },
        },
      },
    ]);

    return results;
  });

  referralStats = asyncLibWrapper(async (params) => {
    const { user_id } = params;

    const pipeline = [
      {
        $match: {
          referrer: new mongoose.Types.ObjectId(user_id),
          role: "Advertiser",
        },
      },
      {
        $group: {
          _id: null,
          total_referrals: { $sum: 1 },
          total_referral_earnings: { $sum: "$referred.earnings.amount" },
        },
      },
      {
        $project: {
          _id: 0,
          total_referrals: 1,
          total_referral_earnings: 1,
        },
      },
    ];

    const result = await referralModel.aggregate(pipeline);

    if (result.length === 0) {
      return {
        total_referrals: 0,
        total_referral_earnings: 0,
      };
    }

    return result[0];
  });

  walletBalance = asyncLibWrapper(async (params) => {
    const { advertiser_id } = params;

    const userWallet = await walletModel.findOne({ advertiser_id });

    return { balance: userWallet?.balance ?? 0, currency: userWallet?.currency || "NGN" };
  });

  // Example usage of update with selectFields parameter
  updateExample = async (params) => {
    const selectFields = "title description user_id"; // Only select specific fields
    return this.update(params, selectFields);
  };

  _getDefaultQuery() {
    return {
      is_deleted: false,
      is_archived: false,
    };
  }

  _buildSearchStage(searchTerm) {
    const searchRegex = new RegExp(helpers.escapeRegex(searchTerm), "i");
    return {
      $match: {
        $or: [
          { first_name: searchRegex },
          { last_name: searchRegex },
          { name: searchRegex },
          { email: searchRegex },
        ],
      },
    };
  }

  async _deleteAccountHandler(params) {
    const hasUserField = this.model.schema.paths["_id"];
    if (hasUserField && params.type !== "driver") {
      await this.model.findByIdAndUpdate(
        { _id: params.id },
        {
          $set: {
            is_deleted: true,
            is_archived: true,
            first_name: "Deleted",
            last_name: "Advertiser",
            email: `<deleted>`,
            status: false,
            phone: "",
            account_status: "inactive",
            deletion_reason: params.deletion_reason,
            my_referral_code: "",
          },
        },
      );
    }
  }

  adminRead = asyncLibWrapper(async (params: { pageNo?: number | string; limitNo?: number | string; filter?: string; order?: number | string; search?: string; download?: unknown; status?: string; hold?: string } = {}) => {
    const {
      pageNo,
      limitNo,
      filter = "createdAt",
      order = "-1",
      // fromDate,
      // toDate,
      search,
      download,
      status,
      hold,
    } = params;

    const query = {
      ...this._getDefaultQuery(),
    };

    if (status) {
      query["status"] = status === "true";
    }
    // "On hold" (staff pause): signed in, but no tasks or campaigns.
    if (hold === "paused") {
      query["status"] = true;
      query["admin_hold.state"] = "paused";
    } else if (status === "true") {
      query["admin_hold.state"] = { $ne: "paused" };
    }

    const pipeline = [
      { $match: query },
      {
        $lookup: {
          from: "tasks",
          let: { advertiserId: "$_id" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$advertiser_id", "$$advertiserId"] },
                    { $eq: ["$is_archived", false] },
                  ],
                },
              },
            },
          ],
          as: "tasks",
        },
      },
      {
        $lookup: {
          from: "transactions",
          let: { advertiserId: "$_id" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$advertiser_id", "$$advertiserId"] },
                    { $eq: ["$type", "Debit"] },
                    { $eq: ["$status", "success"] },
                    { $ne: ["$task_id", null] },
                  ],
                },
              },
            },
          ],
          as: "transactions",
        },
      },
      helpers.getSortOptions(filter, order),
      {
        $project: {
          date: download
            ? {
                $dateToString: {
                  date: "$createdAt",
                  format: "%d-%m-%Y %H:%M",
                },
              }
            : "$createdAt",
          _id: 1,
          first_name: 1,
          last_name: 1,
          email: 1,
          status: 1,
          "admin_hold.state": 1,
          "admin_hold.reason": 1,
          total_tasks: { $size: "$tasks" },
          total_spent: { $sum: "$transactions.amount" },
        },
      },
    ];

    if (search) pipeline.push(this._buildSearchStage(search));

    if (download) return listToCsv(params, this.model, pipeline);

    const data = await this.model.aggregate([
      ...pipeline,
      ...helpers.buildPaginationStages(pageNo, limitNo),
    ]);

    return data;
  });

  adminUpdateStatus = asyncLibWrapper(async (params) => {
    const { advertiser_id, status } = params;

    const advertiser = await this.model.findById(advertiser_id);
    if (!advertiser) throw new AppError(404, "Advertiser not found");

    const updated = await this.model.findByIdAndUpdate(
      advertiser_id,
      { $set: { status } },
      { new: true },
    );

    if (!updated) throw new AppError(500, "Internal server error");
    return updated;
  });

  adminStats = asyncLibWrapper(async () => {
    const pipeline = [
      {
        $match: {
          is_deleted: false,
          is_archived: false,
          role: "Advertiser",
        },
      },
      {
        $group: {
          _id: "$status",
          count: { $sum: 1 },
        },
      },
      {
        $group: {
          _id: null,
          active_advertisers: {
            $sum: {
              $cond: [{ $eq: ["$_id", true] }, "$count", 0],
            },
          },
          suspended_advertisers: {
            $sum: {
              $cond: [{ $eq: ["$_id", false] }, "$count", 0],
            },
          },
        },
      },
      {
        $project: {
          _id: 0,
          active_advertisers: 1,
          suspended_advertisers: 1,
          total_advertisers: {
            $add: ["$active_advertisers", "$suspended_advertisers"],
          },
        },
      },
    ];

    const result = await this.model.aggregate(pipeline);
    return result[0] || { active_advertisers: 0, suspended_advertisers: 0 };
  });

  getTopSpenders = asyncLibWrapper(async () => {
    const pipeline = [
      {
        $match: {
          is_deleted: false,
          is_archived: false,
          role: "Advertiser",
        },
      },
      {
        $lookup: {
          from: "transactions",
          let: { advertiserId: "$_id" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$advertiser_id", "$$advertiserId"] },
                    { $eq: ["$type", "Debit"] },
                    { $eq: ["$status", "success"] },
                  ],
                },
              },
            },
          ],
          as: "spending",
        },
      },
      {
        $addFields: {
          total_spent: { $sum: "$spending.amount" },
        },
      },
      {
        $match: {
          total_spent: { $gt: 0 },
        },
      },
      {
        $project: {
          _id: 1,
          name: { $concat: ["$first_name", " ", "$last_name"] },
          total_spent: 1,
        },
      },
      {
        $sort: { total_spent: -1 },
      },
      {
        $limit: 10,
      },
    ];

    const result = await this.model.aggregate(pipeline);
    return result;
  });
}

module.exports = new AdvertiserService();
