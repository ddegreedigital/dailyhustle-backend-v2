/**
 * Campaign pricing, enforced on the server.
 *
 * The browser shows prices, but the server decides what a campaign costs:
 * workers x amount per worker (never below the listed minimum for the task
 * type) plus the platform fee. Whatever total the browser sends is ignored.
 *
 * PRICES is the per-worker minimum for each category and task type. It is a
 * copy of the employer app's pricing list (src/data/pricingData.js); keep the
 * two in step, or better, serve this list to the app from an API.
 */
const PRICES = {
  // Creative briefs: price per entry the employer chooses (see utils/creative.js).
  // Political Campaign: verified parties, candidates and campaign
  // organisations only, inside the legal campaign window (utils/political.js).
  // Minimum pay per worker; placeholders for the CEO to confirm.
  "Political Campaign": {
    "Ward Reach": 60,
    "Content Share": 25,
    "Street Flyer Drop": 1500,
    "Poster Watch": 300,
    "Manifesto in Local Languages": 3000,
    "Campaign Explainer Video": 2500,
    "Town Hall Support": 3000,
    "Event Coverage": 5000,
    "Issue Survey": 150,
    "Opinion Poll": 100,
    "Name Recognition": 50,
    "Message Test": 100,
    "Volunteer Sign-up Drive": 30,
    "Voter Education": 20,
  },
  "Creative Briefs": {
    "Voice-over": 3000,
    "Short video ad": 5000,
    "Photo": 2000,
    "Graphic design": 5000,
    "Writing": 1000,
    "Translation": 1500
  },
  // Price per answer. Each item is answered by several workers (see utils/dataWork.js).
  "AI Data Work": {
    "Label images or text": 10,
    "Rate AI answers": 20,
    "Transcribe short audio": 50,
    "Record voice clips": 40
  },
  "Affiliate Rewards": {
    "Top of Form (Pay Per Lead)": 500,
    "Mobile App Invites": 500,
    "Course Sale": 2500,
    "Software Sales": 2000,
    "Cashback Sale": 1000
  },
  "App Download": {
    "Mobile Gameplay": 1000,
    "Blogpost App Review": 1500,
    "Mobile App Download": 150,
    "Mobile App Sign Up & Review": 150,
    "Mobile App Download & Sign Up + Deposit": 250,
    "Mobile App Download, KYC Sign Up & Additional Task": 350,
    "Mobile Web Sign-Up": 100,
    "Mobile Web Sign-Up & Deposit": 250
  },
  "Bank Account Opening & App Download (Special)": {
    "Account Opening Mobile Download & Signup": 150,
    "Account Opening Form Download & Signup + Deposit": 250,
    "Account Opening Mobile Download & Signup + Deposit": 250
  },
  "Artist Engagement": {
    "Spotify Follow": 20,
    "Shazam Music": 15,
    "Shazam Follow": 15,
    "Boomplay Follow": 15,
    "AudioMack Follow": 20,
    "AudioMack Favorite": 15,
    "Boomplay Favourite": 15,
    "AudioMack Comment": 15,
    "Shazam Song & Follow Artist": 20,
    "Spotify Follow & Save playlist": 30,
    "Boomplay Favorite & Comment": 25,
    "AudioMack Favorite & Comment": 30,
    "Boomplay Follow, Favorite & Comment": 30,
    "AudioMack Follow, Favorite & Comment": 30
  },
  "Content Rewards": {
    "UGC Content": 1000,
    "Reaction Video": 1500,
    "Fanpage With 10 Posts": 500,
    "Fanpage With 50 Posts": 2000,
    "Fanpage With 100 Posts": 5000,
    "Create a Meme Series (10 Slides)": 2500,
    "Public Reaction (Street Interview)": 10000,
    "Behind-the-Scenes or Explainer Edit": 5000,
    "UGC Content with 10K Views": 5000,
    "UGC Content with 50K Views": 15000,
    "UGC Content with 100K+ Views": 40000
  },
  "Discord": {
    "Like/React": 15,
    "Join Server": 35,
    "Join Channel": 30
  },
  "Facebook": {
    "Like": 10,
    "Share": 10,
    "Follow": 10,
    "Comment": 10,
    "Add Friend": 20,
    "Join Group": 25,
    "Like & Comment": 15,
    "Share & Comment": 25,
    "Post On Facebook": 50,
    "Like, Share & Comment": 30,
    "Follow Page & Like Post": 15,
    "Reel Comment": 10,
    "Reel Like": 10,
    "Reel Share": 10,
    "Reel Like & Share": 15
  },
  "Instagram": {
    "Like": 10,
    "Save": 10,
    "Follow": 10,
    "Comment": 10,
    "Follow & Like": 15,
    "Like & Comment": 15,
    "Live Engagement": 30,
    "Repost To Insta-feed": 30,
    "Repost To Insta-Story": 30,
    "Like, Comment & Save": 15,
    "Watch Video & Comment": 20,
    "Like, Comment & Comment Likes + Reply": 20,
    "Reel Comment": 10,
    "Reel Like": 10,
    "Reel Share": 10,
    "Reel Like & Share": 15
  },
  "LinkedIn": {
    "Like": 10,
    "Repost": 10,
    "Connect": 10,
    "Comment": 10,
    "Follow & Like": 15,
    "Follow, Like & Comment": 20
  },
  "Online Vote": {
    "Website Vote": 30,
    "Facebook Vote": 30,
    "Sign Up & Vote": 65,
    "Instagram Post Vote": 30,
    "Vote & Email Confirmation": 50,
    "Paid Vote": 250,
    "Vote Via SMS": 100,
    "Complex Vote (Multiple Survey, Email, Phone Verification)": 159
  },
  "Review": {
    "Facebook Page": 100,
    "Google Review": 100,
    "Facebook Review": 100,
    "Trust Pilot Review": 100
  },
  "Sign Up": {
    "Forum Sign Up": 55,
    "Quick Email Sign Up": 50,
    "Sign Up & Submit KYC": 200,
    "Detailed Sign Up": 150,
    "Sign Up + Additional Task": 150,
    "Sign Up + Deposit": 350,
    "Verify Email & Mobile Number": 150
  },
  "Snapchat": {
    "View All Stories (Public Only)": 30,
    "Snapchat Follow/Subscribe": 15
  },
  "Stream Music": {
    "Stream on Boomplay & Share": 35,
    "Stream Music on Spotify & Share": 35,
    "Stream Music on Apple Music & Share": 40,
    "Stream on AudioMack & Share": 35,
    "Stream on YouTube Music & Share": 35,
    "Stream Music on Tidal & Share": 35,
    "Stream on Deezer & Share": 35
  },
  "Survey": {
    "10 Questions": 100,
    "20 Questions": 150,
    "30 Questions": 200,
    "40 Questions": 300,
    "50 Questions": 400,
    "100 Questions": 800,
    "500 Questions": 4000,
    "1000 Questions": 7000
  },
  "Telegram": {
    "Bot Join": 25,
    "Group Join": 30,
    "Simple Air Drop": 45,
    "Complex Air Drop": 60
  },
  "Threads": {
    "Like": 10,
    "Quote": 50,
    "Follow": 10,
    "Repost": 30,
    "Comment": 10,
    "Like & Comment": 15,
    "Follow, Like & Comment": 25
  },
  "Tiktok": {
    "Like": 10,
    "Follow": 10,
    "Comment": 10,
    "Like & Share": 25,
    "Like & Comment": 15,
    "Follow, Like & Comment": 25
  },
  "Twitter [X]": {
    "Vote": 15,
    "Like": 10,
    "Tweet": 30,
    "Follow": 10,
    "Retweet": 10,
    "Follow & Like": 15,
    "Reply (Tweet)": 20,
    "Retweet & Like": 15,
    "Retweet & Reply": 30,
    "Follow & Retweet": 20,
    "Retweet, Like & Reply": 35,
    "Follow, Like & Retweet": 30,
    "Vote On Twitter & Reply": 15
  },
  "FMCG": {
    "Shelf Check": 600,
    "Price Check": 400,
    "Out-of-Stock Alert": 300,
    "Display & Promo Check": 400,
    "Outlet Mapping": 400,
    "Competitor Watch": 500,
    "Expiry & Quality Check": 400,
    "Retailer Activation": 800,
    "Buy & Earn": 100,
    "Taste & Rate": 300,
    "Consumer Survey": 150,
    "Recipe & Usage Post": 1500
  },
  // Skilled and field work (minimums set from competitor rates, Dec 2026).
  "Data Labelling": {
    "Image tagging (10 images)": 200,
    "Bounding boxes (10 images)": 600,
    "Sentiment labels (20 texts)": 250
  },
  "Audio Transcription": {
    "1-minute clip": 400,
    "5-minute clip": 2000
  },
  "Translation": {
    "Short text (100 words)": 1500,
    "Long text (500 words)": 7000
  },
  "Voice & AI Data": {
    "Read 20 sentences aloud": 800,
    "Record 10 local phrases": 500
  },
  "Local Data Collection": {
    "Storefront photo with location": 400,
    "Price check at a shop": 400
  },
  "App & Website Testing": {
    "Find bugs (30 minutes)": 3000,
    "Usability test with screen recording": 5000
  },
  "Mystery Shopping": {
    "Visit and report": 5000,
    "Phone call and report": 1500
  },
  "Lead Research": {
    "Verify 10 business contacts": 500,
    "Find 20 public business contacts": 1000
  },
  "Content Moderation": {
    "Review 50 posts": 700
  },
  // Minimum a worker can earn per customer account (all paid steps added up).
  // UBA Moni pays agents N150-N400 per funded account (2026).
  "Account Opening": {
    "Bank account": 300,
    "Microfinance bank account": 300,
    "Fintech or wallet account": 200
  },
  "UGC": {
    "UGC Photo": 3000,
    "UGC Video": 2500,
    "UGC Photo + Video": 5000
  },
  "Video Watch Time": {
    "Watch Video 3 Mins": 30,
    "Watch Video 6 Mins": 55,
    "Watch Video 9 Mins": 80,
    "Watch Video 20 Minutes": 200,
    "Watch Video 3 Mins, Like, Share & Comment": 50,
    "Watch Video 6 Mins, Like, Share & Comment": 75,
    "Watch Video 9 Mins, Like, Share & Comment": 100
  },
  "Website": {
    "Visit Webpage Only": 15,
    "Blog Visit, Comment & Share": 40,
    "Website Visit & Search Keyword": 15,
    "Website Visit, Search Keyword + Click": 20,
    "Website Visit, Search Keyword + 2 Clicks": 25,
    "Google Search Keyword + Visit Website": 40
  },
  "Whatsapp": {
    "Join groups": 20,
    "Repost status": 20,
    "Save Contact": 15,
    "Follow Channel": 15,
    "Post Picture on Status": 15,
    "Post Video on Status": 20,
    "Use Picture as DM": 25,
    "Use Animation as DM": 25,
    "Repost status with 10 views": 10,
    "Repost status with 25 views": 20,
    "Repost status with 50 views": 25,
    "Repost status with 100 views": 70,
    "Repost status with 200 views": 100,
    "Repost status with 500 views": 200,
    "Repost status with 1000 views": 600
  },
  "Youtube": {
    "Subscribe": 15,
    "Comment": 15,
    "Watch Video 3 Mins": 20,
    "Watch Video 6 Mins": 30,
    "Watch Video 9 Mins": 50,
    "Watch Video 20 Minutes": 100,
    "Watch Video 3 Mins, Like, Share & Comment": 35,
    "Watch Video 6 Mins, Like, Share & Comment": 45,
    "Watch Video 9 Mins, Like, Share & Comment": 65,
    "Like": 10,
    "Share": 10,
    "Like & Comment": 15,
    "Like & Share": 15,
    "Like, Comment & Share": 20,
    "Any 2 Video Task (Specify in Title)": 30
  },
  "TikTok Reward Task": {
    "Dance Challenge": 3500,
    "Create Content Reward": 3500
  },
  "Business Accounts": {
    "Gmail business account": 250,
    "Outlook business account": 250,
    "Yahoo Mail business account": 200,
    "Zoho Mail business account": 250,
  },
  "Bank App Download (Special)": {
    "Mobile App Download": 150,
    "Mobile App Download & Signup": 150,
    "Mobile App Download & Signup + Deposit": 250,
    "Signup & Review": 150,
    "Mobile App Download, Signup & Review": 200,
    "Mobile App Download, KYC Signup & Additional Task": 350,
    "Sign Up & Reviews": 150,
    "Sign In & Deposit": 250,
  },
  "Account Opening (Special)": {
    "Account Opening By Form Alone": 100,
    "Account Opening, App Download & Sign in": 150,
    "Account Opening Download & Deposit": 250,
  },
};

