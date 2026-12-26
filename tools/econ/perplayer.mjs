// Per-player economics (Nov 10, 2026). No prizes anywhere (TBD). Revenue = gross $0.25/play; swap fee 0.5% noted separately.
import { readFileSync, writeFileSync } from "node:fs";
const A = JSON.parse(readFileSync("analysis.json", "utf8"));
const GAMES = ["stack", "pilot", "orbit", "beam", "flip"], TIERS = ["weak", "average", "skilled", "strong", "elite"];
const NAME = { weak: "Casual", average: "Average", skilled: "Skilled", strong: "Top", elite: "Elite" };
const MIX = A.MIX, PW = { weak: 10, average: 25, skilled: 40, strong: 60, elite: 80 };
const P = 0.25, WPM = 52 / 12, PLAY_PASSES = 3000, HOLDER = 3333, COLLAB = 1000, LIFE_WEEKS = 8;
const D = Object.fromEntries(GAMES.map((g) => [g, JSON.parse(readFileSync(`res_${g}.json`, "utf8"))]));
const tick = (tiers, s, cap) => Math.min(cap, tiers.filter((t) => s >= t).length);
function prng(seed) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }
function pooled(tier, tiers, cap) { const out = []; for (const g of GAMES) { const sk = D[g].res[tier].skills; const step = sk.length / 2000; for (let i = 0; i < 2000; i++) out.push(tick(tiers[g], sk[Math.floor(i * step)], cap)); } return out; }
function playsFor(T, runs, trials = 4000, seed = 7) {
  const mean = runs.reduce((a, b) => a + b, 0) / runs.length; if (!mean) return { mean: 0, med: Infinity, p90: Infinity };
  const R = prng(seed), o = [];
  for (let k = 0; k < trials; k++) { let t = 0, n = 0; while (t < T && n < 500000) { t += runs[Math.floor(R() * runs.length)]; n++; } o.push(n); }
  o.sort((a, b) => a - b); return { mean, med: o[trials >> 1], p90: o[Math.floor(trials * 0.9)] };
}
function setup(tiers, cap, T, weeklyCap) {
  const rows = {};
  for (const t of TIERS) {
    const runs = pooled(t, tiers, cap); const p = playsFor(T, runs, 3000, t.length * 13);
    const ppt = p.mean ? 1 / p.mean : Infinity;
    const passesWkRaw = PW[t] * p.mean / T; const passesWk = weeklyCap ? Math.min(1, passesWkRaw) : passesWkRaw;
    const revMo = PW[t] * WPM * P, passesMo = passesWk * WPM;
    rows[t] = { playsPerTicket: ppt, usdPerTicket: ppt * P, medPlays: p.med, p90Plays: p.p90, medUsd: p.med * P, p90Usd: p.p90 * P, spendWk: PW[t] * P, spendMo: revMo, passesMo, revPerPass: passesMo ? revMo / passesMo : Infinity, ticketsPerPlay: p.mean };
  }
  // who funds: shares per paid play mix (wallet counts n_t ∝ MIX/PW)
  let revTot = 0, passTot = 0, nTot = 0;
  for (const t of TIERS) { const n = MIX[t] / PW[t]; rows[t].wShare = n; nTot += n; revTot += n * rows[t].spendMo; passTot += n * rows[t].passesMo; }
  for (const t of TIERS) { const n = rows[t].wShare; rows[t].walletShare = n / nTot; rows[t].revShare = n * rows[t].spendMo / revTot; rows[t].passShare = passTot ? n * rows[t].passesMo / passTot : 0; }
  // average player (weighted by wallets)
  const avg = { spendMo: revTot / nTot, passesMo: passTot / nTot, playsWk: TIERS.reduce((a, t) => a + rows[t].walletShare * PW[t], 0) };
  const mixRate = TIERS.reduce((a, t) => a + MIX[t] * rows[t].ticketsPerPlay, 0);
  const holderPasses = HOLDER * mixRate / T, collabPasses = COLLAB * mixRate / T;
  const sell = {};
  for (const [label, freeFrom3000] of [["collab from 333 reserve", holderPasses], ["collab from the 3,000", holderPasses + collabPasses]]) {
    const paidPasses = PLAY_PASSES - freeFrom3000;
    const playerMonths = paidPasses / avg.passesMo;           // player-months of play needed
    const revenue = playerMonths * avg.spendMo;
    const players8wk = playerMonths / (LIFE_WEEKS / WPM);      // distinct players if each plays 8 weeks
    sell[label] = { paidPasses, playerMonths, revenue, players8wk, spendPerPlayer8wk: revenue / players8wk, passesPerPlayer8wk: paidPasses / players8wk,
      traffic: [1000, 5000, 10000, 25000, 50000].map((V) => { const active = V / (avg.playsWk * WPM); const months = playerMonths / active; return { V, activePlayers: active, months, weeks: months * WPM }; }) };
  }
  return { rows, avg, mixRate, holderPasses, collabPasses, sell };
}
const tiersCode = Object.fromEntries(GAMES.map((g) => [g, A.CODE[g]])), tiersRec = Object.fromEntries(GAMES.map((g) => [g, A.REC[g]]));
const out = { rec: setup(tiersRec, 1, 5, true), recNoCap: setup(tiersRec, 1, 5, false), today5: setup(tiersCode, 5, 5, false), today1: setup(tiersCode, 5, 1, false) };
writeFileSync("perplayer.json", JSON.stringify(out, (k, v) => (v === Infinity ? "inf" : v)));
const f = (x, d = 0) => (x === Infinity ? "∞" : Number(x).toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d }));
for (const [k, s] of Object.entries(out)) {
  console.log(`\n== ${k}  mix tickets/play ${s.mixRate.toFixed(4)}  holderPasses ${f(s.holderPasses)} collabPasses ${f(s.collabPasses)}`);
  for (const t of TIERS) { const r = s.rows[t]; console.log(`${NAME[t].padEnd(8)} ticket: ${f(r.playsPerTicket)} plays $${f(r.usdPerTicket, 2)} | pass med ${f(r.medPlays)} plays $${f(r.medUsd, 2)} p90 ${f(r.p90Plays)} $${f(r.p90Usd, 2)} | $${f(r.spendWk, 2)}/wk $${f(r.spendMo, 2)}/mo | passes/mo ${f(r.passesMo, 2)} | rev/pass $${f(r.revPerPass, 2)} | wallets ${f(r.walletShare * 100, 1)}% rev ${f(r.revShare * 100, 1)}% passes ${f(r.passShare * 100, 1)}%`); }
  console.log(`avg player: ${f(s.avg.playsWk, 1)} plays/wk $${f(s.avg.spendMo, 2)}/mo ${f(s.avg.passesMo, 2)} passes/mo`);
  for (const [l, v] of Object.entries(s.sell)) console.log(`  [${l}] paid passes ${f(v.paidPasses)} player-months ${f(v.playerMonths)} revenue $${f(v.revenue)} | 8-wk players ${f(v.players8wk)} spend/player $${f(v.spendPerPlayer8wk, 2)} passes/player ${f(v.passesPerPlayer8wk, 2)} | ${v.traffic.map((x) => `${x.V}: ${f(x.activePlayers)} active, ${f(x.months, 1)} mo`).join("; ")}`);
}
