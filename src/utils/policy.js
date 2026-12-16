/**
 * Campaign policy check.
 *
 * Runs on every campaign brief (title, description, instructions) before it
 * is saved, and on every AI draft before an employer sees it. "block" issues
 * stop the campaign; "warn" issues are shown so the employer can fix them.
 *
 * The rules protect workers (no passwords, codes or upfront payments), keep
 * reviews honest, and keep DailyHustle within the NDPA (no collecting other
 * people's personal data through workers).
 */
const RULES = [
  {
    id: "impersonation",
    level: "block",
    // Voice-overs, videos and photos must be the worker's own voice and face.
    re: /\b(impersonat\w*|deep ?fakes?|voice[- ]clon\w*|clone (his|her|their|the|a) voice|imitate (the )?(voice|face) of|pretend to be (a |an )?(real|famous|celebrity))\b/i,
    message: "Don't ask workers to impersonate or clone a real person's voice or face.",
  },
  {
    id: "credentials",
    level: "block",
    // Creating a password on a site is normal for sign-up tasks; sending it to
    // the employer is not. Only flag sharing.
    re: /(\b(send|share|submit|give|provide|upload|forward|tell us|paste)\b[^.\n]{0,40}\b(password|passcode|otp|one[- ]time (code|pin)|pin|bvn|nin|cvv|card number|seed phrase|recovery phrase|private key|login details)\b)|(\b(password|passcode|otp|pin|bvn|nin|cvv|login details)\b[^.\n]{0,25}\b(as proof|in (the |your )?proof|to us|to me)\b)/i,
    message: "Never ask workers to send you passwords, PINs, OTP codes, BVN/NIN, card details or login details.",
  },
  {
    id: "pay_to_work",
    level: "block",
    re: /\b(pay (a |an )?(registration|activation|joining|upfront) fee|send (us )?money|transfer .{0,20}to (my|our) account|buy (a |an )?(code|coupon|voucher) from)\b/i,
    message: "Workers can't be asked to pay you or anyone else to take part.",
  },
  {
    id: "fake_reviews",
    level: "block",
    re: /\b((must|should|only) (give|leave|rate) (a )?5[- ]?stars?|5[- ]?star reviews? only|don'?t mention .{0,20}paid|pretend (to be|you are)|fake (review|account|profile)s?)\b/i,
    message: "Reviews must be honest. Workers can't be told what rating to give or to hide that the task was paid.",
  },
  {
    id: "account_farming",
    level: "block",
    re: /\b(create (new |fresh |multiple |several )?(gmail|email|e-mail|whatsapp|facebook|instagram|tiktok|twitter|x) accounts?( for us| and send)|sell (your|the) account|hand over (the|your) account|send (us )?the (login|account))\b/i,
    message: "Creating accounts to hand over, or selling accounts, isn't allowed.",
  },
  {
    id: "other_peoples_data",
    level: "block",
    re: /\b(collect|gather|scrape|harvest)\b.{0,40}\b(phone numbers|emails|contacts|addresses|personal (data|details|information))\b/i,
    message: "Workers can't collect other people's personal data. Under the NDPA that needs the person's own consent and a lawful basis.",
  },
  {
    id: "gambling",
    level: "warn",
    re: /\b(bet|betting|casino|sportsbook|stake|jackpot|slots? game|lottery)\b/i,
    message: "Betting and gambling campaigns need admin approval and are only shown to verified adult workers.",
  },
  {
    id: "adult",
    level: "block",
    re: /\b(porn|xxx|nude|onlyfans|escort|sex(ual)? (content|services))\b/i,
    message: "Adult content isn't allowed.",
  },
  {
    id: "off_platform",
    level: "warn",
    re: /\b(whatsapp me|dm me for (payment|pay)|i will pay you (directly|outside)|contact me on .{0,20}for payment)\b/i,
    message: "Payment happens through DailyHustle only. Remove requests to contact you for payment.",
  },
  {
    id: "deposit",
    level: "warn",
    re: /\b(deposit|fund (your|the) (wallet|account)|minimum deposit)\b/i,
    message: "If workers must deposit money, say exactly how much, that it stays in their own account, and that they can withdraw it.",
  },
  {
    id: "vague",
    level: "warn",
    test: (t) => t.replace(/\s+/g, " ").trim().length < 60,
    message: "The brief is very short. Clear steps get more approved work and fewer rejections.",
  },
];

/**
 * Check a brief.
 * @param {object|string} brief { title, description, instructions } or text
 * @returns {{ ok: boolean, issues: Array<{id, level, message}> }}
 */
const check = (brief) => {
  const text = typeof brief === "string"
    ? brief
    : [brief?.title, brief?.description, Array.isArray(brief?.instructions) ? brief.instructions.join("\n") : brief?.instructions]
      .filter(Boolean)
      .join("\n");
  const issues = [];
  for (const r of RULES) {
    const hit = r.test ? r.test(text) : r.re.test(text);
    if (hit) issues.push({ id: r.id, level: r.level, message: r.message });
  }
  return { ok: !issues.some((i) => i.level === "block"), issues };
};

module.exports = { check, RULES };
