// Nov 11 2026 recalibration: real engine + skill bots, one tier -> res_<game>_<tier>.json
import { anyRun } from "../../shared/skill-bots.mjs";
import { writeFileSync } from "node:fs";
const [game, tier, Ns] = process.argv.slice(2); const N = Number(Ns || 2000);
const skills = [];
for (let i = 0; i < N; i++) skills.push(anyRun(game, `econ-${tier}-${i}`, tier, 7919 * i + 17 + tier.length * 1000003).sim.skill);
skills.sort((a, b) => a - b);
writeFileSync(`res_${game}_${tier}.json`, JSON.stringify({ game, tier, N, skills }));
console.log(game, tier, "p50", skills[N >> 1], "p90", skills[Math.floor(N * 0.9)]);
