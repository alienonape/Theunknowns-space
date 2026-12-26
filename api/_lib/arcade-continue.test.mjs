import { test } from "node:test";
import assert from "node:assert/strict";
import { newSim as createSim, stepSim, revive, simulate, segmentSkills, PLAY_IDS, FP, W } from "./arcade-rules.mjs";
import { anyRun } from "../../shared/skill-bots.mjs";

/** lookahead oracle: proves the resumed state is winnable (some tap timing keeps progressing). */
function oracle(start, ticks) {
  const s = structuredClone(start);
  const k0 = s.skill;
  const end = s.tick + ticks;
  let last = -99;
  const future = (c, n) => { for (let i = 0; i < n && !c.dead; i += 1) stepSim(c, []); return c; };
  while (s.tick < end && !s.dead) {
    let acts = [];
    if (s.hold) acts = [[s.tick, "T"]];
    else if (s.game === "pilot") {
      // flappy controller: hold the gap centre of the next gate
      const g = s.gates.filter((x) => x.x + 12 * FP > 40 * FP).sort((a, b) => a.x - b.x)[0];
      const target = g ? g.cy + Math.trunc(g.gap / 5) : 120 * FP;
      if (s.tick - last >= 4 && s.y > target && s.vy > -100) acts = [[s.tick, "T"]];
    } else if (s.tick - last >= 4) {
      const tapC = structuredClone(s);
      stepSim(tapC, [[tapC.tick, "T"]]);
      const tapF = future(structuredClone(tapC), 70);
      const idleF = future(structuredClone(s), 70);
      const val = (c) => (c.dead ? c.tick : 1e6) * 1000 + c.skill;
      if (val(tapF) > val(idleF)) acts = [[s.tick, "T"]];
    }
    if (acts.length) last = s.tick;
    stepSim(s, acts);
  }
  return { dead: s.dead, gained: s.skill - k0, survived: s.tick - start.tick };
}

const hash = (s) => JSON.stringify({ ...s, events: undefined });

/** client path: step tick by tick exactly like Arcade.tsx (revive on paid continue) */
function clientReplay(game, seed, inputs, endTick, continues) {
  const s = createSim(game, seed);
  const snaps = {};
  let i = 0;
  while (s.tick < endTick) {
    if (s.dead) {
      if (!continues.includes(s.tick)) break;
      revive(s);
      snaps[s.tick] = hash(s);
    }
    const acts = [];
    while (i < inputs.length && inputs[i][0] === s.tick) acts.push(inputs[i++]);
    stepSim(s, acts);
  }
  return { s, snaps };
}

for (const game of PLAY_IDS) {
  test(`${game}: lose -> paid continue x2 resumes a fair, playable state identical on client and server`, () => {
    let checked = 0;
    for (const seed of [101, 202, 303, 404]) {
      const run = anyRun(game, seed, "strong", seed + 7, { maxTicks: 60 * 900, continues: 2 });
      const deaths = run.deaths;
      if (deaths.length < 3) continue; // need both continues used and a final loss
      checked += 1;
      const conts = deaths.slice(0, 2);
      const end = run.sim.tick;
      const { s: client, snaps } = clientReplay(game, seed, run.inputs, end, conts);
      const server = simulate(game, seed, run.inputs, end, conts);
      assert.equal(hash(client), hash(server), "final state equal");
      for (const t of conts) {
        // server state at the resume tick (re-sim including the continue event)
        const sv = simulate(game, seed, run.inputs, t, conts.filter((c) => c < t));
        assert.ok(sv.dead, "dead at the continue tick");
        revive(sv);
        assert.equal(hash(sv), snaps[t], `resume state hash equal at ${t}`);
        assert.equal(sv.hold, true, "waits for tap when ready");
        // frozen until tapped: no hazard can kill a waiting player
        const idle = structuredClone(sv);
        for (let k = 0; k < 600; k += 1) stepSim(idle, []);
        assert.equal(idle.dead, false, "nothing happens before the ready tap");
        // the next actions after the continue can succeed: a good player keeps progressing
        const o = oracle(sv, 300);
        assert.ok(o.gained >= 2 && o.survived >= 120, `${game} seed ${seed} resume at ${t} is winnable ${JSON.stringify(o)}`);
        if (game === "stack") {
          const top = sv.blocks[sv.blocks.length - 1];
          assert.ok(top.w >= 40 * FP, "top block playable width");
          assert.equal(sv.w, top.w, "sliding block equals top block width");
          // a well-timed drop lands
          const c = structuredClone(sv);
          stepSim(c, [[c.tick, "T"]]);
          const h0 = c.height;
          let guard = 0;
          while (Math.abs(c.x - top.x) > FP && guard++ < 2000) stepSim(c, []);
          stepSim(c, [[c.tick, "T"]]);
          assert.equal(c.dead, false, "well-timed drop after continue lands");
          assert.equal(c.height, h0 + 1);
        }
      }
    }
    assert.ok(checked >= 2, `${game}: enough runs exercised continues (${checked})`);
  });
}

test("stack: user's bug — near-miss sliver at ~30 floors, continue restores a playable tower (twice)", () => {
  const s = createSim("stack", 12345);
  const inputs = [];
  let phase = 0;
  const top = () => s.blocks[s.blocks.length - 1];
  while (!s.dead && s.tick < 60 * 600) {
    const acts = [];
    const p = top();
    const gap = s.tick - (inputs.at(-1)?.[0] ?? -9) >= 4;
    if (gap && phase === 0 && Math.abs(s.x - p.x) <= FP) acts.push([s.tick, "T"]);
    if (gap && phase === 1 && Math.abs(s.x - p.x - (p.w - FP)) <= 2 * FP) acts.push([s.tick, "T"]);
    inputs.push(...acts);
    stepSim(s, acts);
    if (s.height >= 30) phase = 1;
  }
  assert.ok(s.dead && s.height >= 30);
  assert.ok(top().w < 2 * FP, "repro: run ended on a sliver");
  const floors = s.height, score = s.score;
  for (let round = 0; round < 2; round += 1) {
    revive(s);
    assert.ok(s.height >= floors, "floors kept");
    assert.equal(s.score >= score, true);
    assert.ok(top().w >= 40 * FP && s.w === top().w);
    stepSim(s, [[s.tick, "T"]]); // tap when ready
    for (let k = 0; k < 3; k += 1) {
      let guard = 0;
      while (Math.abs(s.x - top().x) > FP && guard++ < 2000) stepSim(s, []);
      stepSim(s, [[s.tick, "T"]]);
      stepSim(s, []); stepSim(s, []); stepSim(s, []); stepSim(s, []);
      assert.equal(s.dead, false, "stacks again after continue");
    }
    // miss on purpose to use the next continue
    while (!s.dead) { let g = 0; while (Math.abs(s.x - top().x) < top().w + FP && g++ < 3000) stepSim(s, []); stepSim(s, [[s.tick, "T"]]); }
  }
});
