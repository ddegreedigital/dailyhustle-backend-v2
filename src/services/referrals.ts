const {
  referralModel,
  referralCodeModel,
  userModel,
  transactionModel,
  walletModel,
  taskProofModel,
} = require("../models");
const logger = require("../logger");

// Paid to the worker who shared a special task's link when someone who
// opened that link gets their submission approved. Matches the flat amount
// already paid for special-task account referrals below.
const TASK_LINK_REFERRAL_REWARD = 75;
const { asyncLibWrapper, wrapper } = require("../utils/wrappers");
const { listToCsv } = require("../utils/listToCsv");
const { AppError } = require("../middleware/error");
const validation = require("./validation/referral");
const mongoose = require("mongoose");
const helpers = require("../utils/helpers");
const notificationService = require("./notifications");

class ReferralService {
  requestReferralCode = asyncLibWrapper(async (params) => {
    const { error } = validation.requestReferralCode(params);

    if (error) throw new AppError(400, error.details[0].message);

    const user = await userModel.findById(params.user_id);

    if (!user) {
      throw new AppError(404, "User not found.");
    }

    let referral_code = await referralCodeModel.findOne({ user_id: user._id });

    if (referral_code) {
      if (params.target < referral_code.target) {
        throw new AppError(
          400,
          `You cannot set a target below ${referral_code.target}.`,
        );
      }

      referral_code = await referralCodeModel.findByIdAndUpdate(
        referral_code._id,
        {
          $set: { target: params.target },
        },
        { new: true },
      );

      return referral_code;
    }

    if (referral_code && !referral_code.status) {
      throw new AppError(
        400,
        "Sorry your referral code has been deactivated, please contact support.",
      );
    }

    params.code = helpers.generateReferralCode(user.email, 10);

    referral_code = await referralCodeModel.create(params);

    return referral_code;
  });

  /**
   * Award referral earnings to referrer when referred user completes a task
   * @param {String} referredUserId - ID of the user who completed the task
   * @param {Object} taskInfo - Task information including category, reward amount, and title
   */
  awardReferralPoints = asyncLibWrapper(
    async (referredUserId, taskInfo: { category?: string; rewardAmount?: number } = {}) => {
      const { category, rewardAmount } = taskInfo;

      // Find referral record for this user
      const referral = await referralModel.findOne({
        "referred.friend": referredUserId,
        is_archived: false,
      });

      if (!referral) {
        return null; // No referral found, user wasn't referred
      }

      let earningsToAward = 0;

      // Calculate earnings based on task category
      if (category.toLowerCase() === "bank app download (special)") {
        earningsToAward = 75;
      } else {
        // For other tasks, give 5% of what the referral earned
        earningsToAward = rewardAmount * 0.05;
      }

      // Update referral earnings
      await referralModel.findByIdAndUpdate(referral._id, {
        $inc: {
          "referred.earnings.amount": earningsToAward,
        },
      });

      // Credit referrer wallet
      await walletModel.findOneAndUpdate(
        { user_id: referral.referrer, account: "User" },
        { $inc: { balance: earningsToAward } },
      );

      // Debit admin wallet
      await walletModel.findOneAndUpdate(
        { account: "Admin" },
        { $inc: { balance: -earningsToAward } },
      );

      // Create debit transaction for admin
      await transactionModel.create({
        reference: `ADMIN_REFERRAL_${Date.now()}`,
        amount: earningsToAward,
        type: "Debit",
        description: "referral_reward_payment",
        is_referral: true,
        status: "success",
      });

      // Create credit transaction for referrer
      await transactionModel.create({
        reference: `REFERRAL_${Date.now()}_${referral.referrer}`,
        amount: earningsToAward,
        type: "Credit",
        description: "referral_reward_received",
        user_id: referral.referrer,
        is_referral: true,
        status: "success",
      });

      // Notify referrer about their earnings
      const referrer = await userModel.findById(referral.referrer);
      const referredUser = await userModel.findById(referredUserId);
      this._notifyReferrerEarnings(
        referrer,
        referredUser,
        taskInfo,
        earningsToAward,
      );

      return {
        referrerId: referral.referrer,
        earningsAwarded: earningsToAward,
        referredUserId,
        taskCategory: category,
      };
    },
  );

