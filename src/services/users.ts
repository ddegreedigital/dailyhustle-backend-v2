const {
  userModel,
  walletModel,
  transactionModel,
  bonusModel,
} = require("../models");
const validation = require("./validation/user");
const BaseService = require("./base");
const helpers = require("../utils/helpers");
const { asyncLibWrapper } = require("../utils/wrappers");
const paystack = require("../thirdParty/paystack");
const { listToCsv } = require("../utils/listToCsv");
const { notify } = require("./notifications");

const { AppError } = require("../middleware/error");
const rollingJacketService = require("./rollingJacket");

class UsersService extends BaseService {
  constructor() {
    super(userModel, validation);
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

      // check if the user exists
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
            "User with this email address already exist.",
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
          throw new AppError(409, "User with this phone number already exist.");
      }

      if ("account_status" in params) {
        params["status"] = params.account_status == "active";
      }

      if ("kyc" in params) {
        // ID checks: send again only after a rejection (or the first time).
        // An approved ID is changed through support; one being checked waits.
        const st = doc.kyc ? (doc.kyc.is_approved ? "approved" : doc.kyc.status) : "none";
        if (st === "approved") throw new AppError(400, "Your ID is already verified. To change it, write to DailyHustle in Messages.");
        if (st === "submitted") throw new AppError(400, "Your ID is being checked. You'll hear back soon; you can send it again only if it's rejected.");
        const {
          full_name,
          DOB,
          identification_number,
          residential_address,
          id_src,
        } = params.kyc;

        params["kyc"] = {
          full_name,
          DOB,
          identification_number,
          residential_address,
          id_src: id_src ? id_src : params.kyc.id_src,
          is_approved: false,
          status: "submitted",
        };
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
    if (!id) throw new Error("Invalid user identifier");

    const orConditions = helpers.buildIdentifierConditions(id);

    if (orConditions.length === 0) {
      throw new Error("No valid identifier format provided");
    }

    let query = userModel.findOne({ $or: orConditions });
    if (selectProperties) query = query.select(selectProperties);

    const processed_query = await query;
    return processed_query;
  });

  walletBalance = asyncLibWrapper(async (params) => {
    const { user_id } = params;

    const userWallet = await walletModel.findOne({ user_id });

    return { balance: userWallet?.balance ?? 0, currency: userWallet?.currency || "NGN" };
  });

  bonusBalance = asyncLibWrapper(async (user_id) => {
    const bonus = await bonusModel
      .findOne({ user_id })
      .sort({ createdAt: -1, updatedAt: -1 })
      .select(
        "amount percentage amount_claimed is_transferred_to_wallet createdAt updatedAt",
      );

    return bonus;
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

  addBankAccount = asyncLibWrapper(async (params, userId) => {
    const { error } = validation.addBankAccount(params);
    if (error) throw new AppError(400, error.details[0].message);

    const user = await userModel.findById(userId);

    // if (!user?.kyc?.is_approved) {
    //   throw new AppError(
    //     403,
    //     "KYC verification required. Complete your identity verification to add bank details for withdrawals."
    //   );
    // }

    const existingAccount = user.bank_accounts?.find(
      (acc) => acc.account_number === params.account_number,
    );
    if (existingAccount) {
      throw new AppError(409, "Bank account already exists");
    }

    // Create Paystack recipient (handle duplicate gracefully)
    const recipient = await paystack.createTransferRecipient(
      params.account_name,
      params.account_number,
      params.bank_code,
    );

    if (!recipient.status) {
      throw new AppError(
        400,
        recipient.message || "Failed to create transfer recipient",
      );
    }

    params.recipient_code = recipient.data.recipient_code;

    // Set as default if first account or explicitly requested
    if (!user.bank_accounts?.length || params.is_default) {
      params.is_default = true;
    }

    // If setting as default, update existing accounts
    if (params.is_default && user.bank_accounts?.length > 0) {
      for (let i = 0; i < user.bank_accounts.length; i++) {
        user.bank_accounts[i].is_default = false;
      }
      await user.save();
    }

    const updated = await this.model.findByIdAndUpdate(
      userId,
      { $push: { bank_accounts: params } },
      { new: true },
    );

    if (!updated) throw new AppError(404, "User not found");
    return updated.bank_accounts;
  });

  setDefaultAccount = asyncLibWrapper(async (params, userId) => {
    const { error } = validation.setDefaultAccount(params);
    if (error) throw new AppError(400, error.details[0].message);

    const user = await userModel.findById(userId);
    if (!user) throw new AppError(404, "User not found");

    const accountExists = user.bank_accounts?.some(
      (acc) => acc._id.toString() === params.account_id,
    );
    if (!accountExists) {
      throw new AppError(404, "Bank account not found");
    }

    // Update all accounts to false, then set target to true
    for (let i = 0; i < user.bank_accounts.length; i++) {
      user.bank_accounts[i].is_default =
        user.bank_accounts[i]._id.toString() === params.account_id;
    }

    const updated = await user.save();

    return updated.bank_accounts;
  });

  removeBankAccount = asyncLibWrapper(async (params, userId) => {
    const { error } = validation.removeBankAccount(params);
    if (error) throw new AppError(400, error.details[0].message);

    const user = await userModel.findById(userId).select("+password");
    if (!user) throw new AppError(404, "User not found");

    // Verify password
    const bcrypt = require("bcrypt");
    const validPassword = await bcrypt.compare(params.password, user.password);
    if (!validPassword) {
      throw new AppError(401, "Invalid password");
    }

    // Check if account exists
    const accountExists = user.bank_accounts?.some(
      (acc) => acc._id.toString() === params.account_id,
    );
    if (!accountExists) {
      throw new AppError(404, "Bank account not found");
    }

    // Enforce minimum one account rule
    if (user.bank_accounts?.length <= 1) {
      throw new AppError(
        400,
        "Cannot remove the last payment method. At least one payment detail must remain active.",
      );
    }

    const updated = await this.model.findByIdAndUpdate(
      userId,
      { $pull: { bank_accounts: { _id: params.account_id } } },
      { new: true },
    );

    return updated.bank_accounts;
  });

  adminRead = asyncLibWrapper(async (params) => {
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
          from: "taskproofs",
          let: { userId: "$_id" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$user_id", "$$userId"] },
                    { $eq: ["$is_approved", true] },
                    { $eq: ["$is_archived", false] },
                  ],
                },
              },
            },
          ],
          as: "approvedTasks",
        },
      },
      {
        $lookup: {
          from: "transactions",
          let: { userId: "$_id" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$user_id", "$$userId"] },
                    { $eq: ["$is_task", true] },
                    { $ne: ["$task_id", null] },
                    { $eq: ["$type", "Credit"] },
                  ],
                },
              },
            },
          ],
          as: "taskEarnings",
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
          phone: 1,
          username: 1,
          status: 1,
          "admin_hold.state": 1,
          "admin_hold.reason": 1,
          approved_tasks_count: { $size: "$approvedTasks" },
          total_earnings: { $sum: "$taskEarnings.amount" },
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
    const { user_id, status } = params;

    const user = await this.model.findById(user_id);
    if (!user) throw new AppError(404, "User not found");

    const updated = await this.model.findByIdAndUpdate(
      user_id,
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
          active_users: {
            $sum: {
              $cond: [{ $eq: ["$_id", true] }, "$count", 0],
            },
          },
          suspended_users: {
            $sum: {
              $cond: [{ $eq: ["$_id", false] }, "$count", 0],
            },
          },
        },
      },
      {
        $project: {
          _id: 0,
          active_users: 1,
          suspended_users: 1,
          total_users: { $add: ["$active_users", "$suspended_users"] },
        },
      },
    ];

    const result = await this.model.aggregate(pipeline);
    return result[0] || { active_users: 0, suspended_users: 0 };
  });

  verifyAccountNumber = asyncLibWrapper(async (params) => {
    const { error } = validation.verifyAccount(params);
    if (error) throw new AppError(400, error.details[0].message);

    const result = await paystack.verifyAccountNumber(
      params.account_number,
      params.bank_code,
    );

    if (!result.status) {
      throw new AppError(400, result.message || "Account verification failed");
    }

    return {
      account_name: result.data.account_name,
      account_number: result.data.account_number,
    };
  });

  getBanks = asyncLibWrapper(async () => {
    const result = await paystack.getBanks();

    if (!result.status) {
      throw new AppError(400, result.message || "Failed to fetch banks");
    }

    // Add icon URLs to bank data
    const banksWithIcons = result.data.map((bank) => ({
      ...bank,
      logo: `https://nigerianbanks.xyz/logo/${bank.slug}.png`,
    }));

    return banksWithIcons;
  });

  withdrawal = asyncLibWrapper(async (params, userId) => {
    const { error } = validation.withdrawal(params);
    if (error) throw new AppError(400, error.details[0].message);

    const user = await userModel.findById(userId);
    if (!user) throw new AppError(404, "User not found");

    // Check KYC approval
    if (!user?.kyc?.is_approved) {
      throw new AppError(
        403,
        "KYC verification required. Complete your identity verification to withdraw funds.",
      );
    }

    // Quick pre-check for a friendly error; the authoritative balance check
    // is the atomic conditional debit further down.
    const wallet = await walletModel.findOne({ user_id: userId });
    if (!wallet || wallet.balance < params.amount) {
      throw new AppError(400, "Insufficient wallet balance");
    }

    // The platform minimum applies unless the worker has hit the rolling
    // jacket, which buys them one withdrawal of any amount.
    const jacket = await rollingJacketService.getStatus(userId);
    const isBelowMinimum = params.amount < jacket.minimum_withdrawal;

    if (isBelowMinimum && !jacket.can_withdraw_any_amount) {
      const target = jacket.is_enabled
        ? ` Get ${jacket.rolls_remaining} more task${
            jacket.rolls_remaining === 1 ? "" : "s"
          } approved in a row to hit the rolling jacket and withdraw any amount.`
        : "";

      throw new AppError(
        400,
        `Minimum withdrawal is ${wallet.currency || "NGN"} ${jacket.minimum_withdrawal.toLocaleString()}.${target}`,
      );
    }

    // Get bank account
    let bankAccount;
    if (params.account_id) {
      bankAccount = user.bank_accounts?.find(
        (acc) => acc._id.toString() === params.account_id,
      );
    } else {
      bankAccount = user.bank_accounts?.find((acc) => acc.is_default);
    }

    if (!bankAccount) {
      throw new AppError(404, "Bank account not found");
    }

    if (!bankAccount.recipient_code) {
      throw new AppError(400, "Bank account not configured for transfers");
    }

    params.amount = Math.round(Number(params.amount) * 100) / 100;
    if (!(params.amount > 0)) throw new AppError(400, "Enter an amount.");

    // 1. Debit the wallet atomically. The balance condition and the debit are
    //    a single operation, so two simultaneous requests can never both pass
    //    the balance check (this closes the double-withdrawal hole).
    const debited = await walletModel.findOneAndUpdate(
      { user_id: userId, balance: { $gte: params.amount } },
      { $inc: { balance: -params.amount } },
      { new: true },
    );
    if (!debited) {
      throw new AppError(400, "Insufficient wallet balance");
    }

    // Paystack references: lowercase alphanumerics, "-" and "_" only.
    const reference = `wd_${userId}_${Date.now()}`.toLowerCase();

    // 2. Record the withdrawal as pending before money leaves.
    const withdrawalTxn = await transactionModel.create({
      reference,
      amount: params.amount,
      type: "Debit",
      description: "wallet_withdrawal",
      user_id: userId,
      status: "pending",
      metadata: {
        account_name: bankAccount.account_name,
        bank_name: bankAccount.bank_name,
      },
    });

    // 3. Pay out. If Paystack refuses, put the money back.
    let transfer;
    try {
      transfer = await paystack.initiateTransfer(
        params.amount,
        bankAccount.recipient_code,
        "Wallet withdrawal",
        reference,
      );
      if (!transfer?.status) {
        throw new AppError(400, transfer?.message || "Transfer failed");
      }
    } catch (error) {
      // Paystack clearly refused: nothing left, so put the money back now.
      // Anything else (timeout, Paystack error page) may have gone through:
      // keep it pending; the 15-minute check asks Paystack and settles it.
      if (error && (error.definite || (transfer && transfer.status === false))) {
        const flipped = await transactionModel.findOneAndUpdate(
          { _id: withdrawalTxn._id, status: "pending" },
          { status: "failed", "metadata.gateway_response": error.message || "Transfer failed" },
        );
        if (flipped) {
          await walletModel.findOneAndUpdate(
            { user_id: userId },
            { $inc: { balance: params.amount } },
          );
        }
        throw error instanceof AppError
          ? error
          : new AppError(500, "Unable to process withdrawal at this time.");
      }
      await transactionModel.findByIdAndUpdate(withdrawalTxn._id, {
        "metadata.unconfirmed": true,
        "metadata.gateway_response": "Sent to Paystack; waiting for its answer.",
      });
      return {
        message: "Your withdrawal is on its way. We're waiting for Paystack to confirm it; if it doesn't go through, the money comes back to your wallet automatically.",
        transaction: withdrawalTxn,
        pending_confirmation: true,
      };
    }

    await transactionModel.findByIdAndUpdate(withdrawalTxn._id, {
      "metadata.paystack_reference": transfer.data.reference,
      "metadata.transfer_code": transfer.data.transfer_code,
    });

    // The unlock is spent only when it was actually needed, so a worker who
    // withdraws above the minimum keeps their jacket for a smaller payout.
    let jacketConsumed = false;
    if (isBelowMinimum && jacket.can_withdraw_any_amount) {
      await rollingJacketService.consumeUnlock(userId);
      jacketConsumed = true;
    }

    return {
      transfer_code: transfer.data.transfer_code,
      amount: params.amount,
      recipient: bankAccount.account_name,
      status: transfer.data.status,
      rolling_jacket_used: jacketConsumed,
    };
  });

  getTopEarners = asyncLibWrapper(async () => {
    const pipeline = [
      {
        $match: {
          is_deleted: false,
          is_archived: false,
        },
      },
      {
        $lookup: {
          from: "transactions",
          let: { userId: "$_id" },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ["$user_id", "$$userId"] },
                    { $eq: ["$is_task", true] },
                    { $eq: ["$type", "Credit"] },
                    { $eq: ["$status", "success"] },
                  ],
                },
              },
            },
          ],
          as: "earnings",
        },
      },
      {
        $addFields: {
          total_earned: { $sum: "$earnings.amount" },
        },
      },
      {
        $match: {
          total_earned: { $gt: 0 },
        },
      },
      {
        $project: {
          _id: 1,
          name: { $concat: ["$first_name", " ", "$last_name"] },
          total_earned: 1,
        },
      },
      {
        $sort: { total_earned: -1 },
      },
      {
        $limit: 10,
      },
    ];

    const result = await this.model.aggregate(pipeline);
    return result;
  });

  getPendingWithdrawals = asyncLibWrapper(async () => {
    const transactions = await transactionModel
      .find({
        type: "Debit",
        description: "wallet_withdrawal",
        status: "pending",
      })
      .populate("user_id", "first_name last_name email");

    return transactions;
  });

  completeWithdrawal = asyncLibWrapper(async (params, actor: { _id?: unknown; first_name?: string; last_name?: string; email?: string } = {}) => {
    const { transaction_id, status, reason } = params;

    if (!["success", "failed"].includes(status)) {
      throw new AppError(400, 'Status must be "success" or "failed"');
    }

    // Paid outside Paystack (USD, GBP, EUR, GHS, KES, or a manual bank
    // transfer): one staff member records the payout reference, a different
    // one confirms it against the statement. Nobody can mark their own paid.
    if (status === "success") {
      const t = await transactionModel.findOne({ _id: transaction_id, description: "wallet_withdrawal", status: "pending" }).lean();
      if (!t) throw new AppError(400, "Withdrawal not found or no longer pending");
      const viaPaystack = Boolean(t.metadata && t.metadata.transfer_code);
      if (!viaPaystack) {
        const ref = String(params.payout_reference || "").trim();
        if (ref.length < 4) throw new AppError(400, "Enter the payout reference (bank, Payoneer or PayPal) from the payment you made.");
        const who = [actor.first_name, actor.last_name].filter(Boolean).join(" ") || actor.email || "Staff";
        const pc = (t.metadata && t.metadata.paid_check) || null;
        if (!pc) {
          const r = await transactionModel.findOneAndUpdate(
            { _id: transaction_id, status: "pending", "metadata.paid_check": { $exists: false } },
            { $set: { "metadata.paid_check": { by: String(actor._id || ""), by_name: who, at: new Date(), payout_reference: ref.slice(0, 120) } } },
          );
          if (!r) throw new AppError(409, "Someone has just checked this. Refresh the list.");
          return { message: "Payout recorded. Another staff member must confirm it with the same reference; then it's marked paid.", needs_second: true };
        }
        if (String(pc.by) === String(actor._id || "")) throw new AppError(403, "You recorded this payout, so another staff member must confirm it.");
        if (String(pc.payout_reference || "").toLowerCase() !== ref.toLowerCase()) throw new AppError(400, `The payout was recorded with reference ${pc.payout_reference}. Check the statement; both must match.`);
      }
    }

    // Move pending -> final in one atomic step, so two admins (or an admin
    // and the Paystack webhook) can't both act on it and refund twice.
    const transaction = await transactionModel.findOneAndUpdate(
      {
        _id: transaction_id,
        description: "wallet_withdrawal",
        status: "pending",
      },
      {
        status,
        "metadata.paid_at": new Date(),
        "metadata.gateway_response":
          reason ||
          (status === "success"
            ? `Marked paid by admin${actor && actor.first_name ? ` (${actor.first_name})` : ""}`
            : "Marked failed by admin; wallet refunded"),
      },
    );
    if (!transaction) {
      throw new AppError(400, "Withdrawal not found or no longer pending");
    }

    // If failed, refund wallet
    if (status === "failed") {
      await walletModel.findOneAndUpdate(
        { user_id: transaction.user_id },
        { $inc: { balance: transaction.amount } },
      );
    }
    // Sent through Paystack: its charge comes out of DailyHustle's balance.
    if (status === "success" && transaction.metadata && transaction.metadata.transfer_code) {
      await require("./platformMoney").chargeWithdrawal(transaction, {});
    }

    return { message: `Withdrawal ${status} successfully` };
  });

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
            last_name: "User",
            email: `deleted-${params.id}-${Date.now()}@deleted.local`,
            status: false,
            phone: `deleted-${params.id}-${Date.now()}`,
            account_status: "SUSPENDED",
            deletion_reason: params.deletion_reason,
            my_referral_code: "",
          },
        },
      );
    }
  }

  getKYCSubmissions = asyncLibWrapper(async (params) => {
    const {
      pageNo,
      limitNo,
      filter = "createdAt",
      order = "-1",
      search,
      download,
      status,
    } = params;

    const query: Record<string, unknown> = {
      ...this._getDefaultQuery(),
      "kyc.full_name": { $exists: true, $ne: null },
      "kyc.id_src": { $exists: true, $ne: null },
    };

    if (status === "approved") {
      query["kyc.is_approved"] = true;
    } else if (status === "rejected") {
      query["kyc.status"] = "rejected";
    } else {
      query["kyc.is_approved"] = false;
      query["kyc.status"] = { $ne: "rejected" };
    }

    const pipeline = [
      { $match: query },
      helpers.getSortOptions(filter, order),
      {
        $project: {
          _id: 1,
          first_name: 1,
          last_name: 1,
          email: 1,
          phone: 1,
          kyc: 1,
          createdAt: 1,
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

  getKYCPendingCount = asyncLibWrapper(async () => {
    const count = await this.model.countDocuments({
      ...this._getDefaultQuery(),
      "kyc.full_name": { $exists: true, $ne: null },
      "kyc.id_src": { $exists: true, $ne: null },
      "kyc.is_approved": false,
      "kyc.status": { $ne: "rejected" },
    });

    return { count };
  });

  updateKYCStatus = asyncLibWrapper(async (params) => {
    const { user_id, is_approved, rejection_reason } = params;

    const user = await this.model.findById(user_id);
    if (!user) throw new AppError(404, "User not found");

    if (!user.kyc?.full_name) {
      throw new AppError(400, "User has not submitted KYC");
    }

    // A rejection always says why, so the worker can fix it and send it again.
    if (!is_approved && !String(rejection_reason || "").trim()) {
      throw new AppError(400, "Give the reason for rejecting. The worker sees it and can send the ID again.");
    }
    const updateData = {
      "kyc.is_approved": Boolean(is_approved),
      "kyc.status": is_approved ? "approved" : "rejected",
    };

    const unsetData: Record<string, string> = {};
    if (is_approved) {
      updateData["kyc.date_approved"] = new Date();
      unsetData["kyc.rejection_reason"] = "";
    } else {
      updateData["kyc.rejection_reason"] = String(rejection_reason).trim().slice(0, 500);
    }

    const updated = await this.model.findByIdAndUpdate(
      user_id,
      Object.keys(unsetData).length
        ? { $set: updateData, $unset: unsetData }
        : { $set: updateData },
      { new: true },
    );

    if (!updated)
      throw new AppError(
        500,
        "Unable to approve KYC status, please try again later.",
      );

    // Send notification email
    if (is_approved) {
      // Any withdrawal set aside while the ID was being checked goes out now.
      try {
        await require("./payouts").releaseHeld(user_id);
      } catch (err) {
        require("../logger").error("Releasing held withdrawals failed", err);
      }
      notify(
        "kyc_approved",
        { email: updated.email },
        { email: true },
        {
          first_name: updated.first_name,
          last_name: updated.last_name,
        },
      );
    } else {
      notify(
        "kyc_rejected",
        { email: updated.email },
        { email: true },
        {
          first_name: updated.first_name,
          last_name: updated.last_name,
          rejection_reason:
            rejection_reason || "Please review your submitted documents",
        },
      );
    }

    return updated;
  });
}

module.exports = new UsersService();
