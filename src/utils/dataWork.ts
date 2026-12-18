/**
 * AI data work: rules shared by the server (and copied in the apps).
 *
 * Workers do small items inside the app instead of sending screenshots:
 *   label       pick one label for a piece of text or an image
 *   rate        score an AI answer from 1 (poor) to 5 (excellent)
 *   transcribe  type what is said in a short audio clip
 *   record      read a sentence aloud and record it
 *
 * Quality comes from two checks:
 *   - Test items: the employer marks a few items with known answers. They are
 *     mixed in unseen. A worker's first 3 on a task qualify them (not paid);
 *     below the task's accuracy they stop and their unpaid answers don't
 *     count. Later test answers are paid like any item when right.
 *   - Agreement: each item goes to several workers ("overlap"). The final
 *     answer is what most agree on; answers that agree are paid.
 * Recordings have no right answer, so the employer (or staff) listens and
 * accepts or rejects each one.
 *
 * Nothing here touches the database, so it is easy to test.
 */
const none = (v) => v === null || typeof v === "undefined";
const KEY = "data_work";
const CATEGORY = "AI Data Work";
const KINDS = {
  label: { sub: "Label images or text", overlap: [1, 5, 3], min_seconds: 2 },
  rate: { sub: "Rate AI answers", overlap: [1, 5, 3], min_seconds: 5 },
  transcribe: { sub: "Transcribe short audio", overlap: [1, 3, 2], min_seconds: 5 },
  record: { sub: "Record voice clips", overlap: [1, 3, 1], min_seconds: 1 },
};
const MAX_ITEMS = 2000;
const MAX_TESTS = 200;
const MIN_TESTS = 3; // test answers needed before a worker is checked
const LEASE_MINUTES = 15; // an item held for a worker is freed after this
const AGREE_TRANSCRIPT = 0.75; // two transcripts "agree" at this similarity
const PASS_TRANSCRIPT = 0.8; // a test transcript passes at this similarity

