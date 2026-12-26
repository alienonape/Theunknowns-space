// Nov 11 2026 ($3.50-$5.00 band) whole-run sim on the real-engine lives data in this folder.
// Same model as ../wholerun.mjs; pass cost = paid plays spent between consecutive 5-ticket passes (incl. the first).
import { readFileSync, existsSync } from "node:fs";
export const GAMES = ["stack", "pilot", "orbit", "beam", "flip"];
export const LV = { Top: "pro", Skilled: "elite", Average: "strong", Casual: "skilled" };
export const PW = { Top: 60, Skilled: 40, Average: 25, Casual: 10 };
export const HABIT = { Top: [0.6, 5], Skilled: [0.6, 4], Average: [0.5, 3], Casual: [0.4, 2] };
const RUNS = {};
export function load(dir = new URL(".", import.meta.url).pathname) { for (const g of GAMES) for (const t of Object.values(LV)) { const f = `${dir}/res_${g}_${t}_lives.json`; if (existsSync(f)) (RUNS[g] ||= {})[t] = JSON.parse(readFileSync(f)).runs; } return RUNS; }
function prng(seed) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }
const q = (a, p) => a[Math.min(a.length - 1, Math.floor(p * a.length))];
export function sim(level, cfg, { wallets = 2000, weeks = 12, seed = 21, policy = "habit" } = {}) {
  const { bases, m, N, T = 5, weekCap = Infinity } = cfg; const tier = LV[level]; /* no weekly limit (Nov 11 2026) */
  const R = prng(seed * 7919 + level.length + 13); const perDay = PW[level] / 4;
  const first = [], all = []; let plays = 0, tix = 0, pityT = 0; const gw = Object.fromEntries(GAMES.map((g) => [g, [0, 0]]));
  for (let w = 0; w < wallets; w++) {
    let bank = 0, dry = 0, f = -1, p = 0, seg = 0, earned = 0;
    for (let wk = 0; wk < weeks; wk++) { let pw = 0;
      for (let d = 0; d < 4; d++) { let k = 0; let budget = Math.floor(perDay) + (R() < perDay % 1 ? 1 : 0);
        while (budget > 0) {
          const g = GAMES[Math.floor(R() * 5)]; const arr = RUNS[g][tier]; const cum = arr[Math.floor(R() * arr.length)];
          const line = Math.round(bases[g] * m ** Math.floor(k / (cfg.step || 1))); const maxL = cum.length; let lives = 1;
          if (policy === "habit") { const [qq, mx] = HABIT[level]; while (lives < maxL && lives - 1 < mx && R() < qq) lives++; }
          else if (policy === "oracle") { while (lives < maxL && cum[lives - 1] < line && dry + lives < N) lives++; }
          else lives = Math.min(maxL, 1 + policy.fixed);
          budget -= lives; p += lives; plays += lives; seg += lives;
          let got = cum[lives - 1] >= line, pityHit = false;
          if (!got) { dry += lives; if (dry >= N) { got = true; pityHit = true; } }
          gw[g][1] += 1; if (got) gw[g][0]++;
          if (got) { k++; dry = pityHit ? dry - N : Math.max(0, dry + lives - N); /* carry-over: every paid play counts, a ticket uses N */ bank++; tix++; earned++; if (pityHit) pityT++;
            if (earned % T === 0) { all.push(seg - dry); seg = dry; } /* plays carried into the next pass count for that pass */ }
          if (bank >= T && pw < weekCap) { bank -= T; pw++; if (f < 0) f = p; }
        } }
      if (bank >= T && pw < weekCap) { bank -= T; pw++; if (f < 0) f = p; } }
    first.push(f < 0 ? Infinity : f);
  }
  first.sort((a, b) => a - b); all.sort((a, b) => a - b);
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  return { first: { mean: mean(first.filter(Number.isFinite)) * 0.25, p50: q(first, 0.5) * 0.25, p90: q(first, 0.9) * 0.25, max: first[first.length - 1] * 0.25 },
    pass: { mean: mean(all) * 0.25, p90: q(all, 0.9) * 0.25, max: all[all.length - 1] * 0.25 },
    perTicket: plays / tix, pityShare: pityT / tix, win: Object.fromEntries(GAMES.map((g) => [g, gw[g][0] / gw[g][1]])) };
}
export function pctTotal(g, tier, lives, p) { const a = RUNS[g][tier].map((c) => c[Math.min(lives, c.length) - 1]).sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(p * a.length))]; }