  /**
   * Pay the worker who shared a special task's link once a submission that
   * came through that link has been approved and paid out. Idempotent per
   * taskProof, and limited to one reward per (sharer, worker, task) so a
   * friend re-submitting a multi-submit special task can't farm the sharer.
   * @param {Object} doc - the approved taskProof
   * @param {Object} task - the task it belongs to
   */
  awardTaskLinkReward = asyncLibWrapper(async (doc, task) => {
    if (!doc?.referred_by || doc.referral_rewarded) return null;
    if (!task?.category?.toLowerCase().includes("special")) return null;
    if (String(doc.referred_by) === String(doc.user_id)) return null;

    // If the sharer is also this worker's account-level referrer they are
    // already paid through awardReferralPoints — don't pay them twice.
    const accountReferral = await referralModel.exists({
      referrer: doc.referred_by,
      "referred.friend": doc.user_id,
      is_archived: false,
    });
    if (accountReferral) return null;

    const alreadyRewarded = await taskProofModel.exists({
      task_id: doc.task_id,
      user_id: doc.user_id,
      referred_by: doc.referred_by,
      referral_rewarded: true,
    });
    if (alreadyRewarded) return null;

    const referrer = await userModel.findById(doc.referred_by);
    if (!referrer || referrer.is_deleted) return null;

    const adminWallet = await walletModel.findOne({ account: "Admin" });
    if (!adminWallet || adminWallet.balance < TASK_LINK_REFERRAL_REWARD) {
      logger.error(
        `Task link referral reward skipped for taskProof ${doc._id}: insufficient admin wallet balance.`,
      );
      return null;
    }

    const session = await mongoose.startSession();
    session.startTransaction();
    try {
      // Claim the reward first so a concurrent/duplicate call can't pay twice.
      const claimed = await taskProofModel.findOneAndUpdate(
        { _id: doc._id, referral_rewarded: { $ne: true } },
        { $set: { referral_rewarded: true } },
        { session },
      );
      if (!claimed) {
        await session.abortTransaction();
        return null;
      }

      await walletModel.findOneAndUpdate(
        { user_id: referrer._id, account: "User" },
        { $inc: { balance: TASK_LINK_REFERRAL_REWARD } },
        { session },
      );
      await walletModel.findByIdAndUpdate(
        adminWallet._id,
        { $inc: { balance: -TASK_LINK_REFERRAL_REWARD } },
        { session },
      );

      await transactionModel.create(
        [
          {
            reference: `ADMIN_TASKLINK_${Date.now()}_${doc._id}`,
            amount: TASK_LINK_REFERRAL_REWARD,
            type: "Debit",
            description: "task_link_referral_reward_payment",
            is_referral: true,
            is_task: true,
            task_id: doc.task_id,
            status: "success",
          },
          {
            reference: `TASKLINK_${Date.now()}_${doc._id}`,
            amount: TASK_LINK_REFERRAL_REWARD,
            type: "Credit",
            description: "task_link_referral_reward_received",
            user_id: referrer._id,
            is_referral: true,
            is_task: true,
            task_id: doc.task_id,
            status: "success",
          },
        ],
        { session, ordered: true },
      );

      await session.commitTransaction();
    } catch (error) {
      await session.abortTransaction();
      throw error;
    } finally {
      session.endSession();
    }

    const referredUser = await userModel.findById(doc.user_id);
    this._notifyReferrerEarnings(
      referrer,
      referredUser,
      { title: task.title, category: task.category },
      TASK_LINK_REFERRAL_REWARD,
    );

    return {
      referrerId: referrer._id,
      earningsAwarded: TASK_LINK_REFERRAL_REWARD,
    };
  });

  /**
   * Get referral statistics for a user
   * @param {String} userId - ID of the referrer
   */
  getReferralStats = asyncLibWrapper(async (params) => {
    const { user_id } = params;

    const pipeline = [
      {
        $match: {
          referrer: new mongoose.Types.ObjectId(user_id),
        },
      },
      {
        $group: {
          _id: null,
          total_referrals: { $sum: 1 },
          total_referral_earnings: { $sum: "$referred.earnings.amount" },
          total_hustle_points: { $sum: "$hustle_points.earned" },
          rewarded_referrals: {
            $sum: {
              $cond: ["$hustle_points.is_rewarded", 1, 0],
            },
          },
        },
      },
      {
        $project: {
          _id: 0,
          total_referrals: 1,
          total_referral_earnings: 1,
          total_hustle_points: 1,
          rewarded_referrals: 1,
          pending_referrals: {
            $subtract: ["$total_referrals", "$rewarded_referrals"],
          },
        },
      },
    ];

    const result = await referralModel.aggregate(pipeline);

    if (result.length === 0) {
      return {
        total_referrals: 0,
        total_referral_earnings: 0,
        total_hustle_points: 0,
        rewarded_referrals: 0,
        pending_referrals: 0,
      };
    }

    return result[0];
  });

  getReferralCode = asyncLibWrapper(async (params) => {
    const { user_id } = params;

    const referralCode = await referralCodeModel.findOne({
      user_id,
      is_archived: false,
      status: true,
    });

    if (!referralCode) {
      throw new AppError(404, "You have not set a referral code yet.");
    }

    return {
      code: referralCode.code,
      target: referralCode.target,
      createdAt: referralCode.createdAt,
      updatedAt: referralCode.updatedAt,
    };
  });

  /**
   * Notify referrer about earnings from their referral
   */
  _notifyReferrerEarnings = wrapper(
    async (referrer, referredUser, taskInfo, earningsAwarded) => {
      if (!referrer || !referredUser) return;

      const notificationData = {
        referrer_name: `${referrer.first_name} ${referrer.last_name}`,
        referred_user_name: `${referredUser.first_name} ${referredUser.last_name}`,
        earnings_amount: earningsAwarded,
        task_title: taskInfo.title || "Task",
        task_category: taskInfo.category || "N/A",
      };

      notificationService.notify(
        "referral_earnings",
        {
          email: referrer.email,
          user_id: referrer._id,
          type: "SINGLE",
        },
        { email: true, inapp: true },
        notificationData,
      );
    },
  );

  getReferralHistory = asyncLibWrapper(async (params) => {
    let {
      /* eslint-disable prefer-const */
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
          referrer: new mongoose.Types.ObjectId(`${user_id}`),
          is_archived: false,
        },
      },
      {
        $lookup: {
          from: "users",
          foreignField: "_id",
          localField: "referred.friend",
          as: "friend",
        },
      },
      {
        $unwind: {
          path: "$friend",
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $match: {
          "friend.status": true,
          "friend.is_deleted": false,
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
          first_name: "$friend.first_name",
          last_name: "$friend.last_name",
          email: "$friend.email",
          earnings: "$referred.earnings",
          hustle_points: "$hustle_points",
        },
      },
    ];

    if (params.download) {
      return await listToCsv(params, referralModel, pipeline);
    }

    const results = await referralModel.aggregate([
      ...pipeline,
      ...(search
        ? [
            {
              $match: {
                $or: [
                  { first_name: { $regex: search, $options: "i" } },
                  { last_name: { $regex: search, $options: "i" } },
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
}

module.exports = new ReferralService();
