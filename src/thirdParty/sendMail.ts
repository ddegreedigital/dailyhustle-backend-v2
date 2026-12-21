const resendApiKey = process.env.RESEND_API_KEY;
const resendFrom = process.env.RESEND_FROM;

const sendMail = async (options) => {
  const missing = [
    ["RESEND_API_KEY", resendApiKey],
    ["RESEND_FROM", resendFrom],
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name);

  if (missing.length) {
    if (process.env.NODE_ENV === "development") {
      const logger = require("../logger");
      logger.info(`[DEV EMAIL] to=${options.email} subject="${options.subject}"`);
      // eslint-disable-next-line no-console
      console.info(`[DEV EMAIL] to=${options.email} | subject=${options.subject}\n${options.message}`);
      return { mocked: true, id: "dev-local" };
    }
    throw new Error(`Email configuration is missing: ${missing.join(", ")}`);
  }

  const payload: { from: string; to: string[]; subject: string; html: string; cc?: string[]; attachments?: Array<{ filename: string; content: unknown }> } = {
    from: resendFrom,
    to: [options.email],
    subject: options.subject,
    html: options.message,
  };

  if (options.cc?.length) {
    payload.cc = options.cc.map((recipient) => recipient.email);
  }

  if (options.attachments?.length) {
    payload.attachments = options.attachments.map((attachment) => ({
      filename: attachment.filename,
      content: attachment.file,
    }));
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resendApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const responseBody = await response.text();
  let result;
  try {
    result = responseBody ? JSON.parse(responseBody) : {};
  } catch {
    result = { message: responseBody };
  }

  if (!response.ok) {
    const details = result.message || result.name || response.statusText;
    throw new Error(`Resend API error (${response.status}): ${details}`);
  }

  return result;
};

module.exports = sendMail;
