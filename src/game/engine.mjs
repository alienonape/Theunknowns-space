// Arcade game engine: the mechanics only. It is bundled into the browser and also run by the server's replay.
// It holds NO difficulty curves, ticket thresholds, seed derivation or replay validation. Those live only on the
// server (api/_lib/arcade-rules.mjs), which sends each run a ready RNG state and its difficulty params at start.
// Integer-only math (fixed point, FP = 256 units per pixel), fixed 60 Hz timestep, mulberry32 stepping.
export const FP = 256;
export const W = 160;
export const H = 240;
export const TICK_HZ = 60;

/** Display metadata only. */
export const GAMES = {
  runner: { id: "runner", hidden: true, name: "Void Runner", actions: ["L", "R", "J", "D"], skillLabel: "m" },
  catcher: { id: "catcher", hidden: true, name: "Signal Catcher", actions: ["M"], skillLabel: "signals" },
  stack: { id: "stack", name: "Unknown Stack", actions: ["T"], skillLabel: "floors" },
  pilot: { id: "pilot", name: "Wormhole Pilot", actions: ["T"], skillLabel: "gates" },
  orbit: { id: "orbit", name: "Orbit Hop", actions: ["T"], skillLabel: "hops" },
  beam: { id: "beam", name: "Beam Drop", actions: ["T"], skillLabel: "grabs" },
  flip: { id: "flip", name: "Gravity Flip", actions: ["T"], skillLabel: "dodges" },
};
export const GAME_IDS = Object.keys(GAMES);
export const PLAY_IDS = GAME_IDS.filter((id) => !GAMES[id].hidden);

function rng(s) {
  s.r = (s.r + 0x6d2b79f5) >>> 0;
  let t = s.r;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return (t ^ (t >>> 14)) >>> 0;
}
function ri(s, n) {
  return rng(s) % n;
}
function level(s, t) {
  const c = s.p.c;
  if (t < c[0]) return 0;
  return Math.min(1000, Math.trunc(((t - c[0]) * 1000) / c[1]));
}
function warm(s, t) {
  return Math.min(1000, Math.trunc((t * 1000) / s.p.c[0]));
}
/** Ticks of the gentle opening window for this run (from the server's params). */
export function easyTicks(s) {
  return s.p.c[0];
}
function ev(s, k, x, y, v) {
  s.events.push({ k, x: Math.trunc(x), y: Math.trunc(y), v: v || 0 });
}
export function segmentStart(s) {
  const st = s.segStarts || [];
  return st.length ? st[st.length - 1] : 0;
}

/** run = { r: uint32 RNG state, p: difficulty params } as issued by the server for this run. */
export function createSim(game, run) {
  if (!GAMES[game] || !run || !run.p) throw new Error("unknown game");
  const s = { game, tick: 0, dead: false, score: 0, skill: 0, combo: 0, bestCombo: 0, closes: 0, invuln: 0, events: [], r: run.r >>> 0, p: run.p, revives: 0 };
  INIT[game](s);
  return s;
}

export function stepSim(s, actions) {
  s.events = [];
  if (s.dead) return s;
  if (s.hold) {
    if (actions.length) {
      s.hold = false;
      s.invuln = Math.max(s.invuln || 0, 45);
      ev(s, "ready", 80, 120);
    }
    s.tick += 1;
    return s;
  }
  for (const act of actions) APPLY[s.game](s, act);
  if (!s.dead) STEP[s.game](s);
  if (s.invuln > 0) s.invuln -= 1;
  s.tick += 1;
  if (s.combo > s.bestCombo) s.bestCombo = s.combo;
  return s;
}

export function revive(s) {
  if (!s.dead) return s;
  s.dead = false;
  s.revives += 1;
  s.segStarts = [...(s.segStarts || []), s.skill];
  s.combo = 0;
  s.events = [];
  REVIVE[s.game](s);
  s.hold = true;
  ev(s, "revive", 80, 120);
  return s;
}

function die(s, x, y) {
  s.dead = true;
  s.combo = 0;
  ev(s, "die", x, y);
}

