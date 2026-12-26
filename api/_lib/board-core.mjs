/**
 * Shared global leaderboard.
 * All keys are `${keyNs()}:board:*` — production `unknowns:board:*`, Vercel preview
 * `unknowns-preview:board:*`. Never `mr:`. Writes only on a new best. Flagged runs never enter.
 *
 * Visit cost: 0 Upstash commands when the 5s in-memory or CDN cache is warm; 1 GET of
 * `board:pub` on a cold function. New-best cost: 1 ZADD GT, 1 SET player meta, then a
 * snapshot rebuild (one ZREVRANGE per tab + 1 MGET + 1 SET pub). A score that is not a
 * new best costs 1 ZADD GT (no-op). Cash prizes are one global pool: the top 3 on the
 * Floor board by most verified tickets earned across all games ($333/$222/$111), paid
 * after the mint sells out. Holds are review-only and never auto-paid. New holds are
 * Floor ticket placements only; existing per-game holds are kept as records. Verified
 * scores and ticket totals still publish write-on-new-best while a hold is pending.
 * Ties on the Floor board go to whoever reached that ticket count first.
 */
import { kvCommand, kvConfig, keyNs } from "./run-store.mjs";
import { shortWallet, xBindingOf } from "./gate-core.mjs";
import { getMany, listKeys } from "./admin-store.mjs";
import { isTestPlayer } from "./test-player.mjs";
import { PLAY_IDS, TICKETS_PER_PASS } from "./arcade-rules.mjs";

/**
 * Per-game caps for one-time localStorage bests. Well above SAMPLE_BOARDS tops and known
 * live scores (stack 1397 with continues), tight enough to reject absurd outliers.
 * Hidden games are listed only as a hard reject fallback; PLAY_IDS is the allow-list.
 */
export const LEGACY_SCORE_CAPS = Object.freeze({
  stack: 50_000,
  beam: 40_000,
  flip: 40_000,
  pilot: 2_000,
  orbit: 2_000,
  runner: 50_000,
  catcher: 80_000,
});

export const BOARD_TOP = 25;
export const BOARD_CACHE_MS = 5_000;
/** Browser: do not heuristically cache. CDN: short TTL so a new score is not hidden behind a stale empty snapshot. */
export const BOARD_CACHE_HEADER = "public, max-age=0, must-revalidate";
export const BOARD_CDN_CACHE_HEADER = "public, max-age=5, stale-while-revalidate=5";
function boardCacheHeaders() {
  return {
    cacheControl: BOARD_CACHE_HEADER,
    headers: {
      "CDN-Cache-Control": BOARD_CDN_CACHE_HEADER,
      "Vercel-CDN-Cache-Control": BOARD_CDN_CACHE_HEADER,
    },
  };
}

export const BOARD_TABS = ["floor", ...PLAY_IDS];

let _cmd = null;
let memCache = null;

export function _setBoardCommand(fn) {
  _cmd = fn;
}

let _econReader = null;
/** Test hook: async () => [{ wallet, econ, username? }] */
export function _setEconReader(fn) {
  _econReader = fn;
}

export function _resetBoardCache() {
  memCache = null;
}

/** Production and Vercel preview must persist holds/scores to Upstash. Memory-only is never allowed there. */
export function boardStoreRequired() {
  const env = process.env.VERCEL_ENV;
  return env === "production" || env === "preview";
}

function boardStoreAvailable() {
  return !!_cmd || !!kvConfig();
}

function refuseMemoryOnly(action, detail = "") {
  const err = new Error(`${action} requires Upstash keys under unknowns*:board:*. Refusing memory-only prize/score state.${detail ? ` ${detail}` : ""}`);
  err.code = "BOARD_STORE_DOWN";
  console.error("BOARD_PERSIST_FAILED", action, detail || "no-store");
  throw err;
}

function assertPersisted(action, result) {
  if (result === null || result === undefined) {
    if (boardStoreRequired()) refuseMemoryOnly(action, "Upstash returned no result.");
    console.error("BOARD_PERSIST_FAILED", action, "no-store");
    return null;
  }
  return result;
}

function nsKey(rest) {
  const ns = keyNs();
  if (ns === "mr" || String(ns).startsWith("mr")) throw new Error("board keys must never use the mr namespace");
  const k = `${ns}:board:${rest}`;
  if (k.startsWith("mr:") || k.includes(":mr:")) throw new Error("board keys must never use mr:");
  if (!/^unknowns(-[a-z0-9]+)?:board:/.test(k)) throw new Error("board keys must stay under unknowns*:board:");
  return k;
}

