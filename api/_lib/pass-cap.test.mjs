/* Global cap on play-won Mint Passes (3,000 of 3,333; activations / collabs not counted): atomic at grant time,
   seeded once from the passes already won, exact at the boundary under concurrency, tickets stay banked at the cap. */
process.env.GATE_MODE = "off";
import { test } from "node:test";
import assert from "node:assert/strict";
import { _useMemoryStore, putJSON, getJSON } from "./admin-store.mjs";
import { _resetMemMarks, addCounterCapped, seedCounter, readCounter } from "./run-store.mjs";
import { PLAY_PASS_CAP, awardMintPass, countPlayWonPasses, passCount, playPassesWon } from "./passes-core.mjs";
import { settleRun } from "./tickets-core.mjs";

let n = 0;
const wallet = () => "0x" + (++n).toString(16).padStart(6, "0") + "c".repeat(34);
const fresh = () => { _resetMemMarks(); _useMemoryStore(true); };

test("cap is 3,000 play-won passes", () => assert.equal(PLAY_PASS_CAP, 3000));

test("seeded once from existing play-won passes; collab / preview passes not counted", async () => {
  fresh();
  const a = wallet(), b = wallet();
  await putJSON(`passes/${a}.json`, { wallet: a, count: 3 });
  await putJSON(`passes/${a}/n/1.json`, { wallet: a, n: 1, source: "tickets", no: 1 });
  await putJSON(`passes/${a}/n/2.json`, { wallet: a, n: 2, source: "collab", no: 2 });
  await putJSON(`passes/${a}/n/3.json`, { wallet: a, n: 3, source: "tickets", no: 3 });
  await putJSON(`passes/${b}.json`, { wallet: b, count: 1 });
  await putJSON(`passes/${b}/n/1.json`, { wallet: b, n: 1, source: "tickets", no: 4 });
  await putJSON("passno/backfill-done.json", { at: 1 });
  assert.equal(await countPlayWonPasses(), 3);
  assert.equal(await playPassesWon(), 3);
  // a later seed attempt never overwrites the live counter
  assert.equal(await seedCounter("passes-won", 0), false);
  const r = await awardMintPass(wallet(), { source: "tickets", playCap: 10 });
  assert.equal(r.body.awarded, true);
  assert.equal(await playPassesWon(), 4);
  // non-play grants do not touch the play counter
  await awardMintPass(wallet(), { source: "collab", playCap: 10 });
  assert.equal(await playPassesWon(), 4);
});

test("boundary race: 60 concurrent play grants with 7 left -> exactly 7 awarded, counter == cap", async () => {
  fresh();
  await putJSON("passno/backfill-done.json", { at: 1 });
  await seedCounter("passes-won", 93);
  const ws = Array.from({ length: 60 }, wallet);
  const rs = await Promise.all(ws.map((w) => awardMintPass(w, { source: "tickets", playCap: 100 })));
  const won = rs.filter((r) => r.body.awarded).length;
  assert.equal(won, 7);
  assert.equal(rs.filter((r) => r.body.playCapped).length, 53);
  assert.equal(await readCounter("passes-won"), 100);
  let held = 0; for (const w of ws) held += await passCount(w);
  assert.equal(held, 7, "passes on record match the counter");
  // capped responses never carry numbers or the cap
  for (const r of rs.filter((x) => x.body.playCapped)) assert.ok(!("message" in r.body) && !("cap" in r.body));
});

test("same-wallet race: lost slot races give the reservation back (counter == passes held)", async () => {
  fresh();
  await putJSON("passno/backfill-done.json", { at: 1 });
  await seedCounter("passes-won", 0);
  const w = wallet();
  await Promise.all(Array.from({ length: 12 }, () => awardMintPass(w, { source: "tickets", playCap: 1000 })));
  assert.equal(await readCounter("passes-won"), await passCount(w));
});

test("at the global cap: tickets stay banked, no pass, and the per-wallet cap still applies", async () => {
  fresh();
  await putJSON("passno/backfill-done.json", { at: 1 });
  await seedCounter("passes-won", PLAY_PASS_CAP);
  const w = wallet();
  await putJSON(`econ/wallet/${w}.json`, { earnedAt: [], dry: 0, banked: 9, passAt: [] });
  const r = await settleRun({ wallet: w, game: "stack", sim: { score: 0, skill: 0, segStarts: [] }, flagged: false, paid: false });
  assert.equal(r.passAwarded, false);
  assert.equal(r.banked, 9, "tickets kept");
  assert.equal(await passCount(w), 0);
  assert.equal((await getJSON(`econ/wallet/${w}.json`)).banked, 9);
});

test("capped add: -2 unseeded, -1 over the cap (unchanged), else the new value", async () => {
  fresh();
  assert.equal(await addCounterCapped("t-cap", 1, 2), -2);
  await seedCounter("t-cap", 1);
  assert.equal(await addCounterCapped("t-cap", 1, 2), 2);
  assert.equal(await addCounterCapped("t-cap", 1, 2), -1);
  assert.equal(await readCounter("t-cap"), 2);
});
