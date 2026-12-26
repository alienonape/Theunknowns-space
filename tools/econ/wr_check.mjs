import { load, sim, LV } from "./wholerun.mjs";
load();
const cfg = JSON.parse(process.argv[2]);
const POL = ["habit", "oracle", { fixed: 0 }, { fixed: 1 }, { fixed: 2 }, { fixed: 3 }, { fixed: 5 }, { fixed: 7 }];
for (const l of Object.keys(LV)) console.log(l, POL.map((p) => { const r = sim(l, cfg, { wallets: 1500, weeks: 26, policy: p }); return `${typeof p === "string" ? p : "c" + p.fixed}:${r.med}/${r.p90}`; }).join("  "));