const LANES = [40, 80, 120];
const RUN_Y = 200 * FP;
const INIT = {
  runner(s) {
    s.lane = 1;
    s.px = LANES[1] * FP;
    s.jump = 0;
    s.dash = 0;
    s.dashCd = 0;
    s.dist = 0;
    s.next = s.p.g[12] * FP;
    s.obs = [];
    s.shards = 0;
    s.lastSwap = -99;
    s.speed = 0;
  },
  catcher(s) {
    s.px = 80 * FP;
    s.py = 190 * FP;
    s.tx = s.px;
    s.ty = s.py;
    s.shields = s.p.g[12];
    s.obs = [];
    s.next = s.p.g[13];
    s.caught = 0;
    s.wave = 1;
  },
  stack(s) {
    s.blocks = [{ x: 32 * FP, w: 96 * FP }];
    s.w = 96 * FP;
    s.x = 0;
    s.dir = 1;
    s.fuse = 0;
    s.height = 0;
    s.perfects = 0;
    s.chop = null;
  },
  pilot(s) {
    s.y = 120 * FP;
    s.vy = 0;
    s.gates = [];
    s.passed = 0;
    s.next = 0;
    s.scroll = 0;
    s.armed = false;
    s.armedAt = 0;
  },
};

const APPLY = {
  runner(s, a) {
    const k = a[1];
    const g = s.p.g;
    if (k === "L" && s.lane > 0) {
      s.lane -= 1;
      s.lastSwap = s.tick;
    } else if (k === "R" && s.lane < 2) {
      s.lane += 1;
      s.lastSwap = s.tick;
    } else if (k === "J" && s.jump === 0) {
      s.jump = g[13];
      ev(s, "jump", s.px / FP, 200);
    } else if (k === "D" && s.dashCd === 0) {
      s.dash = g[14];
      s.dashCd = g[15];
      ev(s, "dash", s.px / FP, 200);
    }
  },
  catcher(s, a) {
    if (a[1] !== "M") return;
    const x = Math.max(0, Math.min(W, a[2] | 0));
    const y = Math.max(40, Math.min(H - 6, a[3] | 0));
    s.tx = x * FP;
    s.ty = y * FP;
  },
  stack(s, a) {
    if (a[1] === "T") dropBlock(s);
  },
  pilot(s, a) {
    if (a[1] === "T") {
      if (!s.armed) s.armedAt = s.tick;
      s.armed = true;
      s.vy = -s.p.g[0];
      ev(s, "thrust", 40, s.y / FP);
    }
  },
};

function spawnRunner(s) {
  const g = s.p.g;
  const t = s.tick;
  const lv = level(s, t);
  const lanes = [0, 1, 2];
  for (let i = 2; i > 0; i -= 1) {
    const j = ri(s, i + 1);
    const tmp = lanes[i];
    lanes[i] = lanes[j];
    lanes[j] = tmp;
  }
  const count = t < g[4] ? 1 : ri(s, 1000) < g[5] + Math.trunc(lv / 2) ? 2 : 1;
  for (let i = 0; i < count; i += 1) {
    const tall = t < g[6] ? 0 : ri(s, 1000) < g[7] + Math.trunc(lv / 4) ? 1 : 0;
    s.obs.push({ lane: lanes[i], y: -10 * FP, type: tall, done: false });
  }
  if (ri(s, 1000) < g[8]) s.obs.push({ lane: lanes[2], y: -10 * FP, type: 2, done: false });
  const gap = g[9] - Math.trunc((g[10] * lv) / 1000) - Math.trunc((g[11] * warm(s, t)) / 1000);
  s.next = gap * FP;
}

