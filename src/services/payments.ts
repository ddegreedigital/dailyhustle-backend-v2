const {
  transactionModel,
  walletModel,
  advertiserModel,
  taskModel,
  userModel,
  bonusModel,
  taskProofModel,
} = require("../models");
const paystack = require("../thirdParty/paystack");
const { asyncLibWrapper } = require("../utils/wrappers");
const { AppError } = require("../middleware/error");
const mongoose = require("mongoose");
const referralService = require("./referrals");
const logger = require("../logger");

class PaymentService {
  initializePayment = asyncLibWrapper(async (params) => {
    const { advertiser_id, amount } = params;

    // Validate advertiser
    const advertiser = await advertiserModel.findById(advertiser_id);
    if (!advertiser) throw new AppError(404, "Advertiser not found");

    // Generate unique reference
    const reference = `DH_${Date.now()}_${advertiser_id}`;

    // Create transaction record
    const transaction = await transactionModel.create({
      reference,
      amount,
      type: "Credit",
      description: "wallet_funding",
      advertiser_id,
      status: "pending",
    });

    // Initialize Paystack payment
    const callback_url = `${process.env.EMPLOYER_APP_URL || process.env.FRONTEND_URL}/payment/callback`;
    const paystackResponse = await paystack.initializeTransaction(
      advertiser.email,
      amount,
      reference,
      callback_url,
      // Card, bank transfer, USSD and bank account: whatever the employer prefers.
      ["card", "bank_transfer", "ussd", "bank"],
    );

    return {
      transaction_id: transaction._id,
      reference,
      authorization_url: paystackResponse.data.authorization_url,
      access_code: paystackResponse.data.access_code,
    };
  });

  verifyPayment = asyncLibWrapper(async (params) => {
    const { reference, advertiser_id } = params;

    // Find transaction
    const transaction = await transactionModel.findOne({ reference });
    if (!transaction) throw new AppError(404, "We couldn't find that payment record.");

    if (
      advertiser_id &&
      transaction.advertiser_id &&
      String(transaction.advertiser_id) !== String(advertiser_id)
    ) {
      throw new AppError(403, "You are not allowed to access this transaction.");
    }

    if (transaction.status === "success") {
      return { message: "Transaction already processed", transaction };
    }

    // Verify with Paystack
    const paystackResponse = await paystack.verifyTransaction(reference);

    if (!paystackResponse.status) {
      throw new AppError(400, "We couldn't confirm your payment. Please try again or contact support with your payment reference.");
    }

    const { data } = paystackResponse;

    if (data.status === "success") {
      await this._processSuccessfulPayment(transaction, data);
      const updatedTransaction = await transactionModel.findById(transaction._id);
      return {
        message: "Payment verified successfully",
        transaction: updatedTransaction || transaction,
      };
    } else {
      await transactionModel.findByIdAndUpdate(transaction._id, {
        $set: {
          status: "failed",
          "metadata.gateway_response": data.gateway_response,
        },
      });
      throw new AppError(
        400,
        `Your payment didn't go through${data.gateway_response ? ` (${data.gateway_response})` : ""}. No money was added to your wallet.`
      );
    }
  });

  /**
   * Credit an employer's wallet for a successful card or bank payment.
   * - Only once: the pending -> success change is claimed atomically, so the
   *   employer's own "verify" and Paystack's webhook arriving together can't
   *   both credit the wallet.
   * - Only what was really paid: the amount and currency Paystack reports
   *   must match the request.
   * - Funding is money the platform holds for the employer, so it goes to
   *   the employer's wallet only. (It used to be added to the platform
   *   wallet as well, counting the same money twice.)
   * Returns true if this call credited the wallet.
   */
  _processSuccessfulPayment = async (transaction, paystackData) => {
    const paid = Number(paystackData && paystackData.amount) / 100;
    const currency = String((paystackData && paystackData.currency) || "NGN").toUpperCase();
    if (!(paid + 0.01 >= Number(transaction.amount)) || currency !== "NGN") {
      await transactionModel.findOneAndUpdate(
        { _id: transaction._id, status: "pending" },
        { status: "failed", "metadata.gateway_response": `Paid ${currency} ${paid}, expected NGN ${transaction.amount}. Not credited; check with Paystack.`, "metadata.paystack_reference": paystackData && paystackData.reference },
      );
      logger.error(`Funding amount mismatch on ${transaction.reference}: paid ${currency} ${paid}, expected ${transaction.amount}`);
      return false;
    }
    const session = await mongoose.startSession();
    let credited = false;
    try {
      await session.withTransaction(async () => {
        const claimed = await transactionModel.findOneAndUpdate(
          { _id: transaction._id, status: "pending" },
          {
            status: "success",
            metadata: {
              paystack_reference: paystackData.reference,
              gateway_response: paystackData.gateway_response,
              paid_at: paystackData.paid_at ? new Date(paystackData.paid_at) : new Date(),
              channel: paystackData.channel,
              fees: (Number(paystackData.fees) || 0) / 100, // kobo to naira
            },
          },
          { session, new: true },
        );
        if (!claimed) return; // already processed by the other path
        await this._creditWallet(transaction.advertiser_id, transaction.amount, "Advertiser", session);
        credited = true;
      });
    } finally {
      await session.endSession();
    }
    return credited;
  };

