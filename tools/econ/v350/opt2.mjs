// coordinate descent over per-game lines + ladder, with an efficiency floor: a Top player who buys Continues only
// when needed (oracle) or never/once must still pay >= FLOOR per pass on average.
import { load, sim, GAMES, LV } from "./band.mjs";
import { writeFileSync } from "node:fs";
load();
const [N, m0, step] = [Number(process.argv[2] || 4), Number(process.argv[3] || 1.1), Number(process.argv[4] || 1)];
const FLOOR = Number(process.env.FLOOR || 3.25);
let cfg = { bases: { stack: 66, pilot: 28, orbit: 27, beam: 69, flip: 68 }, m: m0, N, step };
const score = (c) => {
  const h = Object.fromEntries(Object.keys(LV).map((l) => [l, sim(l, c, { wallets: 600, weeks: 8, seed: 5 })]));
  const t = h.Top.pass.mean, s = h.Skilled.pass.mean, a = h.Average.pass.mean, k = h.Casual.pass.mean;
  const floor = Math.min(...["oracle", { fixed: 0 }, { fixed: 1 }].map((p) => sim("Top", c, { wallets: 300, weeks: 8, seed: 9, policy: p }).pass.mean));
  const wr = GAMES.map((g) => h.Average.win[g]); const spread = Math.max(...wr) - Math.min(...wr);
  const err = Math.max(0, FLOOR - floor) * 3 + Math.abs(t - 3.5) * 3 + Math.abs(a - 4.375) * 2 + Math.max(0, k - 5) * 10 + Math.max(0, s - a) * 2 + Math.max(0, t - s) * 2 + spread * 1.5;
  return { err, h, floor };
};
let best = score(cfg);
for (let it = 0; it < 12; it++) {
  let improved = false;
  for (const g of GAMES) for (const f of [0.8, 0.9, 0.95, 1.05, 1.1, 1.25, 1.5, 2.0]) {
    const c = { ...cfg, bases: { ...cfg.bases, [g]: Math.max(1, Math.round(cfg.bases[g] * f)) } };
    const r = score(c); if (r.err < best.err - 1e-3) { best = r; cfg = c; improved = true; }
  }
  console.log(it, best.err.toFixed(3), JSON.stringify(cfg), "floor", best.floor.toFixed(2), Object.entries(best.h).map(([k, v]) => `${k} ${v.pass.mean.toFixed(2)}/${v.pass.p90}`).join(" "));
  if (!improved) break;
}
writeFileSync(`opt2_N${N}_m${m0}_s${step}.json`, JSON.stringify(cfg));
