// Same ladder sim, but each wallet plays only one game: shows if one game is far off target.
import { readFileSync } from "node:fs";
import { FIRST_TICKET_LINE as B } from "../../api/_lib/arcade-rules.mjs";
const GAMES = ["stack", "pilot", "orbit", "beam", "flip"], TIERS = ["weak", "average", "skilled", "strong"], NAME = { weak: "Casual", average: "Average", skilled: "Skilled", strong: "Top" };
const PW = { weak: 10, average: 25, skilled: 40, strong: 60 };
const SK = Object.fromEntries(GAMES.map((g) => [g, JSON.parse(readFileSync(`res_${g}.json`, "utf8")).res]));
function prng(seed) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }
const rows = [];
for (const g of GAMES) { const row = [g.padEnd(6), String(B[g]).padStart(3)];
  for (const t of TIERS) { const a = SK[g][t].skills, R = prng(99 + t.length * 13 + g.length), per = PW[t] / 4, firsts = [];
    for (let w = 0; w < 2000; w++) { let bank = 0, plays = 0, dry = 0, first = -1;
      for (let wk = 0; wk < 52 && first < 0; wk++) for (let d = 0; d < 4 && first < 0; d++) { let k = 0; const n = Math.floor(per) + (R() < per % 1 ? 1 : 0);
        for (let i = 0; i < n && first < 0; i++) { plays++; const s = a[Math.floor(R() * a.length)]; let got = s >= Math.round(B[g] * 1.25 ** k); if (!got && dry + 1 >= 10) got = true;
          if (got) { k++; dry = 0; bank++; } else dry++; if (bank >= 5) first = plays; } }
      firsts.push(first < 0 ? 1e9 : first); }
    firsts.sort((x, y) => x - y); row.push(`$${(firsts[1000] * 0.25).toFixed(2)}/$${(firsts[1800] * 0.25).toFixed(2)}`.padEnd(14)); }
  rows.push(row.join(" ")); }
console.log("game   line " + TIERS.map((t) => NAME[t].padEnd(14)).join(" ") + "(median/P90 to first pass)");
console.log(rows.join("\n"));
