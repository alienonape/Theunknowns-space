import { readFileSync, writeFileSync } from "node:fs";
const A = JSON.parse(readFileSync("analysis.json", "utf8"));
const GAMES = ["stack", "pilot", "orbit", "beam", "flip"], TIERS = ["weak", "average", "skilled", "strong", "elite"];
const MIX = A.MIX; const PW = { weak: 10, average: 25, skilled: 40, strong: 60, elite: 80 }; // paid plays per wallet per week (assumption)
const P = 0.25, FEE = 0.005, PRIZE_WK = 175, SUPPLY = 3333, CAPW = 1;
function run(key, T) {
  const rows = A.rec[key];
  const rate = Object.fromEntries(TIERS.map((t) => [t, GAMES.reduce((a, g) => a + rows[g][t].tpp, 0) / GAMES.length]));
  const out = { T, traffic: [] };
  for (const V of [1000, 5000, 10000, 25000, 50000]) {
    const wk = (V * 12) / 52; // paid plays per week
    let passesWk = 0, wallets = 0;
    for (const t of TIERS) {
      const n = (wk * MIX[t]) / PW[t]; wallets += n;
      const earned = (PW[t] * rate[t]) / T; // passes a wallet would earn per week
      passesWk += n * Math.min(CAPW, earned);
    }
    // free credits: holder 3,333 one-time + collab 1,000/mo at the mix rate, same cap ignored (small)
    const mixRate = TIERS.reduce((a, t) => a + MIX[t] * rate[t], 0);
    const holderPasses = Math.min(3333 * mixRate / T, 3333);
    const collabWk = (1000 * 12 / 52) * mixRate / T;
    const weeks = (SUPPLY - holderPasses) / (passesWk + collabWk);
    const gross = wk * weeks * P;
    out.traffic.push({ V, wallets: Math.round(wallets), dap: Math.round(V / 30.4 / 10), passesWk: +passesWk.toFixed(1), weeks: +weeks.toFixed(1), months: +(weeks * 12 / 52).toFixed(1), gross: Math.round(gross), fee: Math.round(gross * FEE), prizes: Math.round(PRIZE_WK * weeks), net: Math.round(gross * (1 - FEE) - PRIZE_WK * weeks), revPerPass: +(gross / SUPPLY).toFixed(2), holderPasses: Math.round(holderPasses) });
  }
  return out;
}
const r = { cap1wk: { T5: run("5cap1", 5), T3: run("3cap1", 3) } };
writeFileSync("capped.json", JSON.stringify(r));
for (const [k, v] of Object.entries(r.cap1wk)) { console.log(k); for (const x of v.traffic) console.log(" ", JSON.stringify(x)); }
