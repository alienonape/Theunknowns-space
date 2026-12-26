import assert from "node:assert/strict";
import { open as openToken } from "./signal-core.mjs";
const seedOf = (b) => openToken(b.token).seed;
import { test } from "node:test";
import { arcadeStart, arcadeDie, arcadeContinuePay, arcadeContinue, arcadeEnd, arcadeCheck } from "./arcade-core.mjs";
import { signBlob } from "./pay-core.mjs";
const WALLET = "0xa11e000000000000000000000000000000003339";
let rn = 0;
const receipt = (credits = 1, wallet = WALLET) => signBlob("receipt", { rid: `t${(rn += 1)}-${Math.random()}`, wallet, credits, cents: credits * 25, purpose: "continue" });
import { simulate, PLAY_IDS as GAME_IDS, validateInputs, runTickets, segmentSkills, ticketsFor, ticketLine, heatLevel, MAX_TICKETS_PER_RUN, GAMES } from "./arcade-rules.mjs";
import { anyRun } from "../../shared/skill-bots.mjs";
const botRun = (game, seed, maxTicks, o = {}) => anyRun(game, seed, "strong", o.rngSeed || 1, { maxTicks, continues: o.revives || 0 });
import { readCard } from "./signal-core.mjs";

const T0 = 1_700_000_000_000;
const ms = (tick) => Math.ceil((tick * 1000) / 60);

// Record a legit run against the server seed, with one paid continue.
async function legitRun(game, rngSeed = 7) {
  const s = await arcadeStart({ game, holder: true, aliens: 3, wallet: WALLET }, T0);
  assert.equal(s.status, 200);
  const seed = seedOf(s.body);
  const run = botRun(game, seed, 60 * 600, { rngSeed, revives: 1 });
  return { start: s.body, seed, run };
}

for (const game of GAME_IDS) {
  test(`${game}: recorded legit run replays, continue keeps score, server computes the score`, async () => {
    const { start, seed, run } = await legitRun(game);
    assert.ok(run.deaths.length >= 1, "bot died at least once");
    const d = run.deaths[0];
    const pre = run.inputs.filter((it) => it[0] < d);
    const die = await arcadeDie({ token: start.token, inputs: pre, endTick: d }, T0 + ms(d) + 150);
    assert.equal(die.status, 200, JSON.stringify(die.body));
    assert.equal(die.body.phase, "continue");
    const scoreAtDeath = die.body.score;
    assert.equal(scoreAtDeath, simulate(game, seed, pre, d).score);

    const unpaid = await arcadeContinue({ token: die.body.token }, T0 + ms(d) + 900);
    assert.equal(unpaid.status, 402);

    const paid = await arcadeContinuePay({ token: die.body.token, offerId: die.body.continueOffer, receiptToken: receipt() }, T0 + ms(d) + 1500);
    assert.equal(paid.status, 200);
    const pause = 3000;
    const resumed = await arcadeContinue({ token: paid.body.token }, T0 + ms(d) + pause);
    assert.equal(resumed.status, 200);
    assert.deepEqual(resumed.body.reviveTicks, [d]);

    // score right after revive equals score at death (kept)
    const atRevive = simulate(game, seed, run.inputs, d + 1, [d]);
    assert.ok(atRevive.score >= scoreAtDeath);

    const end = await arcadeEnd({ token: resumed.body.token, inputs: run.inputs, endTick: run.endTick, claimedScore: run.sim.score }, T0 + ms(run.endTick) + pause + 200);
    assert.equal(end.status, 200, JSON.stringify(end.body));
    assert.equal(end.body.result.score, run.sim.score);
    assert.ok(end.body.result.score >= scoreAtDeath);
    assert.equal(end.body.result.continues, 1);
    assert.equal(end.body.result.flagged, false);
    const card = readCard(end.body.result.shareId);
    assert.equal(card.game, game);
    assert.equal(card.continues, 1);
  });
}

