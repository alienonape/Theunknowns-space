// Nov 10 2026 retune (proposal): faster sell-out. Targets median $/first pass: casual 12.5, avg 10, skilled 7.5, top 5, elite <=5; casual p90 <= $15.
import { simTier, basesFor } from "./ladder.mjs";
import { writeFileSync } from "node:fs";
const TIERS = ["weak", "average", "skilled", "strong", "elite"];
export const TGT = { weak: 50, average: 40, skilled: 30, strong: 20, elite: 20 }; // plays
export function err(res) {
  let e = 0;
  for (const r of res) {
    const t = TGT[r.tier];
    if (r.tier === "elite") { if (r.med > t) e += (r.med - t) / t; if (r.med < 12) e += (12 - r.med) / 12; }
    else e += Math.abs(r.med - t) / t;
    if (r.tier === "weak" && r.p90 > 60) e += 3 * (r.p90 - 60) / 60;
    if ((r.tier === "strong" || r.tier === "elite") && r.p90 > r.med * 1.35) e += (r.p90 / r.med - 1.35);
  }
  return e;
}
if (process.argv[1].endsWith("fast_grid.mjs")) {
  const rows = [];
  for (const T of [3, 4, 5, 6]) for (const N of [...new Set([Math.floor(60 / T), Math.floor(56 / T), Math.floor(52 / T)])]) for (const pAvg of [0.04, 0.07, 0.1, 0.15, 0.2, 0.3]) for (const fp of [0.02, 0.05]) for (const m of [1.25, 1.5, 1.75, 2.0, 2.5]) {
    const cfg = { bases: basesFor(pAvg, fp), m, N, T };
    const res = TIERS.map((t) => simTier(t, cfg, { wallets: 300, weeks: 12, seed: 5 }));
    rows.push({ T, N, pAvg, fp, m, err: +err(res).toFixed(3), med: res.map((r) => r.med), p90: res.map((r) => r.p90) });
  }
  rows.sort((a, b) => a.err - b.err);
  console.log(rows.slice(0, 25).map((r) => JSON.stringify(r)).join("\n"));
  writeFileSync("fast_grid.json", JSON.stringify(rows));
}
