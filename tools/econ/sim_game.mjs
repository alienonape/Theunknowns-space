// Econ calibration (Nov 10 2026): play N fresh paid runs per skill tier through the shared server sim; record tickets.
import { anyRun } from "../../shared/skill-bots.mjs";
import { runTickets, GAMES } from "../../api/_lib/arcade-rules.mjs";
import { writeFileSync } from "node:fs";
const game = process.argv[2];
const N = Number(process.argv[3] || 2000);
const out = { game, tiers: GAMES[game].tiers, N, res: {} };
for (const tier of ["weak", "average", "skilled", "strong", "elite"]) {
  const hist = [0, 0, 0, 0, 0, 0];
  const skills = [];
  for (let i = 0; i < N; i++) {
    const r = anyRun(game, `econ-${tier}-${i}`, tier, 7919 * i + 17 + tier.length * 1000003);
    hist[runTickets(r.sim)] += 1;
    skills.push(r.sim.skill);
  }
  skills.sort((a, b) => a - b);
  const q = (p) => skills[Math.min(skills.length - 1, Math.floor(p * skills.length))];
  out.res[tier] = { hist, p50: q(0.5), p90: q(0.9), p99: q(0.99), max: skills[skills.length - 1], skills };
  console.error(game, tier, JSON.stringify({ ...out.res[tier], skills: undefined }));
}
writeFileSync(`res_${game}.json`, JSON.stringify(out));