test("tampered claimed score is rejected", async () => {
  const s = await arcadeStart({ game: "pilot", wallet: WALLET }, T0);
  const run = botRun("pilot", seedOf(s.body), 60 * 60, { rngSeed: 3 });
  const res = await arcadeEnd({ token: s.body.token, inputs: run.inputs, endTick: run.endTick, claimedScore: run.sim.score + 500 }, T0 + ms(run.endTick) + 100);
  assert.equal(res.status, 409);
  assert.equal(res.body.reason, "score mismatch");
});

test("tampered inputs do not reproduce the death and are rejected", async () => {
  const s = await arcadeStart({ game: "pilot", wallet: WALLET }, T0);
  const run = botRun("pilot", seedOf(s.body), 60 * 60, { rngSeed: 3 });
  const forged = run.inputs.slice(0, Math.floor(run.inputs.length / 2));
  const res = await arcadeDie({ token: s.body.token, inputs: forged, endTick: run.endTick }, T0 + ms(run.endTick) + 100);
  assert.equal(res.status, 409);
  assert.equal(res.body.reason, "sim mismatch");
});

test("rewriting history after a checkpoint is rejected (forked log)", async () => {
  const { start, run } = await legitRun("stack", 11);
  const d = run.deaths[0];
  const pre = run.inputs.filter((it) => it[0] < d);
  const die = await arcadeDie({ token: start.token, inputs: pre, endTick: d }, T0 + ms(d) + 100);
  const paid = await arcadeContinuePay({ token: die.body.token, offerId: die.body.continueOffer, receiptToken: receipt() }, T0 + ms(d) + 500);
  const resumed = await arcadeContinue({ token: paid.body.token }, T0 + ms(d) + 1000);
  const edited = run.inputs.filter((it, i) => i !== 0);
  const res = await arcadeEnd({ token: resumed.body.token, inputs: edited, endTick: run.endTick }, T0 + ms(run.endTick) + 1200);
  assert.equal(res.status, 409);
  assert.equal(res.body.reason, "forked log");
});

test("bot-perfect metronome inputs are flagged with zero tickets", async () => {
  const s = await arcadeStart({ game: "stack" }, T0);
  const inputs = [];
  for (let t = 30; t < 60 * 50; t += 40) inputs.push([t, "T"]);
  const sim = simulate("stack", seedOf(s.body), inputs, 60 * 50);
  const endTick = sim.tick;
  const res = sim.dead
    ? await arcadeDie({ token: s.body.token, inputs: inputs.filter((i) => i[0] < endTick), endTick }, T0 + ms(endTick) + 100)
    : await arcadeEnd({ token: s.body.token, inputs, endTick }, T0 + ms(endTick) + 100);
  assert.equal(res.status, 200);
  assert.equal(res.body.phase, "done");
  assert.equal(res.body.result.flagged, true);
  assert.equal(res.body.result.tickets, 0);
  assert.equal(res.body.result.outcome, "unstable");
});

test("impossible input timing is rejected", () => {
  const v = validateInputs("pilot", [[10, "T"], [12, "T"]], 100);
  assert.equal(v.ok, false);
  assert.equal(v.reason, "impossible timing");
});

test("teleporting pointer streams are flagged", () => {
  const inputs = [];
  for (let i = 0; i < 30; i += 1) inputs.push([i * 2, "M", i % 2 ? 10 : 150, 200]);
  const v = validateInputs("catcher", inputs, 400);
  assert.equal(v.flagged, "teleport");
});

test("time skew: run clock ahead of the server is rejected", async () => {
  const s = await arcadeStart({ game: "pilot", wallet: WALLET }, T0);
  const run = botRun("pilot", seedOf(s.body), 60 * 60, { rngSeed: 3 });
  const res = await arcadeDie({ token: s.body.token, inputs: run.inputs, endTick: run.endTick }, T0 + 200);
  assert.equal(res.status, 409);
  assert.equal(res.body.reason, "time skew");
});

