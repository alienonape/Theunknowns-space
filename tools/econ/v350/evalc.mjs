import { load, sim, GAMES, LV } from "./band.mjs";
load();
const cfg = JSON.parse(process.argv[2]);
for (const l of Object.keys(LV)) {
  const a = sim(l, cfg, { wallets: 3000, weeks: 12, seed: 21 }), b = sim(l, cfg, { wallets: 3000, weeks: 12, seed: 7 });
  const pol = ["oracle", { fixed: 0 }, { fixed: 1 }, { fixed: 3 }].map((p) => { const r = sim(l, cfg, { wallets: 1500, weeks: 12, policy: p }); return `${typeof p === "string" ? p : "c" + p.fixed}:${r.pass.mean.toFixed(2)}/${r.pass.p90}/${r.pass.max}`; });
  console.log(l, "pass mean", a.pass.mean.toFixed(2), b.pass.mean.toFixed(2), "p90", a.pass.p90, b.pass.p90, "max", a.pass.max, "first mean", a.first.mean.toFixed(2), "p90", a.first.p90, "| plays/ticket", a.perTicket.toFixed(2), "streak share", (a.pityShare * 100).toFixed(0) + "%", "| win", GAMES.map((g) => `${g} ${(a.win[g] * 100).toFixed(0)}%`).join(" "), "|", pol.join(" "));
}
