import { load, sim, pctTotal, GAMES, LV } from "./wholerun.mjs";
load();
const POL = ["habit", "oracle", { fixed: 0 }, { fixed: 1 }, { fixed: 2 }, { fixed: 3 }, { fixed: 5 }, { fixed: 7 }];
const rows = [];
for (const L of [1, 2]) for (const p of [0.1, 0.15, 0.2, 0.25, 0.3, 0.4]) for (const m of [1.25, 1.4, 1.7, 2.0]) {
  const bases = Object.fromEntries(GAMES.map((g) => [g, pctTotal(g, "pro", L, p)]));
  const cfg = { bases, m, N: 6 };
  const h = Object.fromEntries(Object.keys(LV).map((l) => [l, sim(l, cfg, { wallets: 600, weeks: 10 })]));
  let minTop = Infinity, minAny = Infinity, maxP90 = 0;
  for (const pol of POL.slice(1)) for (const l of Object.keys(LV)) { const r = sim(l, cfg, { wallets: 300, weeks: 10, policy: pol }); minAny = Math.min(minAny, r.med); if (l === "Top") minTop = Math.min(minTop, r.med); }
  for (const l of Object.keys(LV)) maxP90 = Math.max(maxP90, h[l].p90);
  const err = Math.abs(h.Top.med - 5) + Math.max(0, h.Casual.p90 - 7.5) * 4 + Math.max(0, 4.75 - minAny) * 4 + Math.max(0, maxP90 - 7.5) * 2;
  rows.push({ L, p, m, err: +err.toFixed(2), bases, habit: Object.fromEntries(Object.entries(h).map(([k, v]) => [k, [v.med, v.p90]])), minAny, maxP90 });
}
rows.sort((a, b) => a.err - b.err);
for (const r of rows.slice(0, 10)) console.log(JSON.stringify(r));
