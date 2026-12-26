// Nov 11 2026 tight band search: top >= $5 typical, casual p90 <= $7.50. Lines anchored on the pro tier percentile.
process.argv[2] = "lib";
const { sim, basesAt } = await import("./recal.mjs");
const rows = [];
for (const N of [5, 6]) for (const m of [1.25, 1.4, 1.6, 1.8, 2.0]) for (const p of [0.08, 0.15, 0.25, 0.35, 0.5, 0.65]) for (const tier of ["pro", "elite"]) {
  const cfg = { bases: basesAt(p, p, tier), m, N };
  const r = Object.fromEntries(["Top", "Skilled", "Average", "Casual"].map((l) => [l, sim(l, cfg, { wallets: 800, weeks: 12 })]));
  const lo = Math.min(...Object.values(r).map((x) => x.med)), hi = Math.max(...Object.values(r).map((x) => x.p90));
  const err = Math.max(0, 5 - r.Top.med) * 3 + Math.max(0, r.Casual.p90 - 7.5) * 3 + (hi - lo) * 0.1;
  rows.push({ N, m, p, tier, err: +err.toFixed(3), bases: cfg.bases, r: Object.fromEntries(Object.entries(r).map(([k, v]) => [k, [v.med, v.p90]])) });
}
rows.sort((a, b) => a.err - b.err);
for (const x of rows.slice(0, 15)) console.log(JSON.stringify(x));