const STEP = {
  runner(s) {
    const g = s.p.g;
    const t = s.tick;
    const sp = g[0] + Math.trunc((g[1] * warm(s, t)) / 1000) + Math.trunc((g[2] * level(s, t)) / 1000) + (s.dash > 0 ? g[3] : 0);
    s.speed = sp;
    s.dist += sp;
    const tx = LANES[s.lane] * FP;
    const dx = tx - s.px;
    const mv = 9 * FP;
    s.px += dx > mv ? mv : dx < -mv ? -mv : dx;
    if (s.jump > 0) s.jump -= 1;
    if (s.dash > 0) s.dash -= 1;
    if (s.dashCd > 0) s.dashCd -= 1;
    s.next -= sp;
    if (s.next <= 0) spawnRunner(s);
    const myLane = Math.round(s.px / FP / 40) - 1;
    for (const o of s.obs) {
      const prev = o.y;
      o.y += sp;
      if (o.done || !(prev < RUN_Y && o.y >= RUN_Y)) continue;
      o.done = true;
      const ox = LANES[o.lane];
      if (o.lane !== myLane) {
        if (o.type === 1 && s.tick - s.lastSwap < 14 && Math.abs(o.lane - myLane) === 1) {
          s.closes += 1;
          s.score += 5;
          ev(s, "close", ox, 200, 5);
        }
        continue;
      }
      if (o.type === 2) {
        s.shards += 1;
        s.combo += 1;
        const pts = 20 + 5 * Math.min(10, s.combo);
        s.score += pts;
        o.gone = true;
        ev(s, "shard", ox, 200, pts);
        continue;
      }
      if (s.dash > 0 || s.invuln > 0) {
        if (s.dash > 0) {
          s.score += 15;
          ev(s, "smash", ox, 200, 15);
        }
        o.gone = true;
        continue;
      }
      if (o.type === 0 && s.jump > 0) {
        s.score += s.jump < 8 || s.jump > 28 ? 10 : 4;
        if (s.jump < 8 || s.jump > 28) {
          s.closes += 1;
          ev(s, "close", ox, 200, 10);
        }
        continue;
      }
      die(s, ox, 200);
      return;
    }
    s.obs = s.obs.filter((o) => !o.gone && o.y < (H + 20) * FP);
    s.skill = Math.trunc(s.dist / (FP * 10));
    if (s.tick % 6 === 0) s.score += 1;
  },
  catcher(s) {
    const g = s.p.g;
    const t = s.tick;
    const lv = level(s, t);
    const wm = warm(s, t);
    const maxv = 4 * FP;
    const dx = s.tx - s.px;
    const dy = s.ty - s.py;
    s.px += dx > maxv ? maxv : dx < -maxv ? -maxv : dx;
    s.py += dy > maxv ? maxv : dy < -maxv ? -maxv : dy;
    s.wave = 1 + Math.trunc(t / 900);
    s.next -= 1;
    if (s.next <= 0) {
      const corruptP = g[0] + Math.trunc((g[1] * wm) / 1000) + Math.trunc((g[2] * lv) / 1000);
      const r = ri(s, 1000);
      const kind = r < corruptP ? 1 : r > 960 ? 2 : 0;
      const side = t > s.p.c[0] && ri(s, 1000) < g[3] ? (ri(s, 2) ? 1 : 2) : 0;
      let x;
      let y;
      if (side === 0) {
        x = (8 + ri(s, W - 16)) * FP;
        y = -6 * FP;
      } else {
        x = side === 1 ? -6 * FP : (W + 6) * FP;
        y = (20 + ri(s, 120)) * FP;
      }
      const aimX = (16 + ri(s, W - 32)) * FP;
      const aimY = (H + 10) * FP;
      const speed = g[4] + Math.trunc((g[5] * wm) / 1000) + Math.trunc((g[6] * lv) / 1000) + ri(s, g[7]);
      const ddx = aimX - x;
      const ddy = aimY - y;
      const len = Math.max(1, Math.abs(ddx) + Math.abs(ddy));
      const sm = kind === 1 && t > s.p.c[0] && ri(s, 1000) < g[8] ? 1 : 0;
      s.obs.push({ x, y, vx: Math.trunc((ddx * speed) / len), vy: Math.trunc((ddy * speed) / len), kind, near: false, homing: sm });
      s.next = Math.max(g[9], g[10] - Math.trunc((g[11] * wm) / 1000) - Math.trunc((g[14] * lv) / 1000));
    }
    const keep = [];
    for (const o of s.obs) {
      if (o.homing && o.y < s.py) {
        o.vx += o.x < s.px ? 6 : -6;
      }
      o.x += o.vx;
      o.y += o.vy;
      const ax = Math.abs(o.x - s.px);
      const ay = Math.abs(o.y - s.py);
      const d = ax > ay ? ax : ay;
      if (o.kind !== 1 && d <= 11 * FP) {
        s.combo += 1;
        s.caught += 1;
        const pts = (o.kind === 2 ? 50 : 10) * (1 + Math.trunc(Math.min(s.combo, 30) / 5));
        s.score += pts;
        ev(s, o.kind === 2 ? "gold" : "catch", o.x / FP, o.y / FP, pts);
        continue;
      }
      if (o.kind === 1) {
        if (d <= 7 * FP && s.invuln === 0) {
          s.shields -= 1;
          s.combo = 0;
          s.invuln = 60;
          ev(s, "hit", o.x / FP, o.y / FP, s.shields);
          if (s.shields <= 0) {
            die(s, s.px / FP, s.py / FP);
            return;
          }
          continue;
        }
        if (!o.near && d <= 15 * FP && d > 7 * FP) {
          o.near = true;
          s.closes += 1;
          s.score += 3;
          ev(s, "close", o.x / FP, o.y / FP, 3);
        }
      }
      if (o.y > (H + 12) * FP || o.x < -14 * FP || o.x > (W + 14) * FP) {
        if (o.kind !== 1 && s.combo > 0) {
          s.combo = 0;
          ev(s, "drop", o.x / FP, H - 4);
        }
        continue;
      }
      keep.push(o);
    }
    s.obs = keep;
    s.skill = s.caught;
  },
  stack(s) {
    const g = s.p.g;
    const lv = level(s, s.tick);
    const v = g[0] + Math.min(g[1], s.height * g[2]) + Math.trunc((g[3] * lv) / 1000);
    s.x += s.dir * v;
    const maxX = W * FP - s.w;
    if (s.x >= maxX) {
      s.x = maxX;
      s.dir = -1;
    }
    if (s.x <= 0) {
      s.x = 0;
      s.dir = 1;
    }
    s.fuse += 1;
    const fuseMax = Math.max(g[4], g[5] - s.height * g[6] - Math.trunc((g[7] * lv) / 1000));
    s.fuseMax = fuseMax;
    if (s.fuse >= fuseMax) {
      ev(s, "fuse", s.x / FP + s.w / FP / 2, 60);
      dropBlock(s);
    }
    s.skill = s.height;
  },
  pilot(s) {
    if (!s.armed) return;
    const g = s.p.g;
    const t = s.tick - s.armedAt;
    const lv = level(s, t);
    const wm = warm(s, t);
    s.vy = Math.min(g[1] * FP, s.vy + g[2] + Math.trunc((g[3] * lv) / 1000));
    s.y += s.vy;
    const sp = g[4] + Math.trunc((g[5] * wm) / 1000) + Math.trunc((g[6] * lv) / 1000);
    s.scroll += sp;
    s.next -= sp;
    if (s.next <= 0) {
      const gap = g[7] - Math.trunc((g[8] * wm) / 1000) - Math.trunc((g[9] * lv) / 1000);
      const cy = (gap / 2 + 16 + ri(s, H - gap - 32)) * FP;
      const shift = t > s.p.c[0] ? g[10] + Math.trunc((g[11] * lv) / 1000) : t > g[13] ? g[12] : 0;
      s.gates.push({ x: (W + 12) * FP, cy, base: cy, gap: gap * FP, shift: shift * FP, ph: ri(s, 240), passed: false });
      s.next = (g[14] - Math.trunc((g[15] * lv) / 1000)) * FP;
    }
    const sy = s.y;
    if (sy < 6 * FP && t < s.p.c[0]) {
      s.y = 6 * FP;
      if (s.vy < 0) s.vy = 0;
    } else if (sy < 0 || sy > H * FP) {
      if (s.invuln > 0) {
        s.y = sy < 0 ? 0 : H * FP;
        s.vy = 0;
      } else {
        die(s, 40, sy / FP);
        return;
      }
    }
    for (const gt of s.gates) {
      gt.x -= sp;
      if (gt.shift) {
        const ph = (t + gt.ph) % 240;
        const tri = ph < 120 ? ph : 240 - ph;
        gt.cy = gt.base + Math.trunc(((tri - 60) * gt.shift) / 60);
        const lo = Math.trunc(gt.gap / 2) + 8 * FP;
        const hi = H * FP - lo;
        if (gt.cy < lo) gt.cy = lo;
        if (gt.cy > hi) gt.cy = hi;
      }
      const half = Math.trunc(gt.gap / 2);
      const inX = Math.abs(gt.x - 40 * FP) <= 13 * FP;
      if (inX && s.invuln === 0 && (sy - 3 * FP < gt.cy - half || sy + 3 * FP > gt.cy + half)) {
        die(s, 40, sy / FP);
        return;
      }
      if (!gt.passed && gt.x < 27 * FP) {
        gt.passed = true;
        s.passed += 1;
        s.combo += 1;
        const edge = Math.min(Math.abs(sy - (gt.cy - half)), Math.abs(sy - (gt.cy + half)));
        let pts = 10 + Math.min(10, s.combo);
        if (edge < 10 * FP) {
          pts += 5;
          s.closes += 1;
          ev(s, "close", 40, sy / FP, 5);
        }
        s.score += pts;
        ev(s, "gate", 40, sy / FP, pts);
      }
    }
    s.gates = s.gates.filter((gt) => gt.x > -20 * FP);
    s.skill = s.passed;
  },
};

