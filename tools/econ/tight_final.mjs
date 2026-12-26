process.argv[2] = "lib";
const { sim } = await import("./recal.mjs");
const cfg = { bases: { stack: 74, pilot: 32, orbit: 31, beam: 78, flip: 69 }, m: 1.4, N: 6 };
const lines = Object.fromEntries(Object.entries(cfg.bases).map(([g, b]) => [g, [0, 1, 2, 3, 4].map((k) => Math.round(b * 1.4 ** k))]));
console.log(JSON.stringify(lines));
for (const seed of [21, 7]) for (const l of ["Top", "Skilled", "Average", "Casual"]) {
  const r = sim(l, cfg, { wallets: 3000, weeks: 26, seed });
  console.log(seed, l, "med", r.med, "p90", r.p90, "plays/ticket", r.perTicket.toFixed(2), "win%", JSON.stringify(Object.fromEntries(Object.entries(r.win).map(([g, v]) => [g, +(v * 100).toFixed(1)]))));
}
