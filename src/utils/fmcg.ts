/**
 * FMCG (fast-moving consumer goods) jobs: store audits, retailer work and
 * consumer tasks for food, drink, personal-care and household brands.
 *
 *  - Store audits (shelf, price, stock, display, outlet mapping, competitors,
 *    expiry): the worker's location is checked when they send, to confirm
 *    they're at a shop (inside a target area if the employer set any).
 *    Employers see the outlet's area and an outlet pin rounded to about
 *    100 m; the exact reading is deleted 30 days after review.
 *  - Consumer tasks (buy and earn, taste and rate, surveys, recipe posts).
 *
 * Rules built in:
 *  - Tobacco and nicotine products are refused: the National Tobacco Control
 *    Act 2015, s.12(1), bans promoting them "in any form".
 *  - Infant formula and other breast-milk substitutes: store audits only.
 *    The Marketing (Breast-Milk Substitutes) Act bans promoting them or giving
 *    them as samples or gifts.
 *  - Alcohol: store audits and consumer surveys only (no tasting, buying
 *    rewards or posts).
 *  - Buy and earn is a sales promotion: the employer gives their FCCPC
 *    sales-promotion approval number (Sales Promotion Regulations 2005).
 *  - Recipe and usage posts are adverts: labelled as ads, and the employer
 *    confirms ARCON / NAFDAC approval where the law asks for it.
 *  - Photos in shops: only where the shop allows; no customers or staff.
 */
const political = require("./political");

const CATEGORY = "FMCG";
const KEY = "fmcg";
const MAX_ACCURACY_M = political.MAX_ACCURACY_M;
const FRESH_MINUTES = political.FRESH_MINUTES;
const LOCATION_KEEP_DAYS = 30;
const MIN_SURVEY_RESULTS = 5;

const OUTLET_TYPES = ["Supermarket", "Neighbourhood shop", "Kiosk", "Open market stall", "Pharmacy", "Wholesaler", "Restaurant or bar", "Filling-station shop", "Other"];
const PRODUCT_TYPES = {
  food: "Food", beverages: "Soft drinks and juices", personal_care: "Personal care and beauty", household: "Household and cleaning",
  baby_food: "Infant formula and breast-milk substitutes", baby_other: "Other baby products (nappies, wipes)", alcohol: "Alcoholic drinks", other: "Other",
};
const AUDIT = ["Shelf Check", "Price Check", "Out-of-Stock Alert", "Display & Promo Check", "Outlet Mapping", "Competitor Watch", "Expiry & Quality Check"];
const RESTRICTED = { baby_food: AUDIT, alcohol: [...AUDIT, "Consumer Survey"] };
const TOBACCO = /\b(cigarettes?|cigars?|tobacco|shisha|hookah|vapes?|vaping|e-?cig\w*|nicotine|snuff|rolling papers?)\b/i;

const gps = (label) => ({ key: "location", label, type: "gps", required: true });
const outlet = { key: "outlet", label: "Shop or outlet name", type: "text", required: true };
const outletType = { key: "outlet_type", label: "Type of outlet", type: "choice", options: OUTLET_TYPES, required: true };
const photoRule = { key: "photo_ok", label: "I took photos only where the shop allowed, and no customers or staff are in them", type: "check", required: true };
const shot = (label) => ({ key: "screenshot", label, type: "shot", required: true });