test("random input earns no tickets", async () => {
  for (const game of GAME_IDS) {
    for (let k = 0; k < 30; k += 1) {
      let x = k * 7919 + 13;
      const r = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
      const s = await arcadeStart({ game }, T0);
      const inputs = [];
      let t = 8;
      const acts = GAMES[game].actions;
      while (t < 60 * 300) {
        t += 5 + Math.floor(r() * 40);
        const a = acts[Math.floor(r() * acts.length)];
        inputs.push(a === "M" ? [t, a, Math.floor(r() * 160), Math.floor(r() * 240)] : [t, a]);
      }
      const sim = simulate(game, seedOf(s.body), inputs, 60 * 300);
      const endTick = sim.tick;
      const log = inputs.filter((i) => i[0] < endTick);
      const res = await arcadeEnd({ token: s.body.token, inputs: log, endTick }, T0 + ms(endTick) + 100);
      assert.equal(res.status, 200);
      assert.equal(res.body.result.tickets, 0, `${game} random run got tickets`);
    }
  }
});

test("hidden games cannot be started", async () => {
  for (const game of ["runner", "catcher"]) {
    const res = await arcadeStart({ game }, T0);
    assert.equal(res.status, 400);
  }
});

test("whole-run scoring: lives add up toward the line; still 1 ticket max per run", () => {
  for (const game of GAME_IDS) {
    const t1 = ticketLine(game, 0);
    // regression (user's Stack run 7aeb5a4c7efe: 45 floors over 2 lives): no single life at the line, the run total is
    const chained = { game, skill: t1, segStarts: [Math.ceil(t1 * 0.6)] };
    assert.ok(Math.max(...segmentSkills(chained)) < t1);
    assert.equal(runTickets(chained), 1);
    assert.equal(runTickets({ game, skill: t1 - 1, segStarts: [Math.ceil(t1 * 0.6)] }), 0);
    assert.equal(runTickets({ game, skill: t1, segStarts: [] }), ticketsFor(game, t1));
    // every life over the line, or a huge run: still exactly 1
    assert.equal(runTickets({ game, skill: t1 * 3, segStarts: [t1, t1 * 2] }), MAX_TICKETS_PER_RUN);
    assert.equal(runTickets({ game, skill: t1 * 20, segStarts: [] }), 1);
  }
});

test("$3.50-$5 plan: first-ticket lines and the x1.05 daily ladder; heat meter is coarse and never shows a cleared run", () => {
  assert.deepEqual(
    Object.fromEntries(GAME_IDS.map((g) => [g, ticketLine(g, 0)])),
    { stack: 62, pilot: 45, orbit: 25, beam: 65, flip: 68 },
  );
  // a 45-floor Stack run (the user's 781-point run) is still under the first line; whole-run 62 clears it
  assert.equal(runTickets({ game: "stack", skill: 45, segStarts: [30] }), 0);
  assert.equal(runTickets({ game: "stack", skill: 62, segStarts: [30] }), 1);
  assert.deepEqual([0, 1, 2, 3, 4].map((k) => ticketLine("stack", k)), [62, 65, 68, 72, 75]);
  // Pilot was too easy at 27 (ticket on a first try); first line is 45, ladder still x1.05
  assert.equal(runTickets({ game: "pilot", skill: 27, segStarts: [] }), 0);
  assert.equal(runTickets({ game: "pilot", skill: 44, segStarts: [] }), 0);
  assert.equal(runTickets({ game: "pilot", skill: 45, segStarts: [] }), 1);
  assert.deepEqual([0, 1, 2, 3, 4].map((k) => ticketLine("pilot", k)), [45, 47, 50, 52, 55]);
  // Continue heat meter still uses coarse ratios of the current line; a cleared run stays in the top bucket
  assert.equal(heatLevel(8, 45), 0);
  assert.equal(heatLevel(9, 45), 1);
  assert.equal(heatLevel(21, 45), 2);
  assert.equal(heatLevel(34, 45), 3);
  assert.equal(heatLevel(45, 45), 3);
  assert.equal(heatLevel(80, 45), 3);
  for (const game of GAME_IDS) {
    const base = ticketLine(game, 0);
    assert.equal(ticketsFor(game, base - 1), 0);
    for (let k = 1; k < 5; k += 1) assert.equal(ticketLine(game, k), Math.round(base * 1.05 ** k));
  }
  assert.equal(heatLevel(0, 84), 0);
  assert.equal(heatLevel(40, 84), 2);
  assert.equal(heatLevel(20, 84), 1);
  assert.equal(heatLevel(70, 84), 3);
  assert.equal(heatLevel(84, 84), 3);
  assert.equal(heatLevel(500, 84), 3);
});