async function cmd(args) {
  const key = args[1];
  if (typeof key === "string" && (key.startsWith("mr:") || key.includes(":mr:"))) {
    throw new Error("refusing mr: key");
  }
  if (_cmd) return _cmd(args);
  if (!kvConfig()) return null;
  try {
    return await kvCommand(args);
  } catch (err) {
    // Production/preview still fail closed. Elsewhere a limited/down store must not
    // fail a finished run just because prize rank could not be read.
    if (boardStoreRequired()) throw err;
    console.error("BOARD_PERSIST_FAILED", args[0], err?.message || err);
    return null;
  }
}

export function allTimeTickets(e) {
  return Math.max(0, Number(e?.banked) || 0) + TICKETS_PER_PASS * ((e?.passAt || []).length);
}

export function publicName({ username, wallet }) {
  const u = String(username || "").replace(/^@+/, "").trim();
  if (u) return u;
  return shortWallet(wallet);
}

function isWallet(w) {
  return /^0x[0-9a-f]{40}$/.test(String(w || "").toLowerCase());
}

/**
 * Rank this score would have on the persisted per-game zset (1 = first).
 * Display only — per-game boards are score boards, not prize boards.
 * Uses write-on-new-best: a wallet's existing better score is what counts for them.
 * Empty / unavailable board → rank 1 for a positive score (it would be first).
 * Never consults hardcoded sample lists.
 */
export async function rankOnLiveBoard(game, score, wallet = "") {
  const s = Math.floor(Number(score) || 0);
  if (!PLAY_IDS.includes(game) || !(s > 0)) return null;
  const w = String(wallet || "").toLowerCase();
  let existing = 0;
  if (isWallet(w)) {
    const z = await cmd(["ZSCORE", nsKey(game), w]);
    existing = Number(z) || 0;
  }
  const effective = Math.max(s, existing);
  const raw = await cmd(["ZCOUNT", nsKey(game), `(${effective}`, "+inf"]);
  const higher = Number(raw) || 0;
  return higher + 1;
}

function reachedKey(wallet) {
  return nsKey(`reached:${wallet}`);
}

async function writeReachedAt(wallet, at) {
  const w = String(wallet || "").toLowerCase();
  const n = Number(at);
  if (!isWallet(w) || !Number.isFinite(n) || n <= 0) return;
  await cmd(["SET", reachedKey(w), String(Math.floor(n))]);
}

async function readReachedMap(wallets) {
  const list = [...new Set((wallets || []).map((w) => String(w || "").toLowerCase()).filter(isWallet))];
  if (!list.length) return new Map();
  const raws = (await cmd(["MGET", ...list.map(reachedKey)])) || [];
  const map = new Map();
  list.forEach((w, i) => {
    const n = Number(raws[i]);
    if (Number.isFinite(n) && n > 0) map.set(w, n);
  });
  return map;
}

/** Higher ticket totals first; ties go to whoever reached that count first. Known times beat missing times. */
export function compareFloorRows(a, b) {
  const ta = Math.floor(Number(a?.tickets) || 0);
  const tb = Math.floor(Number(b?.tickets) || 0);
  if (tb !== ta) return tb - ta;
  const aAt = Number(a?.at);
  const bAt = Number(b?.at);
  const aOk = Number.isFinite(aAt) && aAt > 0;
  const bOk = Number.isFinite(bAt) && bAt > 0;
  if (aOk && bOk && aAt !== bAt) return aAt - bAt;
  if (aOk && !bOk) return -1;
  if (!aOk && bOk) return 1;
  return String(a?.wallet || "").localeCompare(String(b?.wallet || ""));
}

async function loadFloorPairs() {
  const res = (await cmd(["ZREVRANGE", nsKey("floor"), "0", "-1", "WITHSCORES"])) || [];
  const pairs = [];
  for (let i = 0; i < res.length; i += 2) {
    const w = String(res[i]).toLowerCase();
    const tickets = Math.floor(Number(res[i + 1]) || 0);
    if (isWallet(w) && tickets > 0) pairs.push({ wallet: w, tickets });
  }
  const reached = await readReachedMap(pairs.map((p) => p.wallet));
  return pairs.map((p) => ({ ...p, at: reached.get(p.wallet) || null }));
}

/**
 * Rank this ticket total would have on the Floor board (1 = first).
 * Ties go to whoever reached that verified count first.
 * Empty / unavailable board → rank 1 for a positive ticket total.
 */