function dropBlock(s) {
  const g = s.p.g;
  const prev = s.blocks[s.blocks.length - 1];
  const off = s.x - prev.x;
  const ao = Math.abs(off);
  if (ao <= g[8] * FP) {
    s.perfects += 1;
    s.combo += 1;
    let w = prev.w;
    if (s.combo >= g[9]) w = Math.min(96 * FP, w + g[10] * FP);
    const x = Math.max(0, Math.min(W * FP - w, prev.x - Math.trunc((w - prev.w) / 2)));
    s.blocks.push({ x, w });
    s.w = w;
    const pts = 10 + 10 * Math.min(10, s.combo);
    s.score += pts;
    ev(s, "perfect", (x + w / 2) / FP, 0, pts);
  } else {
    const overlap = prev.w - ao;
    if (overlap <= 0) {
      s.chop = { x: s.x, w: s.w, tick: s.tick };
      die(s, (s.x + s.w / 2) / FP, 0);
      return;
    }
    const x = off > 0 ? s.x : prev.x;
    s.chop = { x: off > 0 ? prev.x + prev.w : s.x, w: ao, tick: s.tick };
    s.blocks.push({ x, w: overlap });
    s.w = overlap;
    s.combo = 0;
    let pts = 10;
    if (ao <= 5 * FP) {
      s.closes += 1;
      pts += 3;
      ev(s, "close", (x + overlap / 2) / FP, 0, 3);
    }
    s.score += pts;
    ev(s, "place", (x + overlap / 2) / FP, 0, pts);
  }
  s.height += 1;
  s.fuse = 0;
  s.dir = s.height % 2 === 0 ? 1 : -1;
  s.x = s.dir === 1 ? 0 : W * FP - s.w;
  s.skill = s.height;
}

