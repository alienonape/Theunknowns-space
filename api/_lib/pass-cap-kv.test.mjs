/* Play-won pass cap on the Upstash path: the capped add is ONE EVAL on unknowns:count:passes-won (atomic on the server),
   the seed is SET NX, and concurrent grants through the async REST calls stop exactly at the cap. Only unknowns: keys. */
import { test } from "node:test";
import assert from "node:assert/strict";

const db = new Map();
const keysSeen = new Set();
let evals = 0;
function run([cmd, ...a]) {
  const c = String(cmd).toUpperCase();
  if (c !== "EVAL") keysSeen.add(String(a[0]));
  switch (c) {
    case "GET": return db.has(a[0]) ? db.get(a[0]) : null;
    case "SET": { const [k, v, ...o] = a; if (o.includes("NX") && db.has(k)) return null; db.set(k, String(v)); return "OK"; }
    case "INCRBY": { const v = Number(db.get(a[0]) || 0) + Number(a[1]); db.set(a[0], String(v)); return v; }
    case "EVAL": {
      const [script, nk, key, nArg, cap] = a;
      assert.match(String(script), /unknowns:capadd v1/);
      assert.equal(nk, "1");
      keysSeen.add(key); evals++;
      // the Lua body, run atomically (no await inside, like Redis)
      if (!db.has(key)) return -2;
      if (Number(nArg) > 0 && Number(db.get(key)) + Number(nArg) > Number(cap)) return -1;
      return run(["INCRBY", key, nArg]);
    }
    default: throw new Error("unsupported " + c);
  }
}
globalThis.fetch = async (url, init) => {
  await new Promise((r) => setTimeout(r, Math.random() * 3)); // interleave like real network calls
  return { ok: true, json: async () => ({ result: run(JSON.parse(init.body)) }) };
};
process.env.KV_REST_API_URL = "https://kv.test";
process.env.KV_REST_API_TOKEN = "t";
delete process.env.VERCEL_ENV;
const { addCounterCapped, seedCounter, readCounter } = await import("./run-store.mjs");

test("KV: unseeded -> -2; SET NX seed once; 200 concurrent adds with 25 left -> exactly 25 succeed", async () => {
  assert.equal(await addCounterCapped("passes-won", 1, 3000), -2);
  assert.equal(await seedCounter("passes-won", 2975), true);
  assert.equal(await seedCounter("passes-won", 0), false, "seed never overwrites");
  const rs = await Promise.all(Array.from({ length: 200 }, () => addCounterCapped("passes-won", 1, 3000)));
  assert.equal(rs.filter((v) => v > 0).length, 25);
  assert.equal(rs.filter((v) => v === -1).length, 175);
  assert.equal(new Set(rs.filter((v) => v > 0)).size, 25, "every success got a distinct number");
  assert.equal(await readCounter("passes-won"), 3000);
  assert.ok(evals >= 200);
  for (const k of keysSeen) assert.match(k, /^unknowns:count:/, `only unknowns: keys (${k})`);
});

test("KV: reserved counter (unknowns:count:passes-reserved) takes whole quantities atomically at the 333 boundary", async () => {
  assert.equal(await seedCounter("passes-reserved", 328), true);
  const rs = await Promise.all(Array.from({ length: 6 }, () => addCounterCapped("passes-reserved", 2, 333)));
  assert.equal(rs.filter((v) => v > 0).length, 2);
  assert.equal(await readCounter("passes-reserved"), 332);
  assert.equal(await addCounterCapped("passes-reserved", 2, 333), -1);
  assert.equal(await addCounterCapped("passes-reserved", 1, 333), 333);
  assert.equal(await readCounter("passes-won"), 3000, "play counter untouched");
  for (const k of keysSeen) assert.match(k, /^unknowns:count:/, `only unknowns: keys (${k})`);
});
