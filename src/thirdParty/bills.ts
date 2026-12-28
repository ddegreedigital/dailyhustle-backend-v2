/**
 * Airtime, data, electricity and cable TV through VTpass.
 *
 * Switched off until VTPASS_API_KEY, VTPASS_SECRET_KEY and VTPASS_PUBLIC_KEY
 * are set. VTPASS_BASE_URL defaults to the sandbox; set it to
 * https://vtpass.com/api for live payments once the contract is signed.
 */
const axios = require("axios");

interface BillTx {
  transactionId?: string;
  status?: string;
  commission?: number | string;
}

interface BillResponse {
  code?: string;
  content?: {
    transactions?: BillTx;
    variations?: Array<{ variation_code?: string; name?: string; variation_amount?: number | string }>;
    varations?: Array<{ variation_code?: string; name?: string; variation_amount?: number | string }>;
    balance?: number | string;
  };
  contents?: { balance?: number | string };
  purchased_code?: string;
  token?: string;
  response_description?: string;
}

interface BillError extends Error {
  unknown?: boolean;
  request_id?: string;
}

const BASE = () => process.env.VTPASS_BASE_URL || "https://sandbox.vtpass.com/api";
const enabled = () => Boolean(process.env.VTPASS_API_KEY && process.env.VTPASS_SECRET_KEY);

const SERVICE: Record<string, Record<string, string>> = {
  airtime: { MTN: "mtn", Airtel: "airtel", Glo: "glo", "9mobile": "etisalat" },
  data: { MTN: "mtn-data", Airtel: "airtel-data", Glo: "glo-data", "9mobile": "etisalat-data" },
  electricity: {
    "Ikeja Electric": "ikeja-electric", "Eko Electric": "eko-electric", "Abuja Electric": "abuja-electric",
    "Ibadan Electric": "ibadan-electric", "Enugu Electric": "enugu-electric", "Port Harcourt Electric": "portharcourt-electric",
    "Kano Electric": "kano-electric", "Kaduna Electric": "kaduna-electric", "Jos Electric": "jos-electric", "Benin Electric": "benin-electric",
  },
  tv: { DStv: "dstv", GOtv: "gotv", StarTimes: "startimes" },
};

/** VTpass wants a request id that starts with the Lagos date and time. */
const requestId = () => {
  const d = new Date(Date.now() + 60 * 60 * 1000); // UTC+1
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}` + Math.random().toString(36).slice(2, 10);
};

const HEAD = () => ({ "api-key": process.env.VTPASS_API_KEY, "secret-key": process.env.VTPASS_SECRET_KEY });
const readTx = (data: BillResponse = {}) => {
  const tx = (data.content && data.content.transactions) || {};
  const st = String(tx.status || "").toLowerCase();
  // 000 + delivered = done; 099 or pending/initiated = still processing;
  // anything else (or failed/reversed) = refused.
  const done = data.code === "000" && (st === "delivered" || st === "successful" || st === "");
  const pending = data.code === "099" || (data.code === "000" && ["pending", "initiated", "processing"].includes(st));
  return { done, pending, failed: !done && !pending, status: st, provider_reference: tx.transactionId };
};

/**
 * Pay a bill. The request id is made by the caller and saved first, so a
 * timeout can be checked later with requery() instead of guessed.
 * A network error is thrown with .unknown = true: the money may have gone.
 */
async function pay({ kind, provider, amount, phone, billersCode, variationCode, requestId: rid }: {
  kind: string; provider: string; amount: number; phone: string; billersCode?: string; variationCode?: string; requestId?: string;
}) {
  const serviceID = SERVICE[kind] && SERVICE[kind][provider];
  if (!serviceID) throw new Error("Unknown provider");
  const body: { request_id: string; serviceID: string; amount: number; phone: string; billersCode?: string; variation_code?: string; subscription_type?: string } = {
    request_id: rid || requestId(),
    serviceID,
    amount: Math.round(amount),
    phone,
  };
  if (billersCode) body.billersCode = billersCode;
  if (variationCode) body.variation_code = variationCode;
  if (kind === "electricity") body.variation_code = "prepaid";
  if (kind === "tv") body.subscription_type = "change";
  let res;
  try {
    res = await axios.post(`${BASE()}/pay`, body, { headers: HEAD(), timeout: 30000 });
  } catch (err) {
    const axiosErr = err as { response?: { status?: number } };
    const e: BillError = new Error(axiosErr.response ? `Provider error ${axiosErr.response.status}` : "No answer from the provider");
    // A 4xx answer is a clear refusal; no answer or a 5xx may still have gone through.
    e.unknown = !(axiosErr.response && axiosErr.response.status >= 400 && axiosErr.response.status < 500);
    e.request_id = body.request_id;
    throw e;
  }
  const data = (res.data || {}) as BillResponse;
  const r = readTx(data);
  const tx = (data.content && data.content.transactions) || {};
  return {
    ok: r.done || r.pending,
    pending: r.pending,
    // What the provider takes off the float is less than the price: the
    // difference is DailyHustle's commission.
    commission: Number(tx.commission) || 0,
    request_id: body.request_id,
    provider_reference: r.provider_reference,
    token: data.purchased_code || data.token || null,
    message: data.response_description || "",
  };
}

/** The prepaid balance (float) at the provider, cached for 5 minutes. */
let bal: { at: number; value: number } | null = null;
async function balance({ fresh = false } = {}) {
  if (!fresh && bal && Date.now() - bal.at < 300000) return bal.value;
  const res = await axios.get(`${BASE()}/balance`, { headers: { "api-key": process.env.VTPASS_API_KEY, "public-key": process.env.VTPASS_PUBLIC_KEY }, timeout: 15000 });
  const data = (res.data || {}) as BillResponse;
  const c = data.contents || data.content || {};
  const value = Number(c.balance) || 0;
  bal = { at: Date.now(), value };
  return value;
}

/** Ask the provider what happened to a payment. */
async function requery(request_id: string) {
  const res = await axios.post(`${BASE()}/requery`, { request_id }, { headers: HEAD(), timeout: 20000 });
  const data = (res.data || {}) as BillResponse;
  if (data.code === "015") return { done: false, pending: false, failed: true, not_found: true };
  const tx = (data.content && data.content.transactions) || {};
  return { ...readTx(data), token: data.purchased_code || data.token || null, commission: Number(tx.commission) || 0 };
}

/** The provider's own plans and prices (data bundles, TV packages), cached for an hour. */
const cache = new Map<string, { at: number; list: Array<{ code: string; name: string; amount: number }> }>();
async function variations(kind: string, provider: string) {
  const serviceID = SERVICE[kind] && SERVICE[kind][provider];
  if (!serviceID) return [];
  const hit = cache.get(serviceID);
  if (hit && Date.now() - hit.at < 3600000) return hit.list;
  const res = await axios.get(`${BASE()}/service-variations`, { params: { serviceID }, headers: HEAD(), timeout: 20000 });
  const c = ((res.data || {}) as BillResponse).content || {};
  const raw = c.variations || c.varations || [];
  const list = raw.map((v) => ({ code: v.variation_code || "", name: v.name || "", amount: Number(v.variation_amount) })).filter((v) => v.code && v.amount > 0);
  cache.set(serviceID, { at: Date.now(), list });
  return list;
}

module.exports = { enabled, pay, requery, variations, requestId, balance, SERVICE };
