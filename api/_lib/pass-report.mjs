/**
 * Owner admin: Mint Passes report (read-only, server-side). One row per granted pass: who, when, what it cost,
 * how it was earned (runs, Continues, tickets skill vs streak, games) and simple flags. Same approach as the
 * Nov 12 2026 manual review: ledger in/out + pay receipts + econ + ticket log + holds. Nothing secret is returned.
 */
import { getJSON, listJSON } from "./admin-store.mjs";
import { PAY_ASSETS, TREASURY } from "../../shared/pay-config.mjs";
import { ADMIN_WALLETS } from "../../shared/admin-config.mjs";
import { FIRST_TICKET_LINE, LADDER_MULT, LADDER_WINDOW_MS, LEGACY_PITY_PLAYS, PITY_PLAYS, PLAY_IDS, TICKETS_PER_PASS, ticketLine } from "./arcade-rules.mjs";
import { listHolds } from "./board-core.mjs";
import { testPlayerOf } from "./test-player.mjs";
import { PLAY_PASS_CAP, playPassesWon, RESERVED_PASS_CAP, reservedPassesSent } from "./passes-core.mjs";

const lc = (a) => String(a || "").trim().toLowerCase();
const COIN_CENTS = 25;
const tail = (k) => k.split("/").pop().replace(/\.json$/, "");
const explorerFor = (chainId) => PAY_ASSETS.find((a) => String(a.chainId) === String(chainId))?.explorer || "";

async function walletFacts(w) {
  const [ins, outs, bind, hist, econ, tlog, moves] = await Promise.all([
    listJSON(`ledger/${w}/in/`),
    listJSON(`ledger/${w}/out/`),
    getJSON(`gate/bind/wallet/${w}.json`).catch(() => null),
    getJSON(`gate/history/${w}.json`).catch(() => null),
    getJSON(`econ/wallet/${w}.json`).catch(() => null),
    getJSON(`econ/tlog/${w}.json`).catch(() => null),
    Promise.resolve(null),
  ]);
  const xm = bind?.xid ? await getJSON(`gate/bind/xmoves/${bind.xid}.json`).catch(() => null) : moves;
  return {
    ins: ins.map((e) => e.value).filter(Boolean).sort((a, b) => a.at - b.at),
    outs: outs.map((e) => e.value).filter(Boolean).sort((a, b) => a.at - b.at),
    x: bind ? { username: bind.username || "", moves: Math.max(0, Math.floor(Number(xm?.moves) || 0)) } : null,
    aliens: Math.max(0, Math.floor(Number(hist?.result?.aliens) || 0)),
    econ: econ || { earnedAt: [], passAt: [] },
    tlog: (tlog?.t || []).sort((a, b) => a.at - b.at),
  };
}

/** Runs from the ledger: each play:<game> debit opens a run; continue debits join the run whose id they carry (else the open one). */
function runsOf(outs) {
  const runs = [];
  for (const o of outs) {
    const r = String(o.reason || "");
    if (r.startsWith("play:")) runs.push({ at: o.at, game: r.slice(5), continues: 0, coins: Number(o.credits) || 1 });
    else if (r === "continue" && runs.length) { runs[runs.length - 1].continues += 1; runs[runs.length - 1].coins += Number(o.credits) || 1; }
  }
  return runs;
}

/** k = tickets this wallet earned in the 24 h before t (the ladder step in force for a run settled at t). */
const kAt = (earnedAt, t) => earnedAt.filter((x) => x < t && t - x < LADDER_WINDOW_MS).length;

/**
 * Each ticket from `from` to `until`, oldest first: { at, game, score, skill, line, kind }.
 * Exact from the ticket log (new tickets); older ones are inferred from the ledger runs, earnedAt and prize holds:
 * a ticket whose run brought the legacy 4-play pool to 4+ is "streak", otherwise it had to beat the line ("skill"). Older tickets with no per-ticket record were earned under the old streak size.
 */
