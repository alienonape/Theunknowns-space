const CAS_SCRIPT = `
local cur = redis.call('GET', KEYS[1])
local expected = ARGV[1]
local nxt = ARGV[2]
local pay = ARGV[3]
if cur == false then
  if expected ~= '0' then return 0 end
else
  if cur ~= expected then return 0 end
end
redis.call('SET', KEYS[1], nxt, 'EX', '86400')
if string.sub(pay, 1, 4) == 'set:' then
  redis.call('SET', KEYS[2], string.sub(pay, 5), 'EX', '86400')
elseif pay == 'clear' then
  redis.call('DEL', KEYS[2])
end
return 1
`.trim();

export function kvConfig() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "";
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "";
  if (url && token) return { url: url.replace(/\/$/, ""), token };
  return null;
}

/**
 * Upstash key namespace. Production is always "unknowns"; Vercel PREVIEW deployments are always "unknowns-preview",
 * hard-wired here (no env var can move preview onto production keys or vice versa). Never "mr" (Mud Run).
 * Local dev/tests: "unknowns" unless UNKNOWNS_KEY_NS names another "unknowns-*" namespace.
 */
export function keyNs() {
  const env = process.env.VERCEL_ENV;
  if (env === "production") return "unknowns";
  if (env === "preview") return "unknowns-preview";
  const o = process.env.UNKNOWNS_KEY_NS;
  return o && /^unknowns(-[a-z0-9]+)?$/.test(o) ? o : "unknowns";
}

export function assertStoreReady() {
  if (kvConfig()) return "kv";
  if (process.env.VERCEL_ENV === "production") {
    const err = new Error(
      "Production replay protection needs KV_REST_API_URL and KV_REST_API_TOKEN, or UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN.",
    );
    err.code = "STORE_REQUIRED";
    throw err;
  }
  return "stateless";
}

function epochKey(runId) {
  return `${keyNs()}:run:${runId}`;
}

function payKey(runId) {
  return `${keyNs()}:run:${runId}:pay`;
}

function storeDown(cause) {
  const err = new Error("Run store unavailable. Replay protection could not be checked.");
  err.code = "STORE_DOWN";
  err.cause = cause;
  return err;
}

/** Raw Upstash REST command (shared by admin-store's KV backend). */
export async function kvCommand(args) {
  return await command(args);
}

async function command(args) {
  const cfg = kvConfig();
  if (!cfg) throw storeDown(new Error("missing kv config"));
  let response;
  try {
    response = await fetch(cfg.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
    });
  } catch (cause) {
    throw storeDown(cause);
  }
  if (!response.ok) throw storeDown(new Error(`store ${response.status}`));
  const payload = await response.json();
  if (payload.error) throw storeDown(new Error(String(payload.error)));
  return payload.result;
}

export async function readEpoch(runId) {
  const value = await command(["GET", epochKey(runId)]);
  if (value == null) return 0;
  return Number(value);
}

export async function readPayment(runId) {
  const value = await command(["GET", payKey(runId)]);
  return value == null ? "" : String(value);
}

export async function casRun(runId, expected, next, pay = "") {
  const result = await command([
    "EVAL",
    CAS_SCRIPT,
    2,
    epochKey(runId),
    payKey(runId),
    String(expected),
    String(next),
    pay || "",
  ]);
  return result === 1 || result === "1";
}

/* ---- one-time markers (quotes, payment tx hashes, holder token claims) ---- */
const memMarks = new Map();

/**
 * Atomically mark `key` as used. Returns true the first time, false if it was already used.
 * With KV this is shared across all functions (SET NX). Without KV (local / preview) it is
 * per-instance memory only, which is a preview limitation, the same as the stateless run chain.
 */
export async function markOnce(key, ttlSec = 0) {
  const k = `${keyNs()}:once:${key}`;
  if (kvConfig()) {
    const args = ttlSec > 0 ? ["SET", k, "1", "NX", "EX", String(ttlSec)] : ["SET", k, "1", "NX"];
    const result = await command(args);
    return result === "OK";
  }
  assertStoreReady();
  const now = Date.now();
  const exp = memMarks.get(k);
  if (exp !== undefined && (exp === 0 || exp > now)) return false;
  memMarks.set(k, ttlSec > 0 ? now + ttlSec * 1000 : 0);
  return true;
}

export async function isMarked(key) {
  const k = `${keyNs()}:once:${key}`;
  if (kvConfig()) return (await command(["GET", k])) != null;
  const exp = memMarks.get(k);
  return exp !== undefined && (exp === 0 || exp > Date.now());
}

/** Remove a one-time marker (used to hand back a claim that granted nothing, e.g. list cap reached). */
export async function unmark(key) {
  const k = `${keyNs()}:once:${key}`;
  if (kvConfig()) return void (await command(["DEL", k]));
  memMarks.delete(k);
}

const memCounters = new Map();
/** Atomic counter add (KV INCRBY; per-instance memory without KV, preview only). Returns the new value. */
export async function addCounter(key, n, { ttlSec = 0 } = {}) {
  const k = `${keyNs()}:count:${key}`;
  if (kvConfig()) {
    const v = Number(await command(["INCRBY", k, String(Math.trunc(n))]));
    // windowed counters (rate limits, daily stats): set the expiry once, when this call created the key
    if (ttlSec > 0 && v === Math.trunc(n)) await command(["EXPIRE", k, String(Math.trunc(ttlSec))]).catch(() => {});
    return v;
  }
  assertStoreReady();
  const v = (memCounters.get(k) || 0) + Math.trunc(n);
  memCounters.set(k, v);
  return v;
}

/* Capped counter: one atomic check-and-add on the server (no read-then-write race between functions).
   Returns the new value, -1 if the add would pass `cap` (nothing changed), -2 if the counter was never seeded. */
const CAP_LUA = `-- unknowns:capadd v1
local v = redis.call('GET', KEYS[1])
if not v then return -2 end
local n = tonumber(ARGV[1])
if n > 0 and tonumber(v) + n > tonumber(ARGV[2]) then return -1 end
return redis.call('INCRBY', KEYS[1], n)`;
export async function addCounterCapped(key, n, cap) {
  const k = `${keyNs()}:count:${key}`;
  if (kvConfig()) return Number(await command(["EVAL", CAP_LUA, "1", k, String(Math.trunc(n)), String(Math.trunc(cap))]));
  assertStoreReady();
  if (!memCounters.has(k)) return -2;
  const v = memCounters.get(k);
  if (n > 0 && v + n > cap) return -1;
  memCounters.set(k, v + Math.trunc(n));
  return v + Math.trunc(n);
}
/** Seed a counter once (SET NX). Returns true if this call created it. */
export async function seedCounter(key, value) {
  const k = `${keyNs()}:count:${key}`;
  if (kvConfig()) return (await command(["SET", k, String(Math.trunc(value)), "NX"])) != null;
  if (memCounters.has(k)) return false;
  memCounters.set(k, Math.trunc(value));
  return true;
}
export async function hasCounter(key) {
  const k = `${keyNs()}:count:${key}`;
  if (kvConfig()) return (await command(["GET", k])) != null;
  return memCounters.has(k);
}

export async function readCounter(key) {
  const k = `${keyNs()}:count:${key}`;
  if (kvConfig()) return Number((await command(["GET", k])) || 0);
  return memCounters.get(k) || 0;
}

export function _resetMemMarks() {
  memCounters.clear();
  memMarks.clear();
}