const REVIVE = {
  runner(s) {
    s.obs = s.obs.filter((o) => o.y < 60 * FP);
    s.invuln = 90;
    s.jump = 0;
    s.dash = 0;
  },
  catcher(s) {
    s.shields = s.p.g[12];
    s.obs = s.obs.filter((o) => o.kind !== 1);
    s.invuln = 90;
  },
  stack(s) {
    const MIN_W = 40 * FP;
    let top = s.blocks[s.blocks.length - 1];
    if (top.w < MIN_W && s.blocks.length > 1) {
      s.blocks.pop();
      top = s.blocks[s.blocks.length - 1];
    }
    if (top.w < MIN_W) {
      const cx = top.x + Math.trunc(top.w / 2);
      const x = Math.max(0, Math.min(W * FP - MIN_W, cx - Math.trunc(MIN_W / 2)));
      top = { x, w: MIN_W };
      s.blocks[s.blocks.length - 1] = top;
    }
    s.w = top.w;
    s.chop = null;
    s.fuse = 0;
    s.dir = s.height % 2 === 0 ? 1 : -1;
    s.x = s.dir === 1 ? 0 : W * FP - s.w;
  },
  pilot(s) {
    s.gates = s.gates.filter((gt) => gt.x > (W + 20) * FP || gt.x < 20 * FP);
    const nextGate = s.gates.find((gt) => gt.x > 40 * FP);
    s.y = nextGate ? nextGate.cy : 120 * FP;
    s.vy = 0;
    s.invuln = 60;
  },
};

