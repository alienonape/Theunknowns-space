import { simTier, basesFor, pctAbove, PW, MIX, NAME } from "./ladder.mjs";
import { writeFileSync } from "node:fs";
const TIERS = ["weak", "average", "skilled", "strong", "elite"], GAMES = ["stack", "pilot", "orbit", "beam", "flip"];
const P = 0.25, WPM = 52 / 12;
function run(label, cfg) {
  const res = Object.fromEntries(TIERS.map((t) => [t, simTier(t, cfg, { wallets: 2000, weeks: 52, seed: 11 })]));
  let nTot = 0, revTot = 0, passTot = 0;
  const n = Object.fromEntries(TIERS.map((t) => [t, MIX[t] / PW[t]]));
  for (const t of TIERS) { nTot += n[t]; revTot += n[t] * res[t].spendPerMonth; passTot += n[t] * res[t].passesPerMonth; }
  const mixPassPerPlay = TIERS.reduce((a, t) => a + MIX[t] / res[t].playsPerPassLR, 0);
  const avg = { spendMo: revTot / nTot, passesMo: passTot / nTot, playsWk: TIERS.reduce((a, t) => a + n[t] / nTot * PW[t], 0) };
  const holderPasses = 3333 * mixPassPerPlay, collabPasses = 1000 * mixPassPerPlay;
  const paidPasses = 3000 - holderPasses, paidPlays = paidPasses / mixPassPerPlay, revenue = paidPlays * P;
  const playerMonths = paidPasses / avg.passesMo, players8 = playerMonths / (8 / WPM);
  console.log(`\n=== ${label}  bases ${JSON.stringify(cfg.bases)} m ${cfg.m} N ${cfg.N} T ${cfg.T}`);
  for (const t of TIERS) { const r = res[t];
    console.log(`${NAME[t].padEnd(8)} med ${r.med} plays $${(r.med * P).toFixed(2)} p90 ${r.p90} $${(r.p90 * P).toFixed(2)} | LR plays/pass ${r.playsPerPassLR.toFixed(0)} plays/ticket ${r.playsPerTicket.toFixed(1)} | $${(PW[t] * P).toFixed(2)}/wk $${r.spendPerMonth.toFixed(2)}/mo passes/mo ${r.passesPerMonth.toFixed(2)} rev/pass $${(r.spendPerMonth / r.passesPerMonth).toFixed(2)} | wallets ${(n[t] / nTot * 100).toFixed(1)}% rev ${(n[t] * r.spendPerMonth / revTot * 100).toFixed(1)}% passes ${(n[t] * r.passesPerMonth / passTot * 100).toFixed(1)}%`);
    console.log(`   base-clear %: ${GAMES.map((g) => `${g} ${(pctAbove(g, t, cfg.bases[g]) * 100).toFixed(1)}%`).join(", ")} | runs w/ ticket incl pity: ${GAMES.map((g) => `${g} ${(r.runTicketPct[g] * 100).toFixed(1)}%`).join(", ")}`); }
  console.log(`mix passes/play ${mixPassPerPlay.toFixed(5)} rev/pass $${(P / mixPassPerPlay).toFixed(2)} holderPasses ${holderPasses.toFixed(0)} collabPasses ${collabPasses.toFixed(0)} paidPasses ${paidPasses.toFixed(0)} paidPlays ${paidPlays.toFixed(0)} revenue $${revenue.toFixed(0)} after fee $${(revenue * 0.995).toFixed(0)}`);
  console.log(`avg player ${avg.playsWk.toFixed(1)} plays/wk $${avg.spendMo.toFixed(2)}/mo ${avg.passesMo.toFixed(2)} passes/mo | 8wk players ${players8.toFixed(0)} spend $${(revenue / players8).toFixed(2)} passes ${(paidPasses / players8).toFixed(2)}`);
  for (const V of [1000, 5000, 10000, 25000, 50000]) { const months = paidPlays / V; console.log(`  ${V}/mo: ${months.toFixed(1)} months (${(months * WPM).toFixed(0)} wk), ${(V / (avg.playsWk * WPM)).toFixed(0)} paying players/wk, rev/mo $${V * P} net $${(V * P * 0.995).toFixed(2)}, passes/mo ${(V * mixPassPerPlay).toFixed(0)}`); }
  return { label, cfg, res, avg, mixPassPerPlay, holderPasses, collabPasses, paidPasses, paidPlays, revenue, players8 };
}
const out = [
  run("LEAD+flipfix ladder x1.6 + pity 28, T=8", { bases: basesFor(0.045, 0.02), m: 1.6, N: 28, T: 8 }),
  run("LEAD ladder x1.6 + pity 28, T=8", { bases: basesFor(0.045), m: 1.6, N: 28, T: 8 }),
  run("ALT ladder x1.75 + pity 28, T=8", { bases: basesFor(0.045), m: 1.75, N: 28, T: 8 }),
  run("LADDER ONLY x2.0, T=10", { bases: basesFor(0.2), m: 2.0, N: 0, T: 10 }),
];
writeFileSync("ladder_final.json", JSON.stringify(out, (k, v) => (v === Infinity ? "inf" : v)));