export async function rankOnFloorTickets(tickets, wallet = "", at = Date.now()) {
  const t = Math.floor(Number(tickets) || 0);
  if (!(t > 0)) return null;
  const w = String(wallet || "").toLowerCase();
  const rows = await loadFloorPairs();
  const existing = w ? rows.find((r) => r.wallet === w) : null;
  const effectiveTickets = existing ? Math.max(t, existing.tickets) : t;
  const effectiveAt = existing && existing.tickets >= t ? existing.at : at;
  const merged = rows.filter((r) => r.wallet !== w);
  merged.push({ wallet: isWallet(w) ? w : "_candidate", tickets: effectiveTickets, at: effectiveAt });
  merged.sort(compareFloorRows);
  const id = isWallet(w) ? w : "_candidate";
  const idx = merged.findIndex((r) => r.wallet === id);
  return idx >= 0 ? idx + 1 : 1;
}

/**
 * Prize-eligible if this unflagged run is a new all-time verified ticket best
 * and would place in the current top 3 of the Floor board (empty board included).
 * Per-game scores never qualify. Does not approve a prize; callers persist a hold separately.
 */
export async function isPrizeEligibleOnFloor({ tickets, earned = tickets, flagged = false, wallet = "", at = Date.now() } = {}) {
  if (flagged) return false;
  // A prize hold is only opened when this run actually added verified tickets.
  if (!(Math.floor(Number(earned) || 0) > 0)) return false;
  const t = Math.floor(Number(tickets) || 0);
  if (!(t > 0)) return false;
  const w = String(wallet || "").toLowerCase();
  if (await isTestPlayer(w)) return false; // preview pretend players are never prize-eligible
  if (isWallet(w)) {
    const existing = Number(await cmd(["ZSCORE", nsKey("floor"), w])) || 0;
    if (existing >= t) return false;
  }
  const rank = await rankOnFloorTickets(t, w, at);
  return rank != null && rank <= 3;
}

/** Earliest real event time at which verified all-time tickets first equaled this Floor total. */
export function reachedAtFromEcon(econ, tickets) {
  const t = Math.floor(Number(tickets) || 0);
  if (!(t > 0) || allTimeTickets(econ) !== t) return null;
  const times = [...(econ?.earnedAt || []), ...(econ?.passAt || [])]
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (!times.length) return null;
  return Math.max(...times);
}

async function writePlayerMeta(wallet, { username, alien, legacyGame, clearLegacyGame } = {}) {
  const w = String(wallet).toLowerCase();
  let prev = {};
  if (legacyGame || clearLegacyGame) {
    const raw = await cmd(["GET", nsKey(`player:${w}`)]);
    if (raw) {
      try { prev = JSON.parse(raw) || {}; } catch { prev = {}; }
    }
  }
  const uname = String(username || "").trim() || (prev.x ? prev.name : "");
  const legacy = { ...(prev.legacy && typeof prev.legacy === "object" ? prev.legacy : {}) };
  if (legacyGame) legacy[legacyGame] = true;
  if (clearLegacyGame) delete legacy[clearLegacyGame];
  const meta = {
    name: publicName({ username: uname, wallet: w }),
    x: !!String(uname || "").trim(),
    alien: alien != null ? !!alien : !!prev.alien,
    ...(Object.keys(legacy).length ? { legacy } : {}),
  };
  await cmd(["SET", nsKey(`player:${w}`), JSON.stringify(meta)]);
  return meta;
}

async function resolveUsername(wallet, given) {
  if (given != null && String(given).trim()) return String(given).replace(/^@+/, "").trim();
  const bind = await xBindingOf(wallet).catch(() => null);
  return String(bind?.username || "").replace(/^@+/, "").trim();
}

/**
 * Upsert a wallet's best for a game tab (or "floor"). Write-on-new-best only (ZADD GT).
 */
