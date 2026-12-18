/**
 * Account opening special-task template (banks, fintech wallets and similar
 * sign-up jobs).
 *
 * Workers share the provider's sign-up link and referral code with their own
 * customers; each customer opens their own account on their own phone. A
 * worker sends one entry per customer. Workers are paid per milestone, and
 * only when the provider's report confirms it (see services/bankMatch.js):
 *
 *   opened         the account appears in the report
 *   opened_funded  opened and funded (minimum deposit) in the report month
 *   funded_later   opened in an earlier month, funded in the report month
 *   flag           a yes/no column in the report, e.g. "Debit card issued"
 *
 * Each milestone is paid at most once per entry.
 *
 * Data kept per entry (NDPA, data minimisation): the customer's name as on
 * the account, the last 4 digits of the account number, a screenshot with
 * the other digits covered, and the worker's confirmation that the customer
 * opened the account themselves and agreed to share these details.
 */
const KEY = "bank_account"; // stored value; covers every account-opening provider
const RULES = ["opened", "opened_funded", "funded_later", "flag"];
const TYPES = ["Bank", "Fintech or wallet", "Other"];

const clip = (s, n) => String(s === null || typeof s === "undefined" ? "" : s).trim().slice(0, n);
const num = (v, lo, hi, dflt) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : dflt; };
const naira = (n) => "₦" + Number(n || 0).toLocaleString("en-NG");

/** Ready-made settings staff can start from. Links and codes are filled in by staff. */
const PRESETS = {
  ecobank: {
    provider_type: "Bank", bank_name: "Ecobank", link: "", referral_code: "", min_deposit: 2000, keep_days: 0,
    schedule: "monthly", payout_days: 7,
    milestones: [
      { key: "opened_funded", rule: "opened_funded", label: "Account opened and funded", amount: 500 },
      { key: "card", rule: "flag", label: "Debit card issued", amount: 150 },
    ],
    note: "Customers can collect their debit card at any Ecobank branch or request it in the Ecobank Mobile App.",
  },
  premiumtrust: {
    provider_type: "Bank", bank_name: "PremiumTrust Bank", link: "https://accountopening.premiumtrustbank.com/", referral_code: "000300274",
    min_deposit: 2000, keep_days: 0, schedule: "after_report", payout_days: 7,
    milestones: [{ key: "opened_funded", rule: "opened_funded", label: "Account opened and funded", amount: 0 }],
    note: "",
  },
  blank: {
    provider_type: "Bank", bank_name: "", link: "", referral_code: "", min_deposit: 0, keep_days: 0, schedule: "after_report", payout_days: 7,
    milestones: [{ key: "opened", rule: "opened", label: "Account opened", amount: 0 }],
    note: "",
  },
};

const cleanMilestones = (list) => {
  const out = [];
  const seen = new Set();
  for (const m of Array.isArray(list) ? list.slice(0, 6) : []) {
    const rule = RULES.includes(m && m.rule) ? m.rule : null;
    if (!rule) continue;
    const label = clip(m.label, 80) || ({ opened: "Account opened", opened_funded: "Account opened and funded", funded_later: "Opened earlier, funded this month", flag: "Extra step done" })[rule];
    let key = clip(m.key, 30).toLowerCase().replace(/[^a-z0-9_]/g, "_") || (rule === "flag" ? "flag_" + out.length : rule);
    if (seen.has(key)) key = key + "_" + out.length;
    seen.add(key);
    const amount = num(m.amount, 0, 1000000, 0);
    if (rule !== "flag" && out.some((x) => x.rule === rule)) throw `Only one "${label}" step is allowed.`;
    out.push({ key, rule, label, amount });
  }
  if (!out.length) throw "Add at least one step workers are paid for.";
  if (out.every((m) => m.amount <= 0)) throw "Set how much workers earn for at least one step.";
  if (out.some((m) => m.rule === "funded_later") && !out.some((m) => m.rule === "opened_funded")) throw "\"Funded in a later month\" needs an \"Opened and funded\" step too.";
  return out;
};

/** Check and tidy the template settings staff entered. Throws a plain message. */
interface BankTemplateInput {
  bank_name?: unknown;
  link?: unknown;
  referral_code?: unknown;
  milestones?: Array<{ key?: unknown; rule?: unknown; label?: unknown; amount?: unknown }>;
  amount?: unknown;
  min_deposit?: unknown;
  provider_type?: string;
  keep_days?: unknown;
  schedule?: unknown;
  payout_days?: unknown;
  note?: unknown;
  licence_type?: string;
  licence_no?: unknown;
  authorised?: unknown;
  self_onboarding?: unknown;
}

