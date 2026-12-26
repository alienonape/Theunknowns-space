import { simTier, basesFor } from "./ladder.mjs";
import { err } from "./fast_grid.mjs";
const TIERS = ["weak", "average", "skilled", "strong", "elite"];
const rows = [];
for (const [T, N] of [[5, 10], [6, 8], [4, 13], [4, 12]]) for (const pAvg of [0.05, 0.06, 0.07, 0.08, 0.09]) for (const m of [1.15, 1.25, 1.35, 1.5]) {
  const cfg = { bases: basesFor(pAvg, 0.02), m, N, T };
  const res = TIERS.map((t) => simTier(t, cfg, { wallets: 1000, weeks: 12, seed: 9 }));
  rows.push({ T, N, pAvg, m, err: +err(res).toFixed(3), med: res.map((r) => r.med), p90: res.map((r) => r.p90), bases: cfg.bases });
}
rows.sort((a, b) => a.err - b.err);
console.log(rows.slice(0, 15).map((r) => JSON.stringify(r)).join("\n"));
