/**
 * Special Tasks: created only by DailyHustle staff (for an employer, or funded
 * by the platform). A worker repeats the same task, reporting each time with
 * the same DailyHustle account and email, and sends many entries: several in
 * one submission, and more at any time after.
 *
 *   entry       = one proof (one customer, one sign-up, one download...)
 *   submission  = a batch of 1..max_per_batch entries sent together
 *
 * Each entry is its own submission record: it takes one place, is reviewed on
 * its own and is paid on its own, so approving 8 and rejecting 2 of a batch of
 * 10 works like any other review.
 *
 * NDPA: entry fields never ask for full account or card numbers, BVN, NIN,
 * passwords, PINs or one-time codes. Last 4 digits at most.
 */
const KEY = "special";
const MAX_BATCH = 50;
const FIELD_TYPES = ["text", "name", "last4", "shot", "check", "choice", "link"];
const DEFAULT_FIELDS = [
  { key: "customer_name", label: "Customer's name (as they gave it)", type: "name", required: true },
  { key: "proof_shot", label: "Screenshot of the completed task (cover any private numbers)", type: "shot", required: true },
];
const BANNED = /\b(bvn|nin|passwords?|pins?|otp|one[- ]?time|cvv|card number|account number|acct no|full account)\b/i;
const isSpecial = (category = "") => String(category).toLowerCase().includes("special");
const s = (v: any, max: number) => String(v === null || typeof v === "undefined" ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
const int = (v: any, lo: number, hi: number, d: number) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const slug = (t: any) => s(t, 40).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 30);

/** Checks and tidies the staff settings. Throws Error with a plain message. */
function clean(cfg: any = {}) {
  const raw = Array.isArray(cfg.entry_fields) && cfg.entry_fields.length ? cfg.entry_fields : DEFAULT_FIELDS;
  if (raw.length > 8) throw new Error("Ask for at most 8 things per entry.");
  const seen = new Set<string>();
  const entry_fields = raw.map((f: any, i: number) => {
    const label = s(f && f.label, 120);
    if (label.length < 3) throw new Error(`Entry field ${i + 1}: give it a label.`);
    if (BANNED.test(label) || BANNED.test(String(f.key || ""))) throw new Error(`Entry field ${i + 1}: never ask for full account or card numbers, BVN, NIN, passwords, PINs or codes. Ask for the last 4 digits at most.`);
    const type = FIELD_TYPES.includes(f.type) ? f.type : "text";
    let key = slug(f.key || label) || `field_${i + 1}`;
    while (seen.has(key)) key = `${key}_${i + 1}`;
    seen.add(key);
    const out: Record<string, any> = { key, label, type, required: f.required !== false };
    if (type === "choice") {
      const options = (Array.isArray(f.options) ? f.options : []).map((o: any) => s(o, 60)).filter(Boolean).slice(0, 10);
      if (options.length < 2) throw new Error(`Entry field ${i + 1}: give at least 2 choices.`);
      out.options = options;
    }
    return out;
  });
  if (!entry_fields.some((f: any) => f.type === "shot" || f.type === "link")) throw new Error("Each entry needs proof: add a screenshot or link field.");
  return {
    template: KEY,
    entry_fields,
    max_per_batch: int(cfg.max_per_batch, 1, MAX_BATCH, 20),
    max_per_worker: int(cfg.max_per_worker, 0, 5000, 0), // 0 = no limit
    max_per_day: int(cfg.max_per_day, 0, 1000, 0), // per worker, 0 = no limit
    share_link: cfg.share_link !== false,
    note: s(cfg.note, 500),
  };
}

/** Workflow pieces for a Special Task. */
const workflowFor = (cfg: any, review: string) => ({
  proof: cfg.entry_fields,
  repeat: "multi",
  review: ["Self", "Platform", "Auto"].includes(review) ? review : "Platform",
  steps: ["Start", "Do the task", "Send entries", "Checked", "Paid per entry"],
});

/** Problems with one entry's values, or null. */
function entryProblem(cfg: any, values: Record<string, any> = {}) {
  for (const f of cfg.entry_fields) {
    const v = values[f.key];
    const empty = v === null || typeof v === "undefined" || String(v).trim() === "" || (f.type === "check" && v !== true && v !== "true" && v !== "yes");
    if (f.required && empty) return `Add: ${f.label}.`;
    if (empty) continue;
    const t = String(v).trim();
    if (f.type === "last4" && !/^\d{4}$/.test(t)) return `${f.label}: exactly 4 digits.`;
    if (f.type === "choice" && !(f.options || []).includes(t)) return `${f.label}: choose one of the answers.`;
    if ((f.type === "shot" || f.type === "link") && !/^https:\/\/\S+$/i.test(t)) return `${f.label}: upload it again.`;
    if (/\b\d{10,}\b/.test(t) && f.type !== "shot" && f.type !== "link") return `${f.label}: don't type full account, card or ID numbers. The last 4 digits at most.`;
  }
  return null;
}

/** What identifies an entry, to catch the same customer sent twice. */
const fingerprint = (cfg: any, values: Record<string, any> = {}) => cfg.entry_fields
  .filter((f: any) => ["name", "last4", "shot", "link", "text"].includes(f.type))
  .map((f: any) => String(values[f.key] || "").trim().toLowerCase().replace(/\s+/g, " "))
  .join("|");

/** Only known keys, short values. */
function tidyValues(cfg: any, values: Record<string, any> = {}) {
  const out: Record<string, any> = {};
  for (const f of cfg.entry_fields) {
    const v = values[f.key];
    if (v === null || typeof v === "undefined") continue;
    out[f.key] = f.type === "check" ? (v === true || v === "true" || v === "yes" ? "yes" : "") : String(v).trim().slice(0, f.type === "shot" || f.type === "link" ? 1000 : 300);
  }
  return out;
}

module.exports = { KEY, MAX_BATCH, DEFAULT_FIELDS, FIELD_TYPES, isSpecial, clean, workflowFor, entryProblem, fingerprint, tidyValues };
