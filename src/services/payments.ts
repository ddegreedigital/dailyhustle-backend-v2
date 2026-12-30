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

    // Find transaction: only the employer's own wallet funding.
    const transaction = await transactionModel.findOne({ reference, description: "wallet_funding" });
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
    // A top-up of DailyHustle's own Admin wallet, not an employer's.
    if (transaction.description === "platform_topup") return require("./platformMoney").topupPaid(transaction, paystackData);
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
    // The employer is credited in full; Paystack's charge is DailyHustle's cost.
    if (credited) {
      await require("./platformMoney").chargeGateway({
        source: transaction.reference, amount: (Number(paystackData && paystackData.fees) || 0) / 100,
        what: "Paystack charge on employer funding", meta: { advertiser_id: transaction.advertiser_id, channel: paystackData && paystackData.channel },
      });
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

    // Every webhook must be signed by Paystack. The only exception is the
    // automated tests. (It used to be skipped whenever NODE_ENV was
    // "development", so one wrong setting would let anyone fake a payment.)
    if (process.env.NODE_ENV !== "test") {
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
      // Never trust the amount in the message itself: ask Paystack again.
      const transaction = await transactionModel.findOne({
        reference: data.reference,
      });
      if (transaction && transaction.status !== "pending") return { message: "Already processed" };
      const v = await paystack.verifyTransaction(data.reference).catch(() => null);
      if (!v || !v.status || !v.data || v.data.status !== "success") {
        logger.error(`charge.success for ${data.reference} not confirmed by Paystack; ignored.`);
        return { message: "Not confirmed" };
      }
      Object.assign(data, v.data);

      if (transaction && transaction.status === "pending") {
        await this._processSuccessfulPayment(transaction, data);
      } else if (!transaction && require("./platformMoney").isTreasuryDeposit(data)) {
        // A bank transfer into DailyHustle's own dedicated account: credit the
        // Admin wallet automatically, no manual recording needed.
        await require("./platformMoney").treasuryDeposit(data);
      } else if (!transaction && require("./employerAccounts").isEmployerDeposit(data)) {
        // A bank transfer into an employer's own account number: credit their
        // wallet automatically, or keep it for Finance if no employer matches.
        await require("./employerAccounts").employerDeposit(data);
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

  /**
   * Every 15 minutes: ask Paystack about naira withdrawals still pending after
   * 20 minutes (for example when the transfer request timed out). Paid: mark
   * it paid. Failed or reversed: give the money back once. Paystack has no
   * record after an hour: it never left, so give it back. Never guesses.
   */
  settlePendingWithdrawals = async ({ limit = 100 } = {}) => {
    const now = Date.now();
    const rows = await transactionModel.find({
      description: { $in: PaymentService.OUT }, status: "pending", "metadata.manual": { $ne: true },
      createdAt: { $lt: new Date(now - 20 * 60000) },
      // Employer withdrawals waiting for Finance haven't been sent yet.
      $or: [{ description: "wallet_withdrawal" }, { "metadata.transfer_code": { $exists: true } }, { "metadata.unconfirmed": true }],
    }).sort({ createdAt: 1 }).limit(limit);
    const out = { checked: 0, paid: 0, returned: 0, waiting: 0 };
    for (const t of rows || []) {
      if (t.metadata && t.metadata.currency && t.metadata.currency !== "NGN") continue;
      out.checked += 1;
      let v;
      try { v = await paystack.verifyTransfer(t.reference); } catch (e) { logger.error(e); out.waiting += 1; continue; }
      if (v.found) {
        const st = String((v.data && v.data.status) || "").toLowerCase();
        if (st === "success") { await (this._processTransferSuccess as (tx: unknown, d: unknown) => Promise<unknown>)(t, v.data); out.paid += 1; }
        else if (["failed", "reversed", "abandoned", "rejected"].includes(st)) { await (this._processTransferFailure as (tx: unknown, d: unknown) => Promise<unknown>)(t, { failure_reason: `Paystack: ${st}` }); out.returned += 1; }
        else out.waiting += 1;
      } else if (now - new Date(t.createdAt).getTime() > 60 * 60000) {
        await (this._processTransferFailure as (tx: unknown, d: unknown) => Promise<unknown>)(t, { failure_reason: "Paystack has no record of this transfer, so it never left. Money returned." });
        out.returned += 1;
      } else out.waiting += 1;
    }
    return out;
  };

  // Money sent out through Paystack: worker withdrawals, employer
  // withdrawals and DailyHustle's revenue paid to the company account.
  static OUT = ["wallet_withdrawal", "employer_withdrawal", "revenue_transfer"];

  // Withdrawals are matched on our own reference (sent to Paystack), with a
  // fallback to Paystack's reference for records created before that change.
  _findWithdrawal = (data) =>
    transactionModel.findOne({
      type: "Debit",
      description: { $in: PaymentService.OUT },
      $or: [
        { reference: data.reference },
        { "metadata.paystack_reference": data.reference },
        ...(data.transfer_code
          ? [{ "metadata.transfer_code": data.transfer_code }]
          : []),
      ],
    });

  /** Where money goes back to if a transfer fails: the worker, the employer, or the Admin wallet. */
  _giveBack = async (t, amount) => {
    if (t.description === "employer_withdrawal") return walletModel.findOneAndUpdate({ advertiser_id: t.advertiser_id, account: "Advertiser" }, { $inc: { balance: amount } });
    if (t.description === "revenue_transfer") {
      await walletModel.findOneAndUpdate({ account: "Admin" }, { $inc: { balance: amount } });
      const fid = t.metadata && t.metadata.funding_id;
      if (fid) await require("../models").platformFundingModel.updateOne({ _id: fid }, { $set: { status: "rejected", reason: "Paystack transfer failed; the money stayed in the Admin wallet." } });
      return null;
    }
    return walletModel.findOneAndUpdate({ user_id: t.user_id }, { $inc: { balance: amount } });
  };

  // Each handler flips the status atomically and only refunds if it was the
  // one that flipped it, so duplicate/retried webhooks never refund twice.
  _processTransferSuccess = async (transaction, data = {}) => {
    const flipped = await transactionModel.findOneAndUpdate(
      { _id: transaction._id, status: "pending" },
      {
        status: "success",
        "metadata.gateway_response": "Transfer successful",
        "metadata.paid_at": new Date(),
      },
    );
    if (!flipped) return;
    // Paystack's transfer charge and stamp duty come out of DailyHustle's balance.
    if (transaction.description === "employer_withdrawal") await require("./employerWithdrawals").onPaid(transaction, data);
    else await require("./platformMoney").chargeWithdrawal(transaction, data);
  };

  _processTransferFailure = async (transaction, data) => {
    const flipped = await transactionModel.findOneAndUpdate(
      { _id: transaction._id, status: "pending" },
      {
        status: "failed",
        "metadata.gateway_response": data.failure_reason || "Transfer failed",
      },
    );
    if (flipped) await this._giveBack(transaction, transaction.amount);
  };

  _processTransferReversal = async (transaction) => {
    const flipped = await transactionModel.findOneAndUpdate(
      { _id: transaction._id, status: { $in: ["success", "pending"] } },
      {
        status: "failed",
        "metadata.gateway_response": "Transfer reversed",
      },
    );
    if (!flipped) return;
    await this._giveBack(transaction, transaction.amount);
    // An employer withdrawal that had been paid: its processing fee goes back too.
    if (flipped.status === "success" && transaction.description === "employer_withdrawal") {
      const fee = Math.round(Number(transaction.metadata && transaction.metadata.fee && transaction.metadata.fee.total) * 100) / 100;
      if (fee > 0) {
        await walletModel.findOneAndUpdate({ account: "Admin" }, { $inc: { balance: -fee } });
        await transactionModel.create({ reference: `EWD-FEE-BACK-${transaction._id}`, amount: fee, type: "Debit", status: "success", description: "withdrawal_fee_reversed", ledger_bucket: "revenue", metadata: { withdrawal: transaction.reference } }).catch(() => null);
      }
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
        await referralService.awardReferralPoints(doc.user_id, { category: task.category, title: task.title, rewardAmount: amount, source: `${doc._id}-${milestone.key}` }).catch((err) => logger.error(err));
      }
      return { paid };
    } finally {
      await session.endSession();
    }
  };

  /** Filter: the campaign still has `amount` left of what it holds for workers (pay x places), to the kobo. */
  _budgetLeft = (amount) => {
    const slotsPool = { $multiply: [{ $ifNull: ["$reward.amount_per_worker", 0] }, { $ifNull: ["$slots.max", 0] }] };
    return {
      $expr: {
        $lte: [
          { $add: [{ $ifNull: ["$reward.spent", 0] }, amount] },
          {
            $add: [
              { $cond: [{ $gt: [slotsPool, 0] }, slotsPool, { $ifNull: ["$reward.amount", 0] }] },
              0.01,
            ],
          },
        ],
      },
    };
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
                // One reference per submission: a second payout of the same
                // submission fails on the unique reference and is undone.
                reference: `ADMIN-TASKPAY-${doc._id}`,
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
                reference: `TASKPAY-${doc._id}`,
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

          // Never pay more than this campaign's own money: the Admin wallet
          // also holds other employers' money.
          const within = await taskModel.findOneAndUpdate(
            { _id: doc.task_id, ...this._budgetLeft(rewardAmount) },
            { $inc: { "reward.spent": rewardAmount } },
            { session },
          );
          if (!within) throw new AppError(400, "This campaign's money is used up, so this submission can't be paid. Add places or contact support.");

          await session.commitTransaction();
        } catch (error) {
          logger.error(error);
          if (session.inTransaction()) {
            await session.abortTransaction();
          }
          if (error instanceof AppError) throw error;
          if (error && (error as { code?: number }).code === 11000) throw new AppError(400, "This submission has already been paid.");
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
            source: String(doc._id),
          })
          .catch((err) => logger.error(err));

        await this.transferBonus({
          user_id: doc.user_id,
          amount: rewardAmount,
        })
          .then(() => require("./platformMoney").maybeWelcome(doc.user_id))
          .catch((err) => logger.error(err));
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
      const creditDocs = docs.map((doc) => ({
        reference: `TASKPAY-${doc._id}`,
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

      const within = await taskModel.findOneAndUpdate(
        { _id: task._id, ...this._budgetLeft(totalAmount) },
        { $inc: { "reward.spent": totalAmount } },
        { session },
      );
      if (!within) throw new AppError(400, "This campaign's money can't cover all of these. Approve fewer, or add places.");

      await session.commitTransaction();
    } catch (error) {
      logger.error(error);
      if (session.inTransaction()) {
        await session.abortTransaction();
      }
      if (error instanceof AppError) throw error;
      if (error && (error as { code?: number }).code === 11000) throw new AppError(400, "One of these submissions has already been paid. Refresh and try again.");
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
          source: String(doc._id),
        })
        .catch((err) => logger.error(err));

      this.transferBonus({ user_id: doc.user_id, amount: rewardAmount })
        .then(() => require("./platformMoney").maybeWelcome(doc.user_id))
        .catch((err) => logger.error(err));
    }

    return { paidCount: docs.length, totalPaid: totalAmount };
  };

  /**
   * Earning bonus: each approved task adds to the worker's progress; when it
   * reaches the target they picked, DailyHustle pays the bonus from its own
   * money (platformMoney.spend), or queues it if that is too low. Paid once.
   */
  transferBonus = async (params) => {
    const { amount, user_id } = params;
    const bonus = await bonusModel.findOne({ user_id, is_transferred_to_wallet: false });
    if (!bonus) return;
    const progressed = await bonusModel.findOneAndUpdate(
      { _id: bonus._id, is_transferred_to_wallet: false },
      { $inc: { amount_claimed: Number(amount) || 0 } },
      { new: true },
    );
    if (!progressed || progressed.amount_claimed < progressed.amount) return true;

    const user = await userModel.findById(user_id);
    if (!user || user.account_status !== "ACTIVE") return true;

    // Claim it first so a second approval arriving together can't pay twice.
    const claimed = await bonusModel.findOneAndUpdate(
      { _id: bonus._id, is_transferred_to_wallet: false },
      { $set: { is_transferred_to_wallet: true } },
      { new: true },
    );
    if (!claimed) return true;
    const pay = Math.round(((claimed.percentage / 100) * claimed.amount) * 100) / 100;
    await require("./platformMoney").spend({
      kind: "earning_bonus", amount: pay, user_id, reference: `BONUS_${claimed._id}`,
      debit: `Bonus credited to ${user.first_name || ""} ${user.last_name || ""}`.trim(), credit: "Bonus transferred to wallet",
      meta: { bonus_id: claimed._id, target: claimed.amount, percentage: claimed.percentage },
    });
    return true;
  };
}

module.exports = new PaymentService();
