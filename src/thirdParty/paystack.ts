const axios = require("axios");
const { AppError } = require("../middleware/error");
const logger = require("../logger");

class PaystackService {
  baseURL: string;
  secretKey: string;

  constructor() {
    this.baseURL = "https://api.paystack.co";
    this.secretKey = process.env.PAYSTACK_SECRET_KEY;
  }

  async initializeTransaction(email, amount, reference, callback_url, channels) {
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
            Authorization: `Bearer ${this.secretKey}`,
            "Content-Type": "application/json",
          },
        }
      );
      return response.data;
    } catch (error) {
      logger.error(
        error.response?.data?.message || "Payment initialization failed"
      );
      throw new AppError(
        500,
        "Unable to complete wallet funding at this time, please try again later."
      );
    }
  }

  async verifyTransaction(reference) {
    try {
      const response = await axios.get(
        `${this.baseURL}/transaction/verify/${reference}`,
        {
          headers: {
            Authorization: `Bearer ${this.secretKey}`,
          },
        }
      );
      return response.data;
    } catch (error) {
      logger.error(
        error.response?.data?.message || "Payment verification failed"
      );
      throw new AppError(
        500,
        "Unable to complete wallet funding at this time, please try again later."
      );
    }
  }

  async verifyAccountNumber(accountNumber, bankCode) {
    try {
      const response = await axios.get(
        `${this.baseURL}/bank/resolve?account_number=${accountNumber}&bank_code=${bankCode}`,
        {
          headers: {
            Authorization: `Bearer ${this.secretKey}`,
          },
        }
      );
      return response.data;
    } catch (error) {
      logger.error(
        error.response?.data?.message || "Account verification failed"
      );
      throw new AppError(
        500,
        "Unable to complete add bank account at this time, please try again later."
      );
    }
  }

  async getBanks() {
    try {
      const response = await axios.get(`${this.baseURL}/bank`, {
        headers: {
          Authorization: `Bearer ${this.secretKey}`,
        },
      });
      return response.data;
    } catch (error) {
      logger.error(error.response?.data?.message || "Failed to fetch banks");
      throw new AppError(
        500,
        "Unable to complete add bank account at this time, please try again later."
      );
    }
  }

  async createTransferRecipient(accountName, accountNumber, bankCode) {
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
            Authorization: `Bearer ${this.secretKey}`,
            "Content-Type": "application/json",
          },
        }
      );
      return response.data;
    } catch (error) {
      logger.error(
        error.response?.data?.message || "Failed to create transfer recipient"
      );
      throw new AppError(
        500,
        "Unable to add bank account at this time, please try again later."
      );
    }
  }

  async initiateTransfer(amount, recipientCode, reason = "Withdrawal", reference) {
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
            Authorization: `Bearer ${this.secretKey}`,
            "Content-Type": "application/json",
          },
        }
      );
      return response.data;
    } catch (error) {
      logger.error(
        error.response?.data?.message || "Transfer initiation failed"
      );
      throw new AppError(
        500,
        "Unable to process withdrawal at this time, please try again later."
      );
    }
  }
}

module.exports = new PaystackService();