export async function recordGameScore({ game, wallet, score, flagged = false, alien = false, username = null, deferPub = false, source = "run", at = Date.now() } = {}) {
  if (flagged) return { wrote: false, reason: "flagged" };
  const s = Math.floor(Number(score) || 0);
  if (!(s > 0)) return { wrote: false, reason: "zero" };
  const w = String(wallet || "").toLowerCase();
  if (!isWallet(w)) return { wrote: false, reason: "wallet" };
  if (game !== "floor" && !PLAY_IDS.includes(game)) return { wrote: false, reason: "game" };
  if (await isTestPlayer(w)) return { wrote: false, reason: "test-player" }; // preview pretend players never reach a board
  if (!boardStoreAvailable()) {
    if (boardStoreRequired()) refuseMemoryOnly("recordGameScore");
    return { wrote: false, reason: "no-store" };
  }
  const n = await cmd(["ZADD", nsKey(game), "GT", String(s), w]);
  if (n === null) {
    if (boardStoreRequired()) refuseMemoryOnly("recordGameScore", "ZADD returned no result.");
    return { wrote: false, reason: "no-store" };
  }
  const wrote = n === 1 || n === "1";
  if (wrote) {
    const uname = await resolveUsername(w, username);
    await writePlayerMeta(w, {
      username: uname,
      alien,
      legacyGame: source === "legacy" ? game : undefined,
      clearLegacyGame: source !== "legacy" ? game : undefined,
    });
    if (game === "floor") await writeReachedAt(w, at);
    memCache = null;
    if (!deferPub) {
      try { await refreshPub(); }
      catch (err) { console.error("BOARD_PERSIST_FAILED", "refreshPub", err?.message || err); }
    }
  }
  return { wrote, reason: wrote ? "new-best" : "not-best" };
}

export async function recordFloorTickets({ wallet, tickets, flagged = false, alien = false, username = null, deferPub = false, at = Date.now() } = {}) {
  return recordGameScore({ game: "floor", wallet, score: tickets, flagged, alien, username, deferPub, at });
}

export async function persistHold(row) {
  const runId = String(row?.runId || "");
  if (!runId) return { ok: false };
  if (await isTestPlayer(row?.wallet)) return { ok: false, reason: "test-player" }; // never a prize hold
  const tickets = Math.floor(Number(row.tickets != null ? row.tickets : (row.game === "floor" ? row.score : 0)) || 0);
  const held = {
    game: row.game,
    runId,
    wallet: String(row.wallet || "").toLowerCase(),
    score: Math.floor(Number(row.score) || 0),
    at: row.at || Date.now(),
    status: row.status || "pending",
    alien: !!row.alien,
    username: row.username || "",
  };
  if (row.kind) held.kind = row.kind;
  if (tickets > 0) held.tickets = tickets;
  if (row.sourceGame) held.sourceGame = row.sourceGame;
  if (row.runScore != null) held.runScore = Math.floor(Number(row.runScore) || 0);
  if (!boardStoreAvailable()) {
    if (boardStoreRequired()) refuseMemoryOnly("persistHold");
    return { ok: false, reason: "no-store" };
  }
  const set = assertPersisted("persistHold SET", await cmd(["SET", nsKey(`hold:${runId}`), JSON.stringify(held)]));
  const sadd = assertPersisted("persistHold SADD", await cmd(["SADD", nsKey("holds"), runId]));
  if (set == null || sadd == null) return { ok: false, reason: "no-store" };
  return { ok: true };
}

export async function listHolds() {
  const ids = (await cmd(["SMEMBERS", nsKey("holds")])) || [];
  const out = [];
  for (const id of ids) {
    const raw = await cmd(["GET", nsKey(`hold:${id}`)]);
    if (!raw) continue;
    try {
      out.push(JSON.parse(raw));
    } catch {
      /* skip */
    }
  }
  return out;
}

export async function approveHold(runId, { username, alien } = {}) {
  const raw = await cmd(["GET", nsKey(`hold:${String(runId)}`)]);
  if (!raw) return { ok: false, error: "not found" };
  let row;
  try {
    row = JSON.parse(raw);
  } catch {
    return { ok: false, error: "bad hold" };
  }
  if (row.status && row.status !== "pending") return { ok: false, error: "not pending" };
  const r = await recordGameScore({
    game: row.game,
    wallet: row.wallet,
    score: row.score,
    flagged: false,
    alien: alien ?? row.alien,
    username: username ?? row.username,
    at: row.at,
  });
  row.status = "approved";
  await cmd(["SET", nsKey(`hold:${row.runId}`), JSON.stringify(row)]);
  return { ok: true, wrote: r.wrote };
}

