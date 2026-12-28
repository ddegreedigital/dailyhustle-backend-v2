/**
 * Campaigns with more than one link: the employer lists up to MAX addresses
 * (for example three accounts to follow), and each worker sends one
 * screenshot per link. The minimum pay is the task type's minimum for each
 * link, so a three-link task can't be priced as one.
 */
const MAX = 10;

// Types where several links make sense: one action per link, proved by a
// screenshot. Votes, reviews, surveys, data work and the special formats keep
// one link.
const FOR = new Set<string>([
  "Discord", "Facebook", "Instagram", "LinkedIn", "Snapchat", "Telegram", "Threads", "Tiktok", "TikTok Reward Task",
  "Twitter [X]", "Whatsapp", "Youtube", "Stream Music", "Artist Engagement", "Content Rewards", "Video Watch Time",
  "Website", "App Download", "Sign Up",
]);

const supported = (category?: unknown) => FOR.has(String(category || ""));

const isHttpUrl = (s: unknown) => {
  try {
    const u = new URL(String(s));
    return (u.protocol === "https:" || u.protocol === "http:") && Boolean(u.hostname) && u.hostname.includes(".");
  } catch { return false; }
};

interface LinkItem {
  url: string;
  label: string;
}

/**
 * Tidy the list the employer sent. Returns [] for none or one link (the
 * campaign then works as before, through task_site). Throws a message string.
 */
function clean(list: unknown, category?: unknown): LinkItem[] {
  if (!Array.isArray(list)) return [];
  const out: LinkItem[] = [];
  const seen = new Set<string>();
  for (const raw of list) {
    const item = (raw && typeof raw === "object" ? raw : { url: raw }) as { url?: unknown; label?: unknown };
    const url = String(item.url || "").trim();
    if (!url) continue;
    if (url.length > 2000) throw "Each link must be 2,000 characters or fewer.";
    if (!isHttpUrl(url)) throw `"${url.slice(0, 80)}" isn't a web address. Links start with https://`;
    const key = url.toLowerCase().replace(/\/+$/, "");
    if (seen.has(key)) throw "The same link is listed twice.";
    seen.add(key);
    out.push({ url, label: String(item.label || "").trim().slice(0, 80) });
  }
  if (out.length > MAX) throw `Add at most ${MAX} links to one task. Split the rest into another campaign.`;
  if (out.length > 1 && !supported(category)) throw "This task type takes one link only.";
  return out.length > 1 ? out : [];
}

/** How many links a worker must prove (at least 1). */
const count = (task?: { links?: unknown } | null) => Math.max(1, Array.isArray(task && task.links) ? (task.links as unknown[]).length : 0);

/**
 * Check the worker's screenshots: exactly one per link, in order.
 * Returns the list to store, or throws a message string.
 */
function proofs(task: { links?: LinkItem[] } | null | undefined, shots: unknown) {
  const links = (task && task.links) || [];
  if (links.length < 2) return null;
  if (!Array.isArray(shots) || shots.length !== links.length) throw `Add one screenshot for each of the ${links.length} links.`;
  return links.map((l, i) => {
    const s = shots[i];
    if (typeof s !== "string" || !s.trim()) throw `Add the screenshot for link ${i + 1}${l.label ? ` (${l.label})` : ""}.`;
    if (s.length > 2000) throw "A screenshot address is too long.";
    return { url: l.url, label: l.label || "", shot: s.trim() };
  });
}

module.exports = { MAX, supported, clean, count, proofs };