test("paid continue needs a valid, unused $0.25 receipt for the run's wallet", async () => {
  const { start, run } = await legitRun("stack", 11);
  const d = run.deaths[0];
  const pre = run.inputs.filter((it) => it[0] < d);
  const die = await arcadeDie({ token: start.token, inputs: pre, endTick: d }, T0 + ms(d) + 100);
  const at = T0 + ms(d) + 500;
  const none = await arcadeContinuePay({ token: die.body.token, offerId: die.body.continueOffer }, at);
  assert.equal(none.status, 402);
  const other = await arcadeContinuePay({ token: die.body.token, offerId: die.body.continueOffer, receiptToken: receipt(1, "0x" + "b".repeat(40)) }, at);
  assert.equal(other.status, 402);
  const forged = await arcadeContinuePay({ token: die.body.token, offerId: die.body.continueOffer, receiptToken: receipt().slice(0, -3) + "AAA" }, at);
  assert.equal(forged.status, 402);
  const r = receipt();
  const ok = await arcadeContinuePay({ token: die.body.token, offerId: die.body.continueOffer, receiptToken: r }, at);
  assert.equal(ok.status, 200);
  const reuse = await arcadeContinuePay({ token: die.body.token, offerId: die.body.continueOffer, receiptToken: r }, at);
  assert.notEqual(reuse.status, 200);
});

test("holder bonus is gone: big holders earn the same tickets as visitors", async () => {
  const a = await legitRun("stack", 11);
  const res = await arcadeEnd({ token: a.start.token, inputs: a.run.inputs.filter((it) => it[0] < a.run.deaths[0]), endTick: a.run.deaths[0] }, T0 + ms(a.run.deaths[0]) + 200);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.result.holderBonus, 0);
  assert.equal(res.body.result.tickets, res.body.result.baseTickets);
});

test("code lock: run start gives the browser RNG state + params only (no seed, no tiers), signed with an expiry", async () => {
  const { GAMES: G, rngFor } = await import("./arcade-rules.mjs");
  const s = await arcadeStart({ game: "stack", wallet: WALLET });
  assert.equal(s.status, 200);
  const b = s.body;
  assert.equal(b.seed, undefined);
  assert.ok(Number.isInteger(b.run.r) && Array.isArray(b.run.p.g) && b.run.exp > Date.now());
  assert.ok(typeof b.runSig === "string" && b.runSig.length > 20);
  assert.equal(b.run.r, rngFor("stack", seedOf(b)));
  const json = JSON.stringify(b);
  assert.ok(!json.includes("tiers"), "no tier table in the start response");
  assert.ok(!json.includes(G.stack.tiers.join(",")), "no thresholds in the start response");
});

test("code lock: replay submitted after the run grant expires is refused", async () => {
  const { RUN_TTL_MS } = await import("./arcade-core.mjs");
  const t0 = Date.now();
  const s = await arcadeStart({ game: "pilot", wallet: WALLET }, t0);
  const r = await arcadeEnd({ token: s.body.token, inputs: [], endTick: 1 }, t0 + RUN_TTL_MS + 1000);
  assert.equal(r.status, 410);
});



import { robotic } from "./arcade-rules.mjs";
import { pendingPrizes } from "./arcade-core.mjs";

test("bot heuristics: clock metronome, tap-rate and frame-perfect grabs are flagged", () => {
  assert.equal(robotic([10, 11, 9, 12], {}, { clockGaps: Array(12).fill(80) }), "metronome");
  assert.equal(robotic([10, 11, 9, 12], {}, { fastTaps: 8, minClockGap: 20 }), "tap-rate");
  assert.equal(robotic([10, 11, 9, 12], {}, { grabs: 10, framePerfect: 8 }), "frame-perfect");
  assert.equal(robotic([10, 11, 9, 12], {}, { grabs: 10, framePerfect: 2 }), false);
});

