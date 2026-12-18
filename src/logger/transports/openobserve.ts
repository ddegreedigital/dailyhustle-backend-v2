const Transport = require("winston-transport");
const axios = require("axios");
const https = require("https");

interface OpenObserveOptions {
  username?: string;
  password?: string;
  url?: string;
  job?: string;
  [key: string]: unknown;
}

class OpenObserveTransport extends Transport {
  constructor(opts: OpenObserveOptions = {}) {
    super(opts);

    try {
      this.username = opts.username || "";
      this.password = opts.password || "";
      this.url = opts.url || "";
      this.job = opts.job || "default";

      this.httpsAgent = new https.Agent({ rejectUnauthorized: false });

      this.axiosInstance = axios.create({
        timeout: 5000,
        httpsAgent: this.httpsAgent,
        auth: {
          username: this.username,
          password: this.password,
        },
        headers: {
          "Content-Type": "application/json",
        },
      });
    } catch (initErr) {
      console.error(
        "OpenObserveTransport initialization error:",
        initErr?.message || initErr
      );
      // fallback empty axios to avoid runtime failure
      this.axiosInstance = {
        post: async () => Promise.resolve(),
      };
    }
  }

  async log(info, callback) {
    try {
      if (!info || typeof info !== "object") {
        throw new Error("Invalid log info object");
      }

      const { level, message } = info;
      if (!this.url || typeof message !== "string") {
        throw new Error("Missing URL or log message");
      }

      const payload = [
        {
          level: level || "info",
          job: this.job,
          log: message,
        },
      ];

      await this.axiosInstance.post(this.url, payload);
    } catch (err) {
      console.error("OpenObserveTransport log error:", err?.message || err);
    } finally {
      try {
        if (typeof callback === "function") {
          callback();
        }
      } catch (callbackErr) {
        console.error(
          "OpenObserveTransport callback error:",
          callbackErr?.message || callbackErr
        );
      }
    }
  }
}

module.exports = OpenObserveTransport;