  _creditWallet = async (userId, amount, accountType, session) => {
    const filter =
      accountType === "Advertiser"
        ? { advertiser_id: userId, account: "Advertiser" }
        : { user_id: userId, account: "User" };

    let wallet = await walletModel.findOne(filter).session(session);

    if (!wallet) {
      wallet = await walletModel.create(
        [
          {
            ...filter,
            balance: amount,
            currency: "NGN",
          },
        ],
        { session },
      );
    } else {
      await walletModel.findByIdAndUpdate(
        wallet._id,
        { $inc: { balance: amount } },
        { session },
      );
    }
  };

  _creditAdminWallet = async (amount, session) => {
    // Find admin wallet by account type
    const adminWallet = await walletModel
      .findOne({ account: "Admin" })
      .session(session);

    if (adminWallet) {
      await walletModel.findByIdAndUpdate(
        adminWallet._id,
        { $inc: { balance: amount } },
        { session },
      );
    } else {
      await walletModel.create(
        [
          {
            account: "Admin",
            balance: amount,
          },
        ],
        { session },
      );
    }
  };

  handleWebhook = asyncLibWrapper(async (payload, signature, rawBody) => {
    const crypto = require("crypto");
    const secret = process.env.PAYSTACK_SECRET_KEY;

    // Skip signature verification in development
    if (process.env.NODE_ENV !== "development") {
      // Paystack signs the exact bytes it sent, so hash the raw body, not a
      // re-serialised copy of the parsed JSON.
      const body = rawBody || Buffer.from(JSON.stringify(payload));
      const hash = crypto
        .createHmac("sha512", secret || "")
        .update(body)
        .digest("hex");

      const a = Buffer.from(hash);
      const b = Buffer.from(String(signature || ""));
      if (!secret || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        throw new AppError(400, "Invalid signature");
      }
    }

    const { event, data } = payload;

    if (event === "charge.success") {
      const transaction = await transactionModel.findOne({
        reference: data.reference,
      });

      if (transaction && transaction.status === "pending") {
        await this._processSuccessfulPayment(transaction, data);
      }
    } else if (event === "charge.failed") {
      const transaction = await transactionModel.findOne({
        reference: data.reference,
      });

      if (transaction && transaction.status === "pending") {
        await transactionModel.findByIdAndUpdate(transaction._id, {
          status: "failed",
          gateway_response: data.gateway_response,
        });
      }
    } else if (event === "transfer.success") {
      const transaction = await this._findWithdrawal(data);
      if (transaction) await (this._processTransferSuccess as (tx: unknown, d: unknown) => Promise<unknown>)(transaction, data);
    } else if (event === "transfer.failed") {
      const transaction = await this._findWithdrawal(data);
      if (transaction) await (this._processTransferFailure as (tx: unknown, d: unknown) => Promise<unknown>)(transaction, data);
    } else if (event === "transfer.reversed") {
      const transaction = await this._findWithdrawal(data);
      if (transaction) await (this._processTransferReversal as (tx: unknown, d: unknown) => Promise<unknown>)(transaction, data);
    }

    return { message: "Webhook processed successfully" };
  });

  // Withdrawals are matched on our own reference (sent to Paystack), with a
  // fallback to Paystack's reference for records created before that change.
  _findWithdrawal = (data) =>
    transactionModel.findOne({
      type: "Debit",
      description: "wallet_withdrawal",
      $or: [
        { reference: data.reference },
        { "metadata.paystack_reference": data.reference },
        ...(data.transfer_code
          ? [{ "metadata.transfer_code": data.transfer_code }]
          : []),
      ],
    });

