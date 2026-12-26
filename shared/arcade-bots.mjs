// Test-only "human-ish" bots that play through the shared sim to record legit input logs.
import { newSim as createSim, stepSim, revive, FP, W, MIN_TAP_GAP } from "../api/_lib/arcade-rules.mjs";

function prng(seed) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
    return x / 4294967296;
  };
}

/** Plays until death or maxTicks. Returns { inputs, endTick, sim }. jitter adds human-like noise. */
export function botRun(game, seed, maxTicks, opts = {}) {
  const R = prng(opts.rngSeed || 12345);
  const s = createSim(game, seed);
  const inputs = [];
  let lastTap = -99;
  let pending = null;
  const decide = DECIDE[game];
  const deaths = [];
  let revives = opts.revives || 0;
  while (s.tick < maxTicks) {
    if (s.dead) {
      deaths.push(s.tick);
      if (revives <= 0) break;
      revives -= 1;
      revive(s);
      for (let w = 0; w < 30; w += 1) stepSim(s, []);
      { const ra = s.game === "catcher" ? [s.tick, "M", 80, 200] : [s.tick, "T"]; inputs.push(ra); stepSim(s, [ra]); lastTap = s.tick - 1; }
      pending = null;
    }
    const acts = [];
    if (pending && pending.at <= s.tick) {
      if (pending.act[1] === "M" || s.tick - lastTap >= MIN_TAP_GAP) {
        const a = [s.tick, ...pending.act.slice(1)];
        acts.push(a);
        inputs.push(a);
        if (a[1] !== "M") lastTap = s.tick;
      }
      pending = null;
    }
    if (!pending) {
      const act = decide(s, R);
      if (act) pending = { at: s.tick + (opts.perfect ? 0 : 1 + Math.floor(R() * 3)), act: [0, ...act] };
    }
    stepSim(s, acts);
  }
  return { inputs, endTick: s.tick, sim: s, deaths };
}

const DECIDE = {
  runner(s) {
    const lane = s.lane;
    const danger = (l) => s.obs.some((o) => !o.done && o.lane === l && o.type !== 2 && o.y > 120 * FP && o.y < 200 * FP);
    const low = s.obs.find((o) => !o.done && o.lane === lane && o.type === 0 && o.y > 170 * FP && o.y < 200 * FP);
    if (danger(lane)) {
      if (low && s.jump === 0 && !s.obs.some((o) => !o.done && o.lane === lane && o.type === 1 && o.y > 120 * FP)) return ["J"];
      if (lane > 0 && !danger(lane - 1)) return ["L"];
      if (lane < 2 && !danger(lane + 1)) return ["R"];
      if (s.dashCd === 0) return ["D"];
    }
    return null;
  },
  catcher(s, R) {
    let best = null;
    let bd = 1e12;
    for (const o of s.obs) {
      if (o.kind === 1) continue;
      const d = Math.abs(o.x - s.px) + Math.abs(o.y - s.py);
      if (o.y < s.py + 10 * FP && d < bd) { bd = d; best = o; }
    }
    let tx = best ? best.x / FP : 80;
    let ty = best ? Math.max(120, best.y / FP + 20) : 190;
    for (const o of s.obs) {
      if (o.kind !== 1) continue;
      const dx = s.px - o.x;
      const dy = s.py - o.y;
      if (Math.abs(dx) < 30 * FP && Math.abs(dy) < 40 * FP) { tx = s.px / FP + (dx >= 0 ? 30 : -30); ty = s.py / FP + (dy >= 0 ? 10 : -10); }
    }
    const cx = s.tx / FP;
    const cy = s.ty / FP;
    tx = cx + Math.max(-18, Math.min(18, tx - cx));
    ty = cy + Math.max(-18, Math.min(18, ty - cy));
    tx = Math.max(0, Math.min(W, Math.round(tx + (R() - 0.5) * 3)));
    ty = Math.max(40, Math.min(234, Math.round(ty + (R() - 0.5) * 3)));
    if (s.tick % (1 + Math.floor(R() * 3)) !== 0) return null;
    return ["M", tx, ty];
  },
  stack(s) {
    const prev = s.blocks[s.blocks.length - 1];
    const next = s.x + s.dir * 400 * 2;
    if (Math.abs(next - prev.x) < 3 * FP) return ["T"];
    return null;
  },
  pilot(s) {
    if (!s.armed) return ["T"];
    const g = s.gates.find((x) => x.x > 14 * FP);
    const cy = g ? g.cy : 120 * FP;
    if (s.y > cy + 6 * FP && s.vy > -100) return ["T"];
    return null;
  },
};
