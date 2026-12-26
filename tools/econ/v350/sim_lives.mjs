// Nov 11 2026 ($3.50-$5 band): whole-run lives on the real engine, 1500 runs per tier, up to 8 lives.
import { anyRun } from "../../../shared/skill-bots.mjs";
import { writeFileSync } from "node:fs";
const [game, tier, Ns, Ls] = process.argv.slice(2); const N = Number(Ns || 1500), L = Number(Ls || 8);
const runs = [];
for (let i = 0; i < N; i++) {
  const r = anyRun(game, `econL-${tier}-${i}`, tier, 104729 * i + 31 + tier.length * 1000003, { continues: L - 1, maxTicks: 60 * 3000 });
  runs.push([...(r.sim.segStarts || []), r.sim.skill]);
}
writeFileSync(new URL(`res_${game}_${tier}_lives.json`, import.meta.url), JSON.stringify({ game, tier, N, L, runs }));
console.log(game, tier, "done", N);
