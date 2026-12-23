/**
 * Rules for spending DailyHustle's own money on Special Tasks, set by staff
 * on the Prices page (Settings). Held in memory; loaded with the price list.
 *
 * - second_approval_over: a Special Task whose worker pay budget is above this
 *   (naira) needs a second staff member to approve it before it goes live.
 *   0 means every Special Task needs a second approval.
 * - hold_first: a worker's first N approved Special Task entries are paid
 *   only after hold_days, so staff can stop a payout if fraud shows up.
 *   0 turns the hold off.
 * - fast_entries: more than this many entries from one worker on one task in
 *   10 minutes is flagged for review.
 */
const DEFAULTS: Record<string, number> = { second_approval_over: 100000, hold_first: 3, hold_days: 2, fast_entries: 10 };
const LIMITS: Record<string, [number, number, string]> = {
  second_approval_over: [0, 100000000, "Second approval limit"],
  hold_first: [0, 50, "Entries held for new workers"],
  hold_days: [1, 14, "Days a payout is held"],
  fast_entries: [3, 200, "Entries in 10 minutes before a flag"],
};
let cur: Record<string, number> = { ...DEFAULTS };

const get = () => ({ ...cur });
const set = (v: Record<string, any> = {}) => {
  for (const k of Object.keys(DEFAULTS)) {
    const n = Number(v[k]);
    if (v[k] !== null && typeof v[k] !== "undefined" && Number.isFinite(n)) cur[k] = Math.round(n);
  }
  return get();
};
const reset = () => { cur = { ...DEFAULTS }; };
/** Throws a plain message if a value is out of range. */
const check = (k: string, v: any) => {
  const [lo, hi, label] = LIMITS[k];
  const n = Number(v);
  if (!(Number.isFinite(n) && n >= lo && n <= hi && Math.round(n) === n)) throw `${label} must be a whole number from ${lo.toLocaleString("en-NG")} to ${hi.toLocaleString("en-NG")}.`;
  return n;
};
const needsSecondApproval = (budget: any) => Number(budget) > cur.second_approval_over || cur.second_approval_over === 0;

module.exports = { DEFAULTS, LIMITS, get, set, reset, check, needsSecondApproval };
