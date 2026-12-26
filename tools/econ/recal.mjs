// Nov 11 2026 recalibration on real-engine skill distributions, re-anchored to the owner's real play
// (average human: 781 pts / 45 floors over 2 lives on a 2nd Stack try). Human level -> bot tier:
// Casual=skilled, Average=strong, Skilled=elite, Top=pro. Proposal only.
import { readFileSync, writeFileSync } from "node:fs";
const GAMES = ["stack", "pilot", "orbit", "beam", "flip"];
const LV = { Casual: "skilled", Average: "strong", Skilled: "elite", Top: "pro" };
const PW = { Casual: 10, Average: 25, Skilled: 40, Top: 60 };
const load = (g, t) => Int32Array.from(t === "pro" ? JSON.parse(readFileSync(`res_${g}_pro.json`)).skills : JSON.parse(readFileSync(`res_${g}.json`)).res[t].skills);
const SK = Object.fromEntries(GAMES.map((g) => [g, Object.fromEntries(Object.values(LV).map((t) => [t, load(g, t)]))]));
const pct = (a, p) => a[Math.min(a.length - 1, Math.floor(p * a.length))];
const above = (a, x) => { let n = 0; for (const v of a) if (v >= x) n++; return n / a.length; };
function prng(seed) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }
export function sim(level, cfg, { wallets = 2000, weeks = 26, seed = 21 } = {}) {
  const { bases, m = 1.25, N, T = 5, weekCap = 2 } = cfg; const tier = LV[level];
  const R = prng(seed * 7919 + level.length); const perDay = PW[level] / 4;
  const first = []; let plays = 0, tix = 0, passes = 0; const gw = Object.fromEntries(GAMES.map((g) => [g, [0, 0]]));
  for (let w = 0; w < wallets; w++) {
    let bank = 0, dry = 0, f = -1, p = 0;
    for (let wk = 0; wk < weeks; wk++) { let pw = 0;
      for (let d = 0; d < 4; d++) { let k = 0; const n = Math.floor(perDay) + (R() < perDay % 1 ? 1 : 0);
        for (let i = 0; i < n; i++) { p++; plays++; const g = GAMES[Math.floor(R() * 5)]; const a = SK[g][tier];
          let got = a[Math.floor(R() * a.length)] >= Math.round(bases[g] * m ** k);
          if (!got && N && dry + 1 >= N) got = true;
          gw[g][1]++; if (got) gw[g][0]++;
          if (got) { k++; dry = 0; bank++; tix++; } else dry++;
          if (bank >= T && pw < weekCap) { bank -= T; pw++; passes++; if (f < 0) f = p; } } }
      if (bank >= T && pw < weekCap) { bank -= T; pw++; passes++; if (f < 0) f = p; } }
    first.push(f < 0 ? Infinity : f);
  }
  first.sort((a, b) => a - b);
  return { med: first[wallets >> 1] * 0.25, p90: first[Math.floor(wallets * 0.9)] * 0.25, lr: plays / passes * 0.25, perTicket: plays / tix, win: Object.fromEntries(GAMES.map((g) => [g, gw[g][0] / gw[g][1]])) };
}
export function basesAt(p, flipP = p, tier = "strong") { return Object.fromEntries(GAMES.map((g) => [g, pct(SK[g][tier], 1 - (g === "flip" ? flipP : p))])); }
function report(label, cfg) {
  const r = Object.fromEntries(Object.keys(LV).map((l) => [l, sim(l, cfg)]));
  const lines = Object.fromEntries(GAMES.map((g) => [g, [0, 1, 2, 3, 4].map((k) => Math.round(cfg.bases[g] * 1.25 ** k))]));
  const clear = Object.fromEntries(Object.keys(LV).map((l) => [l, Object.fromEntries(GAMES.map((g) => [g, +(above(SK[g][LV[l]], cfg.bases[g]) * 100).toFixed(1)]))]));
  console.log(`\n== ${label} pity ${cfg.N}`, JSON.stringify(lines));
  for (const [l, x] of Object.entries(r)) console.log(`${l.padEnd(8)} first pass med $${x.med.toFixed(2)} p90 $${x.p90.toFixed(2)} | long-run $/pass ${x.lr.toFixed(2)} | plays/ticket ${x.perTicket.toFixed(2)} | 1st-line clear % ${JSON.stringify(clear[l])}`);
  return { label, cfg, lines, r, clear };
}
const out = [];
if (process.argv[2] === "lib") {} else if (process.argv[2] === "grid") {
  for (const N of [5, 6]) for (const p of [0.1, 0.15, 0.2, 0.25, 0.3, 0.35]) out.push(report(`p${p}`, { bases: basesAt(p), N }));
} else {
  const cfgs = JSON.parse(process.argv[2]);
  for (const c of cfgs) out.push(report(c.label, c));
}
writeFileSync(`recal_${process.argv[2] === "grid" ? "grid" : "final"}.json`, JSON.stringify(out, null, 1));
