// SERVER ONLY. Ticket thresholds, difficulty curves, seed derivation and replay validation for the arcade.
// Never import this from src/: the browser gets only the mechanics (src/game/engine.mjs) plus the per-run
// RNG state and difficulty params the server issues at run start.
import { createHmac } from "node:crypto";
import { GAMES as UI, GAME_IDS, PLAY_IDS, TICK_HZ, W, H, FP, createSim, stepSim, revive, segmentStart, beamX } from "../../src/game/engine.mjs";

export { GAME_IDS, PLAY_IDS, TICK_HZ, W, H, FP, createSim, stepSim, revive, segmentStart };
export const MIN_TAP_GAP = 4; // ticks (~67 ms). Faster discrete inputs are not humanly possible.
export const MAX_TAPS_PER_SEC = 12;
const MIN_CLOCK_GAP_MS = Math.floor(1000 / MAX_TAPS_PER_SEC);
// Beam Drop: first-tick window entries are anticipatable, so only extreme rates are flagged.
const FRAME_PERFECT_MIN = 8;
const FRAME_PERFECT_RATE = 0.7;
const INHUMAN_REACT_TICKS = 6;
const CURVE = [1200, 7200]; // gentle window, then ramp to full difficulty over 2 more minutes
export const EASY_TICKS = CURVE[0];

const TIERS = {
  runner: [550, 850, 1200, 1600, 2200],
  catcher: [60, 90, 125, 165, 210],
  stack: [81, 122, 179, 260, 365],
  pilot: [44, 66, 97, 141, 198],
  orbit: [38, 57, 84, 122, 171],
  beam: [85, 128, 188, 272, 383],
  flip: [81, 122, 179, 260, 365],
};
// Difficulty params per game; the index meaning is fixed by src/game/engine.mjs.
const DIFF = {
  runner: [400, 112, 900, 260, 600, 350, 300, 420, 650, 96, 52, 10, 140, 34, 14, 90],
  catcher: [180, 120, 330, 300, 300, 120, 520, 120, 250, 10, 42, 10, 3, 50, 22],
  stack: [230, 260, 9, 420, 130, 300, 4, 90, 2, 3, 4],
  pilot: [640, 5, 52, 10, 330, 60, 330, 96, 14, 26, 30, 40, 12, 600, 100, 16],
  orbit: [70, 20, 7, 16, 5, 6, 5, 3, 26, 40, 2, 30, 420, 170, 8, 90],
  beam: [220, 1150, 10, 450, 7 * FP, 14, 3 * FP + 128, 480, 220, 8, 260, 22, 1 * FP + 128],
  flip: [2, 330, 60, 520, 16, 14, 30, 40, 130, 30, 80, 300, 34, 150, 600],
};
/** Server view of each game: display data plus its ticket tiers. */
export const GAMES = Object.fromEntries(GAME_IDS.map((id) => [id, { ...UI[id], tiers: TIERS[id] }]));

const SECRET = process.env.RUN_TOKEN_SECRET || "dev-unknowns-signal-not-for-production";
/** Per-run difficulty params sent to the client at run start. */
export function paramsFor(game) {
  return { c: [...CURVE], g: [...DIFF[game]], tap: MIN_TAP_GAP, rate: MAX_TAPS_PER_SEC };
}
/** Seed derivation (server only): the client receives only the resulting 32-bit RNG state. */
export function rngFor(game, seed) {
  return createHmac("sha256", SECRET).update(`arcade-seed:${game}:${seed}`).digest().readUInt32BE(0);
}
export function runFor(game, seed) {
  return { r: rngFor(game, seed), p: paramsFor(game) };
}
export function newSim(game, seed) {
  return createSim(game, runFor(game, seed));
}

/* ---- Ticket economy ($3.50-$5.00 band, Nov 11 2026: tools/econ/v350/final.json). Server only; never sent to the browser. ---- */
export const MAX_TICKETS_PER_RUN = 1;
/** Whole-run skill (all lives of one run added together) needed for the day's first ticket. */
export const FIRST_TICKET_LINE = { stack: 62, pilot: 45, orbit: 25, beam: 65, flip: 68, runner: 550, catcher: 60 };
/** Each ticket already earned in the rolling 24 h (per wallet, all games) raises every line by this factor. */
export const LADDER_MULT = 1.05;
export const LADDER_WINDOW_MS = 24 * 60 * 60_000;
/**
 * Streak ticket: validated, unflagged paid plays (a run start and every paid Continue each count 1) without a ticket;
 * reaching this earns one, so the worst case is 5 x 25c = $1.25 a ticket, $6.25 a pass (was 4 until Nov 12 2026). Every ticket uses up to this many
 * counted plays and the rest carry over.
 */