  // Each handler flips the status atomically and only refunds if it was the
  // one that flipped it, so duplicate/retried webhooks never refund twice.
  _processTransferSuccess = async (transaction) => {
    await transactionModel.findOneAndUpdate(
      { _id: transaction._id, status: "pending" },
      {
        status: "success",
        "metadata.gateway_response": "Transfer successful",
        "metadata.paid_at": new Date(),
      },
    );
  };

  _processTransferFailure = async (transaction, data) => {
    const flipped = await transactionModel.findOneAndUpdate(
      { _id: transaction._id, status: "pending" },
      {
        status: "failed",
        "metadata.gateway_response": data.failure_reason || "Transfer failed",
      },
    );
    if (flipped) {
      await walletModel.findOneAndUpdate(
        { user_id: transaction.user_id },
        { $inc: { balance: transaction.amount } },
      );
    }
  };

  _processTransferReversal = async (transaction) => {
    const flipped = await transactionModel.findOneAndUpdate(
      { _id: transaction._id, status: { $in: ["success", "pending"] } },
      {
        status: "failed",
        "metadata.gateway_response": "Transfer reversed",
      },
    );
    if (flipped) {
      await walletModel.findOneAndUpdate(
        { user_id: transaction.user_id },
        { $inc: { balance: transaction.amount } },
      );
    }
  };

  /**
   * Account opening tasks: pay one milestone (e.g. "Debit card issued") for
   * one entry, from the platform wallet. Each milestone is paid at most once:
   * the entry is claimed first (milestones.<key> must be empty) and the
   * transaction reference is unique, so a repeated report or a double click
   * can never pay twice. Everything happens in one database transaction.
   */
  processMilestonePayout = async (doc, task, milestone, { month = null } = {}) => {
    const amount = Number(milestone.amount) || 0;
    if (!(amount > 0)) return { paid: false, reason: "no amount" };
    const field = `milestones.${milestone.key}`;
    const session = await mongoose.startSession();
    try {
      let paid = false;
      await session.withTransaction(async () => {
        const claimed = await taskProofModel.findOneAndUpdate(
          { _id: doc._id, [field]: { $exists: false }, approval_status: { $in: ["pending", "approved"] } },
          { $set: { [field]: { amount, paid_at: new Date(), month } } },
          { session, new: true },
        );
        if (!claimed) return; // already paid, or the entry was rejected
        const admin = await walletModel.findOneAndUpdate(
          { account: "Admin", balance: { $gte: amount } },
          { $inc: { balance: -amount } },
          { session, new: true },
        );
        if (!admin) throw new AppError(400, "The platform wallet doesn't have enough money for these payments.");
        const ref = `MILESTONE-${doc._id}-${milestone.key}`;
        await transactionModel.create([
          { reference: `ADMIN-${ref}`, amount, type: "Debit", description: "task_reward_payment", is_task: true, task_id: doc.task_id, status: "success", metadata: { milestone: milestone.key, label: milestone.label, month } },
          { reference: ref, amount, type: "Credit", description: "task_reward_received", user_id: doc.user_id, is_task: true, task_id: doc.task_id, status: "success", metadata: { milestone: milestone.key, label: `${task.bank && task.bank.bank_name ? task.bank.bank_name + ": " : ""}${milestone.label}`, month } },
        ], { session, ordered: true });
        await walletModel.findOneAndUpdate({ user_id: doc.user_id }, { $inc: { balance: amount } }, { session });
        await taskModel.findByIdAndUpdate(doc.task_id, { $inc: { "reward.spent": amount } }, { session });
        // The first milestone paid marks the entry approved, so the worker sees it as paid.
        if (claimed.approval_status !== "approved") {
          await taskProofModel.updateOne({ _id: doc._id }, { $set: { approval_status: "approved", advertiser_approval_status: "approved", advertiser_approval_date: new Date(), is_approved: true, approval_date: new Date() } }, { session });
        }
        paid = true;
      });
      if (paid && doc.approval_status !== "approved") {
        await referralService.awardTaskLinkReward(doc, task).catch((err) => logger.error(err));
        await referralService.awardReferralPoints(doc.user_id, { category: task.category, title: task.title, rewardAmount: amount }).catch((err) => logger.error(err));
      }
      return { paid };
    } finally {
      await session.endSession();
    }
  };

