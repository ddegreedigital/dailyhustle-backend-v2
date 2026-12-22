/**
 * Review campaigns come in two kinds:
 *  - Open: the worker writes their own review.
 *  - Closed: the employer supplies the review texts; each worker is given one
 *    text and posts it exactly as given.
 * Each worker's text is saved on their entry when they start, so it never
 * changes and no two workers get the same text. A text comes back into use
 * only if the worker's time ran out before they sent anything ("expired").
 */

export type ReviewKind = "Open" | "Closed";

export interface ReviewUsageItem {
  text: string;
  state: string;
}

export interface ReviewUsage {
  reviews: number;
  workers: number;
  match: boolean;
  given: number;
  left: number;
  list: ReviewUsageItem[];
}

const STEPS: Record<ReviewKind, string[]> = {
  Open: [
    "Start",
    "Write your own review",
    "Post the review",
    "Submit link and screenshot",
    "Hold while it stays up",
    "Paid",
  ],
  Closed: [
    "Start",
    "Copy your review text",
    "Post it exactly as given",
    "Submit link and screenshot",
    "Hold while it stays up",
    "Paid",
  ],
};

const kind = (t: { review_type?: string } | null | undefined): ReviewKind =>
  String((t && t.review_type) || "").toLowerCase() === "closed" ? "Closed" : "Open";

const stepsFor = (t: { review_type?: string } | null | undefined): string[] => STEPS[kind(t)];

/** The first text not held by another worker, or null. */
const nextOption = (options: string[] = [], taken: string[] = []): string | null => {
  const held = new Set((taken || []).filter(Boolean));
  return (options || []).find((o) => String(o || "").trim() && !held.has(o)) || null;
};

/** Trimmed review texts with blanks and repeats (any case) removed. */
const tidy = (options: unknown[] = []): string[] => {
  const seen = new Set<string>();
  return (Array.isArray(options) ? options : [])
    .map((o) => String(o || "").replace(/\s+/g, " ").trim())
    .filter((o) => {
      const k = o.toLowerCase();
      if (!o || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
};

/**
 * A closed review has exactly one review per worker: the number of workers
 * must equal the number of reviews. Returns an error message, or null.
 */
const countProblem = (reviews: number, workers: number): string | null => {
  const r = Number(reviews) || 0;
  const w = Number(workers) || 0;
  if (r === w) return null;
  return r < w
    ? `A closed review needs one review per worker: ${w} workers but ${r} reviews. Add ${w - r} more reviews or set workers to ${r}.`
    : `A closed review needs one review per worker: ${w} workers but ${r} reviews. Remove ${r - w} reviews or set workers to ${r}.`;
};

const STATE: Record<string, string> = {
  STARTED: "With a worker",
  pending: "Sent, waiting for review",
  resubmit: "Sent back to the worker",
  approved: "Approved",
  rejected: "Rejected",
};

/**
 * Where each review of a closed review stands, from the campaign's entries:
 * not given out yet, with a worker, sent, approved or rejected. Expired
 * entries don't count: their review went back to the list.
 */
const usage = (
  task: { closed_review_options?: string[]; slots?: { max?: number } } | null | undefined,
  proofs: Array<{
    closed_review_option?: string;
    approval_status?: string;
    submission_progress?: string;
  }> = []
): ReviewUsage => {
  const options = (task && task.closed_review_options) || [];
  const workers = Number(task && task.slots && task.slots.max) || 0;
  const held = new Map<string, string>();
  for (const p of proofs || []) {
    if (!p || !p.closed_review_option || p.approval_status === "expired") continue;
    const state =
      p.approval_status === "pending" && p.submission_progress !== "UPLOADED_PROOF"
        ? STATE.STARTED
        : STATE[p.approval_status || ""] || STATE.STARTED;
    held.set(p.closed_review_option, state);
  }
  const list = options.map((text) => ({
    text,
    state: held.get(text) || "Not given out yet",
  }));
  const given = list.filter((x) => x.state !== "Not given out yet").length;
  return {
    reviews: options.length,
    workers,
    match: options.length === workers,
    given,
    left: options.length - given,
    list,
  };
};

module.exports = { STEPS, kind, stepsFor, nextOption, tidy, countProblem, usage };
