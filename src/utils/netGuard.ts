/**
 * Outbound requests to addresses we don't control (employer webhooks, image
 * checks) must never reach our own network: https only, no internal or
 * private addresses (checked after DNS lookup), no redirects, short timeouts.
 */
const dns = require("dns").promises;
const net = require("net");

const privateV4 = (ip) => {
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
};
const privateV6 = (ip) => {
  const x = ip.toLowerCase();
  return x === "::1" || x === "::" || x.startsWith("fc") || x.startsWith("fd") || x.startsWith("fe80") || x.startsWith("::ffff:127.") || x.startsWith("::ffff:10.") || x.startsWith("::ffff:192.168.");
};
const isPrivate = (ip) => (net.isIPv4(ip) ? privateV4(ip) : privateV6(ip));

/** Throws a plain-language Error if the URL isn't safe to call. */
const assertPublicHttps = async (raw) => {
  let u;
  try { u = new URL(String(raw)); } catch { throw new Error("That isn't a valid web address."); }
  if (u.protocol !== "https:") throw new Error("Use an https:// address.");
  if (u.username || u.password) throw new Error("Don't put a username or password in the address.");
  if (u.port && !["443", "8443"].includes(u.port)) throw new Error("Use the standard https port.");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(host)) throw new Error("That address isn't reachable from the internet.");
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivate(a.address))) throw new Error("That address isn't reachable from the internet.");
  return u;
};

/** fetch with the guard, no redirects and a timeout. */
const safeFetch = async (url, opts = {}, ms = 10000) => {
  await assertPublicHttps(url);
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, redirect: "manual", signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
};

module.exports = { assertPublicHttps, safeFetch, isPrivate };
