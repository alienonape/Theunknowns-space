import { readFileSync } from "node:fs";
const GAMES = ["stack", "pilot", "orbit", "beam", "flip"];
const TIERS = ["weak", "average", "skilled", "strong", "elite"];
const MIX = { weak: 0.30, average: 0.35, skilled: 0.20, strong: 0.12, elite: 0.03 };
const D = Object.fromEntries(GAMES.map((g) => [g, JSON.parse(readFileSync(`res_${g}.json`, "utf8"))]));
const q = (arr, p) => { const a = [...arr].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(p * a.length))]; };
for (const cap of [1, 5]) for (const k of [30, 60, 100, 200]) {
  const tiers = Object.fromEntries(GAMES.map((g) => { const t1 = q(D[g].res.average.skills, 1 - 1 / k); return [g, D[g].tiers.map((x) => Math.max(1, Math.round((t1 * x) / D[g].tiers[0])))]; }));
  const rate = {};
  for (const t of TIERS) rate[t] = GAMES.reduce((a, g) => a + D[g].res[t].skills.reduce((s, sk) => s + Math.min(cap, tiers[g].filter((x) => sk >= x).length), 0) / D[g].res[t].skills.length, 0) / GAMES.length;
  const mix = TIERS.reduce((a, t) => a + MIX[t] * rate[t], 0);
  for (const T of [3, 5, 10, 20]) {
    const pp = (t) => (rate[t] ? (T / rate[t]).toFixed(0) : "∞");
    console.log(`cap${cap} avg1in${k} T=${T}: plays/pass casual ${pp("weak")} avg ${pp("average")} skilled ${pp("skilled")} top ${pp("strong")} elite ${pp("elite")} | mix ${(T / mix).toFixed(0)}  rev@3333 $${Math.round(3333 * T / mix * 0.25)}`);
  }
}