async function snapshotAll() {
  const rawTabs = {};
  const wallets = new Set();
  for (const t of BOARD_TABS) {
    const res = (await cmd(["ZREVRANGE", nsKey(t), "0", String(BOARD_TOP - 1), "WITHSCORES"])) || [];
    const pairs = [];
    for (let i = 0; i < res.length; i += 2) {
      const w = String(res[i]).toLowerCase();
      pairs.push({ wallet: w, score: Number(res[i + 1]) || 0 });
      wallets.add(w);
    }
    rawTabs[t] = pairs;
  }
  const wlist = [...wallets];
  const raws = wlist.length ? (await cmd(["MGET", ...wlist.map((w) => nsKey(`player:${w}`))])) || [] : [];
  const meta = new Map();
  wlist.forEach((w, i) => {
    try {
      meta.set(w, raws[i] ? JSON.parse(raws[i]) : null);
    } catch {
      meta.set(w, null);
    }
  });
  if (rawTabs.floor && rawTabs.floor.length) {
    const reached = await readReachedMap(rawTabs.floor.map((p) => p.wallet));
    rawTabs.floor = rawTabs.floor
      .map((p) => ({ ...p, tickets: p.score, at: reached.get(p.wallet) || null }))
      .sort(compareFloorRows);
  }
  const tabs = {};
  for (const t of BOARD_TABS) {
    tabs[t] = rawTabs[t].map((p, i) => {
      const m = meta.get(p.wallet) || {};
      return {
        rank: i + 1,
        name: m.name || publicName({ wallet: p.wallet }),
        x: !!m.x,
        alien: !!m.alien,
        score: p.score,
        legacy: !!(m.legacy && m.legacy[t]),
      };
    });
  }
  return { tabs, updatedAt: Date.now() };
}

async function refreshPub() {
  const body = await snapshotAll();
  await cmd(["SET", nsKey("pub"), JSON.stringify(body)]);
  memCache = { at: Date.now(), body };
  return body;
}

async function loadPublic() {
  const raw = await cmd(["GET", nsKey("pub")]);
  if (raw) {
    try {
      return JSON.parse(raw);
    } catch {
      /* rebuild */
    }
  }
  return refreshPub();
}

function filterTab(body, tab) {
  if (tab && body.tabs && body.tabs[tab]) return { tab, rows: body.tabs[tab], updatedAt: body.updatedAt };
  return body;
}

export async function readPublicBoard(tab = "") {
  const now = Date.now();
  if (memCache && now - memCache.at < BOARD_CACHE_MS) return filterTab(memCache.body, tab);
  const body = (await loadPublic()) || { tabs: Object.fromEntries(BOARD_TABS.map((t) => [t, []])), updatedAt: 0 };
  memCache = { at: now, body };
  return filterTab(body, tab);
}

export async function boardRoute(tab) {
  try {
    try {
      await maybeBackfillFloor();
    } catch (err) {
      console.error("BOARD_PERSIST_FAILED", "maybeBackfillFloor", err?.message || err);
    }
    try {
      await maybePublishHeldScores();
    } catch (err) {
      console.error("BOARD_PERSIST_FAILED", "maybePublishHeldScores", err?.message || err);
    }
    try {
      await maybeBackfillFloorReached();
    } catch (err) {
      console.error("BOARD_PERSIST_FAILED", "maybeBackfillFloorReached", err?.message || err);
    }
    const body = await readPublicBoard(tab || "");
    return { status: 200, body, ...boardCacheHeaders() };
  } catch {
    return {
      status: 200,
      body: { tabs: Object.fromEntries(BOARD_TABS.map((t) => [t, []])), updatedAt: 0 },
      cacheControl: BOARD_CACHE_HEADER,
      headers: { "CDN-Cache-Control": "public, max-age=5", "Vercel-CDN-Cache-Control": "public, max-age=5" },
    };
  }
}

/**
 * After a verified run: write-on-new-best for the game tab and Floor tickets.
 * Floor top-3 ticket placements are persisted as review-only holds; per-game
 * scores never open a new prize hold. Verified scores and ticket totals still
 * publish so the shared board stays current. Flagged runs are a no-op.
 */
export async function applyRunToBoard({ game, wallet, score, runId, flagged, pendingReview, allTimeTickets: tickets, alien, username, at = Date.now() } = {}) {
  const writes = { game: { wrote: false }, floor: { wrote: false }, held: false };
  if (flagged) return writes;
  // preview pretend players: never on a board or a prize hold, and that is not a store failure
  if (await isTestPlayer(wallet)) return { ...writes, test: true };
  const ticketCount = Math.floor(Number(tickets) || 0);
  if (pendingReview && ticketCount > 0) {
    const held = await persistHold({
      game: "floor",
      kind: "floor-tickets",
      wallet,
      score: ticketCount,
      tickets: ticketCount,
      sourceGame: game,
      runScore: score,
      runId,
      at,
      status: "pending",
      alien,
      username: username || "",
    });
    if (boardStoreRequired() && !held.ok) refuseMemoryOnly("applyRunToBoard hold");
    writes.held = !!held.ok;
  }
  if (game && Number(score) > 0) {
    writes.game = await recordGameScore({ game, wallet, score, flagged: false, alien, username, deferPub: true, at });
    if (boardStoreRequired() && writes.game.reason === "no-store") refuseMemoryOnly("applyRunToBoard score");
  }
  if (ticketCount > 0) {
    writes.floor = await recordFloorTickets({ wallet, tickets: ticketCount, flagged: false, alien, username, deferPub: true, at });
  }
  if (writes.game.wrote || writes.floor.wrote) {
    memCache = null;
    try {
      await refreshPub();
    } catch (err) {
      console.error("BOARD_PERSIST_FAILED", "refreshPub", err?.message || err);
    }
  }
  return writes;
}