const PLATFORM_FEE_RATE = Number(process.env.PLATFORM_FEE_RATE || 0.15);
const BUNDLE_FEE_RATES: Record<number, number> = { 2: Number(process.env.BUNDLE_FEE_RATE_2 || 0.12), 3: Number(process.env.BUNDLE_FEE_RATE_3 || 0.10) };
const feeOk = (r: any) => Number.isFinite(Number(r)) && Number(r) >= 0 && Number(r) <= PLATFORM_FEE_RATE;
const setBundleFeeRates = (two: any, three: any) => {
  if (feeOk(two)) BUNDLE_FEE_RATES[2] = Number(two);
  if (feeOk(three)) BUNDLE_FEE_RATES[3] = Number(three);
};
function bundleFeeRate(count: any) {
  const n = Number(count) || 0;
  const r = n >= 3 ? BUNDLE_FEE_RATES[3] : n === 2 ? BUNDLE_FEE_RATES[2] : PLATFORM_FEE_RATE;
  return feeOk(r) ? r : PLATFORM_FEE_RATE;
}
const feeRateOf = (task: any) => (task && task.reward && feeOk(task.reward.fee_rate) ? Number(task.reward.fee_rate) : PLATFORM_FEE_RATE);
const MIN_WORKERS = Number(process.env.MIN_CAMPAIGN_WORKERS || 10);

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * VAT is charged on the platform fee, on top of it (worker pay is not VAT'd).
 * The rate comes from Settings (loaded with the Platform builder data);
 * VAT_PCT is only the starting value.
 */
const rawEnvVat = process.env.VAT_PCT;
const parsedEnvVat = typeof rawEnvVat !== "undefined" && String(rawEnvVat).trim() !== "" ? Number(rawEnvVat) : NaN;
let VAT_RATE = Number.isFinite(parsedEnvVat) && parsedEnvVat >= 0 && parsedEnvVat <= 25 ? parsedEnvVat / 100 : 0.075;
const setVatPct = (pct) => { const n = Number(pct); if (Number.isFinite(n) && n >= 0 && n <= 25) VAT_RATE = n / 100; };
const vatPct = () => round2(VAT_RATE * 100);

/**
 * Admin changes from the Platform builder (loaded from the database by
 * services/platformCatalog). Shape: { [category]: { active, types: { [name]: { min, active } } } }
 */
let OVERRIDES = {};
const setOverrides = (o) => { OVERRIDES = o && typeof o === "object" ? o : {}; };

/** Every campaign type with its task types, after admin changes. */
function catalogView() {
  const names = [...new Set([...Object.keys(PRICES), ...Object.keys(OVERRIDES)])];
  return names.map((category) => {
    const o = OVERRIDES[category] || {};
    const base = PRICES[category] || {};
    const typeNames = [...new Set([...Object.keys(base), ...Object.keys(o.types || {})])];
    const types = typeNames.map((name) => {
      const t = (o.types || {})[name] || {};
      return { name, min: typeof t.min === "number" ? t.min : base[name], active: t.active !== false, changed: Boolean((o.types || {})[name]), built_in: name in base };
    }).filter((t) => typeof t.min === "number");
    return { category, active: o.active !== false, types, built_in: category in PRICES, changed: Boolean(OVERRIDES[category]) };
  });
}

/** Minimum price per worker for a category + task type, or null if unknown or paused. */
function minimumPrice(category, subCategory) {
  const o = OVERRIDES[category];
  if (o && o.active === false) return null;
  const t = o && o.types && o.types[subCategory];
  if (t) return t.active === false ? null : (typeof t.min === "number" ? t.min : (PRICES[category] || {})[subCategory] ?? null);
  const v = PRICES[category] && PRICES[category][subCategory];
  return typeof v === "number" ? v : null;
}

/**
 * Work out what a campaign costs. Throws a message string when the request
 * breaks a rule, so callers can turn it into a 400.
 */
function quote({ category, subCategory, perWorker, workers, minWorkers = MIN_WORKERS, feeRate = PLATFORM_FEE_RATE, links = 1 }: {
  category?: string; subCategory?: string; perWorker?: number; workers?: number; minWorkers?: number; feeRate?: number; links?: number;
}) {
  const one = minimumPrice(category, subCategory);
  if (one === null) throw "This campaign type or task type isn't available.";
  // Several links: the minimum is for each link the worker must act on.
  const nLinks = Math.max(1, Math.min(10, Math.floor(Number(links) || 1)));
  const floor = round2(one * nLinks);
  const n = Number(workers);
  const per = Number(perWorker);
  if (!Number.isInteger(n) || n < minWorkers) throw `A campaign needs at least ${minWorkers} workers.`;
  if (!(per >= floor)) throw nLinks > 1 ? `Pay at least ${floor} per worker: ${one} for each of the ${nLinks} links.` : `Pay at least ${floor} per worker for this task type.`;
  const rate = feeOk(feeRate) ? Number(feeRate) : PLATFORM_FEE_RATE;
  const rewards = round2(per * n);
  const fee = round2(rewards * rate);
  const vat = round2(fee * VAT_RATE);
  return { perWorker: per, workers: n, rewards, fee, fee_rate: rate, vat, vat_rate: vatPct(), total: round2(rewards + fee + vat) };
}

/**
 * Cost of extra workers on a campaign (fee and VAT on the fee included); also
 * what is refunded for unused slots. Pass the campaign's own VAT rate so a
 * refund matches what was charged.
 */
function extraSlotsCost(perWorker: any, extra: any, vatRatePct?: any, feeRate = PLATFORM_FEE_RATE) {
  const rewards = round2(Number(perWorker) * Number(extra));
  const fee = round2(rewards * (feeOk(feeRate) ? Number(feeRate) : PLATFORM_FEE_RATE));
  const rate = Number.isFinite(Number(vatRatePct)) ? Number(vatRatePct) / 100 : VAT_RATE;
  return round2(rewards + fee + round2(fee * rate));
}

module.exports = { BUNDLE_FEE_RATES, setBundleFeeRates, bundleFeeRate, feeRateOf, PRICES, PLATFORM_FEE_RATE, MIN_WORKERS, minimumPrice, quote, extraSlotsCost, round2, setOverrides, catalogView, setVatPct, vatPct };
