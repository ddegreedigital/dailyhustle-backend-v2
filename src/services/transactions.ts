const { transactionModel } = require("../models");
const BaseService = require("./base");
const { asyncLibWrapper } = require("../utils/wrappers");
const mongoose = require("mongoose");

class TransactionService extends BaseService {
  constructor() {
    super(transactionModel);
  }

  _getDefaultQuery() {
    return {};
  }

  getTotalSpent = asyncLibWrapper(async (params) => {
    const { advertiser_id } = params;

    const pipeline = [
      {
        $facet: {
          spent: [
            {
              $match: {
                advertiser_id: new mongoose.Types.ObjectId(`${advertiser_id}`),
                is_task: true,
                type: "Debit",
                status: "success",
              },
            },
            {
              $group: {
                _id: null,
                total: { $sum: "$amount" },
              },
            },
          ],
          deposited: [
            {
              $match: {
                advertiser_id: new mongoose.Types.ObjectId(`${advertiser_id}`),
                type: "Credit",
                status: "success",
              },
            },
            {
              $group: {
                _id: null,
                total: { $sum: "$amount" },
              },
            },
          ],
        },
      },
      {
        $project: {
          total_spent: {
            $ifNull: [{ $arrayElemAt: ["$spent.total", 0] }, 0],
          },
          total_deposited: {
            $ifNull: [{ $arrayElemAt: ["$deposited.total", 0] }, 0],
          },
        },
      },
    ];

    const result = await this.model.aggregate(pipeline);
    return result[0] || { total_spent: 0, total_deposited: 0 };
  });

  _getProjectionFields(download) {
    return {
      _id: 1,
      reference: 1,
      amount: 1,
      currency: 1,
      status: 1,
      type: 1,
      description: 1,
      advertiser_id: 1,
      user_id: 1,
      task_id: 1,
      is_task: 1,
      metadata: 1,
      createdAt: download
        ? {
            $dateToString: {
              date: "$createdAt",
              format: "%d-%m-%Y %H:%M",
            },
          }
        : "$createdAt",
    };
  }
}

module.exports = new TransactionService();
