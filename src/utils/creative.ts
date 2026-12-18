/**
 * Creative briefs: "pick the best, pay only for what you pick".
 *
 * The employer posts a brief (for a voice-over: the script, the voice they
 * want and how the recording will be used). Workers send one entry each.
 * The employer listens to or looks at watermarked previews, chooses the best
 * one or ones, and pays only for those: choosing an entry pays the worker and
 * unlocks the clean file. Money for picks not made comes back when the brief
 * closes.
 *
 * How it's kept fair (the usual practice on creative marketplaces):
 *   - a cap on entries and a deadline, so workers know their odds;
 *   - previews are watermarked; clean files only after paying;
 *   - one free revision on each chosen entry;
 *   - an optional "guaranteed" brief: if the employer chooses nobody by the
 *     review deadline, one fee is shared among everyone who entered;
 *   - entries that aren't chosen are deleted 30 days after the brief closes.
 *
 * Nothing here touches the database.
 */
const KEY = "creative";
const CATEGORY = "Creative Briefs";
const KINDS = {
  voice_over: { sub: "Voice-over", entry: "audio", mimes: /^audio\//, max_mb: 15, max_seconds: 180, needs_script: true, likeness: true, label: "Voice-over" },
  video_ad: { sub: "Short video ad", entry: "video", mimes: /^video\/(mp4|quicktime|webm)$/, max_mb: 80, max_seconds: 90, needs_script: false, likeness: true, label: "Short video ad" },
  photo: { sub: "Photo", entry: "image", mimes: /^image\/(jpeg|png|webp|heic|heif)$/, max_mb: 15, needs_script: false, likeness: false, label: "Photo" },
  design: { sub: "Graphic design", entry: "image", mimes: /^image\/(jpeg|png|webp)$/, max_mb: 15, needs_script: false, likeness: false, label: "Graphic design" },
  writing: { sub: "Writing", entry: "text", max_chars: 3000, needs_script: false, likeness: false, label: "Writing" },
  translation: { sub: "Translation", entry: "text", max_chars: 6000, needs_script: true, likeness: false, label: "Translation" },
};
const MEDIA = { online: "Online and social media", radio: "Radio", tv: "TV", instore: "In-store and events", internal: "Internal use only", podcast: "Podcasts", phone: "Phone menus (IVR)" };
const TERMS = { "1_year": "1 year", "2_years": "2 years", perpetual: "Forever (perpetual)" };
const KEEP_DAYS = 30; // entries not chosen are deleted this long after closing
const REVISION_DAYS = 3; // time a worker has to deliver a requested revision
const LATE_PICK_DAYS = 7; // after closing, the employer may still buy an entry not chosen
const MISUSE_PENALTY = 0.5; // confirmed use of unpaid work: the fee plus half again, to the worker
const KEEP_MODES = ["private", "public"]; // what a worker may do with an entry not chosen (besides delete)

const none = (v) => v === null || typeof v === "undefined";
const clip = (s, n) => String(none(s) ? "" : s).trim().slice(0, n);
const num = (v, [lo, hi], dflt) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && v !== "" && !none(v) ? Math.min(hi, Math.max(lo, n)) : dflt;
};
const pick = (v, allowed, dflt) => (allowed.includes(v) ? v : dflt);
const kindForSub = (sub) => Object.keys(KINDS).find((k) => KINDS[k].sub === sub) || null;

/** The brief from the employer. Throws a plain message. */
interface CreativeBriefInput {
  kind?: string;
  brief?: unknown;
  script?: unknown;
  language?: unknown;
  usage?: { media?: unknown; term?: unknown };
  content_confirmed?: unknown;
  max_entries?: unknown;
  deadline_days?: unknown;
  review_days?: unknown;
  guaranteed?: unknown;
  revision?: unknown;
  confidential?: unknown;
  voice?: { gender?: unknown; age?: unknown; accent?: unknown; tone?: unknown; pace?: unknown };
  target_seconds?: unknown;
}

interface CreativeBriefOutput {
  template: string;
  kind: string;
  brief: string;
  script: string;
  language: string;
  usage: { media: string[]; term: string };
  max_entries: number;
  deadline_days: number;
  review_days: number;
  guaranteed: boolean;
  revision: boolean;
  confidential: boolean;
  content_confirmed: boolean;
  voice?: { gender: string; age: string; accent: string; tone: string; pace: string };
  target_seconds?: number;
}