const TYPES = {
  "Shelf Check": {
    group: "audit", gps: true, review: "Self",
    what: "Visit a shop, find your products on the shelf and report what's there: in stock, how many packs face the front, the price, with a shelf photo.",
    proof: [gps("Your location at the shop, checked when you send"), outlet, outletType, { key: "in_stock", label: "Are the products on the shelf?", type: "choice", options: ["All of them", "Some of them", "None"], required: true }, { key: "facings", label: "How many packs face the front", type: "text", required: true }, { key: "price", label: "Price on the shelf (₦), for each product", type: "text", required: true }, shot("Photo of the shelf"), photoRule],
  },
  "Price Check": {
    group: "audit", gps: true, review: "Self",
    what: "Note the selling price of your products at a shop, with a photo of the price tag or shelf.",
    proof: [gps("Your location at the shop, checked when you send"), outlet, outletType, { key: "price", label: "Price you saw (₦), for each product", type: "text", required: true }, shot("Photo of the price tag or shelf"), photoRule],
  },
  "Out-of-Stock Alert": {
    group: "audit", gps: true, review: "Self",
    what: "Report shops where your products have run out, so your distributor can restock fast.",
    proof: [gps("Your location at the shop, checked when you send"), outlet, outletType, { key: "missing", label: "Which products are missing", type: "text", required: true }, shot("Photo of the empty shelf space"), photoRule],
  },
  "Display & Promo Check": {
    group: "audit", gps: true, review: "Self",
    what: "Check your posters, stands and promotions in shops: are they up, correct and in good condition?",
    proof: [gps("Your location at the shop, checked when you send"), outlet, { key: "display", label: "What did you find?", type: "choice", options: ["Up and correct", "Up but damaged", "Wrong or old promotion", "Missing"], required: true }, shot("Photo of the display"), photoRule],
  },
  "Outlet Mapping": {
    group: "audit", gps: true, review: "Self",
    what: "List shops in an area: name, type, location and whether they stock your products, with a photo of the shop front.",
    proof: [gps("Your location at the shop, checked when you send"), outlet, outletType, { key: "stocks", label: "Does it sell your products?", type: "choice", options: ["Yes", "No"], required: true }, shot("Photo of the shop front (no people in it)"), { key: "owner_ok", label: "The shop owner agreed to the shop being listed", type: "check", required: true }],
  },
  "Competitor Watch": {
    group: "audit", gps: true, review: "Self",
    what: "Report what other brands are doing in shops: new products, price cuts, displays or sampling.",
    proof: [gps("Your location at the shop, checked when you send"), outlet, { key: "competitor", label: "Which brand", type: "text", required: true }, { key: "activity", label: "What are they doing?", type: "choice", options: ["New product", "Price cut", "Promotion or display", "Sampling", "Other"], required: true }, { key: "details", label: "Details (price, offer, what you saw)", type: "text", required: true }, shot("Photo of what you saw"), photoRule],
  },
  "Expiry & Quality Check": {
    group: "audit", gps: true, review: "Self",
    what: "Check your products on shop shelves for expiry dates, damaged packs or suspected fakes.",
    proof: [gps("Your location at the shop, checked when you send"), outlet, { key: "issue", label: "What did you find?", type: "choice", options: ["All fine", "Close to expiry (under 30 days)", "Expired", "Damaged pack", "Looks fake"], required: true }, { key: "batch", label: "Batch number and expiry date printed on the pack", type: "text", required: true }, shot("Photo of the pack showing the date"), photoRule],
  },
  "Retailer Activation": {
    group: "retail", gps: true, review: "Self",
    what: "Introduce your product to shop owners with your leaflet or sample pack, and record whether they want to stock it.",
    proof: [gps("Your location at the shop, checked when you send"), outlet, outletType, { key: "interest", label: "What did the owner say?", type: "choice", options: ["Will stock it", "Wants a visit from the distributor", "Not interested"], required: true }, { key: "contact", label: "Shop's business phone, only if the owner agreed to be contacted (optional)", type: "text", required: false }, { key: "owner_ok", label: "The owner agreed to share these details", type: "check", required: true }],
  },
  "Buy & Earn": {
    group: "consumer", review: "Self", promo: true,
    what: "Workers buy your product anywhere it's sold and send the receipt; they earn the reward once it's checked.",
    proof: [shot("Photo of your receipt, with any card number covered"), { key: "store", label: "Where you bought it", type: "text", required: true }, { key: "bought_on", label: "Date you bought it", type: "text", required: true }, { key: "own_purchase", label: "I bought it myself with my own money, and this receipt hasn't been used before", type: "check", required: true }],
  },
  "Taste & Rate": {
    group: "consumer", review: "Self", survey: true,
    what: "Workers who've tried your product answer your questions about taste, price and packaging.",
    extra: [shot("Photo of the product you tried")],
  },
  "Consumer Survey": {
    group: "consumer", review: "Auto", survey: true,
    what: "Short questions about what people buy, where and why. You see the totals, from 5 answers.",
    extra: [],
  },
  "Recipe & Usage Post": {
    group: "consumer", review: "Self", advert: true,
    what: "Workers post a recipe or how-to using your product on their own account, labelled as an ad.",
    proof: [{ key: "link", label: "Link to your post", type: "link", required: true }, shot("Screenshot of your post"), { key: "disclosure", label: "My post is labelled as an ad (#ad or “Paid partnership”)", type: "check", required: true }, { key: "own_view", label: "I used the product myself and the post shows my honest view", type: "check", required: true }],
  },
};
const GROUPS = { audit: "Store audits", retail: "Retailer work", consumer: "Consumer tasks" };

