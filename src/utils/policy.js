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
    id: "vote_buying",
    level: "block",
    // Electoral Act 2026, s.22: buying or selling votes or voter cards. Neutral
    // voter information ("where to collect your PVC") is allowed.
    test: (t) => {
      const card = "(pvcs?|voter'?s?'? cards?|permanent voter'?s?'? cards?)";
      const res = [
        new RegExp(`\\b(photo|picture|snap|scan|copy|number|details?)s? of (your |the |their )?${card}`, "i"),
        new RegExp(`\\b${card} (numbers?|details?|photos?|pictures?)\\b`, "i"),
        new RegExp(`\\b(send|submit|upload|share|hand (over|in)|give|bring|surrender|collect) (us |me |them )?(your |their )?${card}\\b(?! (from|at) (inec|the inec|your inec))`, "i"),
        new RegExp(`\\b(buy|sell|buying|selling|trade|trading)\\b[^.\\n]{0,20}\\b(votes?|${card})`, "i"),
        new RegExp(`\\b${card}\\b[^.\\n]{0,30}(₦|naira|cash|money|paid|reward)`, "i"),
        /\b(vin\b|voter identification number)/i,
        /\b(pay(ing)? (people |you |them )?(to|for) vote|paid to vote|vote and (get|be) paid|cash for votes?|money for votes?)\b/i,
        /\b(photo|picture|snap)s? (of )?(your |the )?ballot/i,
      ];
      return res.some((r) => r.test(t));
    },
    message: "Nothing here may pay for a vote, a voter card (PVC) or turnout, or collect voter card details or ballot photos (Electoral Act 2026, s.22).",
  },
  {
    id: "religion_tribe",
    level: "block",
    // Electoral Act 2026, s.101: campaigns based on religion or tribe.
    re: /\b((don'?t|never|do not) vote( for)?|vote against|reject|stop)\b[^.\n]{0,60}\b(christians?|muslims?|igbos?|yorubas?|hausas?|fulanis?|ijaws?|northerners?|southerners?)\b|\b(our|their) (own )?(christian|muslim|igbo|yoruba|hausa|fulani|ijaw) (candidate|president|governor|son|brother|sister|daughter)\b|\b(vote|support)\b[^.\n]{0,40}\bbecause (he|she|they) (is|are) (a |an )?(christian|muslim|igbo|yoruba|hausa|fulani|ijaw)\b/i,
    message: "Campaigns can't ask people to vote for or against anyone because of religion or tribe (Electoral Act 2026, s.101).",
  },
  {
    id: "paid_crowd",
    level: "block",
    re: /\b(rent[- ]a[- ]crowd|paid (to )?attend(ance)?|pay(ing)? (people |you |them )?to attend|fill (the |a )?(rally|venue|stadium)|crowd for (the |a )?rally)\b/i,
    message: "Workers can be paid for work at events (ushering, set-up, coverage), never just to attend or fill a crowd.",
  },
  {
    id: "polling_day",
    level: "warn",
    re: /\b(polling units?|election day|polling day|on the day of (the )?election|collation cent(re|er))\b/i,
    message: "No campaign work at or near polling units or on polling day. Voter information about polling units is fine.",
  },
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