/* ---------------- one-tap games ---------------- */
const SIN = [0,25,50,75,100,125,150,175,200,224,249,273,297,321,345,369,392,415,438,460,483,505,526,548,569,590,610,630,650,669,688,706,724,742,759,775,792,807,822,837,851,865,878,891,903,915,926,936,946,955,964,972,980,987,993,999,1004,1009,1013,1016,1019,1021,1023,1024,1024,1024,1023,1021,1019,1016,1013,1009,1004,999,993,987,980,972,964,955,946,936,926,915,903,891,878,865,851,837,822,807,792,775,759,742,724,706,688,669,650,630,610,590,569,548,526,505,483,460,438,415,392,369,345,321,297,273,249,224,200,175,150,125,100,75,50,25,0,-25,-50,-75,-100,-125,-150,-175,-200,-224,-249,-273,-297,-321,-345,-369,-392,-415,-438,-460,-483,-505,-526,-548,-569,-590,-610,-630,-650,-669,-688,-706,-724,-742,-759,-775,-792,-807,-822,-837,-851,-865,-878,-891,-903,-915,-926,-936,-946,-955,-964,-972,-980,-987,-993,-999,-1004,-1009,-1013,-1016,-1019,-1021,-1023,-1024,-1024,-1024,-1023,-1021,-1019,-1016,-1013,-1009,-1004,-999,-993,-987,-980,-972,-964,-955,-946,-936,-926,-915,-903,-891,-878,-865,-851,-837,-822,-807,-792,-775,-759,-742,-724,-706,-688,-669,-650,-630,-610,-590,-569,-548,-526,-505,-483,-460,-438,-415,-392,-369,-345,-321,-297,-273,-249,-224,-200,-175,-150,-125,-100,-75,-50,-25];
const sinA = (a) => SIN[(a >> 4) & 255];
const cosA = (a) => SIN[((a >> 4) + 64) & 255];

function genPlanet(s) {
  const g = s.p.g;
  const prev = s.planets[s.planets.length - 1];
  const n = s.planets.length;
  const y = prev.y - (g[0] + ri(s, g[1])) * FP;
  const x = (30 + ri(s, 100)) * FP;
  const r = Math.max(g[2], g[3] - Math.trunc(n / g[4]));
  s.planets.push({ x, y, r });
}
/** Capture radius bonus shown around the next planet in the opening window (render helper). */
export function orbitEase(s) {
  return s.tick < s.p.c[0] ? s.p.g[5] : 0;
}

INIT.orbit = (s) => {
  s.planets = [{ x: 80 * FP, y: 170 * FP, r: 16 }];
  genPlanet(s);
  genPlanet(s);
  s.cur = 0;
  s.a = 1024;
  s.w = s.p.g[8];
  s.mode = 0;
  s.fuse = 0;
  s.fuseMax = s.p.g[12];
  s.hops = 0;
  s.fx = 0; s.fy = 0; s.vx = 0; s.vy = 0; s.flyLeft = 0; s.hit = false; s.perfectShot = false; s.launchA = 0;
};
APPLY.orbit = (s, act) => {
  if (act[1] !== "T" || s.mode !== 0) return;
  const g = s.p.g;
  const P = s.planets[s.cur];
  const N = s.planets[s.cur + 1];
  const c = cosA(s.a);
  const sn = sinA(s.a);
  const rr = (P.r + 7) * FP;
  const sx = P.x + Math.trunc((c * rr) / 1024);
  const sy = P.y + Math.trunc((sn * rr) / 1024);
  const dx = N.x - sx;
  const dy = N.y - sy;
  const t = Math.trunc((dx * c + dy * sn) / 1024);
  const perp = Math.abs(Math.trunc((dx * sn - dy * c) / 1024));
  const capR = (N.r + g[6] + orbitEase(s)) * FP;
  s.hit = t > 0 && perp <= capR;
  s.perfectShot = s.hit && perp <= g[7] * FP;
  s.closeShot = s.hit && !s.perfectShot && perp > capR - 3 * FP;
  const speed = 5 * FP;
  s.vx = Math.trunc((c * speed) / 1024);
  s.vy = Math.trunc((sn * speed) / 1024);
  s.fx = sx;
  s.fy = sy;
  s.flyLeft = s.hit ? Math.max(1, Math.trunc((t - N.r * FP) / speed)) : 50;
  s.launchA = s.a;
  s.mode = 1;
  ev(s, "launch", sx / FP, sy / FP);
};
STEP.orbit = (s) => {
  const g = s.p.g;
  if (s.mode === 0) {
    s.a = (s.a + s.w + 4096) % 4096;
    s.fuse += 1;
    if (s.fuse >= s.fuseMax) {
      const P = s.planets[s.cur];
      die(s, P.x / FP, P.y / FP);
    }
  } else {
    s.fx += s.vx;
    s.fy += s.vy;
    s.flyLeft -= 1;
    if (s.flyLeft <= 0) {
      if (!s.hit) {
        die(s, s.fx / FP, s.fy / FP);
        return;
      }
      s.cur += 1;
      s.hops += 1;
      const N = s.planets[s.cur];
      s.mode = 0;
      s.a = (s.launchA + 2048) % 4096;
      const lv = level(s, s.tick);
      const mag = g[8] + Math.min(g[9], s.hops * g[10]) + Math.trunc((g[11] * lv) / 1000);
      s.w = s.hops % 2 === 0 ? mag : -mag;
      s.fuse = 0;
      s.fuseMax = Math.max(g[13], g[12] - s.hops * g[14] - Math.trunc((g[15] * lv) / 1000));
      genPlanet(s);
      if (s.planets.length > 8) {
        s.planets.splice(0, 1);
        s.cur -= 1;
      }
      let pts = 10;
      if (s.perfectShot) {
        s.combo += 1;
        pts += 10 * Math.min(10, s.combo);
        ev(s, "perfect", N.x / FP, N.y / FP, pts);
      } else {
        s.combo = 0;
        if (s.closeShot) {
          s.closes += 1;
          pts += 3;
          ev(s, "close", N.x / FP, N.y / FP, 3);
        }
        ev(s, "gate", N.x / FP, N.y / FP, pts);
      }
      s.score += pts;
    }
  }
  s.skill = s.hops;
};
REVIVE.orbit = (s) => {
  s.mode = 0;
  s.fuse = 0;
  s.a = 1024;
};