  processTaskPayout = async (doc) => {
    const task = await taskModel.findById(doc.task_id);
    if (task) {
      // Check admin wallet balance first
      const adminWallet = await walletModel.findOne({ account: "Admin" });
      if (!adminWallet) {
        throw new AppError(500, "Admin wallet not found");
      }

      const rewardAmount = task.reward.amount_per_worker || 0;

      if (adminWallet.balance < rewardAmount) {
        throw new AppError(
          400,
          "Insufficient admin wallet balance to approve this task",
        );
      }

      // Create transactions and update wallets
      if (
        doc.approval_status !== "approved" &&
        doc.advertiser_approval_status !== "approved"
      ) {
        const session = await mongoose.startSession();
        session.startTransaction();

        try {
          // Create debit transaction for admin
          await transactionModel.create(
            [
              {
                reference: `ADMIN_TASK_${Date.now()}_${doc.task_id}`,
                amount: rewardAmount,
                type: "Debit",
                description: "task_reward_payment",
                is_task: true,
                task_id: doc.task_id,
                status: "success",
              },
            ],
            { session },
          );

          // Create credit transaction for user
          await transactionModel.create(
            [
              {
                reference: `REWARD_${Date.now()}_${doc.user_id}`,
                amount: rewardAmount,
                type: "Credit",
                description: "task_reward_received",
                user_id: doc.user_id,
                is_task: true,
                task_id: doc.task_id,
                status: "success",
              },
            ],
            { session },
          );

          // Deduct from admin wallet atomically with balance guard and credit user wallet
          const debitedAdmin = await walletModel.findOneAndUpdate(
            { _id: adminWallet._id, balance: { $gte: rewardAmount } },
            { $inc: { balance: -rewardAmount } },
            { session, new: true },
          );
          if (!debitedAdmin) {
            throw new AppError(
              400,
              "Insufficient admin wallet balance to approve this task",
            );
          }

          await walletModel.findOneAndUpdate(
            { user_id: doc.user_id },
            { $inc: { balance: rewardAmount } },
            { session },
          );

          await taskModel.findByIdAndUpdate(
            doc.task_id,
            { $inc: { "reward.spent": rewardAmount } },
            { session },
          );

          await session.commitTransaction();
        } catch (error) {
          logger.error(error);
          if (session.inTransaction()) {
            await session.abortTransaction();
          }
          if (error instanceof AppError) throw error;
          throw new AppError(500, "Failed to process task payout.");
        } finally {
          session.endSession();
        }

        // Best-effort post-commit side effects: never abort or fail a committed payout.
        await referralService
          .awardTaskLinkReward(doc, task)
          .catch((err) => logger.error(err));

        await referralService
          .awardReferralPoints(doc.user_id, {
            category: task.category,
            title: task.title,
            rewardAmount,
          })
          .catch((err) => logger.error(err));

        await this.transferBonus({
          user_id: doc.user_id,
          amount: rewardAmount,
        }).catch((err) => logger.error(err));
      }
    }
  };

  /**
   * Pay out a batch of approved taskProofs for a single task in one go.
   *
   * The admin wallet balance is checked ONCE against the total cost of the
   * whole batch, and every debit/credit happens inside a single Mongo
   * transaction, so this is all-or-nothing: either every submission in the
   * batch gets paid, or none of them do (no partial payouts from a wallet
   * that runs dry midway through a loop of individual approvals).
   *
   * @param {Array} docs - taskProof documents to pay out (all belonging to `task`).
   * @param {Object} task - the task document those submissions belong to.
   * @returns {{ paidCount: number, totalPaid: number }}
   */
  processBulkTaskPayout = async (docs, task) => {
    if (!docs.length) return { paidCount: 0, totalPaid: 0 };

    const adminWallet = await walletModel.findOne({ account: "Admin" });
    if (!adminWallet) {
      throw new AppError(500, "Admin wallet not found");
    }

    const rewardAmount = task.reward.amount_per_worker || 0;
    const totalAmount = rewardAmount * docs.length;

    if (adminWallet.balance < totalAmount) {
      throw new AppError(
        400,
        `Insufficient admin wallet balance to approve ${docs.length} submission${docs.length !== 1 ? "s" : ""}. Required: ${totalAmount}, available: ${adminWallet.balance}.`,
      );
    }

    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      const now = Date.now();

      // One debit transaction covers the whole batch.
      await transactionModel.create(
        [
          {
            reference: `ADMIN_BULK_TASK_${now}_${task._id}`,
            amount: totalAmount,
            type: "Debit",
            description: "task_reward_payment_bulk",
            is_task: true,
            task_id: task._id,
            status: "success",
          },
        ],
        { session },
      );

      // One credit transaction + wallet credit per worker.
      const creditDocs = docs.map((doc, i) => ({
        reference: `REWARD_${now}_${i}_${doc.user_id}`,
        amount: rewardAmount,
        type: "Credit",
        description: "task_reward_received",
        user_id: doc.user_id,
        is_task: true,
        task_id: task._id,
        status: "success",
      }));
      await transactionModel.insertMany(creditDocs, { session });

      for (const doc of docs) {
        await walletModel.findOneAndUpdate(
          { user_id: doc.user_id },
          { $inc: { balance: rewardAmount } },
          { session },
        );
      }

      const debitedAdmin = await walletModel.findOneAndUpdate(
        { _id: adminWallet._id, balance: { $gte: totalAmount } },
        { $inc: { balance: -totalAmount } },
        { session, new: true },
      );
      if (!debitedAdmin) {
        throw new AppError(
          400,
          `Insufficient admin wallet balance to approve ${docs.length} submission${docs.length !== 1 ? "s" : ""}. Required: ${totalAmount}.`,
        );
      }

      await taskModel.findByIdAndUpdate(
        task._id,
        { $inc: { "reward.spent": totalAmount } },
        { session },
      );

      await session.commitTransaction();
    } catch (error) {
      logger.error(error);
      if (session.inTransaction()) {
        await session.abortTransaction();
      }
      if (error instanceof AppError) throw error;
      throw new AppError(500, "Failed to process bulk task payout.");
    } finally {
      session.endSession();
    }

