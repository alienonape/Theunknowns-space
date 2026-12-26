/**
 * Durable JSON store for the claim system and the owner admin (lists, grants, claim markers, audit log, ledger).
 * Backends, in order: Upstash KV when configured (keys under "unknowns:admin:", plus "unknowns:adminidx:<dir>/" sets
 * so prefixes can be listed without SCAN) → Vercel Blob (private store, BLOB_READ_WRITE_TOKEN) → per-instance memory
 * (local dev and tests only). ADMIN_STORE=blob forces Blob. Keys are paths like "lists/xyz.json".
 * putOnce() is the one-time primitive: SET NX on KV, allowOverwrite=false on Blob.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { kvCommand, kvConfig, keyNs } from "./run-store.mjs";

const PREFIX = "unknowns-admin/";
/** "unknowns:admin:" on production, "unknowns-preview:admin:" on Vercel preview (see keyNs). */
const kvKey = () => `${keyNs()}:admin:`;
const kvIdx = () => `${keyNs()}:adminidx:`;
/** Short-lived keys (never listed): expire on KV instead of growing forever. */
const KV_TTL = [
  ["gate/nonces/", 7 * 86400],
  ["nonces/", 7 * 86400],
  ["sigs/", 30 * 86400],
  ["gate/xstate/", 86400],
  ["gate/xstate-used/", 7 * 86400],
  ["gate/xresult/", 86400],
  ["gate/history/", 7 * 86400],
  ["gate/revoked/", 2 * 86400], // sessions last 12 h (shared/gate-config.mjs)
  ["contpay/", 2 * 86400], // one marker per paid Continue offer; a run lives < 1 day
];
const ttlOf = (key) => (KV_TTL.find(([p]) => key.startsWith(p)) || [null, 0])[1];
/** Every ancestor directory of a key: "a/b/c.json" → ["a/", "a/b/"]. */
const dirsOf = (key) => {
  const parts = key.split("/").slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join("/") + "/");
};
/**
 * Index sets a new key is added to: its top-level dir (recursive listings like "ledger/", "passes/") and its own
 * parent dir (e.g. "ledger/<w>/out/"). Middle dirs are never listed, so they are not indexed (saves SADDs).
 */
const idxDirsOf = (key) => {
  const d = dirsOf(key);
  return d.length <= 1 ? d : [d[0], d[d.length - 1]];
};
// Upstash bills EVAL as 1 + every redis.call. Overwrites use SET … GET so the index SADDs run only for new keys.
const PUT_LUA = `
-- unknowns:put v2
local isNew
if ARGV[3] == '1' then
  local ok = redis.call('SET', KEYS[1], ARGV[1], 'NX')
  if not ok then return 0 end
  isNew = true
else
  local old = redis.call('SET', KEYS[1], ARGV[1], 'GET')
  isNew = (old == false)
end
if isNew then for i = 2, #KEYS do redis.call('SADD', KEYS[i], ARGV[4]) end end
return 1
`.trim();
async function kvPut(key, text, once) {
  const ttl = ttlOf(key);
  if (ttl) {
    // short-lived keys are never indexed: one plain SET (no script)
    const r = await kvCommand(["SET", kvKey() + key, text, ...(once ? ["NX"] : []), "EX", String(ttl)]);
    return r === "OK";
  }
  const idx = idxDirsOf(key).map((d) => kvIdx() + d);
  const r = await kvCommand(["EVAL", PUT_LUA, String(1 + idx.length), kvKey() + key, ...idx, text, "0", once ? "1" : "0", key]);
  return r === 1 || r === "1";
}

/* ---- per-request read cache (KV only): one MGET up front instead of many single GETs ---- */
const als = new AsyncLocalStorage();
/** Run fn with a request-scoped cache. Only keys loaded by prefetch() are served from it; own writes drop them. */
export function withReadCache(fn) {
  return als.run({ vals: new Map(), memo: new Map() }, fn);
}
/** Request-scoped memo (null outside withReadCache). */
export function requestMemo() {
  return als.getStore()?.memo || null;
}
/** Load many keys with ONE MGET into the request cache (no-op outside withReadCache or off KV). */
export async function prefetch(keys) {
  const c = als.getStore();
  if (!c || storeKind() !== "kv") return;
  const miss = [...new Set(keys.filter(Boolean))].filter((k) => !c.vals.has(k));
  if (!miss.length) return;
  const vals = (await kvCommand(["MGET", ...miss.map((k) => kvKey() + k)])) || [];
  miss.forEach((k, i) => c.vals.set(k, vals[i] == null ? null : vals[i]));
}
const cached = (key) => {
  const c = als.getStore();
  return c && c.vals.has(key) ? { hit: true, text: c.vals.get(key) } : { hit: false };
};
const dropCached = (key) => als.getStore()?.vals.delete(key);
const mem = new Map();
let forceMemory = false;

export function _useMemoryStore(on = true) {
  forceMemory = on;
  mem.clear();
}

