#!/usr/bin/env node
/**
 * Smoke test for a deployed DailyHustle API (staging or production).
 *   API_URL=https://host/api/v1 [SMOKE_API_KEY=dh_live_...] node scripts/smoke-test.js
 * Read-only: it never creates, pays or changes anything.
 * SMOKE_API_KEY is optional: an employer API key with campaigns:read only,
 * from a test employer account.
 */
const base = String(process.env.API_URL || "").replace(/\/$/, "");
if (!/^https?:\/\//.test(base)) {
  console.error("Set API_URL, e.g. https://daily-hustle-staging.onrender.com/api/v1");
  process.exit(2);
}
const results = [];
const check = async (name, fn) => {
  const t = Date.now();
  try {
    await fn();
    results.push([true, name, Date.now() - t]);
  } catch (e) {
    results.push([false, `${name}: ${e.message}`, Date.now() - t]);
  }
};
const get = async (path, headers = {}) => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(base + path, { headers, signal: ctrl.signal });
    let body = null;
    try { body = await res.json(); } catch { body = null; }
    return { status: res.status, body };
  } finally {
    clearTimeout(timer);
  }
};
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

(async () => {
  await check("API and database are up", async () => {
    const r = await get("/health/ping");
    expect(r.status === 200, `health returned ${r.status}`);
    const d = r.body && (r.body.data || r.body);
    expect(!d || !d.db || d.db === "up", `database is ${d && d.db}`);
  });
  await check("Logged-out requests are refused", async () => {
    const r = await get("/tasks/advertisers");
    expect([401, 403].includes(r.status), `expected 401/403, got ${r.status}`);
  });
  await check("Admin tools are refused without staff login", async () => {
    const r = await get("/admin/staff");
    expect([401, 403].includes(r.status), `expected 401/403, got ${r.status}`);
  });
  await check("Push alerts key answers", async () => {
    const r = await get("/push/key");
    expect(r.status === 200, `got ${r.status}`);
  });
  await check("Public terms page answers", async () => {
    const r = await get("/legal/terms");
    expect([200, 404].includes(r.status), `got ${r.status}`);
    if (r.status === 404) console.warn("  note: Terms of Service not published yet");
  });
  await check("A fake API key is refused", async () => {
    const r = await get("/api/campaigns", { "x-api-key": `dh_live_${"0".repeat(40)}` });
    expect(r.status === 401, `expected 401, got ${r.status}`);
  });
  if (process.env.SMOKE_API_KEY) {
    await check("Employer API works with the test key", async () => {
      const r = await get("/api/campaigns?limit=1", { "x-api-key": process.env.SMOKE_API_KEY });
      expect(r.status === 200, `got ${r.status}`);
    });
  }
  let failed = 0;
  for (const [ok, name, ms] of results) {
    if (!ok) failed++;
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}  (${ms} ms)`);
  }
  console.log(failed ? `\n${failed} check(s) failed.` : "\nAll checks passed.");
  process.exit(failed ? 1 : 0);
})();