const none = (v) => v === null || typeof v === "undefined";
const text = (v, n) => String(none(v) ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
const num = (v) => (none(v) || v === "" ? NaN : Number(v));
const typeOf = (sub) => TYPES[sub] || null;
const isFmcg = (category) => category === CATEGORY;
/** Task types allowed for a product type. */
const allowedTypes = (productType) => RESTRICTED[productType] || Object.keys(TYPES);

/** Check and tidy the employer's FMCG job settings. Throws an Error with a plain message. */
interface FmcgInput {
  brand?: unknown;
  product_type?: string;
  products?: unknown;
  areas?: unknown;
  questions?: unknown;
  fccpc_approval?: unknown;
  ad_approved?: unknown;
  confirmed?: unknown;
}

interface FmcgResultsOutput {
  type: string;
  group: string;
  submissions: number;
  min?: number;
  shown?: boolean;
  questions?: Array<{ key: string; question: string; options: Array<{ option: string; count: number | null; pct: number | null }> }>;
  rows?: Array<Record<string, unknown> & { pin?: { lat: number; lng: number } | null; interest?: string | null; outlet?: unknown; issue?: unknown }>;
  summary?: Record<string, number | null>;
}

function cleanFmcg(raw: FmcgInput = {}, sub?) {
  const t = typeOf(sub);
  if (!t) throw new Error("Choose an FMCG task type.");
  const brand = text(raw.brand, 80);
  if (brand.length < 2) throw new Error("Name the brand.");
  const product_type = Object.prototype.hasOwnProperty.call(PRODUCT_TYPES, raw.product_type) ? raw.product_type : null;
  if (!product_type) throw new Error("Choose the kind of product.");
  const products = (Array.isArray(raw.products) ? raw.products : String(raw.products || "").split("\n")).map((p) => text(p, 80)).filter(Boolean).slice(0, 20);
  if (!products.length) throw new Error("List at least one product (name and size), e.g. “Mango Fresh 1L”.");
  if (TOBACCO.test([brand, ...products].join(" "))) throw new Error("Tobacco and nicotine products can't be promoted on DailyHustle (National Tobacco Control Act 2015, s.12).");
  if (!allowedTypes(product_type).includes(sub)) {
    throw new Error(product_type === "baby_food"
      ? "Infant formula and breast-milk substitutes can't be promoted, sampled or given away (Marketing (Breast-Milk Substitutes) Act). Choose a store audit instead."
      : "Alcoholic drinks can be used for store audits and consumer surveys only.");
  }
  const out = { template: KEY, type: sub, group: t.group, brand, product_type, products, areas: [], questions: [], fccpc_approval: "", ad_approved: false };
  if (t.gps) {
    const areas = Array.isArray(raw.areas) ? raw.areas : [];
    if (areas.length > 50) throw new Error("Use 50 target areas or fewer.");
    out.areas = areas.map((a, i) => {
      const lat = num(a.lat), lng = num(a.lng), r = num(a.radius_km);
      const name = text(a.name, 80) || `Area ${i + 1}`;
      if (!(lat >= -35 && lat <= 38 && lng >= -26 && lng <= 52)) throw new Error(`${name}: the location must be in Africa.`);
      if (!(r >= 0.2 && r <= 50)) throw new Error(`${name}: the radius must be between 0.2 km and 50 km.`);
      return { name, lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, radius_km: Math.round(r * 100) / 100 };
    });
  }
  if (t.survey) {
    const qs = Array.isArray(raw.questions) ? raw.questions : [];
    if (qs.length < 1 || qs.length > 10) throw new Error("Ask 1 to 10 questions.");
    out.questions = qs.map((q, i) => {
      const question = text(q.question, 200);
      if (question.length < 5) throw new Error(`Question ${i + 1} is too short.`);
      const opts = (Array.isArray(q.options) ? q.options : []).map((o) => text(o, 80)).filter(Boolean);
      if (opts.length < 2 || opts.length > 6) throw new Error(`Question ${i + 1} needs 2 to 6 answers.`);
      if (new Set(opts.map((o) => o.toLowerCase())).size !== opts.length) throw new Error(`Question ${i + 1} has the same answer twice.`);
      return { key: `q${i + 1}`, question, options: opts };
    });
  }
  if (t.promo) {
    out.fccpc_approval = text(raw.fccpc_approval, 60);
    if (out.fccpc_approval.length < 4) throw new Error("Buy & Earn is a sales promotion: give your FCCPC sales-promotion approval number.");
  }
  if (t.advert) {
    if (raw.ad_approved !== true) throw new Error("Confirm your ad message has ARCON (and, for food or drink, NAFDAC) approval where the law asks for it.");
    out.ad_approved = true;
  }
  if (raw.confirmed !== true) throw new Error("Confirm the FMCG job statement.");
  return out;
}

/** Proof fields for a task type (surveys: one choice per question). */
function proofFor(sub, fmcg) {
  const t = typeOf(sub);
  if (!t) return null;
  if (t.survey) {
    return [
      ...((fmcg && fmcg.questions) || []).map((q) => ({ key: q.key, label: q.question, type: "choice", options: q.options, required: true })),
      ...t.extra.map((f) => ({ ...f })),
      { key: "own_view", label: "These are my own honest answers", type: "check", required: true },
    ];
  }
  return t.proof.map((f) => ({ ...f, ...(f.options && { options: [...f.options] }) }));
}

/**
 * Check a worker's location reading at a shop: accurate, fresh, and inside a
 * target area when the employer set any. Returns { ok, area, km, loc, outlet }
 * where outlet is the pin rounded to about 100 m (what the employer sees).
 */
function checkOutlet(areas = [], value, now = Date.now()) {
  const r = areas.length ? political.checkLocation(areas, value, now) : (() => {
    const p = String(value || "").split(",").map((x) => Number(x));
    if (p.length < 4 || p.some((x) => !Number.isFinite(x))) return { ok: false, reason: "Press “Check my location” at the shop so your location can be checked." };
    const [lat, lng, acc, at] = p;
    if (acc > MAX_ACCURACY_M) return { ok: false, reason: `Your location is too rough (about ${Math.round(acc)} m). Turn on GPS and try again.` };
    if (Math.abs(now - at) > FRESH_MINUTES * 60e3) return { ok: false, reason: "Your location reading is too old. Check your location again at the shop, just before you send." };
    return { ok: true, area: "Any area", km: null, loc: { lat, lng, accuracy_m: Math.round(acc), at: new Date(at) } };
  })();
  if (!r.ok) return r;
  return { ...r, outlet: { lat: Math.round(r.loc.lat * 1000) / 1000, lng: Math.round(r.loc.lng * 1000) / 1000 } };
}

/** Results for the employer: one row per outlet visit, plus totals. */
function results(fmcg, sub, rows = []) {
  const t = typeOf(sub) || {};
  const out: FmcgResultsOutput = { type: sub, group: t.group, submissions: rows.length };
  if (t.survey) {
    const n = rows.length;
    out.min = MIN_SURVEY_RESULTS;
    out.shown = n >= MIN_SURVEY_RESULTS;
    out.questions = (fmcg.questions || []).map((q) => {
      const counts = q.options.map((o) => rows.filter((r) => (r.src || {})[q.key] === o).length);
      return { key: q.key, question: q.question, options: q.options.map((o, i) => ({ option: o, count: out.shown ? counts[i] : null, pct: out.shown && n ? Math.round((counts[i] / n) * 1000) / 10 : null })) };
    });
    return out;
  }
  const pick = (r, k) => (Object.prototype.hasOwnProperty.call(r.src || {}, k) ? r.src[k] : null);
  out.rows = rows.map((r) => ({
    id: String(r._id), at: r.date_submitted || r.createdAt, status: r.approval_status,
    outlet: pick(r, "outlet"), outlet_type: pick(r, "outlet_type"), area: r.location ? r.location.area : null,
    pin: r.location && r.location.outlet ? r.location.outlet : null,
    in_stock: pick(r, "in_stock"), facings: pick(r, "facings"), price: pick(r, "price"), missing: pick(r, "missing"),
    display: pick(r, "display"), stocks: pick(r, "stocks"), competitor: pick(r, "competitor"), activity: pick(r, "activity"),
    details: pick(r, "details"), issue: pick(r, "issue"), batch: pick(r, "batch"), interest: pick(r, "interest"), contact: pick(r, "contact"),
    store: pick(r, "store"), bought_on: pick(r, "bought_on"), link: pick(r, "link"),
  }));
  const share = (k, yes) => { const xs = out.rows.filter((r) => r[k]); return xs.length ? Math.round((xs.filter((r) => yes.includes(r[k])).length / xs.length) * 100) : null; };
  out.summary = {
    outlets: new Set(out.rows.map((r) => `${String(r.outlet || "").toLowerCase()}|${r.pin ? `${r.pin.lat},${r.pin.lng}` : ""}`)).size,
    in_stock_pct: share("in_stock", ["All of them", "Some of them"]),
    fully_stocked_pct: share("in_stock", ["All of them"]),
    stocks_pct: share("stocks", ["Yes"]),
    displays_ok_pct: share("display", ["Up and correct"]),
    issues: out.rows.filter((r) => r.issue && r.issue !== "All fine").length,
    leads: out.rows.filter((r) => r.interest && ["Will stock it", "Wants a visit from the distributor"].includes(r.interest)).length,
  };
  return out;
}

module.exports = {
  CATEGORY, KEY, TYPES, GROUPS, OUTLET_TYPES, PRODUCT_TYPES, AUDIT, RESTRICTED, LOCATION_KEEP_DAYS, MIN_SURVEY_RESULTS, TOBACCO,
  isFmcg, typeOf, allowedTypes, cleanFmcg, proofFor, checkOutlet, results,
};
