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
      // Only a clear refusal from Paystack (a 4xx answer) means no money
      // left. A timeout or a 5xx may still have gone through, so it is
      // marked "unknown" and settled later by verifyTransfer, never refunded
      // straight away (that could pay the worker twice).
      const status = error.response && error.response.status;
      const definite = Boolean(status && status >= 400 && status < 500);
      const e = new AppError(
        definite ? 400 : 502,
        definite
          ? error.response?.data?.message || "Paystack refused the transfer."
          : "Unable to confirm the withdrawal with Paystack yet.",
      );
      e.definite = definite;
      throw e;
    }
  }

  /** What Paystack knows about a transfer we sent with our own reference. */
  async verifyTransfer(reference: string) {
    const key = this._requireKey();
    try {
      const r = await axios.get(`${this.baseURL}/transfer/verify/${encodeURIComponent(reference)}`, {
        headers: { Authorization: `Bearer ${key}` }, timeout: 15000,
      });
      return { found: true, data: (r.data && r.data.data) || {} };
    } catch (error) {
      if (error.response && error.response.status === 404) return { found: false };
      throw new AppError(502, "Paystack didn't answer. Try again later.");
    }
  }

  /** DailyHustle's Paystack balance in naira (for reconciliation). */
  async getBalance() {
    const key = this._requireKey();
    try {
      const r = await axios.get(`${this.baseURL}/balance`, {
        headers: { Authorization: `Bearer ${key}` }, timeout: 15000,
      });
      const rows = (r.data && r.data.data) || [];
      const ngn = rows.find((x: { currency?: string }) => x.currency === "NGN") || rows[0];
      if (!ngn) throw new Error("no balance returned");
      return Math.round(Number(ngn.balance)) / 100;
    } catch (error) {
      logger.error(error.response?.data?.message || error.message);
      throw new AppError(502, "Paystack didn't return the balance. Try again, or enter it from the Paystack dashboard.");
    }
  }

  /*
   * Dedicated virtual accounts (a bank account number for each employer).
   * Paystack: create the customer, then the account. Errors say plainly what
   * went wrong; `needsValidation` is set when Paystack wants identity checks
   * (DailyHustle never collects BVN for this, so that has to be decided first).
   */
  _dvaError(error: { response?: { status?: number; data?: { message?: string } }; message?: string }, fallback: string) {
    const msg = String(error.response?.data?.message || error.message || "");
    logger.error(msg || fallback);
    const e = new AppError(error.response && error.response.status && error.response.status < 500 ? 400 : 502, fallback);
    e.needsValidation = /validat|identif|bvn/i.test(msg);
    e.providerMessage = msg.slice(0, 200);
    return e;
  }

  async createCustomer({ email, first_name, last_name, phone }: { email: string; first_name?: string; last_name?: string; phone?: string }) {
    const key = this._requireKey();
    try {
      const r = await axios.post(`${this.baseURL}/customer`, { email, first_name, last_name, phone }, {
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, timeout: 15000,
      });
      return (r.data && r.data.data) || {};
    } catch (error) {
      throw this._dvaError(error, "Paystack couldn't set up the customer record. Try again later.");
    }
  }

  async createDedicatedAccount({ customer, preferred_bank, first_name, last_name, phone }: {
    customer: string; preferred_bank?: string; first_name?: string; last_name?: string; phone?: string;
  }) {
    const key = this._requireKey();
    try {
      const r = await axios.post(`${this.baseURL}/dedicated_account`, { customer, preferred_bank, first_name, last_name, phone }, {
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, timeout: 20000,
      });
      return (r.data && r.data.data) || {};
    } catch (error) {
      throw this._dvaError(error, "Paystack couldn't create the account number. Try again later.");
    }
  }

  /** Ask Paystack to re-check an account for transfers it hasn't told us about (it then sends the webhook again). */
  async requeryDedicatedAccount({ account_number, provider_slug, date }: {
    account_number: string; provider_slug?: string; date?: string;
  }) {
    const key = this._requireKey();
    try {
      const r = await axios.get(`${this.baseURL}/dedicated_account/requery`, {
        params: { account_number, provider_slug, ...(date ? { date } : {}) },
        headers: { Authorization: `Bearer ${key}` }, timeout: 15000,
      });
      return r.data || {};
    } catch (error) {
      throw this._dvaError(error, "Paystack didn't answer. Try again in a few minutes.");
    }
  }
}

module.exports = new PaystackService();
