/**
 * Workflow for each campaign type.
 *
 * Every campaign carries a workflow: what proof workers send, who reviews it,
 * how long payment is held, how long a worker has to finish, whether a worker
 * can repeat it, and what a worker needs before starting.
 *
 * Defaults per category live in workflowLibrary.json (the same table as the
 * prototype and the developer backlog). Employers may adjust a campaign's
 * workflow within the limits below; they can tighten safety rules but not
 * remove ones the platform requires for that category.
 */
const LIBRARY = require("./workflowLibrary.json");

const REVIEW_MODES = ["Self", "Platform", "Auto"];
const PROOF_TYPES = ["shot", "handle", "link", "text", "code", "email", "phone", "account", "order", "gps", "check", "choice"];
const LIMITS = {
  hold_days: [0, 30],
  time_limit_minutes: [10, 10080],
  spot_pct: [5, 100],
  min_approval_rate: [0, 100],
  proof_fields: 8,
  label_length: 120,
};

const FALLBACK = {
  steps: ["Start", "Do the task", "Send proof", "Reviewed", "Paid"],
  proof: [{ key: "screenshot", label: "Screenshot showing it done", type: "shot", required: true }],
  review: "Self",
  spot_pct: 0,
  hold_days: 0,
  time_limit_minutes: 60,
  repeat: "once",
  requirements: { kyc: false, qualification: false, min_approval_rate: 0 },
};

const clone = (o) => JSON.parse(JSON.stringify(o));
const isSpecial = (category = "") => String(category).toLowerCase().includes("special");
const clamp = (n, [lo, hi]: number[]) => Math.min(hi, Math.max(lo, Math.round(Number(n))));
const isNum = (n) => n !== null && n !== "" && Number.isFinite(Number(n));

/** Find the default for a category, ignoring case and a "(Special)" suffix. */
// Admin changes from the Platform builder: { [category]: workflow }
let WF_OVERRIDES = {};
const setOverrides = (o) => { WF_OVERRIDES = o && typeof o === "object" ? o : {}; };

const defaultFor = (category = "") => {
  if (WF_OVERRIDES[category]) return clone(WF_OVERRIDES[category]);
  if (LIBRARY[category]) return clone(LIBRARY[category]);
  const want = String(category).toLowerCase().trim();
  const key = Object.keys(LIBRARY).find((k) => k.toLowerCase() === want);
  if (key) return clone(LIBRARY[key]);
  if (want.includes("special")) {
    const special = Object.keys(LIBRARY).find((k) => k.toLowerCase().includes("special"));
    if (special) return clone(LIBRARY[special]);
  }
  return clone(FALLBACK);
};

const cleanProof = (fields) => {
  if (!Array.isArray(fields) || !fields.length) return null;
  const out = [];
  const seen = new Set();
  for (const f of fields.slice(0, LIMITS.proof_fields)) {
    if (!f || !PROOF_TYPES.includes(f.type)) continue;
    const label = String(f.label || "").trim().slice(0, LIMITS.label_length);
    if (!label) continue;
    let key = String(f.key || label).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 30) || "field";
    while (seen.has(key)) key += "_";
    seen.add(key);
    out.push({ key, label, type: f.type, required: f.required !== false });
  }
  return out.some((f) => f.required) ? out : null;
};

/**
 * Build the workflow a campaign will run with.
 * @param {string} category campaign type
 * @param {object} [overrides] employer changes from the campaign wizard
 */
interface WorkflowOverrides {
  review?: string;
  spot_pct?: unknown;
  hold_days?: unknown;
  time_limit_minutes?: unknown;
  repeat?: string;
  proof?: unknown;
  requirements?: { kyc?: unknown; qualification?: unknown; min_approval_rate?: unknown };
}

interface WorkflowResolveOptions {
  admin?: boolean;
  exceptions?: { repeat?: string };
}

