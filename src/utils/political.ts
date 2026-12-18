/**
 * Political Campaign jobs: the rules in one place.
 *
 * Built around the Electoral Act 2026 and the NDPA:
 * - Public campaigning runs from 150 days before polling day and stops 24
 *   hours before it (s.98); nothing promoting or opposing a party may be
 *   published in those last 24 hours or on polling day (s.100). Campaigns
 *   here can't go live before the window, stop at the cut-off and close.
 * - Buying or selling votes or voter cards is an offence (s.22): such
 *   requests are blocked by policy, and nothing here pays for a vote, a
 *   voter card or turnout.
 * - Campaigns based on religion or tribe are prohibited (s.101): blocked
 *   by policy where the wording shows it, and checked by staff.
 * - Taking part reveals a worker's political leaning, which is sensitive
 *   personal data under the NDPA: workers opt in, nobody else sees who did,
 *   poll answers are shown only as totals (10 answers or more), and exact
 *   locations are kept from employers and deleted 30 days after review.
 * - Every post says who paid for it ("Paid for by …").
 * Only accounts that DailyHustle has verified as a party, candidate,
 * campaign organisation or (for voter education only) a civic group may
 * post these jobs, and every one is approved by staff.
 */
const CATEGORY = "Political Campaign";
const DAY = 864e5;
const WINDOW_DAYS = 150; // campaigning may start this many days before polling day
const CUTOFF_HOURS = 24; // and must stop this long before it
const MAX_ACCURACY_M = 300; // a location reading less precise than this is refused
const FRESH_MINUTES = 15; // a location reading must be this recent
const MIN_POLL_RESULTS = 10; // totals are shown only from this many answers
const LOCATION_KEEP_DAYS = 30; // exact locations are deleted this long after review
const ORG_TYPES = { party: "Political party", candidate: "Candidate or aspirant's campaign", campaign_org: "Registered campaign organisation", civic: "Civic or voter-education group (non-partisan only)" };

const disclose = { key: "disclosure", label: "My post shows who paid for it (the “Paid for by” line in this job)", type: "check", required: true };
const gps = (label) => ({ key: "location", label, type: "gps", required: true });

/**
 * Each task type: the proof workers send, who reviews it, whether it needs
 * a location inside the target areas, whether it is a poll, and whether a
 * civic group may post it.
 */
