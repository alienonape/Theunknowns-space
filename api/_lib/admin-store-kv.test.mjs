// Admin store on Upstash KV (production backend): keys stay under "unknowns:", putOnce is one-time, prefixes list,
// short-lived keys get a TTL and no index, and the holder snapshot → claim-once flow works end to end on it.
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
const store = await import("./admin-store.mjs");

test("KV is chosen over Blob when both are configured; ADMIN_STORE=blob forces Blob", () => {
  assert.equal(store.storeKind(), "kv");
  process.env.ADMIN_STORE = "blob";
  assert.equal(store.storeKind(), "blob");
  delete process.env.ADMIN_STORE;
});

test("KV backend: get/put/putOnce/del/list, all keys under unknowns:", async () => {
  await store.putJSON("lists/a.json", { n: 1 });
  assert.deepEqual(await store.getJSON("lists/a.json"), { n: 1 });
  assert.equal(await store.putOnce("ledger/0xw/in/pay:1.json", { c: 1 }), true);
  assert.equal(await store.putOnce("ledger/0xw/in/pay:1.json", { c: 1 }), false, "one-time");
  await store.putOnce("ledger/0xw/out/000000001.json", { c: 1 });
  assert.deepEqual(await store.listKeys("ledger/0xw/in/"), ["ledger/0xw/in/pay:1.json"]);
  assert.deepEqual(await store.listKeys("ledger/"), ["ledger/0xw/in/pay:1.json", "ledger/0xw/out/000000001.json"]);
  assert.equal((await store.listJSON("ledger/0xw/in/"))[0].value.c, 1);
  await store.delKey("lists/a.json");
  assert.equal(await store.getJSON("lists/a.json"), null);
  assert.deepEqual(await store.listKeys("lists/"), []);
  for (const k of db.keys()) assert.match(k, /^unknowns:/, "never outside unknowns:");
  assert.equal(await store.getJSON("missing.json"), null);
});

test("KV backend: short-lived keys expire and are not indexed", async () => {
  assert.equal(await store.putOnce("gate/nonces/abc.json", { w: 1 }), true);
  assert.equal(ttl.get("unknowns:admin:gate/nonces/abc.json"), 7 * 86400);
  assert.equal(db.has("unknowns:adminidx:gate/nonces/"), false);
  assert.equal(await store.putOnce("gate/nonces/abc.json", { w: 1 }), false);
});

test("KV backend: holder snapshot claim pays once per snapshot address; others get nothing", async () => {
  const { _setSnapshot } = await import("./holders-core.mjs");
  const { holderStatus, holderClaim } = await import("./holders-core.mjs");
  const { creditBalanceOf, ledgerCredit } = await import("./ledger-core.mjs");
  const A = "0x" + "a1".repeat(20);
  _setSnapshot(undefined);
  await store.putJSON("snapshot/holder-snapshot.json", { block: 54469015, takenAt: "x", holders: { [A]: 3 } });
  const noFetch = async () => { throw new Error("no rpc"); };
  const st = await holderStatus({ wallet: A }, { fetchImpl: noFetch });
  assert.equal(st.body.ready, true);
  assert.equal(st.body.claimable, 3);
  const c1 = await holderClaim({ wallet: A }, { fetchImpl: noFetch });
  assert.equal(c1.status, 200);
  assert.equal(c1.body.credits, 3);
  const c2 = await holderClaim({ wallet: A }, { fetchImpl: noFetch });
  assert.equal(c2.body.credits, 0);
  const other = "0x" + "b2".repeat(20);
  assert.equal((await holderStatus({ wallet: other }, { fetchImpl: noFetch })).body.claimable, 0);
  assert.equal((await holderClaim({ wallet: other }, { fetchImpl: noFetch })).status, 404);
  await ledgerCredit(A, 3, { ref: "claim:test", source: "claim" });
  await ledgerCredit(A, 3, { ref: "claim:test", source: "claim" });
  assert.equal(await creditBalanceOf(A), 3, "ledger credit is once per ref on KV");
});