async function readEconWallets() {
  if (_econReader) return _econReader();
  const keys = (await listKeys("econ/wallet/")).filter((k) => {
    if (!k.endsWith(".json")) return false;
    if (k.startsWith("mr:") || k.includes(":mr:")) return false;
    return /^econ\/wallet\/0x[0-9a-f]{40}\.json$/.test(k);
  });
  const rows = await getMany(keys);
  const out = [];
  for (const { key, value } of rows) {
    const m = String(key || "").match(/^econ\/wallet\/(0x[0-9a-f]{40})\.json$/);
    if (!m || !value || typeof value !== "object") continue;
    out.push({ wallet: m[1], econ: value });
  }
  return out;
}

async function bindUsernames(wallets) {
  if (!wallets.length) return new Map();
  const rows = await getMany(wallets.map((w) => `gate/bind/wallet/${w}.json`));
  const map = new Map();
  for (const { key, value } of rows) {
    const m = String(key || "").match(/gate\/bind\/wallet\/(0x[0-9a-f]{40})\.json$/);
    const name = String(value?.username || "").replace(/^@+/, "").trim();
    if (m && name) map.set(m[1], name);
  }
  return map;
}

/**
 * One-shot Floor backfill from real all-time tickets in `${keyNs()}:admin:econ/wallet/*`.
 * Reads econ only; writes only `${keyNs()}:board:*`. Never touches mr:. Idempotent via SET NX marker.
 */
export async function maybeBackfillFloor({ force = false } = {}) {
  const env = process.env.VERCEL_ENV;
  if (!force && env !== "production" && env !== "preview") return { ran: false, reason: "not-vercel" };
  if (!boardStoreAvailable()) {
    if (boardStoreRequired()) refuseMemoryOnly("backfillFloorFromEcon");
    return { ran: false, reason: "no-store" };
  }
  const marker = nsKey("floor-backfill:v1");
  const raw = await cmd(["GET", marker]);
  if (raw) return { ran: false, reason: "already" };
  return backfillFloorFromEcon();
}

/**
 * One-shot: stamp Floor reached-at times from real verified ticket events so
 * ties are ordered by who reached the count first. Never invents a time.
 */
export async function maybeBackfillFloorReached({ force = false } = {}) {
  const env = process.env.VERCEL_ENV;
  if (!force && env !== "production" && env !== "preview") return { ran: false, reason: "not-vercel" };
  if (!boardStoreAvailable()) {
    if (boardStoreRequired()) refuseMemoryOnly("backfillFloorReachedFromEcon");
    return { ran: false, reason: "no-store" };
  }
  const marker = nsKey("floor-reached:v1");
  const raw = await cmd(["GET", marker]);
  if (raw) return { ran: false, reason: "already" };
  return backfillFloorReachedFromEcon();
}