const BEAM_N = 9;
const BEAM_SP = 26;
const BEAM_L = BEAM_N * BEAM_SP;
export function beamX(s, i) {
  return (((i * BEAM_SP * FP + s.off) % (BEAM_L * FP)) + BEAM_L * FP) % (BEAM_L * FP) - Math.trunc(((BEAM_L - W) * FP) / 2);
}
INIT.beam = (s) => {
  const g = s.p.g;
  s.off = 0;
  s.v = g[0];
  s.dir = 1;
  s.target = ri(s, BEAM_N);
  s.shields = 3;
  s.cd = 0;
  s.fuse = 0;
  s.fuseMax = g[7];
  s.grabs = 0;
  s.beamT = 0;
  s.hw = g[4];
};
APPLY.beam = (s, act) => {
  const g = s.p.g;
  if (act[1] !== "T" || s.cd > 0) return;
  s.cd = g[11];
  s.beamT = 8;
  let hitI = -1;
  let hd = 0;
  for (let i = 0; i < BEAM_N; i += 1) {
    const d = Math.abs(beamX(s, i) - 80 * FP);
    if (d <= s.hw) { hitI = i; hd = d; }
  }
  const td = Math.abs(beamX(s, s.target) - 80 * FP);
  if (hitI === s.target) {
    s.grabs += 1;
    let pts = 10;
    if (hd <= g[12]) {
      s.combo += 1;
      pts += 10 * Math.min(10, s.combo);
      ev(s, "perfect", 80, 196, pts);
    } else {
      s.combo = Math.max(0, s.combo - 1);
      ev(s, "catch", 80, 196, pts);
    }
    s.score += pts;
    let nt = ri(s, BEAM_N - 1);
    if (nt >= s.target) nt += 1;
    s.target = nt;
    const lv = level(s, s.tick);
    s.v = Math.min(g[1], g[0] + s.grabs * g[2] + Math.trunc((g[3] * lv) / 1000));
    s.hw = Math.max(g[6], g[4] - s.grabs * g[5]);
    if (s.tick > s.p.c[0] && ri(s, 1000) < g[10]) s.dir = -s.dir;
    s.fuse = 0;
    s.fuseMax = Math.max(g[8], g[7] - s.grabs * g[9]);
    return;
  }
  s.combo = 0;
  if (td <= 13 * FP) {
    s.closes += 1;
    ev(s, "close", 80, 190, 0);
  }
  if (hitI >= 0) {
    s.shields -= 1;
    ev(s, "hit", 80, 196, s.shields);
    if (s.shields <= 0) die(s, 80, 196);
  } else ev(s, "drop", 80, 196);
};
STEP.beam = (s) => {
  s.off += s.dir * s.v;
  if (s.cd > 0) s.cd -= 1;
  if (s.beamT > 0) s.beamT -= 1;
  s.fuse += 1;
  if (s.fuse >= s.fuseMax) {
    s.fuse = 0;
    s.shields -= 1;
    s.combo = 0;
    ev(s, "hit", 80, 196, s.shields);
    if (s.shields <= 0) {
      die(s, 80, 196);
      return;
    }
    let nt = ri(s, BEAM_N - 1);
    if (nt >= s.target) nt += 1;
    s.target = nt;
  }
  s.skill = s.grabs;
};
REVIVE.beam = (s) => {
  s.shields = 3;
  s.fuse = 0;
  s.cd = 30;
};

