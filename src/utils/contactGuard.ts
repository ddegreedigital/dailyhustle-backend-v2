/**
 * Employers talk to workers only through the task itself (instructions,
 * rejection reasons, notes on a brief). Those texts must not carry contact
 * details, so a conversation can't move off DailyHustle: direct messages to
 * workers come from DailyHustle staff only.
 */
const PHONE = /(?:\+?\d[\s().-]?){10,}/;
const EMAIL = /[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/i;
const CHAT = /\b(?:wa\.me|whatsapp\.com|chat\.whatsapp|t\.me|telegram\.me|m\.me|signal\.me)\b|\b(?:whatsapp|telegram|dm|text|call)\s*(?:me|us)\b/i;

/** The problem with a note, or null when it's fine. */
function problem(text?: unknown): string | null {
  const s = String(text || "");
  if (!s.trim()) return null;
  if (EMAIL.test(s)) return "Notes to workers can't include email addresses. If a worker needs help, DailyHustle support will contact them.";
  if (PHONE.test(s.replace(/₦\s?[\d,.]+/g, ""))) return "Notes to workers can't include phone numbers. If a worker needs help, DailyHustle support will contact them.";
  if (CHAT.test(s)) return "Notes to workers can't ask them to message or call you outside DailyHustle.";
  return null;
}

/** Throws a message string when the note breaks the rule. */
function check(text?: unknown): void {
  const p = problem(text);
  if (p) throw p;
}

module.exports = { problem, check };
