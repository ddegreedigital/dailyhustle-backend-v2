/**
 * Flags that keep a submission out of "Approve all clean".
 * Pure function so it is easy to test and the same rules run everywhere.
 */
const FAST_SECONDS = 20;

const norm = (src) => {
  if (src === null || typeof src === "undefined") return "";
  const v = typeof src === "string" ? src : JSON.stringify(src);
  return v.trim().toLowerCase();
};

/**
 * @param {Array} proofs pending submissions of ONE campaign, plus any other
 *   submissions of that campaign to compare against (approved ones included)
 * @returns {Map<string,string[]>} submission id → reasons (empty = clean)
 */
const flagSubmissions = (proofs) => {
  const bySrc = new Map();
  const byAccount = new Map();
  for (const p of proofs) {
    const s = norm(p.src);
    if (s) bySrc.set(s, [...(bySrc.get(s) || []), { id: String(p._id), user: String(p.user_id) }]);
    if (p.account_number) {
      const a = String(p.account_number).replace(/\D/g, "");
      if (a) byAccount.set(a, new Set([...(byAccount.get(a) || []), String(p.user_id)]));
    }
  }
  const out = new Map();
  for (const p of proofs) {
    const reasons = [];
    const s = norm(p.src);
    if (s) {
      // Repeatable tasks (Special Tasks): a worker sends many entries, so the
      // same proof twice from the same worker is caught too.
      const twins = bySrc.get(s).filter((x) => x.id !== String(p._id));
      if (twins.some((x) => x.user !== String(p.user_id))) reasons.push("Same proof as another worker");
      if (twins.some((x) => x.user === String(p.user_id))) reasons.push("Same proof sent twice by this worker");
    }
    if (p.account_number) {
      const a = String(p.account_number).replace(/\D/g, "");
      if (a && byAccount.get(a).size > 1) reasons.push("Same bank account as another worker");
    }
    if (p.date_submitted && p.createdAt) {
      const secs = (new Date(p.date_submitted).getTime() - new Date(p.createdAt).getTime()) / 1000;
      if (secs >= 0 && secs < FAST_SECONDS) reasons.push("Sent very fast after starting");
    }
    if (p.spot_check) reasons.push("Picked for a spot check");
    out.set(String(p._id), reasons);
  }
  return out;
};

module.exports = { flagSubmissions, FAST_SECONDS };
