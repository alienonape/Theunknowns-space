// Nov 11 2026 whole-run scoring sim: lives add up; every paid continue is a paid play (cost + pity counter).
// Pity: at run end with no ticket, dry += plays in the run; dry >= N earns 1 ticket (counts on the ladder).
import { readFileSync, existsSync } from "node:fs";
export const GAMES = ["stack", "pilot", "orbit", "beam", "flip"];
export const LV = { Top: "pro", Skilled: "elite", Average: "strong", Casual: "skilled" };
export const PW = { Top: 60, Skilled: 40, Average: 25, Casual: 10 };
// realistic continue habits: chance to buy a continue at each death, and max continues per run
export const HABIT = { Top: [0.6, 5], Skilled: [0.6, 4], Average: [0.5, 3], Casual: [0.4, 2] };
const RUNS = {};
export function load() { for (const g of GAMES) for (const t of Object.values(LV)) { const f = `res_${g}_${t}_lives.json`; if (existsSync(f)) (RUNS[g] ||= {})[t] = JSON.parse(readFileSync(f)).runs; } return RUNS; }
function prng(seed) { let x = seed >>> 0 || 1; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }
/** policy: "habit" | {fixed:C} | "oracle" (keeps buying until the run clears the current line or the pity point) */
export function sim(level, cfg, { wallets = 2000, weeks = 26, seed = 21, policy = "habit" } = {}) {
  const { bases, m, N, T = 5, weekCap = 2 } = cfg; const tier = LV[level];
  const R = prng(seed * 7919 + level.length + 13); const perDay = PW[level] / 4;
  const first = []; let plays = 0, tix = 0; const gw = Object.fromEntries(GAMES.map((g) => [g, [0, 0]]));
  for (let w = 0; w < wallets; w++) {
    let bank = 0, dry = 0, f = -1, p = 0;
    for (let wk = 0; wk < weeks; wk++) { let pw = 0;
      for (let d = 0; d < 4; d++) { let k = 0; let budget = Math.floor(perDay) + (R() < perDay % 1 ? 1 : 0);
        while (budget > 0) {
          const g = GAMES[Math.floor(R() * 5)]; const arr = RUNS[g][tier]; const cum = arr[Math.floor(R() * arr.length)];
          const line = Math.round(bases[g] * m ** k);
          let lives = 1;
          const maxL = cum.length;
          if (policy === "habit") { const [q, mx] = HABIT[level]; while (lives < maxL && lives - 1 < mx && R() < q) lives++; }
          else if (policy === "oracle") { while (lives < maxL && cum[lives - 1] < line && dry + lives < N) lives++; }
          else { lives = Math.min(maxL, 1 + policy.fixed); }
          budget -= lives; p += lives; plays += lives;
          let got = cum[lives - 1] >= line;
          let pityHit = false;
          if (!got) { dry += lives; if (dry >= N) { got = true; pityHit = true; } }
          gw[g][1] += lives; if (got) gw[g][0]++;
          if (got) { k++; dry = pityHit ? Math.min(N - 1, dry - N) : 0; bank++; tix++; }
          if (bank >= T && pw < weekCap) { bank -= T; pw++; if (f < 0) f = p; }
        } }
      if (bank >= T && pw < weekCap) { bank -= T; pw++; if (f < 0) f = p; } }
    first.push(f < 0 ? Infinity : f);
  }
  first.sort((a, b) => a - b);
  return { med: first[wallets >> 1] * 0.25, p90: first[Math.floor(wallets * 0.9)] * 0.25, perTicket: plays / tix, win: Object.fromEntries(GAMES.map((g) => [g, gw[g][0] / gw[g][1]])) };
}
export function pctTotal(g, tier, lives, p) { const a = RUNS[g][tier].map((c) => c[Math.min(lives, c.length) - 1]).sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(p * a.length))]; }
