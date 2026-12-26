// Econ analysis from res_<game>.json skill arrays (fresh paid runs, server sim, skill-bot tiers).
import { readFileSync, writeFileSync } from "node:fs";
const GAMES = ["stack", "pilot", "orbit", "beam", "flip"];
const TIERS = ["weak", "average", "skilled", "strong", "elite"];
const NAME = { weak: "casual", average: "average", skilled: "skilled", strong: "top", elite: "elite (top 1%)" };
const MIX = { weak: 0.30, average: 0.35, skilled: 0.20, strong: 0.12, elite: 0.03 }; // share of paid plays (assumption)
const D = Object.fromEntries(GAMES.map((g) => [g, JSON.parse(readFileSync(`res_${g}.json`, "utf8"))]));
const tick = (tiers, s) => tiers.reduce((n, t) => n + (s >= t ? 1 : 0), 0);
function perRun(g, tier, tiers, cap = 5) {
  return D[g].res[tier].skills.map((s) => Math.min(cap, tick(tiers, s)));
}
function prng(seed) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }
// plays to collect T tickets by resampling runs; returns median & p90 (Infinity if rate 0)
function playsFor(T, runs, trials = 4000, seed = 1) {
  const mean = runs.reduce((a, b) => a + b, 0) / runs.length;
  if (mean === 0) return { mean: 0, med: Infinity, p90: Infinity };
  const R = prng(seed);
  const out = [];
  for (let k = 0; k < trials; k++) {
    let t = 0, n = 0;
    while (t < T && n < 200000) { t += runs[Math.floor(R() * runs.length)]; n++; }
    out.push(n);
  }
  out.sort((a, b) => a - b);
  return { mean, med: out[Math.floor(trials * 0.5)], p90: out[Math.floor(trials * 0.9)] };
}
function table(tierSets, T, cap) {
  const rows = {};
  for (const g of GAMES) {
    rows[g] = {};
    for (const t of TIERS) {
      const runs = perRun(g, t, tierSets[g], cap);
      const hit = runs.filter((x) => x > 0).length / runs.length;
      const p = playsFor(T, runs, 3000, g.length * 31 + t.length);
      rows[g][t] = { pct: hit, tpp: p.mean, playsPerTicket: p.mean ? 1 / p.mean : Infinity, med: p.med, p90: p.p90, n: runs.length };
    }
  }
  return rows;
}
// overall tickets per paid play for the play mix (games equally played)
const mixRate = (rows) => GAMES.reduce((a, g) => a + TIERS.reduce((b, t) => b + MIX[t] * rows[g][t].tpp, 0), 0) / GAMES.length;

const CODE = Object.fromEntries(GAMES.map((g) => [g, D[g].tiers]));
// Recommended: tier 1 at the AVERAGE bot's 1-in-30 skill (user's Nov 8 target: ~30 paid plays per ticket), rest keep the code's ratios.
function q(arr, p) { const a = [...arr].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(p * a.length))]; }
const REC = Object.fromEntries(GAMES.map((g) => {
  const t1 = q(D[g].res.average.skills, 1 - 1 / 30);
  const ratio = D[g].tiers.map((x) => x / D[g].tiers[0]);
  return [g, ratio.map((r) => Math.max(1, Math.round(t1 * r)))];
}));
const res = { CODE, REC, MIX, code: {}, rec: {} };
for (const T of [1, 3, 5, 10]) res.code[T] = table(CODE, T, 5);
for (const T of [2, 3, 4, 5]) { res.rec[T] = table(REC, T, 5); res.rec[`${T}cap1`] = table(REC, T, 1); }
res.mixCode = mixRate(res.code[1]);
for (const k of Object.keys(res.rec)) res[`mixRec_${k}`] = mixRate(res.rec[k]);
writeFileSync("analysis.json", JSON.stringify(res, (k, v) => (v === Infinity ? "inf" : v)));
const f = (x, d = 1) => (x === Infinity ? "∞" : typeof x === "number" ? x.toFixed(d) : x);
console.log("CODE tiers", JSON.stringify(CODE));
console.log("REC tiers ", JSON.stringify(REC));
for (const [label, rows] of [["code T=1", res.code[1]], ["rec T=3", res.rec[3]], ["rec T=3 cap1", res.rec["3cap1"]]]) {
  console.log("\n==", label, " (pct runs w/ ticket | plays/ticket | median plays/pass | p90)");
  for (const g of GAMES) console.log(g.padEnd(6), TIERS.map((t) => `${NAME[t]}: ${f(rows[g][t].pct * 100, 2)}% | ${f(rows[g][t].playsPerTicket, 0)} | ${f(rows[g][t].med, 0)} | ${f(rows[g][t].p90, 0)}`).join("  ||  "));
}
console.log("\nmix tickets/play code:", res.mixCode.toFixed(5));
for (const k of Object.keys(res.rec)) console.log("mix tickets/play rec", k, res[`mixRec_${k}`].toFixed(5));
