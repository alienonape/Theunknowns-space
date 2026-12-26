/* Ticket economy (server only): daily ladder per wallet across games (x1.05 per ticket in 24 h), streak ticket on the 5th dry
   paid play (starts + Continues, carry-over; never for flagged runs), 5 tickets = 1 Mint Pass with carry-over, no weekly
   limit, hidden 33-pass cap. Worst case: 25 paid plays = $6.25 a pass. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { settleRun, econOf } from "./tickets-core.mjs";
import { ticketLine } from "./arcade-rules.mjs";
import { passCount } from "./passes-core.mjs";
import { _useMemoryStore, putJSON } from "./admin-store.mjs";
import { _resetMemMarks } from "./run-store.mjs";

const T0 = 1_800_000_000_000;
const H = 3_600_000;
let n = 0;
const wallet = () => "0x" + (++n).toString(16).padStart(4, "0") + "e".repeat(36);
const run = (game, skill, segStarts = []) => ({ game, skill, segStarts });
const fresh = () => { _resetMemMarks(); _useMemoryStore(true); };

test("ladder: each ticket in the rolling 24 h raises the line x1.05, across all games; resets after 24 h", async () => {
  fresh();
  const w = wallet();
  const lines = [];
  const games = ["stack", "pilot", "orbit", "beam", "flip"];
  for (let k = 0; k < 5; k += 1) {
    const g = games[k];
    const line = ticketLine(g, k);
    lines.push(line);
    const miss = await settleRun({ wallet: w, game: g, sim: run(g, line - 1), flagged: false, paid: true, now: T0 + k * H });
    assert.equal(miss.tickets, 0, `${g} below the k=${k} line`);
    const hit = await settleRun({ wallet: w, game: g, sim: run(g, line), flagged: false, paid: true, now: T0 + k * H + 1 });
    assert.equal(hit.tickets, 1, `${g} at the k=${k} line`);
  }
  assert.deepEqual(lines, [62, 47, 28, 75, 83]);
  // 25 h after the first ticket it drops out of the window
  const e = await econOf(w, T0 + 25 * H);
  assert.equal(e.earnedAt.length, 4);
});

test("streak ticket: 5 validated paid plays without a ticket earn 1; every paid Continue counts; flagged and free runs never count", async () => {
  fresh();
  const w = wallet();
  let t = T0;
  for (let i = 0; i < 4; i += 1) assert.equal((await settleRun({ wallet: w, game: "flip", sim: run("flip", 1), flagged: false, paid: true, now: (t += 1000) })).tickets, 0);
  // flagged / automated and free runs do not advance the streak counter
  for (let i = 0; i < 5; i += 1) assert.equal((await settleRun({ wallet: w, game: "flip", sim: run("flip", 999), flagged: "inhuman tap rate", paid: true, continues: 3, now: (t += 1000) })).tickets, 0);
  assert.equal((await settleRun({ wallet: w, game: "flip", sim: run("flip", 1), flagged: false, paid: false, now: (t += 1000) })).tickets, 0);
  const fifth5 = await settleRun({ wallet: w, game: "flip", sim: run("flip", 1), flagged: false, paid: true, now: (t += 1000) });
  assert.equal(fifth5.tickets, 1);
  assert.equal(fifth5.pity, true);
  assert.equal((await econOf(w, t)).dry, 0);
  // streak tickets count on the ladder
  assert.equal((await econOf(w, t)).earnedAt.length, 1);
  // paid Continues count: 1 run with 6 Continues = 7 paid plays = streak ticket, and the 2 extra plays carry over
  const w2 = wallet();
  const big = await settleRun({ wallet: w2, game: "stack", sim: run("stack", 2, [1]), flagged: false, paid: true, continues: 6, now: T0 });
  assert.equal(big.tickets, 1);
  assert.equal(big.pity, true);
  assert.equal((await econOf(w2, T0)).dry, 2);
  // carried plays: 3 more dry paid plays reach the next streak ticket
  assert.equal((await settleRun({ wallet: w2, game: "stack", sim: run("stack", 2), flagged: false, paid: true, now: T0 + 1 })).tickets, 0);
  assert.equal((await settleRun({ wallet: w2, game: "stack", sim: run("stack", 2), flagged: false, paid: true, now: T0 + 1.5 })).tickets, 0);
  assert.equal((await settleRun({ wallet: w2, game: "stack", sim: run("stack", 2), flagged: false, paid: true, now: T0 + 2 })).pity, true);
  // a line ticket uses up to 5 counted plays; the rest carries over
  const w3 = wallet();
  for (let i = 0; i < 4; i += 1) await settleRun({ wallet: w3, game: "stack", sim: run("stack", 2), flagged: false, paid: true, now: T0 + i });
  const line = await settleRun({ wallet: w3, game: "stack", sim: run("stack", 10_000), flagged: false, paid: true, continues: 2, now: T0 + 10 });
  assert.equal(line.tickets, 1);
  assert.equal(line.pity, false);
  assert.equal((await econOf(w3, T0 + 10)).dry, 2);
});

test("in-progress dry counters keep their count under the 5-play streak: no ticket loss, no double-earn", async () => {
  fresh();
  const w = wallet();
  // A player who was 1 play from a ticket under the old 4-play rule (dry=3) keeps those 3 plays.
  // The next paid play does not ticket (would have under 4); the one after that does.
  await putJSON(`econ/wallet/${w}.json`, { earnedAt: [T0], dry: 3, banked: 1, passAt: [] });
  const next = await settleRun({ wallet: w, game: "flip", sim: run("flip", 1), flagged: false, paid: true, now: T0 + 1000 });
  assert.equal(next.tickets, 0);
  assert.equal((await econOf(w, T0 + 1000)).dry, 4);
  assert.equal((await econOf(w, T0 + 1000)).earnedAt.length, 1); // already-earned ticket stays
  const fifth = await settleRun({ wallet: w, game: "flip", sim: run("flip", 1), flagged: false, paid: true, now: T0 + 2000 });
  assert.equal(fifth.tickets, 1);
  assert.equal(fifth.pity, true);
  assert.equal((await econOf(w, T0 + 2000)).dry, 0);
  assert.equal((await econOf(w, T0 + 2000)).earnedAt.length, 2);

  // Leftover dry=4 (possible under the old rule after a long Continue run: 1 ticket max, remainder stored)
  // still earns on the next paid play, because 4+1 reaches 5. No double-earn from the prior ticket.
  const w2 = wallet();
  await putJSON(`econ/wallet/${w2}.json`, { earnedAt: [T0], dry: 4, banked: 1, passAt: [] });
  const carry = await settleRun({ wallet: w2, game: "flip", sim: run("flip", 1), flagged: false, paid: true, now: T0 + 1000 });
  assert.equal(carry.tickets, 1);
  assert.equal(carry.pity, true);
  assert.equal((await econOf(w2, T0 + 1000)).dry, 0);
  assert.equal((await econOf(w2, T0 + 1000)).earnedAt.length, 2);
});

test("worst case: a player who never reaches a line pays 25 plays ($6.25) for a Mint Pass", async () => {
  fresh();
  const w = wallet();
  let t = T0;
  let plays = 0;
  let pass = false;
  while (!pass && plays < 100) {
    plays += 1;
    pass = (await settleRun({ wallet: w, game: "pilot", sim: run("pilot", 0), flagged: false, paid: true, now: (t += 60_000) })).passAwarded;
  }
  assert.equal(plays, 25);
  assert.equal(plays * 0.25, 6.25);
});

test("5 tickets = 1 Mint Pass with carry-over; no weekly limit; hidden 33-pass cap", async () => {
  fresh();
  const w = wallet();
  let t = T0;
  const earn = async () => settleRun({ wallet: w, game: "stack", sim: run("stack", 10_000), flagged: false, paid: true, now: (t += 25 * H) });
  for (let i = 0; i < 4; i += 1) assert.equal((await earn()).passAwarded, false);
  const fifth = await earn();
  assert.equal(fifth.passAwarded, true);
  assert.equal(fifth.banked, 0);
  assert.equal(await passCount(w), 1);
  // no weekly limit: every 5 tickets is another pass, even in the same week
  for (let i = 0; i < 15; i += 1) await settleRun({ wallet: w, game: "stack", sim: run("stack", 10_000), flagged: false, paid: true, now: (t += H) });
  assert.equal(await passCount(w), 4);
  const e = await econOf(w, t);
  assert.ok(e.passAt.length >= 3, "more than 2 passes inside one week");
  // hidden cap: a wallet at 33 passes keeps its tickets banked and gets no more passes; 32 still gets its 33rd
  const near = wallet();
  await putJSON(`passes/${near}.json`, { wallet: near, count: 32 });
  let tn = T0;
  let r;
  for (let i = 0; i < 5; i += 1) r = await settleRun({ wallet: near, game: "stack", sim: run("stack", 10_000), flagged: false, paid: true, now: (tn += 25 * H) });
  assert.equal(r.passAwarded, true);
  assert.equal(await passCount(near), 33);
  const capped = wallet();
  await putJSON(`passes/${capped}.json`, { wallet: capped, count: 33 });
  let tc = T0;
  let last;
  for (let i = 0; i < 6; i += 1) last = await settleRun({ wallet: capped, game: "stack", sim: run("stack", 10_000), flagged: false, paid: true, now: (tc += 25 * H) });
  assert.equal(last.passAwarded, false);
  assert.ok(last.banked >= 5);
});
