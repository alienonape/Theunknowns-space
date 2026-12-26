// Per-wallet daily diminishing-returns ladder sim (proposal, Nov 10 2026). No game code changed.
// Rule: a run earns at most 1 ticket. The k-th ticket of the wallet's day (k = 0,1,..) needs skill >= round(base_g * m^k).
// Optional pity: after N consecutive ticketless paid plays the next play earns 1 ticket (counts on the ladder).
// T tickets = 1 pass; at most 1 pass per wallet per week (extra tickets bank).
import { readFileSync, writeFileSync } from "node:fs";
const GAMES = ["stack", "pilot", "orbit", "beam", "flip"], TIERS = ["weak", "average", "skilled", "strong", "elite"];
export const NAME = { weak: "Casual", average: "Average", skilled: "Skilled", strong: "Top", elite: "Elite" };
export const PW = { weak: 10, average: 25, skilled: 40, strong: 60, elite: 80 }; // paid plays a week, over 4 active days
export const MIX = { weak: 0.30, average: 0.35, skilled: 0.20, strong: 0.12, elite: 0.03 };
const SK = Object.fromEntries(GAMES.map((g) => [g, Object.fromEntries(TIERS.map((t) => [t, Int32Array.from(JSON.parse(readFileSync(`res_${g}.json`, "utf8")).res[t].skills)]))]));
export const pctAbove = (g, t, x) => { const a = SK[g][t]; let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; } return (a.length - lo) / a.length; };
/** base threshold per game so the AVERAGE bot clears it on `pAvg` of runs (Flip gets its own target). */
export function basesFor(pAvg, flipP = pAvg) {
  const out = {};
  for (const g of GAMES) { const a = SK[g].average; const p = g === "flip" ? flipP : pAvg; out[g] = a[Math.min(a.length - 1, Math.floor((1 - p) * a.length))]; }
  return out;
}
function prng(seed) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }
export function simTier(tier, cfg, { wallets = 1500, weeks = 52, seed = 1 } = {}) {
  const { bases, m, N, T, weekCap = 1, ppd } = cfg;
  const R = prng(seed * 7919 + tier.length);
  const perDay = (ppd && ppd[tier]) || PW[tier] / 4;
  const firstPass = [], passesTot = [], ticketsTot = [];
  let playsAll = 0, runsWithTicket = { stack: [0, 0], pilot: [0, 0], orbit: [0, 0], beam: [0, 0], flip: [0, 0] };
  for (let w = 0; w < wallets; w++) {
    let bank = 0, passes = 0, plays = 0, dry = 0, first = -1, tix = 0;
    for (let wk = 0; wk < weeks; wk++) {
      let passWk = 0;
      for (let d = 0; d < 4; d++) {
        let k = 0; const n = Math.floor(perDay) + (R() < perDay - Math.floor(perDay) ? 1 : 0);
        for (let i = 0; i < n; i++) {
          plays++; const g = GAMES[Math.floor(R() * 5)]; const a = SK[g][tier]; const s = a[Math.floor(R() * a.length)];
          let got = s >= Math.round(bases[g] * Math.pow(m, k));
          if (!got && N && dry + 1 >= N) got = true;
          runsWithTicket[g][1]++; if (got) runsWithTicket[g][0]++;
          if (got) { k++; dry = 0; bank++; tix++; } else dry++;
          if (bank >= T && passWk < weekCap) { bank -= T; passWk++; passes++; if (first < 0) first = plays; }
        }
      }
      if (bank >= T && passWk < weekCap) { bank -= T; passWk++; passes++; if (first < 0) first = plays; }
    }
    playsAll += plays; firstPass.push(first < 0 ? Infinity : first); passesTot.push(passes); ticketsTot.push(tix);
  }
  firstPass.sort((a, b) => a - b);
  const passes = passesTot.reduce((a, b) => a + b, 0), tickets = ticketsTot.reduce((a, b) => a + b, 0);
  return { tier, med: firstPass[Math.floor(wallets / 2)], p90: firstPass[Math.floor(wallets * 0.9)], playsPerPassLR: passes ? playsAll / passes : Infinity, playsPerTicket: tickets ? playsAll / tickets : Infinity,
    passesPerMonth: passes / wallets / weeks * 52 / 12, spendPerMonth: PW[tier] * 52 / 12 * 0.25, runTicketPct: Object.fromEntries(GAMES.map((g) => [g, runsWithTicket[g][0] / runsWithTicket[g][1]])) };
}
export const TARGET = { weak: [40, 60], average: [25, 35], skilled: [17, 27], strong: [15, 20], elite: [12, 1e9] };
export function score(res) { let e = 0; for (const r of res) { const usd = r.med * 0.25; const [lo, hi] = TARGET[r.tier]; e += usd < lo ? (lo - usd) / lo : usd > hi ? (usd - hi) / hi : 0; } return e; }
if (process.argv[2] === "grid") {
  const rows = [];
  for (const T of [5, 6, 8]) for (const pAvg of [0.03, 0.045, 0.06, 0.08, 0.1]) for (const m of [1.3, 1.45, 1.6]) for (const N of [0, 25, 30, 35, 40, 50]) {
    const cfg = { bases: basesFor(pAvg), m, N, T };
    const res = TIERS.map((t) => simTier(t, cfg, { wallets: 300, weeks: 30 }));
    rows.push({ T, pAvg, m, N, err: score(res), meds: res.map((r) => +(r.med * 0.25).toFixed(1)) });
  }
  rows.sort((a, b) => a.err - b.err);
  console.log(rows.slice(0, 25).map((r) => JSON.stringify(r)).join("\n"));
  console.log("best without pity:"); console.log(rows.filter((r) => !r.N).slice(0, 6).map((r) => JSON.stringify(r)).join("\n"));
  writeFileSync("ladder_grid.json", JSON.stringify(rows));
}
