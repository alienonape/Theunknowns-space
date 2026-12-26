import { simTier, basesFor, score } from "./ladder.mjs";
const TIERS = ["weak", "average", "skilled", "strong", "elite"];
const cfgs = [];
for (const pAvg of [0.04, 0.045, 0.05]) for (const m of [1.5, 1.6, 1.75]) for (const N of [25, 28]) cfgs.push({ pAvg, m, N, T: 8 });
for (const T of [5, 6, 8, 10]) for (const pAvg of [0.08, 0.12, 0.16, 0.2]) for (const m of [1.6, 2.0, 2.5]) cfgs.push({ pAvg, m, N: 0, T });
const out = [];
for (const c of cfgs) { const res = TIERS.map((t) => simTier(t, { bases: basesFor(c.pAvg), m: c.m, N: c.N, T: c.T }, { wallets: 600, weeks: 40, seed: 3 })); out.push({ ...c, err: +score(res).toFixed(3), meds: res.map((r) => +(r.med * 0.25).toFixed(1)) }); }
out.sort((a, b) => a.err - b.err);
console.log(out.filter((r) => r.N).slice(0, 8).map((r) => JSON.stringify(r)).join("\n"));
console.log("no pity:"); console.log(out.filter((r) => !r.N).slice(0, 6).map((r) => JSON.stringify(r)).join("\n"));
