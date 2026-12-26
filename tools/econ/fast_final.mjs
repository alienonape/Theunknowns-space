// Nov 10 2026 retune proposal (faster sell-out). Sims only; no game code changed.
import { simTier, basesFor, pctAbove, PW, MIX, NAME } from "./ladder.mjs";
import { writeFileSync } from "node:fs";
const TIERS = ["weak", "average", "skilled", "strong", "elite"], GAMES = ["stack", "pilot", "orbit", "beam", "flip"];
const P = 0.25, WPM = 52 / 12, FEE = 0.005, VOLS = [1000, 5000, 10000, 25000, 50000];
function run(label, cfg) {
  const res = Object.fromEntries(TIERS.map((t) => [t, simTier(t, cfg, { wallets: 2000, weeks: 52, seed: 21 })]));
  const n = Object.fromEntries(TIERS.map((t) => [t, MIX[t] / PW[t]]));
  let nTot = 0, revTot = 0, passTot = 0;
  for (const t of TIERS) { nTot += n[t]; revTot += n[t] * res[t].spendPerMonth; passTot += n[t] * res[t].passesPerMonth; }
  const mixPassPerPlay = TIERS.reduce((a, t) => a + MIX[t] / res[t].playsPerPassLR, 0);
  const holderPasses = 3333 * mixPassPerPlay, collabPasses = 1000 * mixPassPerPlay;
  const paidPasses = 3000 - holderPasses, paidPlays = paidPasses / mixPassPerPlay, revenue = paidPlays * P;
  const avg = { spendMo: revTot / nTot, passesMo: passTot / nTot, playsWk: TIERS.reduce((a, t) => a + n[t] / nTot * PW[t], 0) };
  const tiers = Object.fromEntries(TIERS.map((t) => { const r = res[t]; return [t, {
    medPlays: r.med, p90Plays: r.p90, medUsd: r.med * P, p90Usd: r.p90 * P, playsPerTicket: r.playsPerTicket, playsPerPassLR: r.playsPerPassLR,
    playsWk: PW[t], spendWk: PW[t] * P, spendMo: r.spendPerMonth, passesMo: r.passesPerMonth, weeksPerPass: WPM / r.passesPerMonth, revPerPassLR: r.spendPerMonth / r.passesPerMonth,
    walletShare: n[t] / nTot, revShare: n[t] * r.spendPerMonth / revTot, passShare: n[t] * r.passesPerMonth / passTot,
    baseClear: Object.fromEntries(GAMES.map((g) => [g, pctAbove(g, t, cfg.bases[g])])), runTicket: r.runTicketPct }]; }));
  const traffic = VOLS.map((V) => { const months = paidPlays / V; return { V, months, weeks: months * WPM, passesMo: V * mixPassPerPlay, playersWk: V / (avg.playsWk * WPM), revMo: V * P, feeMo: V * P * FEE, profitMo: V * P * (1 - FEE), revSell: revenue, profitSell: revenue * (1 - FEE) }; });
  const o = { label, cfg, tiers, avg, mixPassPerPlay, playsPerPassMix: 1 / mixPassPerPlay, holderPasses, collabPasses, paidPasses, paidPlays, revenue, traffic, players8: paidPasses / avg.passesMo / (8 / WPM) };
  console.log(`\n=== ${label} ${JSON.stringify(cfg)}`);
  for (const t of TIERS) { const x = tiers[t]; console.log(`${NAME[t].padEnd(8)} med ${x.medPlays} $${x.medUsd.toFixed(2)} p90 ${x.p90Plays} $${x.p90Usd.toFixed(2)} | plays/ticket ${x.playsPerTicket.toFixed(1)} LR plays/pass ${x.playsPerPassLR.toFixed(1)} | $${x.spendMo.toFixed(2)}/mo passes/mo ${x.passesMo.toFixed(2)} (every ${x.weeksPerPass.toFixed(1)} wk) rev/pass $${x.revPerPassLR.toFixed(2)} | wallets ${(x.walletShare*100).toFixed(1)}% rev ${(x.revShare*100).toFixed(1)}% passes ${(x.passShare*100).toFixed(1)}%`);
    console.log(`   base clear: ${GAMES.map((g) => `${g} ${(x.baseClear[g]*100).toFixed(1)}%`).join(", ")} | run ticket: ${GAMES.map((g) => `${g} ${(x.runTicket[g]*100).toFixed(1)}%`).join(", ")}`); }
  console.log(`plays/pass mix ${o.playsPerPassMix.toFixed(1)} holder ${holderPasses.toFixed(0)} collab ${collabPasses.toFixed(0)} paidPasses ${paidPasses.toFixed(0)} paidPlays ${paidPlays.toFixed(0)} rev $${revenue.toFixed(0)} | avg player ${avg.playsWk.toFixed(1)}/wk $${avg.spendMo.toFixed(2)}/mo ${avg.passesMo.toFixed(2)} passes/mo | 8wk players ${o.players8.toFixed(0)}`);
  for (const x of traffic) console.log(`  ${x.V}: ${x.months.toFixed(1)} mo (${x.weeks.toFixed(0)} wk), passes/mo ${x.passesMo.toFixed(0)}, players/wk ${x.playersWk.toFixed(0)}, profit/mo $${x.profitMo.toFixed(2)}`);
  return o;
}
const base = { bases: basesFor(0.06, 0.02), m: 1.25, N: 10, T: 5 };
const out = [
  run("FAST cap 1/wk", { ...base, weekCap: 1 }),
  run("FAST cap 2/wk", { ...base, weekCap: 2 }),
  run("FAST no cap", { ...base, weekCap: 99 }),
  run("ALT T6 N8 cap 1/wk", { bases: basesFor(0.07, 0.02), m: 1.25, N: 8, T: 6, weekCap: 1 }),
];
writeFileSync("fast_final.json", JSON.stringify(out, (k, v) => (v === Infinity ? "inf" : v)));