const kindForSub = (sub) => Object.keys(KINDS).find((k) => KINDS[k].sub === sub) || null;
const clip = (s, n) => String(none(s) ? "" : s).trim().slice(0, n);
const num = (v, [lo, hi], dflt) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && v !== "" && !none(v) ? Math.min(hi, Math.max(lo, n)) : dflt;
};
const isHttps = (u) => /^https:\/\/[^\s/$.?#][^\s]*$/i.test(u) && u.length <= 500;

/** Settings from the employer. Throws a plain message the user can act on. */
interface DataWorkSettingsInput {
  kind?: string;
  question?: unknown;
  labels?: unknown;
  consent_confirmed?: unknown;
  language?: unknown;
  overlap?: unknown;
  gold_every?: unknown;
  min_accuracy?: unknown;
  min_seconds?: unknown;
  max_per_worker?: unknown;
}

function cleanSettings(raw: DataWorkSettingsInput = {}, subCategory?) {
  const kind = kindForSub(subCategory) || (KINDS[raw.kind] ? raw.kind : null);
  if (!kind) throw "Choose what workers will do: label, rate, transcribe or record.";
  const K = KINDS[kind];
  const question = clip(raw.question, 300);
  if (question.length < 5) throw "Write the question or instruction workers answer on each item.";
  let labels = [];
  if (kind === "label") {
    labels = [...new Set((Array.isArray(raw.labels) ? raw.labels : String(raw.labels || "").split(/[\n,]/)).map((l) => clip(l, 40)).filter(Boolean))];
    if (labels.length < 2) throw "Add at least two labels for workers to choose from.";
    if (labels.length > 12) throw "Use at most 12 labels.";
  }
  if (raw.consent_confirmed !== true) {
    throw "Confirm the items contain no personal data, or that you have the right to share them for this work.";
  }
  const tests = kind !== "record";
  return {
    template: KEY,
    kind,
    question,
    labels,
    language: clip(raw.language, 40),
    overlap: num(raw.overlap, K.overlap.slice(0, 2), K.overlap[2]),
    gold_every: tests ? num(raw.gold_every, [5, 50], 10) : 0,
    min_accuracy: tests ? num(raw.min_accuracy, [50, 100], 80) : 0,
    min_seconds: num(raw.min_seconds, [0, 120], K.min_seconds),
    max_per_worker: num(raw.max_per_worker, [10, 2000], 300),
    consent_confirmed: true,
  };
}

/** Items from the employer's file. Returns { items, tests } or throws. */
function cleanItems(rawItems, s) {
  if (!Array.isArray(rawItems) || !rawItems.length) throw "Add the items for workers to do.";
  const items = [];
  const tests = [];
  rawItems.forEach((r, i) => {
    const row = i + 1;
    const ref = clip(r.ref || r.id || `item-${row}`, 80);
    const p: { text?: string; image_url?: string; audio_url?: string; prompt?: string } = {};
    const text = clip(r.text, 2000);
    const image = clip(r.image_url, 500);
    const audio = clip(r.audio_url, 500);
    const prompt = clip(r.prompt, 1000);
    if (s.kind === "label") {
      if (!text && !image) throw `Row ${row}: add the text or an image link.`;
      if (image && !isHttps(image)) throw `Row ${row}: image links must start with https://`;
      if (text) p.text = text;
      if (image) p.image_url = image;
    } else if (s.kind === "rate") {
      if (!prompt || !text) throw `Row ${row}: add the question asked (prompt) and the AI's answer (text).`;
      p.prompt = prompt;
      p.text = text;
    } else if (s.kind === "transcribe") {
      if (!isHttps(audio)) throw `Row ${row}: add an audio link starting with https://`;
      p.audio_url = audio;
    } else {
      if (!text) throw `Row ${row}: add the sentence to read aloud.`;
      p.text = text;
    }
    const hasAnswer = !none(r.answer) && String(r.answer).trim() !== "";
    const isTest = s.kind !== "record" && (r.test === true || /^(y|yes|true|1)$/i.test(String(r.test || "")) || (hasAnswer && none(r.test)));
    if (isTest) {
      if (!hasAnswer) throw `Row ${row}: a test item needs its correct answer.`;
      tests.push({ ref, payload: p, gold: cleanValue(s, r.answer, `Row ${row}: `) });
    } else {
      items.push({ ref, payload: p });
    }
  });
  if (items.length > MAX_ITEMS) throw `Use at most ${MAX_ITEMS} items per task. Split larger sets into more tasks.`;
  if (!items.length) throw "Add at least one item that isn't a test item.";
  if (s.kind !== "record") {
    if (tests.length < MIN_TESTS) throw `Add at least ${MIN_TESTS} test items with known answers. They check workers' quality.`;
    if (tests.length > MAX_TESTS) throw `Use at most ${MAX_TESTS} test items.`;
  }
  return { items, tests };
}

/** Check and normalise one answer. Throws a message. */
function cleanValue(s, v, pre = "") {
  if (s.kind === "label") {
    const l = s.labels.find((x) => x.toLowerCase() === String(v || "").trim().toLowerCase());
    if (!l) throw `${pre}Choose one of the labels.`;
    return l;
  }
  if (s.kind === "rate") {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 5) throw `${pre}Give a score from 1 to 5.`;
    return n;
  }
  if (s.kind === "transcribe") {
    const t = clip(v, 5000);
    if (!t) throw `${pre}Type what you hear. If nothing is said, type [no speech].`;
    return t;
  }
  return clip(v, 300); // record: the storage key
}

/**
 * Paid answers the budget must cover: every item times the overlap, plus the
 * test answers mixed in (one in every gold_every items served).
 */
function answersNeeded(s, itemCount) {
  const real = itemCount * s.overlap;
  const tests = s.gold_every > 0 ? Math.ceil(real / (s.gold_every - 1)) : 0;
  return { real, tests, total: real + tests };
}