export const PITY_PLAYS = 5;
/** The streak size before Nov 12 2026; only used to label older tickets that have no per-ticket record. */
export const LEGACY_PITY_PLAYS = 4;
export const TICKETS_PER_PASS = 5;
/** No weekly pass limit (removed Nov 11 2026); the only pass cap is the hidden per-wallet total in shared/pass-config.mjs. */
/** Line for a wallet that already earned k tickets in the last 24 h. */
export function ticketLine(game, k = 0) {
  return Math.round((FIRST_TICKET_LINE[game] ?? Infinity) * LADDER_MULT ** Math.max(0, k));
}
/** Tickets for a skill value at the base line (0 or 1: one ticket max per run). */
export function ticketsFor(game, skill, line = ticketLine(game, 0)) {
  return skill >= line ? 1 : 0;
}
export function segmentSkills(s) {
  const starts = [0, ...(s.segStarts || [])];
  const ends = [...(s.segStarts || []), s.skill];
  return starts.map((a, i) => Math.max(0, ends[i] - a));
}
/** Whole-run scoring: every life of the run adds up (s.skill is the run total). 1 ticket max per run. */
export function runTickets(s, line = ticketLine(s.game, 0)) {
  return Math.min(MAX_TICKETS_PER_RUN, (Number(s.skill) || 0) >= line ? 1 : 0);
}
/**
 * Vague progress toward the current line for the Continue pop-up: 0..3 glow levels. Coarse buckets only, and the top
 * bucket also covers runs already past the line, so the meter never tells a player exactly when to stop buying.
 */
export function heatLevel(skill, line) {
  if (!Number.isFinite(line) || line <= 0) return 0;
  const r = (Number(skill) || 0) / line;
  return r >= 0.75 ? 3 : r >= 0.45 ? 2 : r >= 0.2 ? 1 : 0;
}
export function nextTier(game, skill) {
  for (const t of TIERS[game]) if (skill < t) return t;
  return null;
}

/** Server replay of a full log. continues: ticks where a paid continue revived the run. */
export function simulate(game, seed, inputs, endTick, continues = []) {
  const s = newSim(game, seed);
  const cset = new Set(continues);
  let i = 0;
  while (s.tick < endTick) {
    if (s.dead) {
      if (cset.has(s.tick)) revive(s);
      else break;
    }
    const acts = [];
    while (i < inputs.length && inputs[i][0] < s.tick) i += 1;
    while (i < inputs.length && inputs[i][0] === s.tick) {
      acts.push(inputs[i]);
      i += 1;
    }
    stepSim(s, acts);
  }
  return s;
}

/** Wall-clock tap times (ms from run start), aligned with discrete (non-move) inputs. */
export function clockStats(times) {
  if (!Array.isArray(times) || times.length < 2) return {};
  const gaps = [];
  let prev = null;
  let fast = 0;
  let minGap = Infinity;
  for (const t of times) {
    if (!Number.isFinite(t) || t < 0) return { bad: true };
    if (prev != null) {
      if (t < prev) return { bad: true };
      const g = t - prev;
      gaps.push(g);
      if (g < minGap) minGap = g;
      if (g < 40) fast += 1;
    }
    prev = t;
  }
  return { clockGaps: gaps, minClockGap: Number.isFinite(minGap) ? minGap : null, fastTaps: fast };
}

/** Replay-backed play analysis. Beam Drop first: reaction after the wanted Unknown enters the beam window. */
export function analyzePlay(game, seed, inputs, endTick, continues = []) {
  const out = { grabs: 0, framePerfect: 0, inhumanReactions: 0 };
  if (game !== "beam" || !seed) return out;
  const s = newSim(game, seed);
  const cset = new Set(continues);
  let i = 0;
  let inWinSince = -1;
  let prevIn = false;
  while (s.tick < endTick) {
    if (s.dead) {
      if (cset.has(s.tick)) {
        revive(s);
        inWinSince = -1;
        prevIn = false;
      } else break;
    }
    const acts = [];
    while (i < inputs.length && inputs[i][0] < s.tick) i += 1;
    while (i < inputs.length && inputs[i][0] === s.tick) {
      acts.push(inputs[i]);
      i += 1;
    }
    const td = Math.abs(beamX(s, s.target) - 80 * FP);
    const inWin = td <= s.hw;
    if (inWin && !prevIn) inWinSince = s.tick;
    if (!inWin) inWinSince = -1;
    prevIn = inWin;
    const grabsBefore = s.grabs;
    stepSim(s, acts);
    if (s.grabs > grabsBefore) {
      out.grabs += 1;
      if (inWinSince >= 0) {
        const reaction = s.tick - 1 - inWinSince;
        if (reaction <= 0) out.framePerfect += 1;
        if (reaction < INHUMAN_REACT_TICKS) out.inhumanReactions += 1;
      }
      inWinSince = -1;
      prevIn = false;
    }
  }
  return out;
}

