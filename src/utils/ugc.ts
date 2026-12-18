/**
 * UGC Creation: the employer hires named creators to make photos or videos
 * about their product, the way brands commission user-generated content.
 *
 * Unlike a creative brief (a contest: many entries, pay only for picks),
 * UGC is a hire. The flow for each creator:
 *
 *   applied ─▶ hired ─▶ [awaiting_product] ─▶ concept ─▶ concept_review ─▶
 *   drafting ─▶ draft_review ─▶ (revising ─▶ draft_review) ─▶ final ─▶
 *   final_review ─▶ accepted (paid, licence issued)
 *
 *   final_review ─▶ dispute ─▶ resolved (staff decide the pay)
 *   applied ─▶ declined | expired (window closed)
 *   any hired stage ─▶ cancelled (employer; kill fee) | withdrawn (creator) |
 *                      released (employer, after a missed deadline)
 *
 * Money: the employer pays upfront for every creator place (pay, platform fee,
 * VAT on the fee). A hire takes a place; acceptance pays the creator. Product
 * reimbursement is held separately per place and only the receipt amount is
 * paid. Nobody keeps the clean files before the creator is paid: the employer
 * reviews watermarked previews until they accept.
 */
const KEY = "ugc";
const CATEGORY = "UGC";

const FORMATS = {
  video: { sub: "UGC Video", label: "Video", mimes: /^video\/(mp4|quicktime|webm)$/, max_mb: 200 },
  photo: { sub: "UGC Photo", label: "Photos", mimes: /^image\/(jpeg|png|webp)$/, max_mb: 15 },
  combo: { sub: "UGC Photo + Video", label: "Photos and a video", mimes: /^(video\/(mp4|quicktime|webm)|image\/(jpeg|png|webp))$/, max_mb: 200 },
};
const SECONDS = [15, 30, 60, 90];
const RATIOS = { "9:16": "Vertical 9:16 (Reels, TikTok, Status)", "4:5": "Portrait 4:5 (feed)", "1:1": "Square 1:1", "16:9": "Landscape 16:9 (YouTube, web)" };
const STYLES = {
  testimonial: "Testimonial: why I like it",
  unboxing: "Unboxing and first look",
  how_to: "How to use it",
  demo: "Product demo",
  problem_solution: "Problem and solution",
  before_after: "Before and after",
  day_in_life: "A day with the product",
  review: "Honest review",
  lifestyle: "Lifestyle photos",
  flat_lay: "Flat lay or product shots",
};
const SCRIPT_MODES = { own_words: "In their own words", talking_points: "From your talking points", script: "Read your script" };
const HANDLING = {
  none: "No product needed (app, website or service)",
  owned: "Creators already use it",
  ship: "You send the product to each creator",
  reimburse: "Creators buy it and are paid back (with a receipt)",
};
const USES = { organic: "Your own pages and website", paid_ads: "Your pages, website and paid ads" };
const TERMS = { "3_months": "3 months", "6_months": "6 months", "12_months": "12 months", perpetual: "Forever (perpetual)" };
const TERM_MONTHS = { "3_months": 3, "6_months": 6, "12_months": 12, perpetual: null };
const TERRITORIES = { nigeria: "Nigeria", africa: "Africa", worldwide: "Worldwide" };

// Timings (days).
const CONCEPT_AUTO_DAYS = 2; // concept approved automatically if the employer is silent
const DRAFT_AUTO_DAYS = 3; // draft approved automatically
const FINAL_AUTO_DAYS = 3; // final accepted (and paid) automatically
const SHIP_DAYS = 5; // employer should send the product within this
const KEEP_FILES_DAYS = 90; // final files kept for download after acceptance
const ADDRESS_KEEP_DAYS = 30; // delivery address deleted after the job ends
// Kill fee when the employer cancels a hired creator: a share of the pay.
const KILL_FEE = { early: 0.25, late: 0.5 };

const STATUSES = ["applied", "declined", "hired", "awaiting_product", "concept", "concept_review", "drafting", "draft_review", "revising", "final", "final_review", "accepted", "dispute", "resolved", "cancelled", "withdrawn", "released", "expired"];
const HIRED = ["hired", "awaiting_product", "concept", "concept_review", "drafting", "draft_review", "revising", "final", "final_review"];
const DONE = ["accepted", "resolved", "cancelled", "withdrawn", "released", "declined", "expired"];
const LATE_STAGES = ["awaiting_product", "concept", "drafting", "revising", "final"]; // the creator's turn
// Stages after a draft exists (kill fee is the higher rate).
const AFTER_DRAFT = ["draft_review", "revising", "final", "final_review"];

/** The workflow each creator follows, as shown on the job and in the catalogue. */
const STEPS = ["Apply with a pitch", "Get hired", "Get the product", "Send your concept", "Send a draft", "Revise if asked", "Send the final files", "Accepted and paid"];

