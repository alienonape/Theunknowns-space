// Skill-model bots for economy calibration: human-like timing noise, reaction delay, lapses.
import { newSim as createSim, stepSim, revive, FP, W, MIN_TAP_GAP } from "../api/_lib/arcade-rules.mjs";

export function prng(seed) {
  let x = (Math.imul((seed >>> 0) ^ 0x9e3779b9, 0x85ebca6b) >>> 0) || 1;
  const u = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
  for (let i = 0; i < 20; i++) u();
  const g = () => Math.sqrt(-2 * Math.log(u() + 1e-12)) * Math.cos(2 * Math.PI * u());
  return { u, g };
}

// sigma: timing noise in ticks (stack) / aim noise px (pilot); delay: reaction ticks; lapse: chance per decision of a big mistake
export const TIERS = {
  weak: { stack: { sigma: 4.2, lapse: 0.04 }, pilot: { sigma: 14, delay: 10, lapse: 0.02 } },
  average: { stack: { sigma: 3.1, lapse: 0.025 }, pilot: { sigma: 11, delay: 8, lapse: 0.012 } },
  skilled: { stack: { sigma: 2.3, lapse: 0.015 }, pilot: { sigma: 8, delay: 7, lapse: 0.007 } },
  strong: { stack: { sigma: 1.7, lapse: 0.01 }, pilot: { sigma: 6, delay: 6, lapse: 0.004 } },
  elite: { stack: { sigma: 1.25, lapse: 0.006 }, pilot: { sigma: 4.5, delay: 5, lapse: 0.002 } },
  // calibration only (Nov 11 2026): above elite, for the top human level after the real-play anchor
  pro: { stack: { sigma: 0.95, lapse: 0.004 }, pilot: { sigma: 3.5, delay: 4, lapse: 0.0012 } },
};

function stackAlignTick(s) {
  const prev = s.blocks[s.blocks.length - 1];
  let x = s.x, dir = s.dir;
  const lvTick = s.tick;
  const lv = lvTick < 1200 ? 0 : Math.min(1000, Math.trunc(((lvTick - 1200) * 1000) / 7200));
  const v = 230 + Math.min(260, s.height * 9) + Math.trunc((420 * lv) / 1000);
  const maxX = W * FP - s.w;
  let best = 0, bd = Infinity;
  for (let k = 1; k < 260; k++) {
    x += dir * v;
    if (x >= maxX) { x = maxX; dir = -1; }
    if (x <= 0) { x = 0; dir = 1; }
    const d = Math.abs(x - prev.x);
    if (d < bd) { bd = d; best = k; }
    if (bd < 1 * FP && d > bd + 6 * FP) break;
  }
  return s.tick + best;
}

/** Play one run (optionally with paid continues). Returns { sim, inputs, endTick, deaths, segSkills }. */
export function skillRun(game, seed, tier, rngSeed, { maxTicks = 60 * 900, continues = 0 } = {}) {
  const P = TIERS[tier][game];
  const R = prng(rngSeed);
  const s = createSim(game, seed);
  const inputs = [];
  let lastTap = -99;
  let planned = null;
  let left = continues;
  const deaths = [];
  const hist = [];
  while (s.tick < maxTicks) {
    if (s.dead) {
      deaths.push(s.tick);
      if (left <= 0) break;
      left--;
      revive(s);
      for (let w = 0; w < 30; w += 1) stepSim(s, []);
      { const ra = s.game === "catcher" ? [s.tick, "M", 80, 200] : [s.tick, "T"]; inputs.push(ra); stepSim(s, [ra]); lastTap = s.tick - 1; }
      planned = null;
    }
    const acts = [];
    if (game === "stack") {
      if (planned == null) {
        const t = stackAlignTick(s) - 1; // tap applies before the step
        const err = R.u() < P.lapse ? (R.u() < 0.5 ? -1 : 1) * (6 + R.u() * 10) : R.g() * P.sigma;
        planned = Math.max(s.tick + 2, Math.round(t + err));
      }
      if (s.tick >= planned && s.tick - lastTap >= MIN_TAP_GAP) {
        acts.push([s.tick, "T"]);
        lastTap = s.tick;
        planned = null;
      }
    } else {
      hist.push({ y: s.y, vy: s.vy, g: s.gates.find((x) => x.x > 14 * FP) });
      const view = hist[Math.max(0, hist.length - 1 - P.delay)];
      if (!s.armed) {
        if (s.tick > 30) { acts.push([s.tick, "T"]); lastTap = s.tick; }
      } else if (s.tick - lastTap >= Math.max(MIN_TAP_GAP, 7)) {
        const cy = view.g ? view.g.cy : 120 * FP;
        const aim = cy + Math.round(R.g() * P.sigma * FP * 0.6);
        const k = 8;
        const pred = view.y + view.vy * k + Math.trunc((52 * k * k) / 2);
        let tap = pred > aim + 4 * FP;
        if (R.u() < P.lapse) tap = !tap;
        if (tap) { acts.push([s.tick, "T"]); lastTap = s.tick; }
      }
    }
    for (const a of acts) inputs.push(a);
    stepSim(s, acts);
  }
  return { sim: s, inputs, endTick: s.tick, deaths };
}

