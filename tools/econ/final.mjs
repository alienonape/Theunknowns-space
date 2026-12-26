import { readFileSync, writeFileSync } from "node:fs";
const A = JSON.parse(readFileSync("analysis.json", "utf8"));
const GAMES = ["stack", "pilot", "orbit", "beam", "flip"], TIERS = ["weak", "average", "skilled", "strong", "elite"];
const inf = (x) => (x === "inf" ? Infinity : x);
const MIX = A.MIX;
const P = 0.25, FEE = 0.005, PRIZE_MO = 175 * 52 / 12, SUPPLY = 3333, HOLDER = 3333, COLLAB = 1000, PPD = 10;
function perTier(rows) { // tickets per play averaged over games (equal game mix)
  return Object.fromEntries(TIERS.map((t) => [t, GAMES.reduce((a, g) => a + rows[g][t].tpp, 0) / GAMES.length]));
}
function scenario(rows, T) {
  const pt = perTier(rows);
  const mix = TIERS.reduce((a, t) => a + MIX[t] * pt[t], 0);
  const ppp = mix ? T / mix : Infinity; // paid plays per pass, mix
  const out = { T, mixTicketsPerPlay: mix, playsPerPassMix: ppp, perTierPlaysPerPass: Object.fromEntries(TIERS.map((t) => [t, pt[t] ? T / pt[t] : Infinity])) };
  const holderPasses = HOLDER / ppp;
  out.holderPasses = holderPasses; out.collabPassesMo = COLLAB / ppp;
  out.traffic = [1000, 5000, 10000, 25000, 50000].map((V) => {
    const passesMo = (V + COLLAB) / ppp;
    const months = (SUPPLY - holderPasses) / passesMo;
    const paidPlays = V * months, gross = paidPlays * P, fee = gross * FEE, prizes = PRIZE_MO * months;
    const marginMo = (V * P * (1 - FEE) - PRIZE_MO) / (V * P);
    return { V, months, days: months * 30.4, dap: V / 30.4 / PPD, paidPlays, gross, fee, prizes, net: gross - fee - prizes, marginMo, netPerPass: (V * P * (1 - FEE) - PRIZE_MO) / passesMo, passesFromFree: holderPasses + COLLAB / ppp * months };
  });
  return out;
}
const res = { asIs: {}, rec: {} };
for (const T of [1, 3, 5, 10]) res.asIs[T] = scenario(A.code[T], T);
for (const T of [3, 4, 5]) res.rec[T] = scenario(A.rec[`${T}cap1`], T);
res.margin = [1000, 5000, 10000, 25000, 50000].map((V) => ({ V, rev: V * P, fee: V * P * FEE, prizes: PRIZE_MO, net: V * P * (1 - FEE) - PRIZE_MO, margin: (V * P * (1 - FEE) - PRIZE_MO) / (V * P) }));
// per game table for rec T=5 cap1 and as-is T=5
const gt = (rows) => Object.fromEntries(GAMES.map((g) => [g, Object.fromEntries(TIERS.map((t) => { const r = rows[g][t]; return [t, { pct: r.pct, playsPerTicket: inf(r.playsPerTicket), usdPerTicket: inf(r.playsPerTicket) * P, med: inf(r.med) * P, p90: inf(r.p90) * P }]; }))]));
res.gameRec5 = gt(A.rec["5cap1"]); res.gameAsIs5 = gt(A.code[5]); res.gameAsIs1 = gt(A.code[1]);
// cumulative months for rec T=5 at 10k and 50k
res.cum = {};
for (const V of [5000, 10000, 50000]) {
  const s = res.rec[5], ppp = s.playsPerPassMix; let passes = s.holderPasses, rev = 0, cost = 0; const rows = [];
  for (let m = 1; m <= 24 && passes < SUPPLY; m++) {
    const add = (V + COLLAB) / ppp; const frac = Math.min(1, (SUPPLY - passes) / add);
    passes += add * frac; rev += V * P * frac; cost += V * P * FEE * frac + PRIZE_MO * frac;
    rows.push({ m: +(m - 1 + frac).toFixed(2), passes: Math.round(passes), rev: Math.round(rev), net: Math.round(rev - cost) });
  }
  res.cum[V] = rows;
}
writeFileSync("final.json", JSON.stringify(res, (k, v) => (v === Infinity ? "inf" : v)));
const f0 = (x) => (x === Infinity || x === "inf" ? "∞" : Math.round(x).toLocaleString("en-US"));
for (const [k, s] of [["AS-IS T=5", res.asIs[5]], ["AS-IS T=1", res.asIs[1]], ["REC T=3", res.rec[3]], ["REC T=4", res.rec[4]], ["REC T=5", res.rec[5]]]) {
  console.log(`\n${k}: mix tickets/play ${s.mixTicketsPerPlay.toFixed(4)}, plays/pass mix ${f0(s.playsPerPassMix)} ($${(s.playsPerPassMix * P).toFixed(2)}), per tier $/pass:`, TIERS.map((t) => `${t} ${f0(s.perTierPlaysPerPass[t] * P)}`).join(" "), `holderPasses ${f0(s.holderPasses)} collab/mo ${s.collabPassesMo.toFixed(1)}`);
  for (const r of s.traffic) console.log(`  V=${r.V}: ${r.months.toFixed(1)} mo (${f0(r.days)} d), DAP ${f0(r.dap)}, paid plays ${f0(r.paidPlays)}, gross $${f0(r.gross)}, fee $${f0(r.fee)}, prizes $${f0(r.prizes)}, net $${f0(r.net)}, margin/mo ${(r.marginMo * 100).toFixed(1)}%, net per pass $${r.netPerPass.toFixed(2)}, passes to free credits ${f0(r.passesFromFree)}`);
}
console.log("\nmargin", res.margin.map((m) => `${m.V}: ${(m.margin * 100).toFixed(1)}% net $${f0(m.net)}`).join(" | "));
console.log("\nREC5 per game (pct | $/ticket | med $/pass | p90 $/pass)");
for (const g of GAMES) console.log(g.padEnd(6), TIERS.map((t) => { const r = res.gameRec5[g][t]; return `${t}: ${(r.pct * 100).toFixed(1)}% | ${f0(r.usdPerTicket)} | ${f0(r.med)} | ${f0(r.p90)}`; }).join(" || "));
for (const V of [5000, 10000, 50000]) console.log("cum", V, JSON.stringify(res.cum[V]));