function cleanBrief(raw: CreativeBriefInput = {}, subCategory?) {
  const kind = kindForSub(subCategory) || (KINDS[raw.kind] ? raw.kind : null);
  if (!kind) throw "Choose what you need: voice-over, video ad, photo, design, writing or translation.";
  const K = KINDS[kind];
  const brief = clip(raw.brief, 2000);
  if (brief.length < 20) throw "Describe what you want in a few sentences (at least 20 characters).";
  const script = clip(raw.script, kind === "translation" ? 6000 : 4000);
  if (K.needs_script && script.length < 10) throw kind === "translation" ? "Paste the text to translate." : "Add the script workers will read.";
  const rawMedia = raw.usage && Array.isArray(raw.usage.media) ? raw.usage.media : [];
  const media = rawMedia.filter((m): m is string => typeof m === "string" && Boolean(MEDIA[m]));
  if (!media.length) throw "Choose where the work will be used.";
  if (raw.content_confirmed !== true) {
    throw "Confirm the brief doesn't copy anyone's work, imitate a real person's voice or image, or make claims you can't back up.";
  }
  const out: CreativeBriefOutput = {
    template: KEY,
    kind,
    brief,
    script,
    language: clip(raw.language, 60),
    usage: { media: [...new Set(media)], term: pick(raw.usage && raw.usage.term, Object.keys(TERMS), "1_year") },
    max_entries: num(raw.max_entries, [5, 100], 30),
    deadline_days: num(raw.deadline_days, [1, 30], 5),
    review_days: num(raw.review_days, [3, 14], 7),
    guaranteed: raw.guaranteed === true,
    revision: raw.revision !== false,
    // Confidential: entries may never be shown in workers' public portfolios.
    confidential: raw.confidential === true,
    content_confirmed: true,
  };
  if (kind === "voice_over") {
    const v = raw.voice || {};
    out.voice = {
      gender: pick(v.gender, ["any", "female", "male"], "any"),
      age: pick(v.age, ["any", "young adult", "adult", "mature"], "any"),
      accent: clip(v.accent, 60),
      tone: clip(v.tone, 80),
      pace: pick(v.pace, ["slow", "natural", "fast"], "natural"),
    };
    out.target_seconds = num(raw.target_seconds, [5, 180], 30);
  }
  if (kind === "video_ad") out.target_seconds = num(raw.target_seconds, [10, 90], 30);
  if (kind === "translation" && !out.language) throw "Choose the language to translate into.";
  return out;
}

/** Words of a brief a worker sees, for the policy check. */
const policyText = (b, title) => ({ title, description: b.brief, instructions: [b.script].filter(Boolean) });

/** Text entries: what a worker typed. */
function cleanText(kind, text) {
  const K = KINDS[kind];
  const t = clip(text, K.max_chars || 3000);
  if (t.length < 2) throw "Write your entry.";
  return t;
}

const normText = (t) => String(t || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The consents a worker gives with an entry. Throws if one is missing. */
function cleanConsent(kind, c: { own_work?: unknown; rights?: unknown; not_ai?: unknown; share?: unknown } = {}) {
  const K = KINDS[kind];
  if (c.own_work !== true) throw "Confirm this is your own work, made for this brief.";
  if (c.rights !== true) throw "Confirm the employer may use your entry as the brief says if they choose and pay for it.";
  if (K.likeness && c.not_ai !== true) throw "Confirm it's your own natural voice (and face, for video), not AI-generated or copied.";
  if (K.likeness && c.share !== true) throw "Agree to share your entry with the employer for review.";
  return { own_work: true, rights: true, ...(K.likeness && { not_ai: true, share: true }), at: new Date() };
}

/** When entries close and when the employer must have chosen. */
function dates(b, approvedAt) {
  if (!approvedAt) return { deadline_at: null, review_until: null };
  const d = new Date(new Date(approvedAt).getTime() + b.deadline_days * 864e5);
  return { deadline_at: d, review_until: new Date(d.getTime() + b.review_days * 864e5) };
}

/** Share of one fee for each entrant when a guaranteed brief ends unchosen. */
function shares(fee, n) {
  if (!(n > 0)) return [];
  const each = Math.floor((fee / n) * 100) / 100;
  return Array.from({ length: n }, () => each);
}

/** What the usage rights mean, in words, for the worker. */
const usageText = (b) => `${b.usage.media.map((m) => MEDIA[m]).join(", ")}, for ${TERMS[b.usage.term].toLowerCase()}`;

module.exports = { KEY, CATEGORY, KINDS, MEDIA, TERMS, KEEP_DAYS, REVISION_DAYS, LATE_PICK_DAYS, MISUSE_PENALTY, KEEP_MODES, kindForSub, cleanBrief, policyText, cleanText, normText, cleanConsent, dates, shares, usageText };