const TYPES = {
  "Ward Reach": {
    what: "Share the campaign's digital flyer in WhatsApp groups and status, or on your feeds, while you are in the target ward or LGA.",
    proof: [gps("Your location in the target area, checked when you send"), { key: "screenshot", label: "Screenshots of the flyer where you shared it", type: "shot", required: true }, { key: "where", label: "Where you shared it (group names or platforms)", type: "text", required: true }, disclose],
    review: "Self", gps: true,
  },
  "Content Share": {
    what: "Share the campaign's official posts or videos from your own account, with the “Paid for by” line.",
    proof: [{ key: "link", label: "Link to your post", type: "link", required: true }, { key: "screenshot", label: "Screenshot of your post", type: "shot", required: true }, disclose],
    review: "Self",
  },
  "Street Flyer Drop": {
    what: "Hand out the campaign's printed flyers in the named area (never at or near a polling unit).",
    proof: [gps("Your location in the target area, checked when you send"), { key: "screenshot", label: "Photos of you handing out flyers in the area", type: "shot", required: true }, { key: "count", label: "Number of flyers handed out", type: "text", required: true }],
    review: "Self", gps: true,
  },
  "Poster Watch": {
    what: "Visit the campaign's posters and billboards and report whether each is still up, damaged or covered.",
    proof: [gps("Your location at the poster site, checked when you send"), { key: "screenshot", label: "Photo of the poster or billboard", type: "shot", required: true }, { key: "condition", label: "Condition: up, damaged, covered or removed", type: "text", required: true }],
    review: "Self", gps: true,
  },
  "Manifesto in Local Languages": {
    what: "Translate or voice a part of the manifesto in Yoruba, Hausa, Igbo, Pidgin or another language.",
    proof: [{ key: "link", label: "Link to your translation or recording", type: "link", required: true }, { key: "language", label: "Language", type: "text", required: true }, { key: "rights", label: "I made this myself and give the campaign the usage rights in this job", type: "check", required: true }],
    review: "Self",
  },
  "Campaign Explainer Video": {
    what: "Make a short video explaining one policy in your own words, labelled as paid for by the campaign.",
    proof: [{ key: "link", label: "Link to your video", type: "link", required: true }, { key: "rights", label: "I made this myself, I'm the only person shown (or everyone shown agreed), and I give the campaign the usage rights in this job", type: "check", required: true }, disclose],
    review: "Self",
  },
  "Town Hall Support": {
    what: "Work at a campaign event: ushering, registration, setting up. You're paid for work, not for attending.",
    proof: [gps("Your location at the venue, checked when you send"), { key: "role", label: "What you did and for how many hours", type: "text", required: true }, { key: "screenshot", label: "Photo at the venue", type: "shot", required: true }],
    review: "Self", gps: true,
  },
  "Event Coverage": {
    what: "Photograph or film a campaign event for the campaign's own channels.",
    proof: [gps("Your location at the venue, checked when you send"), { key: "link", label: "Link to the photos or videos", type: "link", required: true }, { key: "rights", label: "I took these myself and give the campaign the usage rights in this job", type: "check", required: true }],
    review: "Self", gps: true,
  },
  "Issue Survey": {
    what: "Answer a few questions about local issues with your own views. Only totals are shared.",
    review: "Auto", poll: true,
  },
  "Opinion Poll": {
    what: "Answer a short opinion poll with your own views. Only totals are shared; nobody sees your answers.",
    review: "Auto", poll: true,
  },
  "Name Recognition": {
    what: "Say whether you know the names listed. Only totals are shared.",
    review: "Auto", poll: true,
  },
  "Message Test": {
    what: "Say which slogan or message works best for you. Only totals are shared.",
    review: "Auto", poll: true,
  },
  "Volunteer Sign-up Drive": {
    what: "Share the campaign's volunteer sign-up link with people you know.",
    proof: [{ key: "link", label: "Link to your post with the sign-up link", type: "link", required: true }, { key: "screenshot", label: "Screenshot of your post", type: "shot", required: true }, disclose],
    review: "Self",
  },
  "Voter Education": {
    what: "Share neutral voter information from INEC: where to collect a PVC, how to find a polling unit, election dates. No party or candidate.",
    proof: [{ key: "link", label: "Link to your post", type: "link", required: true }, { key: "screenshot", label: "Screenshot of your post", type: "shot", required: true }],
    review: "Self", civic: true,
  },
};

const POLL_LIMITS = { questions: [1, 8], options: [2, 6], text: 200 };

const isPolitical = (category) => String(category || "").trim().toLowerCase() === CATEGORY.toLowerCase();
const typeOf = (sub) => TYPES[sub] || null;
const cutoffOf = (date) => new Date(new Date(date).getTime() - CUTOFF_HOURS * 3600e3);
const opensOf = (date) => new Date(new Date(date).getTime() - WINDOW_DAYS * DAY);

/** Where the campaign window stands for an election date. */
const windowState = (date, now = new Date()) => {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return { ok: false, reason: "Give the election date." };
  if (now >= cutoffOf(d)) return { ok: false, reason: "Campaigning stops 24 hours before polling day (Electoral Act 2026, s.98). This campaign can't run any more." };
  if (now < opensOf(d)) return { ok: false, reason: `Public campaigning for this election opens on ${opensOf(d).toDateString()}, 150 days before polling day (Electoral Act 2026, s.98).`, opens: opensOf(d) };
  return { ok: true, opens: opensOf(d), cutoff: cutoffOf(d) };
};

