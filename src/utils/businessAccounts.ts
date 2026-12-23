/**
 * Business accounts: workers set up email accounts that belong to the
 * business, for the business's own use (staff and team inboxes, customer
 * support, sales, registrations for its own services).
 *
 * How it stays honest and safe:
 *  - The account carries the business's name, never a made-up person's.
 *  - The business's own recovery email and phone go on the account, so the
 *    business owns it from the start and takes it over by account recovery.
 *  - Passwords never pass through DailyHustle: the worker sends only the new
 *    address and a screenshot of the recovery settings, signs out, and keeps
 *    no access. Anything that looks like a password is refused.
 *  - It is a bundle of its own: it can't be combined with reviews, ratings,
 *    votes, follows or other engagement, and a campaign that says it will be
 *    used for those is refused. The employer confirms the accounts are for
 *    their own use.
 *  - Each address can be sent only once on DailyHustle.
 */
const CATEGORY = "Business Accounts";
const KEY = "business";
const PROFILE_ADDON = 100; // ₦ on top of the type's minimum when the profile is set up too

const PROVIDERS: Record<string, { provider: string; domains: string[]; signup: string; recovery: string }> = {
  "Gmail business account": { provider: "Gmail", domains: ["gmail.com", "googlemail.com"], signup: "accounts.google.com/signup", recovery: "Google Account › Security › Ways we can verify it's you" },
  "Outlook business account": { provider: "Outlook", domains: ["outlook.com", "hotmail.com", "live.com"], signup: "signup.live.com", recovery: "Microsoft account › Security › Advanced security options" },
  "Yahoo Mail business account": { provider: "Yahoo Mail", domains: ["yahoo.com", "ymail.com"], signup: "login.yahoo.com/account/create", recovery: "Yahoo Account › Account security" },
  "Zoho Mail business account": { provider: "Zoho Mail", domains: ["zohomail.com", "zoho.com"], signup: "zoho.com/mail/signup", recovery: "Zoho Accounts › Security › Recovery" },
};
const PURPOSES = ["Staff or team inboxes", "Customer support", "Sales and orders", "Marketing and newsletters", "Registrations for our own services", "Other"];
const STEPS = ["Start", "Create the account", "Add the business's recovery details", "Send the address and sign out", "Employer takes over", "Paid"];

const ENGAGEMENT = /\b(reviews?|rating|rate us|ratings|stars?|testimonials?|votes?|voting|likes?|follow(?:ers|s)?|upvotes?|engagement|comments? on|post(?:ing)? as (?:a )?customers?|pose as|fake)\b/i;
const PASSWORDY = /\b(pass(?:word|wd|code)?|pwd)\s*[:=]|\bpassword\b/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?[0-9][0-9\s-]{7,16}$/;

const isBusiness = (category: any) => category === CATEGORY;
const typeOf = (sub: any) => PROVIDERS[sub] || null;
const s = (v: any, max: number) => String(v === null || typeof v === "undefined" ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);

/** Checks and tidies what the employer gave. Throws Error with a plain message. */
function cleanBusiness(b: any = {}, sub: any) {
  const t = typeOf(sub);
  if (!t) throw new Error("Choose the email provider for the business accounts.");
  const out = {
    template: KEY,
    provider: t.provider,
    business_name: s(b.business_name, 80),
    display_name: s(b.display_name, 60),
    name_pattern: s(b.name_pattern, 40).toLowerCase(),
    recovery_email: s(b.recovery_email, 120).toLowerCase(),
    recovery_phone: s(b.recovery_phone, 20),
    purpose: PURPOSES.includes(b.purpose) ? b.purpose : "",
    purpose_note: s(b.purpose_note, 300),
    profile: Boolean(b.profile),
    logo_url: s(b.logo_url, 500),
    signature: String(b.signature || "").trim().slice(0, 300),
    own_use: b.own_use === true,
  };
  if (out.business_name.length < 2) throw new Error("Give your business name: it goes on every account.");
  if (!out.display_name) out.display_name = out.business_name;
  if (!out.display_name.toLowerCase().includes(out.business_name.toLowerCase().split(" ")[0])) throw new Error("The name shown on the accounts must include your business name (for example \"Nectar Foods Sales\"), not a person's name.");
  if (!/^[a-z0-9][a-z0-9._-]{2,38}$/.test(out.name_pattern)) throw new Error("Give the start of the new addresses: 3 to 40 letters, numbers, dots, dashes or underscores (for example nectarfoods.sales).");
  if (!EMAIL.test(out.recovery_email)) throw new Error("Give your business's recovery email: you take over each account with it.");
  if (t.domains.some((d) => out.recovery_email.endsWith(`@${d}`)) && out.recovery_email.startsWith(out.name_pattern)) throw new Error("The recovery email must be an address your business already controls, not one of the new accounts.");
  if (!PHONE.test(out.recovery_phone)) throw new Error("Give your business's recovery phone number, for example +234 803 000 0000.");
  if (!out.purpose) throw new Error("Say what the accounts are for.");
  if (out.purpose !== "Other") out.purpose_note = "";
  if (!out.profile) { out.logo_url = ""; out.signature = ""; }
  if (out.purpose === "Other" && out.purpose_note.length < 10) throw new Error("Say in a few words what the accounts are for.");
  if (ENGAGEMENT.test(`${out.purpose_note} ${out.signature}`)) throw new Error("Business accounts are for your business's own use. They can't be used to post reviews, ratings, votes, follows or comments, or to pose as customers.");
  if (out.profile && out.logo_url && !/^https:\/\/\S+$/i.test(out.logo_url)) throw new Error("The logo link must start with https://.");
  if (!out.own_use) throw new Error("Confirm the accounts are for your business's own use and won't be used to post reviews, ratings, votes or engagement.");
  return out;
}

