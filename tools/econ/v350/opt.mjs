// coordinate descent over per-game first-ticket lines + ladder multiplier (pity N fixed), targets:
// Top ≈ $3.50, Average $4.25-4.50 (aim 4.375), Casual ≤ $5, ordering Top ≤ Skilled ≤ Average ≤ Casual.
import { load, sim, GAMES, LV } from "./band.mjs";
import { writeFileSync } from "node:fs";
load();
const N = Number(process.argv[2] || 4);
let cfg = { bases: { stack: 66, pilot: 27, orbit: 25, beam: 69, flip: 68 }, m: Number((process.argv[3] || "1.1").split(",")[0]), N, step: Number(process.argv[4] || 1) };
const score = (c, w = 600) => {
  const h = Object.fromEntries(Object.keys(LV).map((l) => [l, sim(l, c, { wallets: w, weeks: 8, seed: 5 })]));
  const t = h.Top.pass.mean, s = h.Skilled.pass.mean, a = h.Average.pass.mean, k = h.Casual.pass.mean;
  // per-game win-rate balance for the Average player (no game should be a free ticket or a wall)
  const wr = GAMES.map((g) => h.Average.win[g]); const spread = Math.max(...wr) - Math.min(...wr);
  return { err: Math.abs(t - 3.5) * 3 + Math.abs(a - 4.375) * 2 + Math.max(0, k - 5) * 10 + Math.max(0, s - a) * 2 + Math.max(0, t - s) * 2 + Math.max(0, a - k) + spread * 1.5, h };
};
let best = score(cfg);
for (let it = 0; it < 6; it++) {
  let improved = false;
  for (const g of GAMES) for (const f of [0.7, 0.8, 0.9, 0.95, 1.05, 1.1, 1.25, 1.4]) {
    const c = { ...cfg, bases: { ...cfg.bases, [g]: Math.max(1, Math.round(cfg.bases[g] * f)) } };
    const r = score(c); if (r.err < best.err - 1e-3) { best = r; cfg = c; improved = true; }
  }
  for (const m of (process.argv[3] || "1.1,1.15,1.2,1.25").split(",").map(Number)) { const c = { ...cfg, m }; const r = score(c); if (r.err < best.err - 1e-3) { best = r; cfg = c; improved = true; } }
  console.log(it, best.err.toFixed(3), JSON.stringify(cfg), Object.entries(best.h).map(([k, v]) => `${k} ${v.pass.mean.toFixed(2)}/${v.pass.p90}`).join(" "));
  if (!improved) break;
}
writeFileSync(`opt_N${N}_m${cfg.m}_s${cfg.step}.json`, JSON.stringify(cfg));