/* ---- generic one-tap timing bots (orbit, beam, flip): look ahead with a cloned sim, then add human timing noise ---- */
const TAP_SIGMA = { weak: 4.2, average: 3.1, skilled: 2.3, strong: 1.7, elite: 1.25, pro: 0.95 };
const TAP_LAPSE = { weak: 0.04, average: 0.025, skilled: 0.015, strong: 0.01, elite: 0.006, pro: 0.004 };

function cloneSim(s) {
  return structuredClone(s);
}
function ahead(s, k, tap) {
  const c = cloneSim(s);
  for (let i = 0; i < k && !c.dead; i++) stepSim(c, []);
  if (tap && !c.dead) stepSim(c, [[c.tick, "T"]]);
  return c;
}

function bestWindow(s, H, ok) {
  // first contiguous run of good tap offsets; return its center
  let start = -1;
  for (let k = 0; k < H; k++) {
    const good = ok(k);
    if (good && start < 0) start = k;
    if (!good && start >= 0) return Math.floor((start + k - 1) / 2);
  }
  return start >= 0 ? start : -1;
}

function planTap(game, s) {
  if (game === "orbit") {
    if (s.mode !== 0) return -1;
    return bestWindow(s, 360, (k) => { const c = ahead(s, k, false); if (c.dead) return false; stepSim(c, [[c.tick, "T"]]); return c.hit; });
  }
  if (game === "beam") {
    return bestWindow(s, 300, (k) => {
      const c = ahead(s, k, false);
      if (c.dead || c.cd > 0) return false;
      const g0 = c.grabs;
      stepSim(c, [[c.tick, "T"]]);
      return c.grabs > g0;
    });
  }
  // flip: if no-input dies soon, find window of flip ticks that survive ~40 ticks past the danger
  const idle = ahead(s, 90, false);
  if (!idle.dead) return -1;
  const D = idle.tick - s.tick;
  return bestWindow(s, D + 1, (k) => {
    const c = ahead(s, k, true);
    for (let i = 0; i < D - k + 30 && !c.dead; i++) stepSim(c, []);
    return !c.dead;
  });
}

export function tapRun(game, seed, tier, rngSeed, { maxTicks = 60 * 900, continues = 0 } = {}) {
  const R = prng(rngSeed);
  const s = createSim(game, seed);
  const inputs = [];
  const deaths = [];
  let left = continues;
  let planned = null;
  let lastTap = -99;
  while (s.tick < maxTicks) {
    if (s.dead) {
      deaths.push(s.tick);
      if (left <= 0) break;
      left--;
      revive(s);
      for (let w = 0; w < 30; w += 1) stepSim(s, []);
      { const ra = s.game === "catcher" ? [s.tick, "M", 80, 200] : [s.tick, "T"]; inputs.push(ra); stepSim(s, [ra]); lastTap = s.tick - 1; }
      planned = null;
    }
    const acts = [];
    if (planned == null && s.tick % 2 === 0) {
      const k = planTap(game, s);
      if (k >= 0) {
        const err = R.u() < TAP_LAPSE[tier] ? (R.u() < 0.5 ? -1 : 1) * (6 + R.u() * 10) : R.g() * TAP_SIGMA[tier];
        planned = Math.max(s.tick, Math.round(s.tick + k + err));
      }
    }
    if (planned != null && s.tick >= planned && s.tick - lastTap >= MIN_TAP_GAP) {
      acts.push([s.tick, "T"]);
      lastTap = s.tick;
      planned = null;
    }
    for (const a of acts) inputs.push(a);
    stepSim(s, acts);
  }
  return { sim: s, inputs, endTick: s.tick, deaths };
}

export function anyRun(game, seed, tier, rngSeed, opts) {
  return game === "stack" || game === "pilot" ? skillRun(game, seed, tier, rngSeed, opts) : tapRun(game, seed, tier, rngSeed, opts);
}
