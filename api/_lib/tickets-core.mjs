/**
 * Per-wallet ticket ledger (server only): daily ladder, pity, 5 tickets = 1 Mint Pass with carry-over,
 * and the hidden per-wallet pass cap (awardMintPass). No weekly pass limit (removed Nov 11 2026). Nothing here is sent to the browser
 * except what a run earned.
 */
import { getJSON, putJSON } from "./admin-store.mjs";
import { awardMintPass } from "./passes-core.mjs";
import { countTickets } from "./stats-core.mjs";
import { LADDER_WINDOW_MS, PITY_PLAYS, TICKETS_PER_PASS, runTickets, ticketLine } from "./arcade-rules.mjs";
import { allTimeTickets } from "./board-core.mjs";

const lc = (a) => String(a || "").trim().toLowerCase();
const isAddr = (a) => /^0x[0-9a-f]{40}$/.test(lc(a));
const key = (w) => `econ/wallet/${lc(w)}.json`;
const blank = () => ({ earnedAt: [], dry: 0, banked: 0, passAt: [] });

export async function econOf(wallet, now = Date.now()) {
  const r = (await getJSON(key(wallet)).catch(() => null)) || blank();
  return {
    earnedAt: (r.earnedAt || []).filter((t) => now - t < LADDER_WINDOW_MS),
    dry: Math.max(0, Number(r.dry) || 0),
    banked: Math.max(0, Number(r.banked) || 0),
    passAt: (r.passAt || []).slice(-100),
  };
}

/**
 * Settle one finished run (whole-run scoring: all lives add up). paid = the run was bought (ledger credit / receipt);
 * continues = paid Continues in this run. Every paid play (start + each Continue) counts toward pity. Flagged runs never
 * earn and never count toward pity. Returns { tickets, pity, banked, passAwarded }.
 */
export async function settleRun({ wallet, game, sim, flagged, paid, continues = 0, now = Date.now() }) {
  if (!isAddr(wallet)) {
    // anonymous preview runs: the base line only, no ledger
    return { tickets: flagged ? 0 : runTickets(sim, ticketLine(game, 0)), pity: false, banked: 0, passAwarded: false, allTime: 0 };
  }
  const e = await econOf(wallet, now);
  let tickets = 0;
  let pity = false;
  if (!flagged) {
    tickets = runTickets(sim, ticketLine(game, e.earnedAt.length));
    const plays = (paid ? 1 : 0) + Math.max(0, Math.floor(Number(continues) || 0));
    // every counted paid play goes into the pool; each ticket uses up to PITY_PLAYS of it and the rest carries over
    const pool = Math.min(1000, e.dry + plays);
    if (tickets) e.dry = Math.max(0, pool - PITY_PLAYS);
    else if (plays > 0) {
      e.dry = pool;
      if (e.dry >= PITY_PLAYS) { tickets = 1; pity = true; e.dry -= PITY_PLAYS; }
    }
  }
  if (tickets) {
    e.earnedAt.push(now); e.banked += tickets; await countTickets(tickets, now);
    // admin Mint Passes report: one small row per ticket (skill vs streak), kept server-side only
    try {
      const tk = `econ/tlog/${lc(wallet)}.json`;
      const log = (await getJSON(tk).catch(() => null)) || { t: [] };
      log.t = [...(log.t || []), { at: now, game, score: Math.floor(Number(sim?.score) || 0), skill: Math.floor(Number(sim?.skill) || 0), line: ticketLine(game, e.earnedAt.length - 1), pity, plays: (paid ? 1 : 0) + Math.max(0, Math.floor(Number(continues) || 0)) }].slice(-300);
      await putJSON(tk, log);
    } catch (err) { console.error("TICKET_LOG_FAILED", err?.message || err); }
  }
  // 5 tickets = 1 Mint Pass; extra tickets carry over; the hidden per-wallet cap stays server-side (no weekly limit)
  let passAwarded = false;
  let passNo = 0;
  while (e.banked >= TICKETS_PER_PASS) {
    const r = await awardMintPass(wallet, { source: "tickets", now });
    if (!r.body?.awarded) break; // at the hidden cap: tickets stay banked, nothing is advertised
    e.banked -= TICKETS_PER_PASS;
    e.passAt.push(now);
    passAwarded = true;
    passNo = r.body.passNo || passNo;
  }
  await putJSON(key(wallet), e);
  return { tickets, pity, banked: e.banked, passAwarded, passNo, allTime: allTimeTickets(e) };
}