const none = (v) => v === null || typeof v === "undefined";
const clip = (s, n) => String(none(s) ? "" : s).trim().replace(/\s+\n/g, "\n").slice(0, n);
const num = (v, [lo, hi], dflt) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : dflt;
};
const link = (s) => {
  const v = clip(s, 400);
  if (!v) return "";
  let u;
  try { u = new URL(v); } catch { throw "Links must start with https://"; }
  if (u.protocol !== "https:") throw "Links must start with https://";
  return u.toString();
};
const list = (arr, n, len) => (Array.isArray(arr) ? arr : String(arr || "").split("\n")).map((x) => clip(x, len)).filter(Boolean).slice(0, n);
const formatForSub = (sub) => Object.keys(FORMATS).find((k) => FORMATS[k].sub === sub) || null;

/**
 * Check and tidy the employer's UGC brief. Throws a message string.
 * `creators` and pay come from the campaign (slots.max, amount_per_worker).
 */
interface UgcBriefInput {
  product?: { name?: unknown; about?: unknown; link?: unknown };
  brief?: unknown;
  messages?: unknown;
  style?: string;
  script_mode?: string;
  script?: unknown;
  handling?: string;
  digital_product?: unknown;
  reimburse_cap?: unknown;
  rights?: { use?: string; term?: string; territory?: string };
  requirements?: { languages?: unknown; location?: unknown; niche?: unknown; on_camera?: unknown; portfolio?: unknown };
  seconds?: unknown;
  photos?: unknown;
  ratio?: string;
  must_show?: unknown;
  must_avoid?: unknown;
  references?: unknown;
  raw_footage?: unknown;
  creator_post?: unknown;
  revisions?: unknown;
  apply_days?: unknown;
  deliver_days?: unknown;
  confirmed?: unknown;
}

interface UgcPitchInput {
  pitch?: unknown;
  portfolio?: unknown;
  consent?: { honest?: unknown; rights?: unknown; deadline?: unknown; disclose?: unknown };
}

function cleanBrief(raw: UgcBriefInput = {}, sub?) {
  const format = formatForSub(sub);
  if (!format) throw "Choose a UGC task type: UGC Video, UGC Photo or UGC Photo + Video.";
  const hasVideo = format !== "photo";
  const hasPhotos = format !== "video";
  const product = {
    name: clip(raw.product && raw.product.name, 80),
    about: clip(raw.product && raw.product.about, 600),
    link: link(raw.product && raw.product.link),
  };
  if (product.name.length < 2) throw "Name the product or service.";
  const brief = clip(raw.brief, 2000);
  if (brief.length < 30) throw "Describe what you want in the brief (at least a couple of sentences).";
  const messages = list(raw.messages, 5, 160);
  if (!messages.length) throw "Add at least one key message creators must get across.";
  const style = Object.prototype.hasOwnProperty.call(STYLES, raw.style) ? raw.style : (hasVideo ? "testimonial" : "lifestyle");
  const script_mode = Object.prototype.hasOwnProperty.call(SCRIPT_MODES, raw.script_mode) ? raw.script_mode : "talking_points";
  const script = clip(raw.script, 2000);
  if (hasVideo && script_mode === "script" && script.length < 20) throw "Paste the script creators should read, or let them use their own words.";
  const handling = Object.prototype.hasOwnProperty.call(HANDLING, raw.handling) ? raw.handling : "none";
  // A testimonial or review must come from someone who has actually used the product.
  if (["testimonial", "review", "before_after"].includes(style) && handling === "none" && !raw.digital_product) {
    throw "Testimonials and reviews must come from people who really used the product. Send it to creators, pay them back for buying it, or hire people who already use it.";
  }
  const reimburse_cap = handling === "reimburse" ? num(raw.reimburse_cap, [100, 500000], 0) : 0;
  if (handling === "reimburse" && !(reimburse_cap >= 100)) throw "Set the most you'll pay back for the product (at least ₦100).";
  const rr = raw.rights || {};
  const rights = {
    use: Object.prototype.hasOwnProperty.call(USES, rr.use) ? rr.use : "organic",
    term: Object.prototype.hasOwnProperty.call(TERMS, rr.term) ? rr.term : "12_months",
    territory: Object.prototype.hasOwnProperty.call(TERRITORIES, rr.territory) ? rr.territory : "nigeria",
  };
  const req = raw.requirements || {};
  const out = {
    template: KEY,
    format,
    seconds: hasVideo ? (SECONDS.includes(Number(raw.seconds)) ? Number(raw.seconds) : 30) : null,
    photos: hasPhotos ? num(raw.photos, [1, 10], 3) : 0,
    ratio: Object.prototype.hasOwnProperty.call(RATIOS, raw.ratio) ? raw.ratio : "9:16",
    style,
    product,
    brief,
    messages,
    must_show: clip(raw.must_show, 500),
    must_avoid: clip(raw.must_avoid, 500),
    script_mode: hasVideo ? script_mode : "own_words",
    script: hasVideo && script_mode !== "own_words" ? script : "",
    references: list(raw.references, 3, 400).map(link),
    handling,
    reimburse_cap,
    rights,
    raw_footage: hasVideo && raw.raw_footage === true,
    creator_post: raw.creator_post === true,
    revisions: num(raw.revisions, [1, 2], 1),
    apply_days: num(raw.apply_days, [1, 14], 5),
    deliver_days: num(raw.deliver_days, [3, 30], 7),
    requirements: {
      languages: list(req.languages, 5, 30),
      location: clip(req.location, 80),
      niche: clip(req.niche, 80),
      on_camera: req.on_camera !== false,
      portfolio: req.portfolio !== false,
    },
  };
  if (raw.confirmed !== true) {
    throw "Confirm the UGC statement: creators give their honest view, nobody is asked to pretend to be someone else, and paid posts are labelled as ads.";
  }
  return out;
}

