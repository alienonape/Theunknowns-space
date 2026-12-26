process.env.GATE_MODE = "off";
import { test } from "node:test";
import assert from "node:assert/strict";
import { _useMemoryStore, getJSON, putJSON } from "./admin-store.mjs";
import { _resetMemMarks, readCounter } from "./run-store.mjs";
import { _resetPassNoBackfill, awardMintPass, backfillPassNumbers, lastPassNo } from "./passes-core.mjs";

const A = "0x" + "a".repeat(40), B = "0x" + "b".repeat(40), C = "0x" + "c".repeat(40);
async function legacy(w, ats) {
  ats.forEach((at, i) => putJSON(`passes/${w}/n/${i + 1}.json`, { wallet: w, n: i + 1, source: "tickets", at }));
  await putJSON(`passes/${w}.json`, { wallet: w, count: ats.length, source: "tickets", at: ats[ats.length - 1] });
}

test("backfill numbers old passes in grant order, moves the counter past them, and is idempotent", async () => {
  _useMemoryStore(true); _resetMemMarks(); _resetPassNoBackfill();
  await legacy(A, [300, 500]);
  await legacy(B, [100]);
  await legacy(C, [400]);
  const dry = await backfillPassNumbers({ dryRun: true });
  assert.equal(dry.toNumber, 4);
  assert.deepEqual(dry.wouldAssign, [1, 4]);
  assert.equal(await readCounter("mintpass-no"), 0, "dry run writes nothing");
  assert.equal((await getJSON(`passes/${B}/n/1.json`)).no, undefined);
  const r = await backfillPassNumbers({ dryRun: false });
  assert.deepEqual(r.applied.range, [1, 4]);
  // order by grant time: B@100=1, A#1@300=2, C@400=3, A#2@500=4
  assert.equal((await getJSON(`passes/${B}/n/1.json`)).no, 1);
  assert.equal((await getJSON(`passes/${A}/n/1.json`)).no, 2);
  assert.equal((await getJSON(`passes/${C}/n/1.json`)).no, 3);
  assert.equal((await getJSON(`passes/${A}/n/2.json`)).no, 4);
  assert.equal(await lastPassNo(A), 4, "several passes: latest number");
  assert.equal(await readCounter("mintpass-no"), 4);
  const again = await backfillPassNumbers({ dryRun: false });
  assert.equal(again.toNumber, 0);
  assert.equal(again.alreadyNumbered, 4);
  assert.equal(await readCounter("mintpass-no"), 4, "re-run reserves nothing");
  const next = await awardMintPass(C, { source: "tickets", now: 600 });
  assert.equal(next.body.passNo, 5, "new passes continue after the backfilled range");
});

test("first award after deploy runs the backfill before handing out a number", async () => {
  _useMemoryStore(true); _resetMemMarks(); _resetPassNoBackfill();
  await legacy(A, [100, 200]);
  const r = await awardMintPass(B, { source: "tickets", now: 300 });
  assert.equal(r.body.passNo, 3);
  assert.equal(await lastPassNo(A), 2);
  assert.equal(await lastPassNo(B), 3);
});
