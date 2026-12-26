// Final Nov 11 2026 ($3.50-$5.00 band, no weekly limit): writes final.json + prints the report tables.
import { load, sim, GAMES, LV } from "./band.mjs";
import { writeFileSync } from "node:fs";
load();
const cfg = { bases: { stack: 62, pilot: 27, orbit: 25, beam: 65, flip: 68 }, m: 1.05, N: 4, step: 1 };
const lines = Object.fromEntries(GAMES.map((g) => [g, [0, 1, 2, 3, 4].map((k) => Math.round(cfg.bases[g] * cfg.m ** k))]));
const out = { _note: "Nov 11 2026: $3.50-$5.00 band. 25c/play, 5 tickets/pass, 1 ticket/run, whole-run scoring, paid Continues count as plays, streak ticket on the 4th dry paid play with carry-over, daily ladder x1.05 per ticket in 24 h, no weekly limit, hidden 33/wallet cap. Data: 1500 real-engine runs x 8 lives per tier per game (shared/skill-bots.mjs). Levels Top=pro, Skilled=elite, Average=strong (owner baseline), Casual=skilled; habit Continues Top 60%/max5, Skilled 60%/4, Average 50%/3, Casual 40%/2. Spend per pass = paid plays between passes (carry-over attributed to the pass it pays for).", cfg, lines, levels: {} };
for (const l of Object.keys(LV)) {
  const a = sim(l, cfg, { wallets: 4000, weeks: 12, seed: 21 });
  const eff = sim(l, cfg, { wallets: 2000, weeks: 12, seed: 3, policy: "oracle" });
  out.levels[l] = { mean: +a.pass.mean.toFixed(2), p90: a.pass.p90, max: a.pass.max, firstMean: +a.first.mean.toFixed(2), playsPerTicket: +a.perTicket.toFixed(2), streakShare: +(a.pityShare * 100).toFixed(0), efficientMean: +eff.pass.mean.toFixed(2), win: Object.fromEntries(GAMES.map((g) => [g, +(a.win[g] * 100).toFixed(0)])) };
  console.log(l, JSON.stringify(out.levels[l]));
}
console.log(JSON.stringify(lines));
writeFileSync(new URL("final.json", import.meta.url), JSON.stringify(out, null, 1));