    // Best-effort side effects, run after the payout is safely committed so
    // a hiccup here (e.g. a user mid-onboarding) can't be mistaken for the
    // payout itself having failed.
    for (const doc of docs) {
      referralService
        .awardTaskLinkReward(doc, task)
        .catch((err) => logger.error(err));

      referralService
        .awardReferralPoints(doc.user_id, {
          category: task.category,
          title: task.title,
          rewardAmount,
        })
        .catch((err) => logger.error(err));

      this.transferBonus({ user_id: doc.user_id, amount: rewardAmount }).catch(
        (err) => logger.error(err),
      );
    }

    return { paidCount: docs.length, totalPaid: totalAmount };
  };

  transferBonus = async (params) => {
    const { amount, user_id } = params;

    const user = await userModel.findById(user_id);
    if (!user) throw new AppError(404, "User not found");

    if (user.account_status !== "ACTIVE") {
      throw new AppError(400, "User has not completed onboarding");
    }

    const bonus = await bonusModel.findOne({
      user_id: params.user_id,
      is_transferred_to_wallet: false,
    });

    if (!bonus) return;

    if (bonus.amount_claimed >= bonus.amount) {
      const amount = (bonus.percentage / 100) * bonus.amount;

      const adminWallet = await walletModel.findOne({ account: "Admin" });
      if (!adminWallet) throw new AppError(500, "Admin wallet not found");

      if (adminWallet.balance < amount) {
        throw new AppError(400, "Insufficient admin wallet balance");
      }

      const userWallet = await walletModel.findOne({ user_id });
      if (!userWallet) throw new AppError(404, "User wallet not found");

      const session = await mongoose.startSession();

      try {
        await session.withTransaction(async () => {
          // Claim the bonus atomically; if another payout already moved it
          // to the wallet, stop here instead of paying it again.
          const claimed = await bonusModel.findOneAndUpdate(
            { _id: bonus._id, is_transferred_to_wallet: false },
            { $set: { is_transferred_to_wallet: true } },
            { session },
          );
          if (!claimed) return;

          await walletModel.findByIdAndUpdate(
            adminWallet._id,
            { $inc: { balance: -amount } },
            { session },
          );

          await walletModel.findByIdAndUpdate(
            userWallet._id,
            { $inc: { balance: amount } },
            { session },
          );

          const reference = `BONUS_${Date.now()}_${user_id}`;

          await transactionModel.create(
            [
              {
                reference: `${reference}_DEBIT`,
                amount,
                type: "Debit",
                description: `Bonus credited to ${user.first_name} ${user.last_name}`,
                admin_id: adminWallet.admin_id,
                status: "success",
              },
              {
                reference: `${reference}_CREDIT`,
                amount,
                type: "Credit",
                description: "Bonus transferred to wallet",
                user_id,
                status: "success",
              },
            ],
            { session, ordered: true },
          );

          await userModel.findByIdAndUpdate(
            user_id,
            { is_bonus_claimed: false },
            { session },
          );
        });
      } finally {
        await session.endSession();
      }
    } else {
      await bonusModel.findByIdAndUpdate(bonus._id, {
        $inc: { amount_claimed: amount },
      });
    }

    return true;
  };
}

module.exports = new PaymentService();