const FLOOR_Y = 192 * FP;
const CEIL_Y = 48 * FP;
INIT.flip = (s) => {
  s.side = 0;
  s.y = FLOOR_Y;
  s.vy = 0;
  s.obs = [];
  s.next = s.p.g[13] * FP;
  s.cleared = 0;
  s.dist = 0;
  s.lastFlip = -99;
  s.lastSide = 0;
};
APPLY.flip = (s, act) => {
  if (act[1] !== "T") return;
  s.side = 1 - s.side;
  s.lastFlip = s.tick;
  ev(s, "jump", 40, s.y / FP);
};
STEP.flip = (s) => {
  const g = s.p.g;
  const t = s.tick;
  const lv = level(s, t);
  const wm = warm(s, t);
  const lf = Math.min(1000, lv * g[0]);
  const sp = g[1] + Math.trunc((g[2] * wm) / 1000) + Math.trunc((g[3] * lf) / 1000);
  s.dist += sp;
  const ty = s.side ? CEIL_Y : FLOOR_Y;
  const dir = ty > s.y ? 1 : -1;
  if (s.y !== ty) {
    s.vy += dir * 170;
    if (s.vy > 9 * FP) s.vy = 9 * FP;
    if (s.vy < -9 * FP) s.vy = -9 * FP;
    s.y += s.vy;
    if ((dir === 1 && s.y >= ty) || (dir === -1 && s.y <= ty)) {
      s.y = ty;
      s.vy = 0;
    }
  } else s.vy = 0;
  s.next -= sp;
  if (s.next <= 0) {
    const len = (g[4] + ri(s, g[5]) + Math.trunc((g[6] * lf) / 1000)) * FP;
    let side = ri(s, 2);
    if (t < g[14] && s.obs.length) side = 1 - s.obs[s.obs.length - 1].side;
    s.obs.push({ x: (W + 10) * FP, len, side, passed: false });
    let gap = Math.max(g[7], g[8] - Math.trunc((g[9] * wm) / 1000) - Math.trunc((g[10] * lf) / 1000));
    if (t > s.p.c[0] && ri(s, 1000) < g[11]) gap = g[12] + Math.trunc((sp * 10) / FP);
    s.next = len + gap * FP;
  }
  const keep = [];
  for (const o of s.obs) {
    o.x -= sp;
    const over = o.x <= 46 * FP && o.x + o.len >= 34 * FP;
    if (over && s.invuln === 0) {
      if ((o.side === 0 && s.y >= 178 * FP) || (o.side === 1 && s.y <= 62 * FP)) {
        die(s, 40, s.y / FP);
        return;
      }
    }
    if (!o.passed && o.x + o.len < 34 * FP) {
      o.passed = true;
      s.cleared += 1;
      s.combo += 1;
      let pts = 10 + Math.min(10, s.combo);
      if (t - s.lastFlip < 14 && s.lastFlip >= 0) {
        s.closes += 1;
        pts += 5;
        ev(s, "close", 40, s.y / FP, 5);
      }
      s.score += pts;
      ev(s, "gate", 40, s.y / FP, pts);
    }
    if (o.x + o.len > -10 * FP) keep.push(o);
  }
  s.obs = keep;
  s.skill = s.cleared;
};
REVIVE.flip = (s) => {
  s.obs = s.obs.filter((o) => o.x > (W + 4) * FP || o.x + o.len < 30 * FP);
  s.next = Math.max(s.next, 60 * FP);
  s.invuln = 60;
  s.y = s.side ? CEIL_Y : FLOOR_Y;
  s.vy = 0;
};
