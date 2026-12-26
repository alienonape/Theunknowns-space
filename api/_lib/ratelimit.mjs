/**
 * Fixed-window rate limits per wallet, per IP and per device id (x-device-id header, a random id the browser keeps).
 * Limits come from shared/gate-config.mjs. Counters use run-store addCounter: global with KV/Upstash,
 * per serverless instance without it (preview has no KV, so preview limits are per instance).
 */
import { createHash } from "node:crypto";
import { addCounter, readCounter } from "./run-store.mjs";
import { GATE } from "../../shared/gate-config.mjs";

const h = (s) => createHash("sha256").update(String(s)).digest("hex").slice(0, 24);

export function clientInfo(headers = {}) {
  const get = (k) => String(headers[k] ?? headers[k.toLowerCase()] ?? "");
  const fwd = get("x-forwarded-for").split(",")[0].trim();
  const ip = fwd || get("x-real-ip") || "unknown";
  const device = get("x-device-id").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "";
  return { ip, device };
}

/**
 * Actions limited in instance memory only (no Upstash command). Each is already bounded by something harder than a
 * counter, so a per-server-instance limit is enough:
 *  - check: read-only ("has this run crossed the ticket line yet"), needs a signed run token; one call every 2.5 s
 *    per live run made it the single biggest Upstash cost.
 *  - start: every run start debits a paid credit first.
 *  - score / continue: need a signed run token from a paid start (+ the per-run epoch check in the store).
 *  - quote: only signs a price; nothing is stored.  pay: verify reads the chain and each tx is credited once.
 * Sign-in (auth), claims, awards, transfers and Mint Pass redeems keep the shared Upstash counters.
 */
const MEMORY_ONLY = new Set(["check", "start", "score", "continue", "quote", "pay"]);
const mem = new Map();
function memCount(key, windowSec, now) {
  if (mem.size > 50_000) for (const [k, v] of mem) if (v.exp <= now) mem.delete(k);
  const e = mem.get(key);
  if (!e || e.exp <= now) { mem.set(key, { n: 1, exp: now + windowSec * 1000 }); return 1; }
  e.n += 1;
  return e.n;
}

/** Returns null when allowed, or { status:429, body } when any dimension is over its limit. */
export async function rateLimit(action, { wallet = "", ip = "", device = "" } = {}, now = Date.now()) {
  if (process.env.RATE_LIMITS === "off") return null;
  const rules = GATE.rateLimits[action];
  if (!rules) return null;
  const dims = { wallet: String(wallet).toLowerCase(), ip, device };
  for (const [dim, rule] of Object.entries(rules)) {
    const id = dims[dim];
    if (!id || id === "unknown") continue;
    const [max, windowSec] = rule;
    const bucket = Math.floor(now / (windowSec * 1000));
    const key = `rl:${action}:${dim}:${h(id)}:${bucket}`;
    // read-only, high-frequency actions (mid-run ticket check) count per server instance: no Upstash command
    const count = MEMORY_ONLY.has(action) ? memCount(key, windowSec, now) : await addCounter(key, 1, { ttlSec: windowSec + 60 });
    if (count > max) {
      const retryAfter = Math.ceil(((bucket + 1) * windowSec * 1000 - now) / 1000);
      return { status: 429, body: { error: "Too many requests. Slow down and try again soon.", reason: "rate-limit", action, retryAfter } };
    }
  }
  return null;
}

/**
 * Failure-only limits (sign-in): checkFailLimit reads the counters without adding to them, so normal tries, refreshes and
 * human-check retries never use up a player's tries. Only noteFailure (a bad signature) adds one.
 */
function failKeys(action, { wallet = "", ip = "", device = "" } = {}, now = Date.now()) {
  const rules = GATE.rateLimits[action];
  if (!rules) return [];
  const dims = { wallet: String(wallet).toLowerCase(), ip, device };
  const out = [];
  for (const [dim, rule] of Object.entries(rules)) {
    const id = dims[dim];
    if (!id || id === "unknown") continue;
    const [max, windowSec] = rule;
    const bucket = Math.floor(now / (windowSec * 1000));
    out.push({ key: `rl:${action}:${dim}:${h(id)}:${bucket}`, max, windowSec, retryAfter: Math.ceil(((bucket + 1) * windowSec * 1000 - now) / 1000) });
  }
  return out;
}

export async function checkFailLimit(action, dims = {}, now = Date.now()) {
  if (process.env.RATE_LIMITS === "off") return null;
  for (const k of failKeys(action, dims, now)) {
    if ((await readCounter(k.key)) >= k.max) {
      return { status: 429, body: { error: `Too many failed sign-ins. Try again in ${Math.max(1, Math.ceil(k.retryAfter / 60))} min.`, reason: "rate-limit", action, retryAfter: k.retryAfter } };
    }
  }
  return null;
}

export async function noteFailure(action, dims = {}, now = Date.now()) {
  if (process.env.RATE_LIMITS === "off") return;
  for (const k of failKeys(action, dims, now)) await addCounter(k.key, 1, { ttlSec: k.windowSec + 60 });
}
