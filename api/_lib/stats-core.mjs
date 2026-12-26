/**
 * Read-only owner stats for the admin page. Everything is derived from stored records in the admin store
 * (Upstash keys under "unknowns:admin:" in production; never any other prefix) plus the "unknowns:count:" counters.
 * Nothing here writes, except one "since" marker for counters that only exist going forward.
 *
 *  revenue   paytx/<chainId>/<tx>.json (one row per verified on-chain payment). USD = credits × $0.25, the price the
 *            quote locked. Credits come from the row (new rows) or the matching ledger credit (older rows).
 *  credits   ledger/<wallet>/in/<ref>.json (source: purchase | claim | refund | transfer-from:…)
 *            ledger/<wallet>/out/<seq>.json (reason: play:<game> | continue | transfer-out)
 *  free      claims/<list>/<id>.json (holder snapshot, collab lists, owner top-ups once claimed); grants/ = top-ups issued
 *  tickets   exact all-time = Σ banked tickets + 5 × Mint Passes from tickets (econ/wallet/*); daily only since the
 *            ticket counter started (stats/since.json)
 *  passes    passes/<wallet>.json + slots; latest # = unknowns:count:mintpass-no
 */
import { getJSON, getMany, listKeys, putOnce } from "./admin-store.mjs";
import { readCounter, addCounter } from "./run-store.mjs";
import { PAY_ASSETS, USD_PER_CREDIT } from "../../shared/pay-config.mjs";
import { HOLDER_LIST, GRANTS_LIST } from "../../shared/claims-config.mjs";
import { TICKETS_PER_PASS } from "./arcade-rules.mjs";

const SINCE = "stats/since.json";
const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });
export const ptDay = (ms) => dayFmt.format(new Date(ms));

/** Going-forward counters (tickets per PT day). Called from settleRun; never throws into a run. */
let sinceSet = false;
export async function countTickets(n, now = Date.now()) {
  const t = Math.floor(Number(n) || 0);
  if (t <= 0) return;
  try {
    if (!sinceSet) sinceSet = (await putOnce(SINCE, { tickets: now })) || true; // once per instance, not per run
    await addCounter("stats:tickets", t);
    await addCounter(`stats:tickets:${ptDay(now)}`, t, { ttlSec: 40 * 86400 });
  } catch {
    /* stats must never break a run */
  }
}