function ticketsOf(f, runs, holds, from, until) {
  const logged = f.tlog.filter((t) => t.at > from && t.at <= until);
  if (logged.length) return { exact: true, list: logged.map((t) => ({ at: t.at, game: t.game, score: t.score ?? null, skill: t.skill ?? null, line: t.line ?? null, kind: t.pity ? "streak" : "skill" })) };
  const allEarned = (f.econ.earnedAt || []).slice().sort((a, b) => a - b);
  const earned = allEarned.filter((t) => t > from && t <= until);
  const list = [];
  let pool = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (r.at > until) break;
    const next = runs[i + 1]?.at ?? Infinity;
    const plays = 1 + r.continues;
    const t = earned.find((x) => x >= r.at && x < next);
    if (t) {
      // older tickets with no per-ticket record were earned under the old streak size
      const kind = pool + plays >= LEGACY_PITY_PLAYS ? "streak" : "skill";
      pool = Math.max(0, pool + plays - LEGACY_PITY_PLAYS);
      const h = holds.find((x) => Math.abs(Number(x.at) - t) < 5000);
      const game = h?.sourceGame || (h && h.game !== "floor" ? h.game : "") || r.game;
      const score = h ? (h.runScore ?? (h.game !== "floor" ? h.score : null)) : null;
      list.push({ at: t, game, score: score ?? null, skill: null, line: ticketLine(game, kAt(allEarned, t)), kind });
    } else pool += plays;
  }
  return { exact: false, list };
}