const num = (v) => (v === null || v === "" || typeof v === "undefined" ? NaN : Number(v));
const text = (v, max) => String(v || "").replace(/\s+/g, " ").trim().slice(0, max);

/** Check and tidy what the employer sent; throws a plain message when something is wrong. */
interface PoliticalInput {
  election?: { name?: unknown; date?: unknown };
  sponsor?: unknown;
  areas?: unknown;
  poll?: { questions?: unknown };
  confirmed?: unknown;
}

const cleanPolitical = (raw: PoliticalInput = {}, sub?, { now = new Date() }: { now?: Date } = {}) => {
  const t = typeOf(sub);
  if (!t) throw new Error("Choose a political task type.");
  const election = { name: text(raw.election && raw.election.name, 120), date: raw.election && raw.election.date };
  if (election.name.length < 4) throw new Error("Name the election, for example “2027 Presidential and National Assembly”.");
  const w = windowState(election.date, now);
  if (!w.ok) throw new Error(w.reason);
  const sponsor = text(raw.sponsor, 160);
  if (sponsor.length < 5) throw new Error("Add the “Paid for by” line: who is paying for this campaign.");
  const out = { template: "political", type: sub, election: { name: election.name, date: new Date(String(election.date)) }, sponsor, civic: Boolean(t.civic), areas: [], poll: null, cutoff_at: w.cutoff, opens_at: w.opens };
  if (t.gps) {
    const areas = Array.isArray(raw.areas) ? raw.areas : [];
    if (!areas.length) throw new Error("Add at least one target area (a ward, LGA or venue with its location).");
    if (areas.length > 20) throw new Error("Use 20 target areas or fewer.");
    out.areas = areas.map((a, i) => {
      const lat = num(a.lat), lng = num(a.lng), r = num(a.radius_km);
      const name = text(a.name, 80) || `Area ${i + 1}`;
      if (!(lat >= 4 && lat <= 14 && lng >= 2.5 && lng <= 15)) throw new Error(`${name}: the location must be inside Nigeria (latitude 4 to 14, longitude 2.5 to 15).`);
      if (!(r >= 0.2 && r <= 50)) throw new Error(`${name}: the radius must be between 0.2 km and 50 km.`);
      return { name, lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, radius_km: Math.round(r * 100) / 100 };
    });
  }
  if (t.poll) {
    const qs = Array.isArray(raw.poll && raw.poll.questions) ? (raw.poll.questions as Array<{ question?: unknown; options?: unknown }>) : [];
    if (qs.length < POLL_LIMITS.questions[0] || qs.length > POLL_LIMITS.questions[1]) throw new Error("A poll has 1 to 8 questions.");
    out.poll = {
      questions: qs.map((q, i) => {
        const question = text(q.question, POLL_LIMITS.text);
        if (question.length < 5) throw new Error(`Question ${i + 1} is too short.`);
        const opts = (Array.isArray(q.options) ? q.options : []).map((o) => text(o, 80)).filter(Boolean);
        if (opts.length < POLL_LIMITS.options[0] || opts.length > POLL_LIMITS.options[1]) throw new Error(`Question ${i + 1} needs 2 to 6 answers.`);
        if (new Set(opts.map((o) => o.toLowerCase())).size !== opts.length) throw new Error(`Question ${i + 1} has the same answer twice.`);
        return { key: `q${i + 1}`, question, options: opts };
      }),
    };
  }
  if (raw.confirmed !== true) throw new Error("Confirm the political campaign statement.");
  return out;
};

/** Proof fields for a task type (polls: one choice per question). */
const proofFor = (sub, political) => {
  const t = typeOf(sub);
  if (!t) return null;
  if (t.poll) {
    return [
      ...((political && political.poll && political.poll.questions) || []).map((q) => ({ key: q.key, label: q.question, type: "choice", options: q.options, required: true })),
      { key: "own_view", label: "These are my own honest answers", type: "check", required: true },
    ];
  }
  return t.proof.map((f) => ({ ...f }));
};

