/**
 * Airtime, data, electricity and cable TV through VTpass.
 *
 * Switched off until VTPASS_API_KEY, VTPASS_SECRET_KEY and VTPASS_PUBLIC_KEY
 * are set. VTPASS_BASE_URL defaults to the sandbox; set it to
 * https://vtpass.com/api for live payments once the contract is signed.
 */
const axios = require("axios");

const BASE = () => process.env.VTPASS_BASE_URL || "https://sandbox.vtpass.com/api";
const enabled = () => Boolean(process.env.VTPASS_API_KEY && process.env.VTPASS_SECRET_KEY);

const SERVICE = {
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
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}` + Math.random().toString(36).slice(2, 10);
};

async function pay({ kind, provider, amount, phone, billersCode, variationCode }) {
  const serviceID = SERVICE[kind] && SERVICE[kind][provider];
  if (!serviceID) throw new Error("Unknown provider");
  const body: { request_id: string; serviceID: string; amount: number; phone: string; billersCode?: string; variation_code?: string } = { request_id: requestId(), serviceID, amount: Math.round(amount), phone };
  if (billersCode) body.billersCode = billersCode;
  if (variationCode) body.variation_code = variationCode;
  if (kind === "electricity") body.variation_code = "prepaid";
  const res = await axios.post(`${BASE()}/pay`, body, {
    headers: { "api-key": process.env.VTPASS_API_KEY, "secret-key": process.env.VTPASS_SECRET_KEY },
    timeout: 30000,
  });
  const data = res.data || {};
  const ok = data.code === "000" && data.content && data.content.transactions && data.content.transactions.status !== "failed";
  return {
    ok,
    request_id: body.request_id,
    provider_reference: data.content && data.content.transactions && data.content.transactions.transactionId,
    token: data.purchased_code || data.token || null,
    message: data.response_description || "",
  };
}

module.exports = { enabled, pay, SERVICE };