const clean = (b: BankTemplateInput = {}) => {
  const bank_name = clip(b.bank_name, 80);
  const link = clip(b.link, 300);
  const referral_code = clip(b.referral_code, 40);
  if (bank_name.length < 2) throw "Enter the provider's name (for example Ecobank).";
  if (!/^https:\/\/[^\s/$.?#].[^\s]*$/i.test(link)) throw "Enter the provider's official sign-up link, starting with https://";
  if (referral_code && !/^[A-Za-z0-9-]{3,40}$/.test(referral_code)) throw "The referral code can only have letters, numbers and dashes.";
  const milestones = cleanMilestones(b.milestones && b.milestones.length ? b.milestones : [{ rule: "opened_funded", amount: b.amount || 0 }]);
  const min_deposit = num(b.min_deposit, 0, 10000000, 0);
  if (milestones.some((m) => m.rule !== "opened" && m.rule !== "flag") && min_deposit <= 0) throw "Set the minimum deposit that counts as funded.";
  return {
    template: KEY,
    provider_type: TYPES.includes(b.provider_type) ? b.provider_type : "Bank",
    bank_name, link, referral_code,
    min_deposit,
    keep_days: num(b.keep_days, 0, 90, 0),
    schedule: b.schedule === "monthly" ? "monthly" : "after_report",
    payout_days: num(b.payout_days, 1, 60, 7),
    milestones,
    note: clip(b.note, 300),
  };
};

/** The most one entry can earn (the two funding steps never both apply). */
const maxPerEntry = (b) => {
  const ms = b.milestones || [];
  const funding = Math.max(0, ...ms.filter((m) => m.rule === "opened_funded" || m.rule === "funded_later").map((m) => m.amount));
  return ms.filter((m) => m.rule === "opened" || m.rule === "flag").reduce((s, m) => s + m.amount, 0) + funding;
};

/** How entries are sent and reviewed. Staff confirm against the provider's report. */
const workflow = () => ({
  steps: ["Share the link", "Customer opens the account", "Send the entry", "Provider confirms", "Paid"],
  proof: [
    { key: "customer_name", label: "Customer's full name, exactly as on the account", type: "text", required: true },
    { key: "account_last4", label: "Last 4 digits of the new account number", type: "text", required: true },
    { key: "screenshot", label: "Screenshot of the success screen, with the first 6 digits covered", type: "shot", required: true },
    { key: "consent", label: "The customer opened this account themselves, on their own phone, and agreed to share their name and the last 4 digits", type: "check", required: true },
  ],
  review: "Platform",
  spot_pct: 0,
  hold_days: 0,
  time_limit_minutes: 2880,
  repeat: "multi",
  requirements: { kyc: false, qualification: false, min_approval_rate: 0 },
});

const when = (b) => b.schedule === "monthly"
  ? `Earnings are worked out monthly and paid in the first week of the following month, once ${b.bank_name}'s report confirms them.`
  : `You're paid once ${b.bank_name}'s report confirms the account, usually within ${b.payout_days} days.`;

/** One line per milestone, for workers. */
const earnings = (b) => (b.milestones || []).filter((m) => m.amount > 0).map((m) => {
  if (m.rule === "opened") return `${naira(m.amount)} for each account opened`;
  if (m.rule === "opened_funded") return `${naira(m.amount)} for each account opened and funded with at least ${naira(b.min_deposit)}`;
  if (m.rule === "funded_later") return `${naira(m.amount)} when an account opened in an earlier month is funded with at least ${naira(b.min_deposit)}`;
  return `${naira(m.amount)} extra for: ${m.label}`;
});

/** Plain-language brief built from the settings. Staff can edit it before saving. */
const brief = (b) => {
  const funded = (b.milestones || []).some((m) => m.rule === "opened_funded" || m.rule === "funded_later");
  const keep = b.keep_days > 0 ? ` and keep it there for at least ${b.keep_days} day${b.keep_days === 1 ? "" : "s"}` : "";
  const code = b.referral_code ? `, using referral code ${b.referral_code}` : " through the link below";
  return {
    title: `Help customers open ${/^[aeiou]/i.test(b.bank_name) ? 'an' : 'a'} ${b.bank_name} account`,
    description: [
      `Share ${b.bank_name}'s official sign-up link with people you know. Each person opens their own account with their own details${code}.`,
      "You earn:\n" + earnings(b).map((e) => "• " + e).join("\n"),
      `You can send one entry for every customer. ${when(b)}`,
      funded ? `It stays the customer's money${b.keep_days ? "" : " and they can use it any time"}.` : "",
      b.note || "",
    ].filter(Boolean).join("\n\n"),
    instructions: [
      `Send your customer this link: ${b.link}`,
      "The customer opens the page on their own phone and accepts the privacy policy.",
      "They enter their own details (BVN or NIN where asked).",
      b.referral_code ? `In Referral code they enter ${b.referral_code}. Without it the account can't be counted and you won't be paid.` : null,
      `They finish any selfie check and enter the code ${b.bank_name} texts to their phone. Their account number appears.`,
      funded ? `They add at least ${naira(b.min_deposit)} to the new account${keep}.` : null,
      ...(b.milestones || []).filter((m) => m.rule === "flag").map((m) => `Optional, extra pay: ${m.label}.`),
      "Send one entry per customer: their full name as on the account, the last 4 digits of the account number, and a screenshot of the success screen with the first 6 digits covered.",
      "Never type a customer's BVN, NIN, PIN or codes yourself, and never take the selfie for them. Each customer does every step on their own phone. DailyHustle will never ask for these.",
      `An entry isn't paid if ${b.bank_name}'s report doesn't show the account${b.referral_code ? ` under code ${b.referral_code}` : ""}, if the account existed before, or if the same account was already sent.`,
    ].filter(Boolean).map((s, i) => `${i + 1}. ${s}`).join("\n"),
  };
};

/** Lower-case letters only, tokens sorted, so "OKAFOR Ada C." = "ada c okafor". */
const normName = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
  .replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean).sort().join(" ");
const last4 = (s) => { const d = String(s || "").replace(/\D/g, ""); return d.length >= 4 ? d.slice(-4) : ""; };
const claimKey = (name, digits) => `bankacct:${last4(digits)}:${normName(name)}`;

/** Check a worker's entry. Returns a plain message, or "" when fine. */
const checkEntry = (src: { customer_name?: unknown; account_last4?: unknown; consent?: unknown } = {}) => {
  const n = normName(src.customer_name);
  if (n.split(" ").filter((t) => t.length > 1).length < 2) return "Enter the customer's full name (first and last name) as on the account.";
  if (!/^\d{4}$/.test(String(src.account_last4 || "").trim())) return "Enter exactly the last 4 digits of the account number.";
  if (!["true", "yes", "on", "1"].includes(String(src.consent).toLowerCase())) return "Confirm the customer opened the account themselves and agreed to share these details.";
  return "";
};

const YES = /^(y|yes|true|1|issued|done|active|collected|completed|ok)$/i;
/** Month of a report date ("2026-12-03", "03/12/2026", "3 Dec 2026") as "YYYY-MM", or null. */
const monthOf = (s) => {
  const t = String(s || "").trim();
  if (!t) return null;
  let m = t.match(/^(\d{4})[-/.](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}`;
  m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/); // day first, as Nigerian banks write it
  if (m) return `${m[3].length === 2 ? "20" + m[3] : m[3]}-${m[2].padStart(2, "0")}`;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};
const amount = (v) => (v === null || typeof v === "undefined" || String(v).trim() === "" ? null : Number(String(v).replace(/[^\d.]/g, "")));

/**
 * Compare entries with the provider's report for one month.
 * rows: [{ name, account, deposit?, opened?, flags: { [milestoneKey]: value } }]
 * entries: [{ id, customer_name, account_last4, paid: { [milestoneKey]: true } }]
 * Returns each entry with status (pay / check / not_funded / nothing_new /
 * not_found) and the milestones due, plus the report rows nobody claimed.
 */
const compare = (entries, rows, settings, { month }: { month?: string } = {}) => {
  const ms = settings.milestones || [];
  const has = (r) => ms.some((m) => m.rule === r);
  const bank = rows.map((r, i) => ({ i, name: normName(r.name), d4: last4(r.account), deposit: amount(r.deposit), opened: monthOf(r.opened), flags: r.flags || {}, raw: r }))
    .filter((r) => r.d4 && r.name);
  const used = new Set();
  const out = entries.map((e) => {
    const nm = normName(e.customer_name), d4 = last4(e.account_last4);
    const words = new Set(nm.split(" ").filter((t) => t.length > 1));
    const exact = bank.find((r) => !used.has(r.i) && r.d4 === d4 && r.name === nm);
    const row = exact || bank.find((r) => !used.has(r.i) && r.d4 === d4 && r.name.split(" ").filter((t) => words.has(t)).length >= 2);
    if (!row) return { ...e, status: "not_found", due: [] };
    used.add(row.i);
    const paid = e.paid || {};
    const funded = !settings.min_deposit || row.deposit === null ? true : row.deposit >= settings.min_deposit;
    const earlier = month && row.opened && row.opened < month;
    const due = [];
    for (const m of ms) {
      if (paid[m.key] || m.amount <= 0) continue;
      if (m.rule === "opened") due.push(m);
      if (m.rule === "opened_funded" && funded && !(earlier && has("funded_later")) && !ms.some((x) => x.rule === "funded_later" && paid[x.key])) due.push(m);
      if (m.rule === "funded_later" && funded && earlier && !ms.some((x) => x.rule === "opened_funded" && paid[x.key])) due.push(m);
      if (m.rule === "flag" && YES.test(String(row.flags[m.key] || "").trim())) due.push(m);
    }
    const base = { ...e, bank_name: row.raw.name, deposit: row.deposit, opened_month: row.opened, due };
    if (!due.length) {
      const needsFunding = ms.some((m) => (m.rule === "opened_funded" || m.rule === "funded_later") && !paid[m.key]) && !ms.some((m) => (m.rule === "opened_funded" || m.rule === "funded_later") && paid[m.key]);
      return { ...base, status: !funded && needsFunding ? "not_funded" : "nothing_new" };
    }
    return { ...base, status: exact ? "pay" : "check" };
  });
  const unclaimed = bank.filter((r) => !used.has(r.i)).map((r) => ({ name: r.raw.name, last4: r.d4 }));
  return { entries: out, unclaimed };
};

/* ---------- Employer campaigns (Campaign types > Account Opening) ---------- */
const CATEGORY = "Account Opening";
/** Task types (the price list) and the provider type each one means. */
const SUBTYPES = { "Bank account": "Bank", "Microfinance bank account": "Bank", "Fintech or wallet account": "Fintech or wallet" };
const LICENCES = [
  "CBN commercial or merchant bank",
  "CBN microfinance bank",
  "CBN payment service bank",
  "CBN mobile money operator",
  "Other CBN licence",
];
/**
 * An employer runs its own (or its client's) referral programme. On top of
 * the staff rules: a referral code is required (the report must show which
 * accounts came from DailyHustle), the licence is stated, and the employer
 * confirms it may pay third parties to refer customers. Workers only share
 * the link; under CBN agent banking rules they must never open the account
 * for the customer.
 */
const forEmployer = (b: BankTemplateInput = {}, subType?) => {
  const type = SUBTYPES[subType];
  if (!type) throw "Choose the kind of account: bank, microfinance bank, or fintech or wallet.";
  const out = clean({ ...b, provider_type: type });
  if (!out.referral_code) throw "Enter the referral code your report uses. Without it, accounts from DailyHustle can't be matched or paid.";
  const licence_type = LICENCES.includes(b.licence_type) ? b.licence_type : null;
  if (!licence_type) throw "Choose the provider's licence.";
  const licence_no = clip(b.licence_no, 40);
  if (licence_no.length < 3) throw "Enter the provider's licence or RC number.";
  if (b.authorised !== true) throw "Confirm you are the provider, or are authorised by it, to pay people to refer new customers.";
  if (b.self_onboarding !== true) throw "Confirm customers open their accounts themselves, on their own phones, through your link.";
  if (out.milestones.some((m) => m.amount > 0 && m.amount < 50)) throw "Each paid step must pay at least ₦50.";
  return { ...out, licence_type, licence_no, authorised: true, self_onboarding: true, by_employer: true };
};

module.exports = { KEY, CATEGORY, SUBTYPES, LICENCES, forEmployer, RULES, TYPES, PRESETS, clean, maxPerEntry, workflow, brief, earnings, normName, last4, claimKey, checkEntry, monthOf, compare };