const resolve = (category, overrides: WorkflowOverrides = {}, { admin = false, exceptions = {} }: WorkflowResolveOptions = {}) => {
  const base = defaultFor(category);
  const o: WorkflowOverrides = overrides && typeof overrides === "object" ? overrides : {};
  const wf = clone(base);

  if (REVIEW_MODES.includes(o.review)) wf.review = o.review;
  if (isNum(o.spot_pct)) wf.spot_pct = clamp(o.spot_pct, LIMITS.spot_pct);
  if (wf.review === "Auto" && wf.spot_pct < LIMITS.spot_pct[0]) wf.spot_pct = LIMITS.spot_pct[0];
  if (wf.review !== "Auto") wf.spot_pct = 0;
  // A hold can be made longer, never shorter than the category's default.
  if (isNum(o.hold_days)) wf.hold_days = Math.max(base.hold_days, clamp(o.hold_days, LIMITS.hold_days));
  if (isNum(o.time_limit_minutes)) wf.time_limit_minutes = clamp(o.time_limit_minutes, LIMITS.time_limit_minutes);
  // Only Special Tasks repeat. Any other campaign repeats only when it was
  // created by DailyHustle or an admin approved a repeat request.
  if ((admin || isSpecial(category)) && (o.repeat === "once" || o.repeat === "multi")) wf.repeat = o.repeat;
  if (!admin && !isSpecial(category)) wf.repeat = exceptions.repeat === "approved" ? "multi" : "once";

  const proof = cleanProof(o.proof);
  if (proof) wf.proof = proof;

  const r = o.requirements || {};
  // Safety requirements can be switched on, never off.
  wf.requirements.kyc = base.requirements.kyc || r.kyc === true;
  wf.requirements.qualification = base.requirements.qualification || r.qualification === true;
  if (isNum(r.min_approval_rate)) {
    wf.requirements.min_approval_rate = Math.max(
      base.requirements.min_approval_rate,
      clamp(r.min_approval_rate, LIMITS.min_approval_rate),
    );
  }
  return wf;
};

/**
 * Spot check: a fixed share of automatic-review submissions stays for a
 * person to look at. Chosen from the submission id so it can't be gamed by
 * resubmitting and is the same every time it is asked.
 */
const isSpotChecked = (proofId, spotPct) => {
  if (!(spotPct > 0)) return false;
  const s = String(proofId);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % 100 < spotPct;
};

/** Is this task open to a worker from this country? */
const openToCountry = (task, workerCountry = "Nigeria") => {
  const list = (task.countries && task.countries.length ? task.countries : [task.country]).filter(Boolean);
  if (!list.length) return true;
  const want = String(workerCountry || "Nigeria").toLowerCase();
  return list.some((c) => ["all", "all countries", "global"].includes(String(c).toLowerCase()) || String(c).toLowerCase() === want);
};

/** Proof field types that identify a person or account. */
const ID_TYPES = ["email", "phone", "account", "handle", "order"];
const normId = (type, v) => {
  const s = String(v === null || typeof v === "undefined" ? "" : v).trim().toLowerCase();
  if (!s) return "";
  if (type === "account") return "acct:" + s.replace(/\D/g, "");
  if (type === "phone" || /^\+?\d[\d\s-]{7,}$/.test(s)) return "tel:" + s.replace(/\D/g, "").slice(-10);
  if (type === "handle") return "user:" + s.replace(/^@/, "");
  return (type === "order" ? "ref:" : "id:") + s.replace(/\s+/g, "");
};
/**
 * The identifiers in a submission (emails, phone numbers, accounts,
 * usernames, references), normalised so "@Ada" and "ada" match.
 */
const identifiersOf = (workflow, src, accountNumber) => {
  const out = new Set();
  const data = src && typeof src === "object" && !Array.isArray(src) ? src : {};
  ((workflow && workflow.proof) || []).filter((f) => ID_TYPES.includes(f.type)).forEach((f) => {
    const v = normId(f.type, data[f.key]);
    if (v && v !== "acct:") out.add(v);
  });
  const acct = normId("account", accountNumber);
  if (acct && acct !== "acct:") out.add(acct);
  return [...out];
};
/** Can the same identifier be used more than once on this task? */
const allowsReuse = (task) => isSpecial(task && task.category) || Boolean(task && task.exceptions && task.exceptions.reuse === "approved");

/** Check proof fields a worker sent against the campaign's workflow. */
const missingProof = (workflow, src) => {
  if (!workflow || !Array.isArray(workflow.proof)) return [];
  const data = src && typeof src === "object" && !Array.isArray(src) ? src : {};
  const hasAny = src !== null && typeof src !== "undefined" && src !== "";
  // Older clients send a single screenshot URL (string or array); accept it
  // for the screenshot field so nothing already live breaks.
  return workflow.proof
    .filter((f) => f.required)
    .filter((f) => {
      if (Object.prototype.hasOwnProperty.call(data, f.key)) return String(data[f.key]).trim() === "";
      return !(f.type === "shot" && hasAny && (typeof src === "string" || Array.isArray(src)));
    })
    .map((f) => f.label);
};

module.exports = {
  LIBRARY,
  REVIEW_MODES,
  PROOF_TYPES,
  LIMITS,
  defaultFor,
  resolve,
  isSpotChecked,
  openToCountry,
  setOverrides,
  missingProof,
  isSpecial,
  identifiersOf,
  allowsReuse,
};
