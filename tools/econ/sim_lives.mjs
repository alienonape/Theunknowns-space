// Nov 11 2026 whole-run calibration: each run plays up to L lives (L-1 paid continues) on the real engine.
// Records cumulative skill at the end of each life -> res_<game>_<tier>_lives.json
import { anyRun } from "../../shared/skill-bots.mjs";
import { writeFileSync } from "node:fs";
const [game, tier, Ns, Ls] = process.argv.slice(2); const N = Number(Ns || 500), L = Number(Ls || 8);
const runs = [];
for (let i = 0; i < N; i++) {
  const r = anyRun(game, `econL-${tier}-${i}`, tier, 104729 * i + 31 + tier.length * 1000003, { continues: L - 1, maxTicks: 60 * 3000 });
  const cum = [...(r.sim.segStarts || []), r.sim.skill];
  runs.push(cum);
}
writeFileSync(`res_${game}_${tier}_lives.json`, JSON.stringify({ game, tier, N, L, runs }));
const tot = runs.map((c) => c[c.length - 1]).sort((a, b) => a - b);
console.log(game, tier, "lives", L, "total p50", tot[N >> 1], "life1 p50", runs.map((c) => c[0]).sort((a, b) => a - b)[N >> 1]);