test("a mismatched tap timeline is rejected", () => {
  const v = validateInputs("beam", [[10, "T"], [20, "T"]], 100, { times: [100] });
  assert.equal(v.ok, false);
  assert.equal(v.reason, "bad input log");
  const ok = validateInputs("beam", [[10, "T"], [20, "T"]], 100, { times: [100, 220] });
  assert.equal(ok.ok, true);
});

test("a ticket-earning unflagged finish on an empty Floor board is pending prize review", async () => {
  const s = await arcadeStart({ game: "orbit", wallet: WALLET }, T0);
  const seed = seedOf(s.body);
  const run = botRun("orbit", seed, 60 * 600, { rngSeed: 11 });
  const before = pendingPrizes.length;
  const res = run.dead
    ? await arcadeDie({ token: s.body.token, inputs: run.inputs, endTick: run.endTick }, T0 + ms(run.endTick) + 1200)
    : await arcadeEnd({ token: s.body.token, inputs: run.inputs, endTick: run.endTick, claimedScore: run.score }, T0 + ms(run.endTick) + 1200);
  if (res.status !== 200 || res.body.phase !== "done") {
    assert.ok(res.status === 200 || res.status === 409, `unexpected ${res.status} ${res.body?.error || ""}`);
    return;
  }
  const r = res.body.result;
  if (r.flagged) {
    assert.equal(r.pendingReview, false);
    assert.equal(r.tickets, 0);
    return;
  }
  // no board store in this test: the first unflagged ticket total is rank 1 on an empty Floor board.
  // Per-game score rank may still be 1; that must not by itself imply a prize.
  if ((r.tickets || 0) > 0 || (r.baseTickets || 0) > 0) {
    assert.equal(r.pendingReview, true);
    assert.equal(pendingPrizes.length, before + 1);
    assert.equal(pendingPrizes.at(-1).runId, r.runId);
    assert.equal(pendingPrizes.at(-1).game, "floor");
    assert.ok((pendingPrizes.at(-1).tickets || 0) > 0);
    assert.match(r.tierLine, /Floor board/);
    assert.match(r.tierLine, /held for review/);
    assert.doesNotMatch(r.tierLine, /Top-3 scores/);
    assert.doesNotMatch(r.tierLine, /before they count for the board/);
  } else {
    assert.equal(r.pendingReview, false);
    assert.doesNotMatch(r.tierLine || "", /prize/i);
  }
});

// A run that dies with 0 points / 0 progress has nothing to save: no paid Continue, straight to the result.
for (const game of GAME_IDS) {
  test(`${game}: a 0-point death never offers Continue`, async () => {
    const s = await arcadeStart({ game, holder: true, aliens: 3, wallet: WALLET }, T0);
    assert.equal(s.status, 200);
    const seed = seedOf(s.body);
    // no input at all: find the first tick where the idle run is dead
    let d = 0;
    for (let t = 30; t <= 60 * 120; t += 1) {
      const sim = simulate(game, seed, [], t);
      if (sim.dead) { d = sim.tick; break; }
    }
    if (!d) return; // this game cannot die without input
    const sim = simulate(game, seed, [], d);
    const die = await arcadeDie({ token: s.body.token, inputs: [], endTick: d }, T0 + ms(d) + 150);
    assert.equal(die.status, 200, JSON.stringify(die.body));
    if (sim.score > 0 || sim.skill > 0) {
      assert.equal(die.body.phase, "continue");
    } else {
      assert.equal(die.body.phase, "done");
      assert.equal(die.body.continueOffer, undefined);
      assert.equal(die.body.result.score, 0);
    }
  });
}

test("pilot: flying straight into the wall at 0 pts / 0 gates ends the run (no Continue)", async () => {
  const s = await arcadeStart({ game: "pilot", holder: true, aliens: 3, wallet: WALLET }, T0);
  const seed = seedOf(s.body);
  const inputs = [];
  for (let t = 6; t < 600; t += 9) inputs.push([t, "T"]);
  let d = 0;
  for (let t = 10; t < 600; t += 1) {
    const sim = simulate("pilot", seed, inputs.filter((i) => i[0] < t), t);
    if (sim.dead) { d = sim.tick; assert.equal(sim.score, 0); break; }
  }
  assert.ok(d > 0);
  const pre = inputs.filter((i) => i[0] < d);
  const die = await arcadeDie({ token: s.body.token, inputs: pre, endTick: d }, T0 + ms(d) + 150);
  assert.equal(die.status, 200, JSON.stringify(die.body));
  assert.equal(die.body.phase, "done");
  assert.equal(die.body.continueOffer, undefined);
});

