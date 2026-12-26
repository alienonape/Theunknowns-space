import { load, sim, LV, GAMES } from "./wholerun.mjs";
import { writeFileSync } from "node:fs";
load();
const cfg = { bases: { stack: 84, pilot: 20, orbit: 31, beam: 99, flip: 62 }, m: 1.4, N: 6 };
const lines = Object.fromEntries(GAMES.map((g) => [g, [0, 1, 2, 3, 4].map((k) => Math.round(cfg.bases[g] * cfg.m ** k))]));
console.log(JSON.stringify(lines));
const out = { cfg, lines, levels: {} };
for (const l of Object.keys(LV)) {
  const a = sim(l, cfg, { wallets: 3000, weeks: 26, seed: 21 }), b = sim(l, cfg, { wallets: 3000, weeks: 26, seed: 7 });
  out.levels[l] = { med: [a.med, b.med], p90: [a.p90, b.p90], perTicket: a.perTicket, win: Object.fromEntries(GAMES.map((g) => [g, +(a.win[g] * 100).toFixed(1)])) };
  console.log(l, JSON.stringify(out.levels[l]));
}
writeFileSync("proposed-wholerun.json", JSON.stringify({ _note: "PROPOSAL (Nov 11 2026), whole-run scoring; built into the local preview source, NOT deployed. Levels: Top=pro, Skilled=elite, Average=strong, Casual=skilled bots; habit continues Top 60%/max5, Skilled 60%/4, Average 50%/3, Casual 40%/2. Pity: every paid play (start + Continue) counts; extra plays past 6 carry over.", ...out }, null, 1));