export function storeKind() {
  if (forceMemory) return "memory";
  const blobOk = !!(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
  if (process.env.ADMIN_STORE === "blob" && blobOk) return "blob";
  if (kvConfig()) return "kv";
  if (blobOk) return "blob";
  if (process.env.VERCEL_ENV === "production") {
    const e = new Error("Admin store needs Upstash KV or BLOB_READ_WRITE_TOKEN in production.");
    e.code = "STORE_REQUIRED";
    throw e;
  }
  return "memory";
}

let blobMod;
const blob = async () => (blobMod ||= await import("@vercel/blob"));

async function streamText(stream) {
  return await new Response(stream).text();
}

export async function getJSON(key) {
  const kind = storeKind();
  if (kind === "memory") return mem.has(key) ? JSON.parse(mem.get(key)) : null;
  if (kind === "kv") {
    const c = cached(key);
    const v = c.hit ? c.text : await kvCommand(["GET", kvKey() + key]);
    return v == null ? null : JSON.parse(v);
  }
  const { get } = await blob();
  try {
    const r = await get(PREFIX + key, { access: "private", useCache: false });
    if (!r || r.statusCode !== 200) return null;
    return JSON.parse(await streamText(r.stream));
  } catch (e) {
    if (/not\s*found/i.test(String(e?.name || e?.message))) return null;
    throw e;
  }
}

export async function putJSON(key, value) {
  const text = JSON.stringify(value);
  const kind = storeKind();
  if (kind === "memory") return void mem.set(key, text);
  if (kind === "kv") { dropCached(key); return void (await kvPut(key, text, false)); }
  const { put } = await blob();
  await put(PREFIX + key, text, { access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json", cacheControlMaxAge: 60 });
}

/** Write only if the key does not exist yet. Returns true if this call created it. */
export async function putOnce(key, value) {
  const text = JSON.stringify(value);
  const kind = storeKind();
  if (kind === "memory") {
    if (mem.has(key)) return false;
    mem.set(key, text);
    return true;
  }
  if (kind === "kv") { dropCached(key); return await kvPut(key, text, true); }
  const { put } = await blob();
  try {
    await put(PREFIX + key, text, { access: "private", addRandomSuffix: false, allowOverwrite: false, contentType: "application/json" });
    return true;
  } catch (e) {
    if (/exist|already|precondition|overwrite/i.test(String(e?.message || e))) return false;
    throw e;
  }
}

export async function delKey(key) {
  const kind = storeKind();
  if (kind === "memory") return void mem.delete(key);
  if (kind === "kv") {
    dropCached(key);
    await kvCommand(["DEL", kvKey() + key]);
    if (!ttlOf(key)) for (const d of idxDirsOf(key)) await kvCommand(["SREM", kvIdx() + d, key]);
    return;
  }
  const { del } = await blob();
  await del(PREFIX + key).catch(() => {});
}

/** Keys (without PREFIX) under a prefix, sorted. */
export async function listKeys(prefix) {
  const kind = storeKind();
  if (kind === "memory") return [...mem.keys()].filter((k) => k.startsWith(prefix)).sort();
  if (kind === "kv") {
    const dir = prefix.endsWith("/") ? prefix : prefix.slice(0, prefix.lastIndexOf("/") + 1);
    if (!dir) throw new Error("listKeys needs a directory prefix on KV.");
    const keys = (await kvCommand(["SMEMBERS", kvIdx() + dir])) || [];
    return keys.filter((k) => k.startsWith(prefix)).sort();
  }
  const { list } = await blob();
  const out = [];
  let cursor;
  do {
    const r = await list({ prefix: PREFIX + prefix, cursor, limit: 1000 });
    for (const b of r.blobs) out.push(b.pathname.slice(PREFIX.length));
    cursor = r.hasMore ? r.cursor : undefined;
  } while (cursor);
  return out.sort();
}

export async function listJSON(prefix) {
  const keys = await listKeys(prefix);
  if (storeKind() === "kv") return await getMany(keys); // MGET: 1 command per 500 rows instead of 1 per row
  const out = [];
  for (let i = 0; i < keys.length; i += 16) {
    const chunk = await Promise.all(keys.slice(i, i + 16).map(async (k) => ({ key: k, value: await getJSON(k) })));
    out.push(...chunk.filter((x) => x.value));
  }
  return out;
}

/** Read many keys at once (KV: MGET in chunks). Returns [{ key, value }] for keys that exist. Read-only. */
export async function getMany(keys) {
  const out = [];
  if (storeKind() === "kv") {
    for (let i = 0; i < keys.length; i += 500) {
      const chunk = keys.slice(i, i + 500);
      const vals = (await kvCommand(["MGET", ...chunk.map((k) => kvKey() + k)])) || [];
      chunk.forEach((k, j) => {
        if (vals[j] == null) return;
        try { out.push({ key: k, value: JSON.parse(vals[j]) }); } catch { /* skip a bad row */ }
      });
    }
    return out;
  }
  for (let i = 0; i < keys.length; i += 16) {
    const chunk = await Promise.all(keys.slice(i, i + 16).map(async (k) => ({ key: k, value: await getJSON(k) })));
    out.push(...chunk.filter((x) => x.value));
  }
  return out;
}