const normText = (t) => String(t || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
  .replace(/[^\p{L}\p{N}\s[\]]/gu, " ").replace(/\s+/g, " ").trim();

/** Word-level similarity, 0 to 1 (1 minus the word error rate). */
function similarity(a, b) {
  const x = normText(a).split(" ").filter(Boolean);
  const y = normText(b).split(" ").filter(Boolean);
  if (!x.length && !y.length) return 1;
  if (!x.length || !y.length) return 0;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return Math.max(0, 1 - prev[y.length] / Math.max(x.length, y.length));
}

/** Is a test answer right? */
function passes(s, value, gold) {
  if (s.kind === "label") return String(value).toLowerCase() === String(gold).toLowerCase();
  if (s.kind === "rate") return Math.abs(Number(value) - Number(gold)) <= 1;
  if (s.kind === "transcribe") return similarity(value, gold) >= PASS_TRANSCRIPT;
  return true;
}

/**
 * Work out an item's final answer from the counted answers.
 * Returns { done, final, agree[], agreement, unsure } or { done: false, more: true }
 * when the answers split and one more worker should look (up to overlap + 2).
 */
function resolve(s, values, need) {
  const n = values.length;
  if (s.kind === "label") {
    const counts: Record<string, number> = {};
    values.forEach((v) => { counts[v] = (counts[v] || 0) + 1; });
    const [top, c] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    const majority = n === 1 || c > n / 2;
    if (!majority && n < s.overlap + 2) return { done: false, more: true };
    if (!majority) return { done: true, final: null, agree: values.map(() => true), agreement: Math.round((c / n) * 100), unsure: true };
    return { done: true, final: top, agree: values.map((v) => v === top), agreement: Math.round((c / n) * 100), unsure: false };
  }
  if (s.kind === "rate") {
    const sorted = [...values].sort((a, b) => a - b);
    const median = sorted[Math.floor((n - 1) / 2)];
    const agree = values.map((v) => Math.abs(v - median) <= 1);
    return { done: true, final: median, agree, agreement: Math.round((agree.filter(Boolean).length / n) * 100), unsure: false };
  }
  if (s.kind === "transcribe") {
    if (n === 1) return { done: true, final: values[0], agree: [true], agreement: 100, unsure: false };
    // The transcript closest to all the others (the "middle" one).
    const avg = values.map((v, i) => values.reduce((a, w, j) => (i === j ? a : a + similarity(v, w)), 0) / (n - 1));
    const best = avg.indexOf(Math.max(...avg));
    const agree = values.map((v, i) => i === best || similarity(v, values[best]) >= AGREE_TRANSCRIPT);
    const share = agree.filter(Boolean).length;
    if (share < 2 && n < s.overlap + 1) return { done: false, more: true };
    if (share < 2) return { done: true, final: values[best], agree: values.map(() => true), agreement: Math.round(avg[best] * 100), unsure: true };
    return { done: true, final: values[best], agree, agreement: Math.round((share / n) * 100), unsure: false };
  }
  return { done: n >= need, final: null, agree: values.map(() => true), agreement: 100, unsure: false };
}

/** A worker's standing on a task after their test answers. */
function standing(s, w) {
  if (s.kind === "record") return "trusted";
  if ((w.gold_answered || 0) < MIN_TESTS) return "trial";
  const acc = (w.gold_correct / w.gold_answered) * 100;
  return acc >= s.min_accuracy ? "trusted" : "blocked";
}

/** Is a test item due for this worker? New workers see more of them. */
function testDue(s, w) {
  if (!s.gold_every) return false;
  if ((w.gold_answered || 0) < MIN_TESTS) return (w.since_gold || 0) >= 1 || !(w.answered || 0);
  return (w.since_gold || 0) >= s.gold_every - 1;
}

/** One line per item for the employer's results file. */
function csv(rows) {
  const q = (v) => {
    const t = none(v) ? "" : String(v);
    const safe = /^[=+\-@\t\r]/.test(t) ? `'${t}` : t; // no spreadsheet formulas
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const head = ["item", "status", "final_answer", "agreement_percent", "answers", "unsure", "recordings"];
  return [head.join(","), ...rows.map((r) => [r.ref, r.status, r.final, r.agreement, r.answers, r.unsure ? "yes" : "", (r.recordings || []).join(" ")].map(q).join(","))].join("\n");
}

module.exports = {
  KEY, CATEGORY, KINDS, MAX_ITEMS, MIN_TESTS, LEASE_MINUTES,
  kindForSub, cleanSettings, cleanItems, cleanValue, answersNeeded, similarity, normText, passes, resolve, standing, testDue, csv,
};
