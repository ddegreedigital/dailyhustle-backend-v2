/**
 * Unit tests for the payout safety fixes (no database needed):
 *  - withdrawals debit atomically before paying out, and refund on failure
 *  - Paystack webhooks are verified against the raw request bytes
 *  - duplicate transfer webhooks never refund twice
 *  - admins cannot complete the same withdrawal twice
 */
const crypto = require("crypto");

jest.mock("../models", () => {
  const model = () => ({
    findById: jest.fn(),
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
    findByIdAndUpdate: jest.fn(),
    create: jest.fn(),
  });
  return {
    userModel: model(),
    walletModel: model(),
    transactionModel: model(),
    bonusModel: model(),
    taskModel: model(),
    advertiserModel: model(),
    adminModel: model(),
  };
});
jest.mock("../thirdParty/paystack", () => ({
  initiateTransfer: jest.fn(),
}));
jest.mock("../services/rollingJacket", () => ({
  getStatus: jest.fn(),
  consumeUnlock: jest.fn(),
}));
jest.mock("../services/notifications", () => ({ notify: jest.fn() }));
jest.mock("../services/referrals", () => ({}));
jest.mock("../logger", () => ({ info: jest.fn(), error: jest.fn() }));

const models = require("../models");
const paystack = require("../thirdParty/paystack");
const rollingJacket = require("../services/rollingJacket");
const userService = require("../services/users");
const paymentService = require("../services/payments");

const USER_ID = "64b000000000000000000001";

const kycUser = {
  _id: USER_ID,
  kyc: { is_approved: true },
  bank_accounts: [
    {
      _id: { toString: () => "acc1" },
      is_default: true,
      recipient_code: "RCP_123",
      account_name: "Ada Worker",
      bank_name: "Test Bank",
    },
  ],
};

beforeEach(() => {
  jest.clearAllMocks();
  models.userModel.findById.mockResolvedValue(kycUser);
  models.walletModel.findOne.mockResolvedValue({ balance: 5000, currency: "NGN" });
  models.transactionModel.create.mockResolvedValue({ _id: "txn1" });
  rollingJacket.getStatus.mockResolvedValue({
    minimum_withdrawal: 1000,
    can_withdraw_any_amount: false,
    is_enabled: false,
  });
});

describe("withdrawal", () => {
  test("debits atomically with a balance condition before paying out", async () => {
    const order = [];
    models.walletModel.findOneAndUpdate.mockImplementation(async (filter) => {
      order.push("debit");
      expect(filter).toEqual({ user_id: USER_ID, balance: { $gte: 2000 } });
      return { balance: 3000 };
    });
    paystack.initiateTransfer.mockImplementation(async (...args) => {
      order.push("transfer");
      expect(args[3]).toMatch(/^wd_[a-z0-9_]+$/);
      return { status: true, data: { reference: args[3], transfer_code: "TRF_1", status: "pending" } };
    });

    await userService.withdrawal({ amount: 2000 }, USER_ID);
    expect(order).toEqual(["debit", "transfer"]);
  });

  test("a concurrent request that loses the race is rejected and never paid", async () => {
    models.walletModel.findOneAndUpdate.mockResolvedValue(null); // balance already spent
    await expect(userService.withdrawal({ amount: 2000 }, USER_ID)).rejects.toThrow(
      "Insufficient wallet balance",
    );
    expect(paystack.initiateTransfer).not.toHaveBeenCalled();
  });

  test("refunds the wallet and marks the record failed if Paystack refuses", async () => {
    models.walletModel.findOneAndUpdate.mockResolvedValue({ balance: 3000 });
    paystack.initiateTransfer.mockResolvedValue({ status: false, message: "No balance" });
    models.transactionModel.findOneAndUpdate.mockResolvedValue({ _id: "txn1" });

    await expect(userService.withdrawal({ amount: 2000 }, USER_ID)).rejects.toThrow("No balance");

    const calls = models.walletModel.findOneAndUpdate.mock.calls;
    expect(calls[1]).toEqual([{ user_id: USER_ID }, { $inc: { balance: 2000 } }]);
    expect(models.transactionModel.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: "txn1", status: "pending" },
      expect.objectContaining({ status: "failed" }),
    );
  });

  test("a timeout is NOT refunded: Paystack may have sent it (checked later, never paid twice)", async () => {
    models.walletModel.findOneAndUpdate.mockResolvedValue({ balance: 3000 });
    const e = new Error("Unable to confirm") as Error & { definite?: boolean };
    e.definite = false;
    paystack.initiateTransfer.mockRejectedValue(e);
    const out = await userService.withdrawal({ amount: 2000 }, USER_ID);
    expect(out.pending_confirmation).toBe(true);
    expect(models.walletModel.findOneAndUpdate).toHaveBeenCalledTimes(1); // the debit only
    expect(models.transactionModel.findByIdAndUpdate).toHaveBeenCalledWith("txn1", expect.objectContaining({ "metadata.unconfirmed": true }));
  });
});

describe("admin completeWithdrawal", () => {
  test("second click on the same withdrawal does not refund again", async () => {
    models.transactionModel.findOneAndUpdate
      .mockResolvedValueOnce({ user_id: USER_ID, amount: 2000 })
      .mockResolvedValueOnce(null);

    await userService.completeWithdrawal({ transaction_id: "t1", status: "failed" });
    await expect(
      userService.completeWithdrawal({ transaction_id: "t1", status: "failed" }),
    ).rejects.toThrow("no longer pending");

    expect(models.walletModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });

  test("rejects unknown statuses", async () => {
    await expect(
      userService.completeWithdrawal({ transaction_id: "t1", status: "paid" }),
    ).rejects.toThrow("Status must be");
  });
});

describe("Paystack webhook", () => {
  const OLD_ENV = process.env;
  beforeEach(() => {
    process.env = { ...OLD_ENV, NODE_ENV: "production", PAYSTACK_SECRET_KEY: "sk_test_x" };
  });
  afterAll(() => {
    process.env = OLD_ENV;
  });

  // Paystack's raw bytes can differ from JSON.stringify of the parsed body
  // (spacing, key order, unicode escapes) - the signature must still pass.
  const raw = Buffer.from('{"event": "transfer.failed",  "data": {"reference": "wd_abc", "failure_reason": "x"}}');
  const payload = JSON.parse(raw.toString());
  const sign = (buf) => crypto.createHmac("sha512", "sk_test_x").update(buf).digest("hex");

  test("accepts a genuine signature computed over the raw body", async () => {
    models.transactionModel.findOne.mockResolvedValue({ _id: "t1", user_id: USER_ID, amount: 2000 });
    models.transactionModel.findOneAndUpdate.mockResolvedValue({ _id: "t1" });

    await expect(paymentService.handleWebhook(payload, sign(raw), raw)).resolves.toBeTruthy();
  });

  test("rejects a forged signature", async () => {
    await expect(paymentService.handleWebhook(payload, "deadbeef", raw)).rejects.toThrow(
      "Invalid signature",
    );
  });

  test("a retried transfer.failed webhook refunds only once", async () => {
    models.transactionModel.findOne.mockResolvedValue({ _id: "t1", user_id: USER_ID, amount: 2000 });
    models.transactionModel.findOneAndUpdate
      .mockResolvedValueOnce({ _id: "t1" })
      .mockResolvedValueOnce(null);

    await paymentService.handleWebhook(payload, sign(raw), raw);
    await paymentService.handleWebhook(payload, sign(raw), raw);

    expect(models.walletModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
  });
});