export async function backfillFloorReachedFromEcon() {
  if (!boardStoreAvailable()) {
    if (boardStoreRequired()) refuseMemoryOnly("backfillFloorReachedFromEcon");
    return { ran: false, reason: "no-store" };
  }
  const marker = nsKey("floor-reached:v1");
  const startedAt = Date.now();
  const lock = await cmd(["SET", marker, JSON.stringify({ startedAt }), "NX"]);
  if (lock === null) {
    const raw = await cmd(["GET", marker]);
    if (raw) return { ran: false, reason: "already" };
    if (boardStoreRequired()) refuseMemoryOnly("backfillFloorReachedFromEcon", "SET NX returned no result.");
    return { ran: false, reason: "no-store" };
  }
  if (lock !== "OK" && lock !== 1 && lock !== "1") return { ran: false, reason: "already" };
  try {
    const econs = new Map((await readEconWallets()).map((r) => [r.wallet, r.econ]));
    const res = (await cmd(["ZREVRANGE", nsKey("floor"), "0", "-1", "WITHSCORES"])) || [];
    const already = await readReachedMap(res.filter((_, i) => i % 2 === 0));
    let considered = 0;
    let wrote = 0;
    for (let i = 0; i < res.length; i += 2) {
      const w = String(res[i]).toLowerCase();
      const tickets = Math.floor(Number(res[i + 1]) || 0);
      if (!isWallet(w) || !(tickets > 0)) continue;
      considered += 1;
      if (already.get(w)) continue;
      const at = reachedAtFromEcon(econs.get(w), tickets);
      if (!at) continue;
      await writeReachedAt(w, at);
      wrote += 1;
    }
    if (wrote) {
      memCache = null;
      try { await refreshPub(); }
      catch (err) { console.error("BOARD_PERSIST_FAILED", "refreshPub", err?.message || err); }
    }
    return { ran: true, considered, wrote };
  } catch (err) {
    await cmd(["DEL", marker]);
    throw err;
  }
}

/**
 * One-shot: publish verified pending prize holds onto the public board (write-on-new-best)
 * without approving the prize itself. Recovers scores that were saved but hidden while
 * SAMPLE_BOARDS treated ordinary first scores as top-3. Writes only board keys.
 */
export async function maybePublishHeldScores({ force = false } = {}) {
  const env = process.env.VERCEL_ENV;
  if (!force && env !== "production" && env !== "preview") return { ran: false, reason: "not-vercel" };
  if (!boardStoreAvailable()) {
    if (boardStoreRequired()) refuseMemoryOnly("maybePublishHeldScores");
    return { ran: false, reason: "no-store" };
  }
  const marker = nsKey("holds-pub:v1");
  const raw = await cmd(["GET", marker]);
  if (raw) return { ran: false, reason: "already" };
  return publishHeldScores();
}

export async function publishHeldScores() {
  if (!boardStoreAvailable()) {
    if (boardStoreRequired()) refuseMemoryOnly("publishHeldScores");
    return { ran: false, reason: "no-store" };
  }
  const marker = nsKey("holds-pub:v1");
  const startedAt = Date.now();
  const lock = await cmd(["SET", marker, JSON.stringify({ startedAt }), "NX"]);
  if (lock === null) {
    const raw = await cmd(["GET", marker]);
    if (raw) return { ran: false, reason: "already" };
    if (boardStoreRequired()) refuseMemoryOnly("publishHeldScores", "SET NX returned no result.");
    return { ran: false, reason: "no-store" };
  }
  if (lock !== "OK" && lock !== 1 && lock !== "1") {
    return { ran: false, reason: "already" };
  }
  try {
    const holds = await listHolds();
    let considered = 0;
    let wrote = 0;
    let skipped = 0;
    for (const h of holds) {
      if (!h || (h.status && h.status !== "pending")) {
        skipped += 1;
        continue;
      }
      const score = Math.floor(Number(h.score) || 0);
      if (!(score > 0) || !isWallet(h.wallet) || (h.game !== "floor" && !PLAY_IDS.includes(h.game))) {
        skipped += 1;
        continue;
      }
      considered += 1;
      const r = await recordGameScore({
        game: h.game,
        wallet: h.wallet,
        score,
        flagged: false,
        alien: !!h.alien,
        username: h.username || null,
        deferPub: true,
        at: h.at,
      });
      if (r.wrote) wrote += 1;
    }
    memCache = null;
    if (wrote > 0 || considered > 0) {
      try { await refreshPub(); }
      catch (err) { console.error("BOARD_PERSIST_FAILED", "refreshPub", err?.message || err); }
    }
    assertPersisted("publishHeldScores done", await cmd(["SET", marker, JSON.stringify({ doneAt: Date.now(), startedAt, considered, wrote, skipped })]));
    return { ran: true, considered, wrote, skipped };
  } catch (err) {
    console.error("BOARD_PERSIST_FAILED", "publishHeldScores", err?.message || err);
    await cmd(["DEL", marker]).catch(() => {});
    throw err;
  }
}