export async function passReport({ now = Date.now() } = {}) {
  const [passRows, payRows, econRows, allHolds] = await Promise.all([listJSON("passes/"), listJSON("paytx/"), listJSON("econ/wallet/"), listHolds().catch(() => [])]);
  const passes = passRows.filter((e) => /\/n\/\d+\.json$/.test(e.key) && e.value?.no).map((e) => e.value).sort((a, b) => a.no - b.no);
  const payByWallet = {};
  for (const e of payRows) {
    const v = e.value || {};
    const parts = e.key.split("/");
    const chainId = parts[1];
    const tx = tail(e.key);
    const w = lc(v.wallet);
    const cents = Number.isFinite(Number(v.cents)) && v.cents != null ? Number(v.cents) : (Number(v.credits) || 0) * COIN_CENTS;
    (payByWallet[w] ||= []).push({ at: v.at, coins: Number(v.credits) || 0, cents, asset: v.asset || "", tx, link: explorerFor(chainId) ? `${explorerFor(chainId)}${tx}` : "" });
  }
  const cache = {};
  const admins = new Set([...ADMIN_WALLETS, TREASURY].map(lc));
  const rows = [];
  for (const p of passes) {
    const w = lc(p.wallet);
    const f = (cache[w] ||= await walletFacts(w));
    const prevPassAt = Math.max(0, ...rows.filter((r) => r.wallet === w).map((r) => r.at));
    const runsAll = runsOf(f.outs);
    const runs = runsAll.filter((r) => r.at > prevPassAt && r.at <= p.at);
    const coinsToPass = runs.reduce((s, r) => s + r.coins, 0);
    const freeIn = f.ins.filter((i) => i.source !== "purchase" && i.at <= p.at).reduce((s, i) => s + (Number(i.credits) || 0), 0);
    const freeAll = f.ins.filter((i) => i.source !== "purchase").reduce((s, i) => s + (Number(i.credits) || 0), 0);
    const usedBefore = runsAll.filter((r) => r.at <= prevPassAt).reduce((s, r) => s + r.coins, 0);
    const freeLeft = Math.max(0, freeIn - usedBefore);
    const freeUsed = Math.min(coinsToPass, freeLeft);
    const pays = (payByWallet[w] || []).sort((a, b) => a.at - b.at);
    const paysBefore = pays.filter((x) => x.at <= p.at);
    const holds = (allHolds || []).filter((h) => lc(h.wallet) === w);
    const tkl = ticketsOf(f, runsAll, holds, prevPassAt, p.at);
    const tk = tkl.list.length ? { skill: tkl.list.filter((t) => t.kind === "skill").length, streak: tkl.list.filter((t) => t.kind === "streak").length, exact: tkl.exact, games: [...new Set(tkl.list.map((t) => t.game))] } : { skill: null, streak: null, exact: false, games: [] };
    const games = [...new Set(runs.map((r) => r.game))];
    const firstRun = runs[0]?.at || null;
    const flags = [];
    if (admins.has(w)) flags.push("owner/treasury wallet");
    if (await testPlayerOf(w)) flags.push("preview pretend player");
    if (firstRun && p.at - firstRun < 15 * 60_000) flags.push("pass in < 15 min");
    if (runs.length && runs.length < TICKETS_PER_PASS) flags.push("fewer runs than tickets");
    if (tk.skill != null && tk.skill + tk.streak > runs.length) flags.push("more tickets than runs");
    if (!paysBefore.length && coinsToPass > 0) flags.push("free coins only");
    if (f.x?.moves) flags.push(`X moved ${f.x.moves}x`);
    if (!f.x) flags.push("no X link");
    if (p.source === "admin") flags.unshift("admin send (reserved)");
    rows.push({
      no: p.no,
      source: p.source || "",
      at: p.at,
      wallet: w,
      x: f.x?.username || "",
      aliens: f.aliens,
      freeCredits: { granted: freeAll, usedForPass: freeUsed },
      bought: { coins: pays.reduce((s, x) => s + x.coins, 0), cents: pays.reduce((s, x) => s + x.cents, 0), beforePass: paysBefore.reduce((s, x) => s + x.cents, 0), txs: pays },
      coinsToPass,
      coinsToPassCents: coinsToPass * COIN_CENTS,
      runs: runs.length,
      continues: runs.reduce((s, r) => s + r.continues, 0),
      tickets: { skill: tk.skill, streak: tk.streak, exact: tk.exact },
      ticketRuns: tkl.list,
      games: games.length ? games : tk.games,
      firstRunAt: firstRun,
      firstRunToPassMs: firstRun ? p.at - firstRun : null,
      flags,
    });
  }
  // Score to win: base lines straight from the server rules, and every player's line right now (+5% per ticket in 24 h)
  const baseLines = Object.fromEntries(PLAY_IDS.map((g) => [g, FIRST_TICKET_LINE[g]]));
  const players = [];
  for (const e of econRows) {
    const m = /^econ\/wallet\/(0x[0-9a-f]{40})\.json$/.exec(e.key);
    if (!m) continue;
    const w = m[1];
    const last24 = (e.value?.earnedAt || []).filter((t) => now - t < LADDER_WINDOW_MS).length;
    const bind = cache[w]?.x ? { username: cache[w].x.username } : await getJSON(`gate/bind/wallet/${w}.json`).catch(() => null);
    players.push({ wallet: w, x: bind?.username || "", tickets24h: last24, lines: Object.fromEntries(PLAY_IDS.map((g) => [g, ticketLine(g, last24)])) });
  }
  players.sort((a, b) => b.tickets24h - a.tickets24h || a.wallet.localeCompare(b.wallet));
  return { status: 200, body: { passes: rows, baseLines, ladderPct: Math.round((LADDER_MULT - 1) * 100), pityPlays: PITY_PLAYS, players: players.slice(0, 500), coinCents: COIN_CENTS, ticketsPerPass: TICKETS_PER_PASS, playWon: await (async () => { const won = await playPassesWon().catch(() => null); return { won, cap: PLAY_PASS_CAP, remaining: won == null ? null : Math.max(0, PLAY_PASS_CAP - won), reserved: RESERVED_PASS_CAP, reservedSent: await reservedPassesSent().catch(() => null), reservedTracked: true }; })(), at: now }, noStore: true };
}
