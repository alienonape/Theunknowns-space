import { load, sim, pctTotal, GAMES, LV } from "./band.mjs";
load();
const N = Number(process.argv[2] || 4), REF = process.argv[3] || "strong";
const rows = [];
for (const L of [1, 2]) for (let p = 0.05; p <= 0.9; p += 0.05) for (const m of [1.0, 1.05, 1.1, 1.15, 1.2, 1.25, 1.3]) {
  const bases = Object.fromEntries(GAMES.map((g) => [g, pctTotal(g, REF, L, p)]));
  const cfg = { bases, m, N };
  const h = Object.fromEntries(Object.keys(LV).map((l) => [l, sim(l, cfg, { wallets: 400, weeks: 8 })]));
  let minAny = Infinity;
  for (const pol of ["oracle", { fixed: 0 }, { fixed: 1 }]) minAny = Math.min(minAny, sim("Top", cfg, { wallets: 300, weeks: 8, policy: pol }).pass.mean);
  const err = Math.abs(h.Top.pass.mean - 3.5) * 2 + Math.abs(h.Average.pass.mean - 4.375) * 2 + Math.max(0, h.Casual.pass.mean - 5) * 10 + Math.max(0, h.Skilled.pass.mean - h.Average.pass.mean) + Math.max(0, h.Top.pass.mean - h.Skilled.pass.mean) + Math.max(0, 3 - minAny) * 2;
  rows.push({ L, p: +p.toFixed(2), m, err: +err.toFixed(3), bases, r: Object.fromEntries(Object.entries(h).map(([k, v]) => [k, [+v.pass.mean.toFixed(2), v.pass.p90]])), minAny: +minAny.toFixed(2) });
}
rows.sort((a, b) => a.err - b.err);
for (const r of rows.slice(0, 8)) console.log(JSON.stringify(r));