export async function backfillFloorFromEcon() {
  if (!boardStoreAvailable()) {
    if (boardStoreRequired()) refuseMemoryOnly("backfillFloorFromEcon");
    return { ran: false, reason: "no-store" };
  }
  const marker = nsKey("floor-backfill:v1");
  const startedAt = Date.now();
  const lock = await cmd(["SET", marker, JSON.stringify({ startedAt }), "NX"]);
  if (lock === null) {
    const raw = await cmd(["GET", marker]);
    if (raw) return { ran: false, reason: "already" };
    if (boardStoreRequired()) refuseMemoryOnly("backfillFloorFromEcon", "SET NX returned no result.");
    return { ran: false, reason: "no-store" };
  }
  if (lock !== "OK" && lock !== 1 && lock !== "1") {
    return { ran: false, reason: "already" };
  }
  try {
    const rows = await readEconWallets();
    const names = _econReader ? new Map(rows.map((r) => [r.wallet, r.username || ""])) : await bindUsernames(rows.map((r) => r.wallet));
    let considered = 0;
    let wrote = 0;
    let skipped = 0;
    for (const row of rows) {
      const tickets = allTimeTickets(row.econ);
      if (!(tickets > 0) || !isWallet(row.wallet)) {
        skipped += 1;
        continue;
      }
      considered += 1;
      const r = await recordFloorTickets({
        wallet: row.wallet,
        tickets,
        username: names.get(row.wallet) || row.username || "",
        deferPub: true,
      });
      if (r.wrote) wrote += 1;
    }
    memCache = null;
    if (wrote > 0 || considered > 0) {
      try { await refreshPub(); }
      catch (err) { console.error("BOARD_PERSIST_FAILED", "refreshPub", err?.message || err); }
    }
    assertPersisted("backfillFloorFromEcon done", await cmd(["SET", marker, JSON.stringify({ doneAt: Date.now(), startedAt, considered, wrote, skipped })]));
    return { ran: true, considered, wrote, skipped };
  } catch (err) {
    console.error("BOARD_PERSIST_FAILED", "backfillFloorFromEcon", err?.message || err);
    await cmd(["DEL", marker]).catch(() => {});
    throw err;
  }
}

/**
 * One-time signed-in migration of client localStorage bests. Never prize-eligible.
 * Write-on-new-best only, persisted under unknowns*:board:*. Once per wallet.
 */
export async function migrateLegacyBests({ wallet, bests, alien = false, username = null } = {}) {
  const w = String(wallet || "").toLowerCase();
  if (!isWallet(w)) return { status: 400, body: { error: "bad wallet", reason: "wallet" } };
  if (!boardStoreAvailable()) {
    if (boardStoreRequired()) refuseMemoryOnly("migrateLegacyBests");
    return { status: 503, body: { error: "Board store unavailable.", reason: "no-store" } };
  }
  const marker = nsKey(`legacy:${w}`);
  const existing = await cmd(["GET", marker]);
  if (existing) return { status: 200, body: { ok: true, already: true, accepted: [], rejected: [] } };

  const src = bests && typeof bests === "object" && !Array.isArray(bests) ? bests : {};
  const accepted = [];
  const rejected = [];
  const seen = new Set();
  for (const [game, raw] of Object.entries(src)) {
    seen.add(game);
    if (!PLAY_IDS.includes(game)) {
      rejected.push({ game, reason: "game" });
      continue;
    }
    const score = Math.floor(Number(raw) || 0);
    if (!(score > 0)) {
      rejected.push({ game, reason: "zero" });
      continue;
    }
    const cap = LEGACY_SCORE_CAPS[game];
    if (!Number.isFinite(cap) || score > cap) {
      rejected.push({ game, score, reason: "cap" });
      continue;
    }
    accepted.push({ game, score });
  }

  const writes = [];
  for (const row of accepted) {
    const r = await recordGameScore({
      game: row.game,
      wallet: w,
      score: row.score,
      flagged: false,
      alien,
      username,
      deferPub: true,
      source: "legacy",
    });
    if (boardStoreRequired() && r.reason === "no-store") refuseMemoryOnly("migrateLegacyBests");
    writes.push({ game: row.game, score: row.score, wrote: !!r.wrote, reason: r.reason });
  }

  const marked = await cmd(["SET", marker, JSON.stringify({ at: Date.now(), accepted: writes, rejected })]);
  assertPersisted("migrateLegacyBests marker", marked);

  if (writes.some((row) => row.wrote)) {
    memCache = null;
    try { await refreshPub(); }
    catch (err) { console.error("BOARD_PERSIST_FAILED", "refreshPub", err?.message || err); }
  }
  return { status: 200, body: { ok: true, already: false, accepted: writes, rejected } };
}

/** Full wallet strings must never appear in a public board payload. */
export function boardLeaksWallet(body) {
  return /0x[0-9a-fA-F]{40}/.test(JSON.stringify(body || {}));
}
