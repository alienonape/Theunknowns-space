// grid: bases = percentile p of the Average (strong) tier's whole-run total at L lives; ladder m; pity N.
import { load, sim, pctTotal, GAMES, LV } from "./band.mjs";
load();
const POL = ["oracle", { fixed: 0 }, { fixed: 1 }, { fixed: 3 }];
const rows = [];
const N = Number(process.argv[2] || 4);
for (const L of [1, 2, 3]) for (const p of [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) for (const m of [1.0, 1.1, 1.2, 1.3, 1.4]) {
  const bases = Object.fromEntries(GAMES.map((g) => [g, pctTotal(g, "strong", L, p)]));
  const cfg = { bases, m, N };
  const h = Object.fromEntries(Object.keys(LV).map((l) => [l, sim(l, cfg, { wallets: 500, weeks: 8 })]));
  let minAny = Infinity;
  for (const pol of POL) for (const l of ["Top", "Skilled"]) minAny = Math.min(minAny, sim(l, cfg, { wallets: 300, weeks: 8, policy: pol }).pass.mean);
  const err = Math.abs(h.Top.pass.mean - 3.5) * 2 + Math.abs(h.Average.pass.mean - 4.375) * 2 + Math.max(0, 3.25 - minAny) * 3 + Math.max(0, h.Casual.pass.p90 - 5) * 10 + Math.max(0, h.Skilled.pass.mean - h.Average.pass.mean) + Math.max(0, h.Top.pass.mean - h.Skilled.pass.mean);
  rows.push({ L, p, m, err: +err.toFixed(3), bases, r: Object.fromEntries(Object.entries(h).map(([k, v]) => [k, [+v.pass.mean.toFixed(2), v.pass.p90]])), minAny: +minAny.toFixed(2) });
}
rows.sort((a, b) => a.err - b.err);
for (const r of rows.slice(0, 12)) console.log(JSON.stringify(r));