let cache = null;
export async function adminStats({ now = Date.now(), fresh = false } = {}) {
  if (!fresh && cache && now - cache.at < 30_000) return cache.body;
  await putOnce(SINCE, { tickets: now }).catch(() => {});
  const since = (await getJSON(SINCE)) || { tickets: now };
  const days = [];
  for (let i = 6; i >= 0; i--) days.push(ptDay(now - i * 86_400_000));
  const uniqDays = [...new Set(days)];
  const blankDay = () => ({ usd: 0, coinsBought: 0, freeCredits: 0, creditsSpent: 0, plays: 0, tickets: null, passes: 0, payments: 0 });
  const daily = Object.fromEntries(uniqDays.map((d) => [d, blankDay()]));
  const dayOf = (at) => (at ? daily[ptDay(at)] : null);

  // ---- ledger (all wallets): one listing of the whole ledger/ tree
  const ledgerKeys = await listKeys("ledger/");
  const ledger = await getMany(ledgerKeys);
  const inByRef = new Map();
  const credits = { purchase: 0, claim: 0, gift: 0, refund: 0, transferIn: 0, other: 0, spentPlays: 0, spentContinues: 0, transferOut: 0, plays: 0, continues: 0 };
  const wallets = new Set();
  for (const { key, value: v } of ledger) {
    const m = key.match(/^ledger\/(0x[0-9a-f]{40})\/(in|out)\//);
    if (!m) continue;
    wallets.add(m[1]);
    const n = Number(v.credits) || 0;
    const d = dayOf(Number(v.at));
    if (m[2] === "in") {
      if (v.ref) inByRef.set(`${m[1]}|${v.ref}`, v);
      const src = String(v.source || "");
      if (src === "purchase") { credits.purchase += n; if (d) d.coinsBought += n; }
      else if (src === "claim") credits.claim += n;
      else if (src === "gift") { credits.gift += n; if (d) d.freeCredits += n; }
      else if (src === "refund") { credits.refund += n; if (d) { d.creditsSpent -= n; d.plays -= 1; } }
      else if (src.startsWith("transfer-from")) credits.transferIn += n;
      else credits.other += n;
    } else {
      const r = String(v.reason || "");
      if (r.startsWith("play")) { credits.spentPlays += n; credits.plays += 1; if (d) { d.creditsSpent += n; d.plays += 1; } }
      else if (r === "continue") { credits.spentContinues += n; credits.continues += 1; if (d) d.creditsSpent += n; }
      else if (r === "transfer-out") credits.transferOut += n;
      else if (r === "gift-reverse") { credits.gift -= n; if (d) d.freeCredits -= n; }
    }
  }
  const refundedPlays = Math.min(credits.plays, ledger.filter((x) => x.value?.source === "refund").length);

  // ---- revenue: verified on-chain payments
  const assets = Object.fromEntries(PAY_ASSETS.map((a) => [a.id, { id: a.id, label: a.label, chain: a.chain, symbol: a.symbol, chainId: a.chainId, decimals: a.decimals, payments: 0, credits: 0, usd: 0, native: 0n, nativeRows: 0 }]));
  const pay = await getMany(await listKeys("paytx/"));
  let unpriced = 0;
  const revenue = { usd: 0, credits: 0, payments: 0, firstAt: null, lastAt: null };
  for (const { key, value: v } of pay) {
    const m = key.match(/^paytx\/(\d+)\/(0x[0-9a-f]{64})\.json$/);
    if (!m) continue;
    let c = Number(v.credits) || 0;
    if (!c) c = Number(inByRef.get(`${String(v.wallet || "").toLowerCase()}|pay:${m[1]}:${m[2]}`)?.credits) || 0;
    if (!c) { unpriced += 1; continue; }
    const usd = Number.isFinite(Number(v.cents)) && v.cents ? Number(v.cents) / 100 : c * USD_PER_CREDIT;
    const a = assets[v.asset] || (assets[v.asset] = { id: v.asset, label: v.asset, chain: "?", symbol: "?", chainId: Number(m[1]), decimals: 18, payments: 0, credits: 0, usd: 0, native: 0n, nativeRows: 0 });
    a.payments += 1; a.credits += c; a.usd += usd;
    if (v.paidWei) { try { a.native += BigInt(v.paidWei); a.nativeRows += 1; } catch { /* ignore */ } }
    revenue.usd += usd; revenue.credits += c; revenue.payments += 1;
    const at = Number(v.at) || 0;
    if (at) { revenue.firstAt = Math.min(revenue.firstAt ?? at, at); revenue.lastAt = Math.max(revenue.lastAt ?? 0, at); }
    const d = dayOf(at);
    if (d) { d.usd += usd; d.payments += 1; }
  }
  const fmtNative = (wei, dec) => { const s = wei.toString().padStart(dec + 1, "0"); return Number(`${s.slice(0, -dec)}.${s.slice(-dec)}`); };

  // ---- free credits (claimed into balances), by list
  const claimRows = await getMany((await listKeys("claims/")).filter((k) => /^claims\/[^/]+\/[^/]+\.json$/.test(k)));
  const free = { holders: 0, collab: 0, topups: 0, byList: {} };
  for (const { key, value: v } of claimRows) {
    const list = key.split("/")[1];
    const n = Number(v.credits) || 0;
    if (!n) continue;
    free.byList[list] = (free.byList[list] || 0) + n;
    if (list === HOLDER_LIST) free.holders += n;
    else if (list === GRANTS_LIST) free.topups += n;
    else free.collab += n;
    const d = dayOf(Number(v.at));
    if (d) d.freeCredits += n;
  }
  const grants = await getMany(await listKeys("grants/"));
  const topupsIssued = { count: grants.length, credits: grants.reduce((t, g) => t + (Number(g.value.credits) || 0), 0) };

  // ---- Mint Passes
  const passRows = await getMany(await listKeys("passes/"));
  let passes = 0, passHolders = 0, passesFromTickets = 0;
  for (const { key, value: v } of passRows) {
    if (/^passes\/0x[0-9a-f]{40}\.json$/.test(key)) { passes += Number(v.count) || 0; if (v.count > 0) passHolders += 1; }
    else if (/^passes\/0x[0-9a-f]{40}\/n\/\d+\.json$/.test(key)) {
      if (v.source === "tickets") passesFromTickets += 1;
      const d = dayOf(Number(v.at));
      if (d) d.passes += 1;
    }
  }
  const latestPassNo = await readCounter("mintpass-no");

  // ---- tickets: exact all-time from the economy rows; daily from the counter (since it started)
  const econ = await getMany((await listKeys("econ/wallet/")).filter((k) => k.endsWith(".json")));
  const banked = econ.reduce((t, e) => t + (Number(e.value.banked) || 0), 0);
  const ticketsAllTime = banked + TICKETS_PER_PASS * passesFromTickets;
  const ticketsCounted = await readCounter("stats:tickets");
  const sinceDay = ptDay(since.tickets);
  for (const d of uniqDays) {
    daily[d].tickets = d >= sinceDay ? await readCounter(`stats:tickets:${d}`) : null;
    daily[d].ticketsPartial = d === sinceDay; // the counter started part-way through this day
  }

  const body = {
    computedAt: now,
    tz: "America/Los_Angeles",
    revenue: {
      usd: round2(revenue.usd), credits: revenue.credits, payments: revenue.payments, firstAt: revenue.firstAt, lastAt: revenue.lastAt,
      unpricedPayments: unpriced,
      byAsset: Object.values(assets).map((a) => ({ id: a.id, label: a.label, chain: a.chain, symbol: a.symbol, payments: a.payments, credits: a.credits, usd: round2(a.usd), native: a.nativeRows ? fmtNative(a.native, a.decimals) : null, nativeRows: a.nativeRows })),
    },
    profit: { available: false, why: "No cost basis is recorded (prize payouts, gas and infra costs are not tracked in the store)." },
    credits: {
      coinsBought: credits.purchase,
      freeClaimed: credits.claim,
      freeByKind: { holders: free.holders, collab: free.collab, topups: free.topups, gifts: credits.gift },
      freeByList: free.byList,
      topupsIssued,
      refunds: credits.refund,
      spentOnPlays: credits.spentPlays - credits.refund,
      spentOnContinues: credits.spentContinues,
      paidRuns: credits.plays - refundedPlays,
      continues: credits.continues,
      transferred: credits.transferOut,
      wallets: wallets.size,
    },
    tickets: { allTime: ticketsAllTime, banked, counted: ticketsCounted, countedSince: since.tickets },
    passes: { granted: passes, holders: passHolders, latestNo: latestPassNo },
    daily: uniqDays.map((d) => ({ day: d, ...daily[d], usd: round2(daily[d].usd) })),
  };
  cache = { at: now, body };
  return body;
}
const round2 = (x) => Math.round(x * 100) / 100;

/** tests only */
export function _resetStatsCache() { cache = null; }