/** Distance in km between two points (haversine). */
const km = (a, b) => {
  const R = 6371, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

/**
 * Check a worker's location reading against the target areas. The reading
 * is "lat,lng,accuracy_m,timestamp_ms" as the app sends it.
 * Returns { ok, area, km, loc } or { ok:false, reason }.
 */
const checkLocation = (areas = [], value, now = Date.now()) => {
  const p = String(value || "").split(",").map((x) => Number(x));
  if (p.length < 4 || p.some((x) => !Number.isFinite(x))) return { ok: false, reason: "Press “Check my location” so your location can be checked." };
  const [lat, lng, acc, at] = p;
  if (acc > MAX_ACCURACY_M) return { ok: false, reason: `Your location is too rough (about ${Math.round(acc)} m). Turn on GPS or step outside and try again.` };
  if (Math.abs(now - at) > FRESH_MINUTES * 60e3) return { ok: false, reason: "Your location reading is too old. Check your location again just before you send." };
  let best = null;
  for (const a of areas) {
    const d = km({ lat, lng }, a);
    if (d <= a.radius_km + acc / 1000 && (!best || d < best.km)) best = { area: a.name, km: Math.round(d * 100) / 100 };
  }
  if (!best) return { ok: false, reason: "You're not inside any of this job's target areas. Do it from inside one of them." };
  return { ok: true, ...best, loc: { lat, lng, accuracy_m: Math.round(acc), at: new Date(at) } };
};

/** Poll totals from submitted answers; null below the minimum, so no one can be singled out. */
const pollResults = (political, answers = []) => {
  const qs = (political && political.poll && political.poll.questions) || [];
  const n = answers.length;
  if (n < MIN_POLL_RESULTS) return { responses: n, shown: false, min: MIN_POLL_RESULTS, questions: qs.map((q) => ({ key: q.key, question: q.question })) };
  return {
    responses: n,
    shown: true,
    min: MIN_POLL_RESULTS,
    questions: qs.map((q) => {
      const counts = q.options.map(() => 0);
      for (const a of answers) {
        const i = q.options.indexOf(String((a || {})[q.key] || ""));
        if (i >= 0) counts[i] += 1;
      }
      const total = counts.reduce((x, y) => x + y, 0) || 1;
      return { key: q.key, question: q.question, options: q.options.map((o, i) => ({ option: o, count: counts[i], pct: Math.round((counts[i] / total) * 1000) / 10 })) };
    }),
    note: "Answers from DailyHustle workers who took part, paid per answer. Not a representative sample of voters; don't publish it as one.",
  };
};


/** What an employer may see of political submissions: area and distance, never the
    exact spot; poll answers never (totals only, from MIN_POLL_RESULTS answers). */
const hasPoll = (task) => !!(task && task.category === CATEGORY && task.political && task.political.poll && (task.political.poll.questions || []).length);
function forEmployer(task, rows) {
  if (!Array.isArray(rows) || !task) return rows;
  // FMCG: the shop's area and a pin rounded to about 100 m, never the exact reading.
  if (task.category === "FMCG") return rows.map(({ location, ...p }) => ({ ...p, ...(location && { location: { area: location.area, km: location.km, outlet: location.outlet } }) }));
  if (task.category !== CATEGORY) return rows;
  const poll = hasPoll(task);
  return rows.map(({ src, location, ...p }) => ({
    ...p,
    ...(!poll && { src }),
    ...(location && { location: { area: location.area, km: location.km } }),
  }));
}

module.exports = {
  hasPoll,
  forEmployer,
  CATEGORY, TYPES, ORG_TYPES, WINDOW_DAYS, CUTOFF_HOURS, MAX_ACCURACY_M, FRESH_MINUTES, MIN_POLL_RESULTS, LOCATION_KEEP_DAYS,
  isPolitical, typeOf, windowState, cutoffOf, opensOf, cleanPolitical, proofFor, checkLocation, pollResults, km,
};
