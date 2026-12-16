/**
 * Send one email and record it in the message log. Never throws: a failed
 * email must not undo the action that triggered it (the log shows it failed).
 * Text passed in is escaped; only our own markup is HTML.
 */
const sendMail = require("../thirdParty/sendMail");
const log = require("../services/messageLog");

const esc = (s) => String(s === null || typeof s === "undefined" ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const wrap = (title, paragraphs, button) => `
<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#1d1a1b">
  <div style="background:#c62828;color:#fff;padding:18px 22px;border-radius:12px 12px 0 0;font-size:20px;font-weight:bold">DailyHustle</div>
  <div style="border:1px solid #eee;border-top:0;padding:22px;border-radius:0 0 12px 12px">
    <h1 style="font-size:20px;margin:0 0 12px">${esc(title)}</h1>
    ${paragraphs.map((p) => `<p style="line-height:1.5;margin:0 0 12px">${p}</p>`).join("")}
    ${button && /^https:\/\//.test(button.url) ? `<p><a href="${esc(button.url)}" style="display:inline-block;background:#c62828;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:bold">${esc(button.label)}</a></p>` : ""}
    <p style="font-size:12px;color:#777;margin-top:18px">If you weren't expecting this email, you can ignore it.</p>
  </div>
</div>`;

const send = async ({ to, subject, title, paragraphs, button, template }) => {
  try {
    await sendMail({ email: to, subject, message: wrap(title || subject, paragraphs || [], button) });
    log.record({ channel: "email", template, to, status: "sent" });
    return true;
  } catch (err) {
    log.record({ channel: "email", template, to, status: "failed", error: err && err.message });
    return false;
  }
};

module.exports = { send, esc, wrap };
