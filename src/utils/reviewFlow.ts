/**
 * Review campaigns come in two kinds (as in the original DailyHustle code):
 *  - Open: the worker writes their own review.
 *  - Closed: the employer supplies the review texts; each worker is given one
 *    text and posts it exactly as given.
 * Each worker's text is saved on their entry when they start, so it never
 * changes and no two workers get the same text. A text comes back into use
 * only if the worker's time ran out before they sent anything ("expired").
 */
const { stripNumbering, stripListNumbering } = require("./reviewNumbering");
const STEPS: Record<string, string[]> = {
  Open: ["Start", "Write your own review", "Post the review", "Submit link and screenshot", "Hold while it stays up", "Paid"],
  Closed: ["Start", "Copy your review text", "Post it exactly as given", "Submit link and screenshot", "Hold while it stays up", "Paid"],
};
const kind = (t: any) => (String((t && t.review_type) || "").toLowerCase() === "closed" ? "Closed" : "Open");
const stepsFor = (t: any) => STEPS[kind(t)];
const nextOption = (options: any[] = [], taken: any[] = []) => {
  const held = new Set(taken.filter(Boolean));
  return (options || []).find((o) => String(o || "").trim() && !held.has(o)) || null;
};
const tidy = (options: any[] = []) => {
  const seen = new Set<string>();
  return stripListNumbering(Array.isArray(options) ? options : [])
    .filter((o: string) => { const k = o.toLowerCase(); if (!o || seen.has(k)) return false; seen.add(k); return true; });
};
const textForWorker = (o: any) => (o ? stripNumbering(o) : o);
const countProblem = (reviews: any, workers: any) => {
  const r = Number(reviews) || 0; const w = Number(workers) || 0;
  if (r === w) return null;
  return r < w
    ? `A closed review needs one review per worker: ${w} workers but ${r} reviews. Add ${w - r} more reviews or set workers to ${r}.`
    : `A closed review needs one review per worker: ${w} workers but ${r} reviews. Remove ${r - w} reviews or set workers to ${r}.`;
};
const STATE: Record<string, string> = { STARTED: "With a worker", pending: "Sent, waiting for review", resubmit: "Sent back to the worker", approved: "Approved", rejected: "Rejected" };
const usage = (task: any, proofs: any[] = []) => {
  const options = (task && task.closed_review_options) || [];
  const workers = Number(task && task.slots && task.slots.max) || 0;
  const held = new Map<string, string>();
  for (const p of proofs || []) {
    if (!p || !p.closed_review_option || p.approval_status === "expired") continue;
    const state = p.approval_status === "pending" && p.submission_progress !== "UPLOADED_PROOF" ? STATE.STARTED : (STATE[p.approval_status] || STATE.STARTED);
    held.set(p.closed_review_option, state);
  }
  const list = options.map((text: any) => ({ text: stripNumbering(text), state: held.get(text) || "Not given out yet" }));
  const given = list.filter((x: any) => x.state !== "Not given out yet").length;
  return { reviews: options.length, workers, match: options.length === workers, given, left: options.length - given, list };
};
module.exports = { STEPS, kind, stepsFor, nextOption, tidy, countProblem, usage, textForWorker, stripNumbering };
