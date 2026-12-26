// Sim of the shipped "fast" plan: lines read straight from the server rules (api/_lib/arcade-rules.mjs).
import { simTier, NAME } from "./ladder.mjs";
import { FIRST_TICKET_LINE, LADDER_MULT, PITY_PLAYS, TICKETS_PER_PASS, PASSES_PER_WEEK, PLAY_IDS } from "../../api/_lib/arcade-rules.mjs";
import { writeFileSync } from "node:fs";
const bases = Object.fromEntries(PLAY_IDS.map((g) => [g, FIRST_TICKET_LINE[g]]));
const cfg = { bases, m: LADDER_MULT, N: PITY_PLAYS, T: TICKETS_PER_PASS, weekCap: PASSES_PER_WEEK };
const out = {};
for (const seed of [21, 7]) for (const t of ["weak", "average", "skilled", "strong", "elite"]) {
  const r = simTier(t, cfg, { wallets: 2000, weeks: 52, seed });
  (out[t] ||= []).push({ seed, med: r.med * 0.25, p90: r.p90 * 0.25, plays: r.med, perTicket: r.playsPerTicket });
}
console.log(JSON.stringify(cfg));
for (const [t, v] of Object.entries(out)) console.log(NAME[t].padEnd(8), v.map((x) => `seed${x.seed} med $${x.med.toFixed(2)} p90 $${x.p90.toFixed(2)} (plays/ticket ${x.perTicket.toFixed(1)})`).join(" | "));
writeFileSync("fast_applied.json", JSON.stringify({ cfg, out }, null, 1));
