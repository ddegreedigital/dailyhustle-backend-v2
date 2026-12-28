/**
 * Worker incentives DailyHustle pays from its own money (its 15% fee), set by
 * staff on the Prices page. Held in memory; loaded with the price list.
 *
 * The defaults are sized so incentives stay a fixed share of the fee a worker
 * earns DailyHustle (see the unit economics doc, D-DEGREE/DAILYHUSTLE/2026/UE-01):
 * - referral_pct: % of each approved payout to the person who invited the
 *   worker, for referral_days after the friend joins, up to referral_cap per
 *   friend. Referrals made before these rules keep their old terms (5%, no cap).
 * - link_reward: flat reward for sharing a bank app download Special Task link.
 * - welcome_bonus: paid once, after the worker's first welcome_after approved
 *   tasks and only once their ID is approved (not at sign-up: sign-up bonuses
 *   attract fake accounts). 0 turns it off.
 * - bonus_tiers: the earning bonus a worker can pick once: reach `amount` in
 *   approved earnings and get `pct`% of it.
 * - promo_cap_pct: welcome and earning bonuses stop for the rest of the
 *   month once they and referral rewards reach this % of the last 30 days'
 *   fees. Referral rewards already promised are always paid. 0 = no cap.
 */
interface BonusTier {
  amount: number;
  pct: number;
}

interface IncentiveConfig {
  referral_pct: number;
  referral_days: number;
  referral_cap: number;
  link_reward: number;
  welcome_bonus: number;
  welcome_after: number;
  promo_cap_pct: number;
  bonus_tiers: BonusTier[];
}

type LimitKey =
  | "referral_pct"
  | "referral_days"
  | "referral_cap"
  | "link_reward"
  | "welcome_bonus"
  | "welcome_after"
  | "promo_cap_pct";

const DEFAULT_TIERS: BonusTier[] = [
  { amount: 5000, pct: 2 },
  { amount: 20000, pct: 2.5 },
  { amount: 50000, pct: 3 },
];

const DEFAULTS: IncentiveConfig = {
  referral_pct: 2,
  referral_days: 90,
  referral_cap: 2000,
  link_reward: 75,
  welcome_bonus: 100,
  welcome_after: 3,
  promo_cap_pct: 20,
  bonus_tiers: DEFAULT_TIERS,
};

const LIMITS: Record<LimitKey, [number, number, string]> = {
  referral_pct: [0, 10, "Referral reward %"],
  referral_days: [0, 3650, "Days a referral earns"],
  referral_cap: [0, 1000000, "Referral cap per friend (₦)"],
  link_reward: [0, 10000, "Task link reward (₦)"],
  welcome_bonus: [0, 10000, "Welcome bonus (₦)"],
  welcome_after: [1, 50, "Approved tasks before the welcome bonus"],
  promo_cap_pct: [0, 100, "Monthly incentive cap (% of fees)"],
};

// Referrals made before these rules: what was promised then.
const LEGACY_REFERRAL = { pct: 5, cap: 0, days: 0 };
let cur: IncentiveConfig = JSON.parse(JSON.stringify(DEFAULTS)) as IncentiveConfig;

const get = (): IncentiveConfig => JSON.parse(JSON.stringify(cur)) as IncentiveConfig;

const cleanTiers = (t: unknown): BonusTier[] => (Array.isArray(t) ? t : [])
  .map((x) => {
    const row = (x && typeof x === "object" ? x : {}) as { amount?: unknown; pct?: unknown };
    return {
      amount: Math.round(Number(row.amount)),
      pct: Math.round(Number(row.pct) * 10) / 10,
    };
  })
  .filter((x) => x.amount >= 100 && x.amount <= 1000000 && x.pct > 0 && x.pct <= 20)
  .sort((a, b) => a.amount - b.amount)
  .slice(0, 6);

const set = (v: Partial<Record<keyof IncentiveConfig, unknown>> = {}): IncentiveConfig => {
  for (const k of Object.keys(LIMITS) as LimitKey[]) {
    const raw = v[k];
    const n = Number(raw);
    if (raw !== null && typeof raw !== "undefined" && raw !== "" && Number.isFinite(n)) cur[k] = n;
  }
  if (Array.isArray(v.bonus_tiers) && cleanTiers(v.bonus_tiers).length) cur.bonus_tiers = cleanTiers(v.bonus_tiers);
  return get();
};

const reset = (): void => { cur = JSON.parse(JSON.stringify(DEFAULTS)) as IncentiveConfig; };

const check = (k: LimitKey, v: unknown): number => {
  const [lo, hi, label] = LIMITS[k];
  const n = Number(v);
  if (!(Number.isFinite(n) && n >= lo && n <= hi)) throw `${label} must be from ${lo.toLocaleString("en-NG")} to ${hi.toLocaleString("en-NG")}.`;
  return Math.round(n * 10) / 10;
};

/** The terms a new referral gets now. */
const referralTerms = () => ({ pct: cur.referral_pct, cap: cur.referral_cap, days: cur.referral_days, set_at: new Date() });

module.exports = { DEFAULTS, LIMITS, LEGACY_REFERRAL, get, set, reset, check, cleanTiers, referralTerms };
