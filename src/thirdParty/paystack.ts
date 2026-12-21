const axios = require("axios");
const { AppError } = require("../middleware/error");
const logger = require("../logger");

const UNAVAILABLE_MSG =
  "Online payments are temporarily unavailable. Please use bank transfer or try again shortly.";

class PaystackService {
  baseURL: string;
  secretKey: string;

  constructor() {
    this.baseURL = "https://api.paystack.co";
    this.secretKey = process.env.PAYSTACK_SECRET_KEY;
  }

  _requireKey() {
    const key = this.secretKey || process.env.PAYSTACK_SECRET_KEY;
    if (!key) {
      logger.error("PAYSTACK_SECRET_KEY is not configured.");
      throw new AppError(503, UNAVAILABLE_MSG);
    }
    this.secretKey = key;
    return key;
  }

  async initializeTransaction(email, amount, reference, callback_url, channels) {
    const key = this._requireKey();
    try {
      const response = await axios.post(
        `${this.baseURL}/transaction/initialize`,
        {
          email,
          amount: Math.round(amount * 100), // Convert to whole kobo
          reference,
          callback_url,
          ...(Array.isArray(channels) && channels.length && { channels }),
        },
        {
          headers: {
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
          },
        }
      );
      return response.data;
    } catch (error) {
      logger.error(
        error.response?.data?.message || error.message || "Payment initialization failed"
      );
      throw new AppError(
        502,
        "We couldn't start your payment right now. Please try again or use bank transfer."
      );
    }
  }

  async verifyTransaction(reference) {
    const key = this._requireKey();
    try {
      const response = await axios.get(
        `${this.baseURL}/transaction/verify/${reference}`,
        {
          headers: {
            Authorization: `Bearer ${key}`,
          },
        }
      );
      return response.data;
    } catch (error) {
      logger.error(
        error.response?.data?.message || error.message || "Payment verification failed"
      );
      throw new AppError(
        502,
        "We couldn't confirm your payment with Paystack right now. Please refresh in a moment or contact support."
      );
    }
  }

  async verifyAccountNumber(accountNumber, bankCode) {
    const key = this._requireKey();
    try {
      const response = await axios.get(
        `${this.baseURL}/bank/resolve?account_number=${accountNumber}&bank_code=${bankCode}`,
        {
          headers: {
            Authorization: `Bearer ${key}`,
          },
        }
      );
      return response.data;
    } catch (error) {
      const status = error.response?.status;
      logger.error(
        error.response?.data?.message || error.message || "Account verification failed"
      );
      if (status && status >= 400 && status < 500) {
        throw new AppError(
          400,
          "We couldn't verify that bank account. Please check the account number and selected bank."
        );
      }
      throw new AppError(
        502,
        "We couldn't verify your bank account right now. Please try again in a moment."
      );
    }
  }

  async getBanks() {
    const key = this._requireKey();
    try {
      const response = await axios.get(`${this.baseURL}/bank`, {
        headers: {
          Authorization: `Bearer ${key}`,
        },
      });
      return response.data;
    } catch (error) {
      logger.error(error.response?.data?.message || error.message || "Failed to fetch banks");
      throw new AppError(
        502,
        "We couldn't load the list of banks right now. Please try again shortly."
      );
    }
  }

  async createTransferRecipient(accountName, accountNumber, bankCode) {
    const key = this._requireKey();
    try {
      const response = await axios.post(
        `${this.baseURL}/transferrecipient`,
        {
          type: "nuban",
          name: accountName,
          account_number: accountNumber,
          bank_code: bankCode,
          currency: "NGN",
        },
        {
          headers: {
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
          },
        }
      );
      return response.data;
    } catch (error) {
      logger.error(
        error.response?.data?.message || error.message || "Failed to create transfer recipient"
      );
      throw new AppError(
        502,
        "We couldn't save that bank account right now. Please check the details and try again."
      );
    }
  }

  async initiateTransfer(amount, recipientCode, reason = "Withdrawal", reference) {
    const key = this._requireKey();
    try {
      const response = await axios.post(
        `${this.baseURL}/transfer`,
        {
          source: "balance",
          amount: Math.round(amount * 100),
          recipient: recipientCode,
          reason,
          // Our own reference, so transfer.* webhooks can be matched back to
          // the withdrawal record.
          ...(reference ? { reference } : {}),
        },
        {
          headers: {
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
          },
        }
      );
      return response.data;
    } catch (error) {
      logger.error(
        error.response?.data?.message || error.message || "Transfer initiation failed"
      );
      throw new AppError(
        502,
        "We couldn't send your payout right now. Your wallet balance is safe — please try again shortly."
      );
    }
  }
}

module.exports = new PaystackService();
