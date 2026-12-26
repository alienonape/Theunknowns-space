// Nov 11 2026: band with a skill gradient. Pity 6 caps casual at $7.50; target Top ~$5, Skilled ~$5.75, Average ~$6.50, Casual <= $7.50.
process.argv[2] = "lib";
const { sim, basesAt } = await import("./recal.mjs");
const T = { Top: 5.0, Skilled: 5.75, Average: 6.5, Casual: 7.25 };
const rows = [];
for (const N of [6]) for (const m of [1.0, 1.1, 1.25, 1.4, 1.6, 2.0]) for (let p = 0.15; p <= 0.75; p += 0.05) for (const tier of ["pro", "elite"]) {
  const cfg = { bases: basesAt(p, p, tier), m, N };
  const r = Object.fromEntries(Object.keys(T).map((l) => [l, sim(l, cfg, { wallets: 1000, weeks: 12 })]));
  let err = 0; for (const l in T) err += Math.abs(r[l].med - T[l]);
  err += Math.max(0, 5 - r.Top.med) * 5 + Math.max(0, r.Casual.p90 - 7.5) * 5;
  rows.push({ N, m, p: +p.toFixed(2), tier, err: +err.toFixed(3), bases: cfg.bases, r: Object.fromEntries(Object.entries(r).map(([k, v]) => [k, [v.med, v.p90]])) });
}
rows.sort((a, b) => a.err - b.err);
for (const x of rows.slice(0, 12)) console.log(JSON.stringify(x));