/** Text of the campaign (title, description, steps) must not describe engagement use. */
function engagementProblem(text: any) {
  return ENGAGEMENT.test(String(text || "")) ? "Business accounts are for your business's own use. Remove any mention of reviews, ratings, votes, follows or comments." : null;
}

/** The lowest pay per account: the type's minimum, plus the profile set-up when asked. */
const floorFor = (typeMin: any, b: any) => Number(typeMin || 0) + (b && b.profile ? PROFILE_ADDON : 0);

function proofFor(sub: any, b: any = {}) {
  const t = typeOf(sub) || { provider: "the provider", domains: [] };
  return [
    { key: "address", label: `The new ${t.provider} address (it starts with ${b.name_pattern || "the start the employer gave"})`, type: "text", required: true },
    { key: "screenshot", label: "Screenshot of the account's recovery settings showing the business's recovery email and phone (no password on screen)", type: "shot", required: true },
    ...(b.profile ? [{ key: "profile_shot", label: "Screenshot of the profile: business name, logo and signature", type: "shot", required: true }] : []),
    { key: "signed_out", label: "I've signed out of the account on every device and I'm keeping no access", type: "check", required: true },
    { key: "no_password", label: "I haven't sent the password anywhere, including on DailyHustle", type: "check", required: true },
  ];
}

/**
 * Checks a worker's proof. Returns an error message or null.
 * usedBefore: whether this address was already sent on DailyHustle.
 */
function proofProblem(sub: any, b: any = {}, fields: Record<string, any> = {}, usedBefore = false) {
  const t = typeOf(sub);
  const address = String(fields.address || "").trim().toLowerCase();
  if (Object.values(fields).some((v) => typeof v === "string" && PASSWORDY.test(v))) return "Never send a password. Send only the new address and the screenshots; the business takes over with its recovery details.";
  if (!EMAIL.test(address)) return "Send the new email address, for example nectarfoods.sales01@gmail.com.";
  if (t && !t.domains.some((d) => address.endsWith(`@${d}`))) return `The address must be a ${t.provider} address (${t.domains.map((d) => "@" + d).join(" or ")}).`;
  if (b.name_pattern && !address.startsWith(b.name_pattern)) return `The address must start with ${b.name_pattern}.`;
  if (b.recovery_email && address === b.recovery_email) return "That's the business's recovery email, not a new account.";
  if (usedBefore) return "This address was already sent on DailyHustle. Create a new account.";
  return null;
}

/** The steps workers follow, written by DailyHustle (the employer can't change them). */
function instructionsFor(sub: any, b: any = {}) {
  const t = typeOf(sub) || { provider: "the email provider", signup: "", recovery: "the account's security settings" };
  return [
    `1. Go to ${t.signup ? `${t.signup} ` : ""}and create a new ${t.provider} account for ${b.business_name}.`,
    `2. Name: use "${b.display_name}". If asked for a first and last name, put the business name, never your own or a made-up person's.`,
    `3. Address: start it with ${b.name_pattern} and add a number if it's taken (for example ${b.name_pattern}01).`,
    "4. If the provider insists on a phone to finish sign-up, you may use your own, but remove it in step 6.",
    `5. Open ${t.recovery}. Add the business's recovery email and recovery phone exactly as shown on this task.`,
    "6. Remove any phone number or email of your own from the account.",
    ...(b.profile ? [`7. Profile: set the name to "${b.display_name}"${b.logo_url ? ", upload the business logo from the link on this task as the profile picture" : ""}${b.signature ? " and add the email signature shown on this task" : ""}.`] : []),
    `${b.profile ? 8 : 7}. Take a screenshot of the recovery settings, then sign out of the account on every device.`,
    `${b.profile ? 9 : 8}. Send the new address and your screenshots here. The password stays with you and is never asked for: the business takes over using its recovery details, then you're paid.`,
  ].join("\n");
}

/** What a worker sees before starting: the recovery details only appear once they start. */
function forBrowsing(b: any) {
  if (!b) return b;
  const { recovery_email, recovery_phone, ...rest } = b; // eslint-disable-line @typescript-eslint/no-unused-vars
  return { ...rest, recovery_hidden: true };
}

module.exports = { CATEGORY, KEY, PROFILE_ADDON, PROVIDERS, PURPOSES, STEPS, isBusiness, typeOf, cleanBusiness, engagementProblem, floorFor, proofFor, proofProblem, forBrowsing, instructionsFor };