test("mid-run ticket check: answers only a yes/no once the whole run reaches the line, never a number, and is read-only", async () => {

  const s = await arcadeStart({ game: "stack", wallet: "0xc0ffee000000000000000000000000000000c4e0" }, T0);
  assert.equal(s.status, 200);
  const seed = seedOf(s.body);
  const run = anyRun("stack", seed, "pro", 5, { maxTicks: 60 * 600, continues: 0 });
  const line = ticketLine("stack", 0);
  assert.ok(run.sim.skill >= line, `pro bot run should clear the first Stack line (${run.sim.skill})`);
  // first tick where the replayed run has reached the line
  let cross = 1;
  while (simulate("stack", seed, run.inputs, cross).skill < line) cross += 1;
  const before = cross - 30;
  const pre = run.inputs.filter((it) => it[0] < before);
  const no = await arcadeCheck({ token: s.body.token, inputs: pre, endTick: before }, T0 + ms(before) + 100);
  assert.equal(no.status, 200, JSON.stringify(no.body));
  assert.deepEqual(no.body, { ticket: false });
  const post = run.inputs.filter((it) => it[0] < cross + 1);
  const yes = await arcadeCheck({ token: s.body.token, inputs: post, endTick: cross + 1 }, T0 + ms(cross + 1) + 100);
  assert.deepEqual(yes.body, { ticket: true });
  assert.deepEqual(Object.keys(yes.body), ["ticket"], "no line, distance or score is returned");
  // a clock that runs ahead of the server is refused
  const ahead = await arcadeCheck({ token: s.body.token, inputs: post, endTick: cross + 1 }, T0);
  assert.equal(ahead.status, 409);
  // read-only: the same token still settles the run
  const end = await arcadeEnd({ token: s.body.token, inputs: run.inputs, endTick: run.endTick, claimedScore: run.sim.score }, T0 + ms(run.endTick) + 200);
  assert.equal(end.status, 200, JSON.stringify(end.body));
  assert.equal(end.body.result.baseTickets, 1);
  assert.equal(end.body.result.lucky, false);

});

test("streak ticket (5th dry paid play) result is marked lucky, with no odds or guarantee wording", async () => {
  const { settleRun } = await import("./tickets-core.mjs");
  const w = "0xc0ffee000000000000000000000000000000c4e1";
  // 4 dry paid plays, then the 5th dry paid run ends -> streak ticket -> result.lucky
  for (let i = 0; i < 4; i += 1) await settleRun({ wallet: w, game: "pilot", sim: { game: "pilot", skill: 0 }, flagged: false, paid: true, now: T0 + i });
  const s = await arcadeStart({ game: "pilot", wallet: w, paid: true }, T0);
  assert.equal(s.body.ticketsTowardPass, 0);
  const run = botRun("pilot", seedOf(s.body), 60 * 20, { rngSeed: 3 });
  const res = await arcadeEnd({ token: s.body.token, inputs: run.inputs, endTick: run.endTick, claimedScore: run.sim.score }, T0 + ms(run.endTick) + 100);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok(run.sim.skill < ticketLine("pilot", 0), "short run stays under the line");
  assert.equal(res.body.result.lucky, true);
  assert.equal(res.body.result.baseTickets, 1);
  assert.equal(res.body.result.ticketsTowardPass, 1);
  const s2 = await arcadeStart({ game: "stack", wallet: w, paid: true }, T0 + 1);
  assert.equal(s2.body.ticketsTowardPass, 1, "the cabinet HUD starts from the server's ticket count");
  assert.doesNotMatch(JSON.stringify(res.body.result), /guarant|pity|odds/i);
});
