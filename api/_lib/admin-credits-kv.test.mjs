// /nimda credit monitoring on the Upstash KV backend: batched reads (no per-row calls), unknowns: keys only.
import test from "node:test";
import assert from "node:assert/strict";

const db = new Map(); // key -> string | Set
const ttl = new Map();
const seen = [];
function run([cmd, ...a]) {
  seen.push([cmd, ...a].slice(0, 3).join(" "));
  switch (String(cmd).toUpperCase()) {
    case "GET": return db.has(a[0]) && typeof db.get(a[0]) === "string" ? db.get(a[0]) : null;
    case "MGET": return a.map((k) => (db.has(k) && typeof db.get(k) === "string" ? db.get(k) : null));
    case "SET": {
      const [k, v, ...o] = a; const nx = o.includes("NX");
      if (nx && db.has(k)) return null;
      db.set(k, v); const ex = o.indexOf("EX"); if (ex >= 0) ttl.set(k, Number(o[ex + 1])); return "OK";
    }
    case "DEL": return db.delete(a[0]) ? 1 : 0;
    case "SADD": { const s = db.get(a[0]) || new Set(); s.add(a[1]); db.set(a[0], s); return 1; }
    case "SREM": { const s = db.get(a[0]); if (s) s.delete(a[1]); return 1; }
    case "SMEMBERS": return [...(db.get(a[0]) || [])];
    case "EVAL": {
      const n = Number(a[1]); const keys = a.slice(2, 2 + n); const [text, t, once, key] = a.slice(2 + n);
      if (!String(a[0]).includes("SADD")) throw new Error("unexpected script");
      const r = run(["SET", keys[0], text, ...(once === "1" ? ["NX"] : []), ...(Number(t) > 0 ? ["EX", t] : [])]);
      if (!r) return 0;
      for (const k of keys.slice(1)) run(["SADD", k, key]);
      return 1;
    }
    default: throw new Error("unsupported " + cmd);
  }
}
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).startsWith("https://kv.test")) return { ok: true, json: async () => ({ result: run(JSON.parse(init.body)) }) };
  return realFetch(url, init);
};
process.env.KV_REST_API_URL = "https://kv.test";
process.env.KV_REST_API_TOKEN = "t";
process.env.BLOB_READ_WRITE_TOKEN = "blob-should-not-be-used";
const { ledgerCredit, ledgerDebit, creditBalanceOf } = await import("./ledger-core.mjs");
const { putJSON } = await import("./admin-store.mjs");
const { balancesFor } = await import("./admin-credits.mjs");

test("balancesFor on KV: same command count for 3 or 40 wallets, matches per-wallet balance, unknowns: keys only", async () => {
  const ws = Array.from({ length: 40 }, (_, i) => "0x" + String(i + 1).padStart(40, "a"));
  for (const [i, w] of ws.entries()) {
    await ledgerCredit(w, 5 + i, { ref: `p${i}`, source: "purchase" });
    if (i % 2) await ledgerDebit(w, 2, { ref: `r${i}` });
    if (i % 5 === 0) await putJSON(`grants/${w}/g${i}.json`, { id: `g${i}`, address: w, credits: 3, reason: "t", at: 1 });
  }
  const count = async (list) => { seen.length = 0; const r = await balancesFor(list); return { r, n: seen.length, cmds: [...seen] }; };
  const small = await count(ws.slice(0, 3));
  const big = await count(ws);
  assert.ok(big.n <= small.n, `batched: ${small.n} vs ${big.n}`);
  assert.ok(big.n <= 5, `few commands: ${big.cmds.join(" | ")}`);
  for (const c of big.cmds) assert.match(c.split(" ")[1] || "", /^unknowns(-preview)?:/);
  for (const w of ws) assert.equal(big.r[w].coins, await creditBalanceOf(w));
  assert.equal(big.r[ws[0]].pending, 3);
  assert.equal(big.r[ws[1]].pending, 0);
});