/** The lowest pay per creator for this brief: the type's floor, raised for longer videos, more photos, wider rights and add-ons. */
function minPay(b, floor) {
  let m = 1;
  if (b.seconds === 60) m *= 1.3;
  if (b.seconds === 90) m *= 1.6;
  if (b.photos > 3) m *= 1 + 0.15 * (b.photos - 3);
  if (b.rights.use === "paid_ads") m *= 1.5;
  if (b.rights.term === "12_months") m *= 1.1;
  if (b.rights.term === "perpetual") m *= 1.5;
  if (b.rights.territory === "africa") m *= 1.1;
  if (b.rights.territory === "worldwide") m *= 1.25;
  if (b.raw_footage) m *= 1.2;
  if (b.creator_post) m *= 1.3;
  if (b.revisions === 2) m *= 1.1;
  return Math.ceil((floor * m) / 50) * 50;
}

const rightsText = (b) => `${USES[b.rights.use]}, ${TERRITORIES[b.rights.territory]}, for ${TERMS[b.rights.term].toLowerCase()}`;

/** What the creator delivers, in one line. */
function deliverables(b) {
  const parts = [];
  if (b.format !== "photo") parts.push(`1 video, up to ${b.seconds} seconds, ${b.ratio}`);
  if (b.format !== "video") parts.push(`${b.photos} photo${b.photos === 1 ? "" : "s"}, ${b.ratio}`);
  if (b.raw_footage) parts.push("raw footage");
  if (b.creator_post) parts.push("posted on the creator's own account, labelled as an ad");
  return parts.join(" + ");
}

/** The licence a creator grants on acceptance. */
function licence(b, start = new Date()) {
  const months = TERM_MONTHS[b.rights.term];
  const ends = months ? new Date(new Date(start).setMonth(new Date(start).getMonth() + months)) : null;
  return { use: b.rights.use, territory: b.rights.territory, term: b.rights.term, starts: start, ends, text: rightsText(b) };
}

/** The kill fee when the employer cancels a hired creator at this stage. */
function killFee(status, pay) {
  if (!HIRED.includes(status)) return 0;
  return Math.round(pay * (AFTER_DRAFT.includes(status) ? KILL_FEE.late : KILL_FEE.early));
}

function cleanPitch(raw: UgcPitchInput = {}, b?) {
  const pitch = clip(raw.pitch, 600);
  if (pitch.length < 20) throw "Tell the employer in a few sentences why you're right for this.";
  let portfolio;
  try { portfolio = list(raw.portfolio, 3, 400).map(link); } catch (m) { throw String(m); }
  if (b.requirements.portfolio && !portfolio.length) throw "Add at least one link to your past photos or videos.";
  const c = raw.consent || {};
  if (!c.honest) throw "Confirm you'll give your honest view of the product.";
  if (!c.rights) throw `Confirm you'll license the final work: ${rightsText(b)}.`;
  if (!c.deadline) throw `Confirm you can deliver within ${b.deliver_days} days of getting what you need.`;
  if (b.creator_post && !c.disclose) throw "Confirm you'll label your post as an ad (for example #ad or “Paid partnership”).";
  return { pitch, portfolio, consent: { honest: true, rights: true, deadline: true, disclose: !!c.disclose, at: new Date() } };
}

/** Delivery address for a shipped product: only what a courier needs. */
function cleanAddress(raw: { address?: unknown; phone?: unknown } = {}) {
  const address = clip(raw.address, 300);
  const phone = clip(raw.phone, 20).replace(/[^\d+]/g, "");
  if (address.length < 10) throw "Give a full delivery address.";
  if (phone && !/^\+?\d{10,14}$/.test(phone)) throw "Give a phone number the courier can call, or leave it empty.";
  return { address, phone, at: new Date() };
}

module.exports = {
  KEY, CATEGORY, FORMATS, SECONDS, RATIOS, STYLES, SCRIPT_MODES, HANDLING, USES, TERMS, TERRITORIES,
  CONCEPT_AUTO_DAYS, DRAFT_AUTO_DAYS, FINAL_AUTO_DAYS, SHIP_DAYS, KEEP_FILES_DAYS, ADDRESS_KEEP_DAYS, KILL_FEE,
  STATUSES, HIRED, DONE, LATE_STAGES, AFTER_DRAFT, STEPS,
  formatForSub, cleanBrief, minPay, rightsText, deliverables, licence, killFee, cleanPitch, cleanAddress,
};