export function validateInputs(game, inputs, endTick, extra = {}) {
  const cfg = GAMES[game];
  if (!cfg) return { ok: false, reason: "unknown game" };
  if (!Array.isArray(inputs) || inputs.length > 40000) return { ok: false, reason: "bad input log" };
  if (!Number.isInteger(endTick) || endTick < 1 || endTick > 60 * 60 * 30) return { ok: false, reason: "bad end tick" };
  if (extra.times != null) {
    const discrete = inputs.filter((it) => it[1] !== "M").length;
    if (!Array.isArray(extra.times) || extra.times.length !== discrete) return { ok: false, reason: "bad input log" };
    const clock = clockStats(extra.times);
    if (clock.bad) return { ok: false, reason: "bad input log" };
  }
  let last = -1;
  let lastDiscrete = -999;
  let lastMove = -1;
  let lx = -1;
  let ly = -1;
  let ldx = 0;
  let ldy = 0;
  let same = 0;
  let maxSame = 0;
  let jumps = 0;
  const gaps = [];
  for (const it of inputs) {
    if (!Array.isArray(it) || !Number.isInteger(it[0])) return { ok: false, reason: "bad input" };
    const [t, a] = it;
    if (t < 0 || t >= endTick || t < last) return { ok: false, reason: "input out of order" };
    if (!cfg.actions.includes(a)) return { ok: false, reason: "unknown action" };
    if (a === "M") {
      if (!Number.isInteger(it[2]) || !Number.isInteger(it[3]) || it[2] < 0 || it[2] > W || it[3] < 0 || it[3] > H) return { ok: false, reason: "bad move" };
      if (t === lastMove) return { ok: false, reason: "impossible timing" };
      if (lx >= 0) {
        const dx = it[2] - lx;
        const dy = it[3] - ly;
        if (Math.abs(dx) + Math.abs(dy) > 70 && t - lastMove <= 3) jumps += 1;
        if ((dx !== 0 || dy !== 0) && dx === ldx && dy === ldy) {
          same += 1;
          if (same > maxSame) maxSame = same;
        } else same = 0;
        ldx = dx;
        ldy = dy;
      }
      lx = it[2];
      ly = it[3];
      lastMove = t;
    } else {
      if (t - lastDiscrete < MIN_TAP_GAP) return { ok: false, reason: "impossible timing" };
      if (lastDiscrete >= 0) gaps.push(t - lastDiscrete);
      lastDiscrete = t;
    }
    last = t;
  }
  const play = extra.seed ? analyzePlay(game, extra.seed, inputs, endTick, extra.continues || []) : {};
  const clock = extra.times ? clockStats(extra.times) : {};
  return { ok: true, flagged: robotic(gaps, { jumps, maxSame }, { ...play, ...clock }) };
}

function stdev(arr) {
  const m = arr.reduce((a, b) => a + b, 0) / arr.length;
  return Math.sqrt(arr.reduce((a, b) => a + (b - m) * (b - m), 0) / arr.length);
}
export function robotic(gaps, moves = { jumps: 0, maxSame: 0 }, extra = {}) {
  if (gaps.length >= 12) {
    if (stdev(gaps) < 0.8) return "metronome";
    let run = 1;
    for (let i = 1; i < gaps.length; i += 1) {
      run = gaps[i] === gaps[i - 1] ? run + 1 : 1;
      if (run >= 10) return "metronome";
    }
  }
  const clockGaps = extra.clockGaps || [];
  if (clockGaps.length >= 12 && stdev(clockGaps) < 8) return "metronome";
  if ((extra.fastTaps || 0) >= 8 && extra.minClockGap != null && extra.minClockGap < 40) return "tap-rate";
  // Beam targets scroll into the window, so fast grabs can be skilled anticipation.
  // Only an extreme share of exact first-tick grabs is treated as robotic.
  const grabs = extra.grabs || 0;
  const fp = extra.framePerfect || 0;
  if (fp >= FRAME_PERFECT_MIN && grabs > 0 && fp / grabs >= FRAME_PERFECT_RATE) return "frame-perfect";
  if (moves.jumps > 10) return "teleport";
  if (moves.maxSame >= 90) return "even-stream";
  return false;
}
