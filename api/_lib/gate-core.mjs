/**
 * Anti-exploit play gate. To play, a wallet needs ALL of:
 *  1. A wallet signature on a SIWE (EIP-4361) message with a one-time nonce → server session (HMAC token).
 *  2. Cloudflare Turnstile at sign-in (env TURNSTILE_SECRET_KEY; preview uses Cloudflare's test keys).
 *  3. Real X OAuth 2.0 + PKCE (env X_CLIENT_ID, X_CLIENT_SECRET, optional X_REDIRECT_URI), with account minimums.
 *  4. One X per wallet and one wallet per X, bound server-side. Disconnect frees both sides. An X may move to a
 *     new wallet once (player-confirmed); further moves are refused. Admin release is an override and is not a move.
 *  5. ApeChain wallet history (txCount or first-tx age), or holding an Alien on Ape.
 * Thresholds: shared/gate-config.mjs. GATE_MODE=off restores the old preview behaviour (no gate).
 * GATE_X_PREVIEW_BYPASS=1 (preview only, ignored in production) lets play continue while X keys are missing; the
 * session then reports x.status = "bypass" — it is never shown or stored as verified.
 */
import { createHash, randomBytes } from "node:crypto";
import { keccak_256 } from "@noble/hashes/sha3";
import { GATE } from "../../shared/gate-config.mjs";
import { getJSON, putJSON, putOnce, delKey, prefetch } from "./admin-store.mjs";
import { recoverSigner } from "./holders-core.mjs";
import { openBlob, pretendAllowed, signBlob } from "./pay-core.mjs";
import { TEST_PREFIX, testKey, testPlayerOf } from "./test-player.mjs";
import { creditBalanceOf, giftsSeenInRequest } from "./ledger-core.mjs";
import { GIFT_NOTICE_MS } from "../../shared/gift-config.mjs";
import { passSummary, passMode } from "./voucher-core.mjs";
import { checkFailLimit, clientInfo, noteFailure, rateLimit } from "./ratelimit.mjs";

let _fetch = null;
/** Tests only: route every outbound gate call (RPC, Turnstile, X) through a mock. */
export function _setGateFetch(fn) {
  _fetch = fn;
}
const gf = (...a) => (_fetch || fetch)(...a);
const lc = (a) => String(a || "").trim().toLowerCase();
const isAddr = (a) => /^0x[0-9a-f]{40}$/.test(lc(a));
const bad = (status, error, extra = {}) => ({ status, body: { error, ...extra } });
const isProd = () => process.env.VERCEL_ENV === "production";
const num = (v, d) => (v === undefined || v === "" || !Number.isFinite(Number(v)) ? d : Number(v));

/** Thresholds with optional env overrides. */
export function gateConfig() {
  const e = process.env;
  return {
    mode: e.GATE_MODE === "off" ? "off" : GATE.mode,
    x: {
      ...GATE.x,
      minAccountAgeDays: num(e.X_MIN_AGE_DAYS, GATE.x.minAccountAgeDays),
      minFollowers: num(e.X_MIN_FOLLOWERS, GATE.x.minFollowers),
      rejectDefaultAvatar: e.X_REJECT_DEFAULT_AVATAR ? e.X_REJECT_DEFAULT_AVATAR !== "0" : GATE.x.rejectDefaultAvatar,
    },
    wallet: {
      ...GATE.wallet,
      minTx: num(e.WALLET_MIN_TX, GATE.wallet.minTx),
      minFirstTxAgeDays: num(e.WALLET_MIN_FIRST_TX_AGE_DAYS, GATE.wallet.minFirstTxAgeDays),
      rpc: e.APECHAIN_RPC_URL || GATE.wallet.rpc,
    },
    session: GATE.session,
  };
}
export const gateOn = () => gateConfig().mode === "enforce";
export const xConfigured = () => !!process.env.X_CLIENT_ID;
export const xBypass = () => !isProd() && process.env.GATE_X_PREVIEW_BYPASS === "1" && !xConfigured();

/* ------------------------------------------------------------------ SIWE */

export function checksum(addr) {
  const a = lc(addr).slice(2);
  const h = Buffer.from(keccak_256(Buffer.from(a))).toString("hex");
  return "0x" + [...a].map((c, i) => (parseInt(h[i], 16) >= 8 ? c.toUpperCase() : c)).join("");
}

export function siweMessage({ domain, origin, wallet, nonce, issuedAt, expiresAt }) {
  return [
    `${domain} wants you to sign in with your Ethereum account:`,
    checksum(wallet),
    "",
    "Sign in to play The Unknowns Arcade. Signing is free and sends no transaction.",
    "",
    `URI: ${origin}`,
    "Version: 1",
    "Chain ID: 33139",
    `Nonce: ${nonce}`,
    `Issued At: ${new Date(issuedAt).toISOString()}`,
    `Expiration Time: ${new Date(expiresAt).toISOString()}`,
  ].join("\n");
}

export async function gateNonce(input = {}, { now = Date.now(), origin = "", host = "", headers = {} } = {}) {
  const wallet = lc(input.wallet);
  if (!isAddr(wallet)) return bad(400, "Connect a wallet first.");
  const rl = await rateLimit("nonce", { wallet, ...clientInfo(headers) }, now);
  if (rl) return rl;
  const nonce = randomBytes(12).toString("hex");
  const expiresAt = now + gateConfig().session.nonceTtlMs;
  const domain = String(host || "theunknowns.space").replace(/[^A-Za-z0-9.:\-]/g, "");
  const message = siweMessage({ domain, origin: origin || `https://${domain}`, wallet, nonce, issuedAt: now, expiresAt });
  return { status: 200, body: { message, nonceToken: signBlob("gate-nonce", { wallet, nonce, iat: now, exp: expiresAt, domain, origin }) } };
}

/* ------------------------------------------------------------------ Turnstile */

export function turnstileKeys() {
  const real = process.env.TURNSTILE_SITE_KEY && process.env.TURNSTILE_SECRET_KEY;
  if (real) return { siteKey: process.env.TURNSTILE_SITE_KEY, secret: process.env.TURNSTILE_SECRET_KEY, test: false };
  if (isProd()) return { siteKey: "", secret: "", test: false };
  return { siteKey: GATE.turnstile.testSiteKey, secret: GATE.turnstile.testSecretKey, test: true };
}

/** Cloudflare idempotency key (a UUID) derived from the sign-in nonce: the token is tied to that one nonce, and a retried
 *  verify of the same token for the same nonce returns the first answer instead of "timeout-or-duplicate". */
function turnstileIdem(nonce, token) {
  const x = createHash("sha256").update(`unknowns-ts:${nonce}:${token}`).digest("hex");
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-4${x.slice(13, 16)}-a${x.slice(17, 20)}-${x.slice(20, 32)}`;
}

export async function verifyTurnstile(token, ip, { fetchImpl = gf, nonce = "" } = {}) {
  const { secret } = turnstileKeys();
  if (!secret) return { ok: false, error: "Captcha is not configured." };
  if (!token) return { ok: false, error: "Complete the human check.", codes: ["missing-input-response"] };
  try {
    // remoteip is optional for Cloudflare; it is not sent because mobile networks / Chrome IP protection can differ from
    // the IP the widget solved on, which made real players fail.
    const form = new URLSearchParams({ secret, response: String(token) });
    if (nonce) form.set("idempotency_key", turnstileIdem(nonce, String(token)));
    const r = await fetchImpl(GATE.turnstile.verifyUrl, { method: "POST", body: form });
    const j = await r.json();
    if (j?.success) return { ok: true };
    const codes = Array.isArray(j?.["error-codes"]) ? j["error-codes"].map(String).slice(0, 5) : [];
    console.warn("[gate] turnstile failed", JSON.stringify({ codes, host: j?.hostname || "" }));
    return { ok: false, error: "Human check expired. Getting a new one…", codes };
  } catch {
    console.warn("[gate] turnstile unreachable");
    return { ok: false, error: "Could not reach the human check. Try again.", codes: ["unreachable"] };
  }
}

/* ------------------------------------------------------------------ wallet history (ApeChain RPC) */

async function rpc(url, method, params, fetchImpl) {
  const r = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || "rpc error");
  return j.result;
}

/** Highest block whose timestamp <= ts (binary search, ~30 reads; cached per hour by the caller). */
async function blockAtOrBefore(url, ts, head, fetchImpl) {
  let lo = 1;
  let hi = head;
  while (lo < hi) {
    const mid = Math.floor((lo + hi + 1) / 2);
    const b = await rpc(url, "eth_getBlockByNumber", ["0x" + mid.toString(16), false], fetchImpl);
    if (parseInt(b.timestamp, 16) <= ts) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

const cutoffCache = new Map();

/** { ok, holder, txCount, oldEnough, reason }. Holder of the Alien contract bypasses the history rule. */
export async function walletHistory(wallet, { fetchImpl = gf, now = Date.now() } = {}) {
  const cfg = gateConfig().wallet;
  const w = lc(wallet);
  const cached = await getJSON(`gate/history/${w}.json`).catch(() => null);
  if (cached && now - cached.at < cfg.cacheMs) return cached.result;
  const url = cfg.rpc;
  const pad = (a) => lc(a).slice(2).padStart(64, "0");
  let result;
  try {
    const [bal, nonceHex, headHex] = await Promise.all([
      rpc(url, "eth_call", [{ to: cfg.alienContract, data: "0x70a08231" + pad(w) }, "latest"], fetchImpl),
      rpc(url, "eth_getTransactionCount", [w, "latest"], fetchImpl),
      rpc(url, "eth_blockNumber", [], fetchImpl),
    ]);
    const aliens = parseInt(bal, 16) || 0;
    const txCount = parseInt(nonceHex, 16) || 0;
    let oldEnough = false;
    if (aliens === 0 && txCount < cfg.minTx && txCount > 0) {
      const cutoffTs = Math.floor(now / 1000) - cfg.minFirstTxAgeDays * 86400;
      const hourKey = `${url}:${cfg.minFirstTxAgeDays}:${Math.floor(now / 3_600_000)}`;
      let cutoff = cutoffCache.get(hourKey);
      if (!cutoff) {
        cutoff = await blockAtOrBefore(url, cutoffTs, parseInt(headHex, 16), fetchImpl);
        cutoffCache.set(hourKey, cutoff);
      }
      const before = parseInt(await rpc(url, "eth_getTransactionCount", [w, "0x" + cutoff.toString(16)], fetchImpl), 16) || 0;
      oldEnough = before > 0;
    }
    const ok = aliens > 0 || txCount >= cfg.minTx || oldEnough;
    result = {
      ok,
      holder: aliens > 0,
      aliens,
      txCount,
      oldEnough,
      reason: ok ? null : "This wallet is too new on ApeChain to play yet.",
    };
  } catch (e) {
    return { ok: false, holder: false, aliens: 0, txCount: 0, oldEnough: false, reason: "Could not read ApeChain. Try again.", error: String(e?.message || e) };
  }
  await putJSON(`gate/history/${w}.json`, { at: now, result }).catch(() => {});
  return result;
}

/* ------------------------------------------------------------------ login + session */

export async function gateLogin(input = {}, { now = Date.now(), headers = {}, fetchImpl = gf } = {}) {
  const n = openBlob("gate-nonce", input.nonceToken);
  if (!n) return bad(400, "Bad or missing sign-in nonce. Start again.");
  const info = clientInfo(headers);
  const dims = { wallet: n.wallet, ...info };
  // only failed signatures count toward the strict cap; refreshes and human-check retries do not use up tries
  const locked = await checkFailLimit("loginFail", dims, now);
  if (locked) return locked;
  const rl = await rateLimit("login", dims, now);
  if (rl) return rl;
  if (now > n.exp) return bad(401, "Sign-in message expired. Sign again.");
  const message = siweMessage({ domain: n.domain, origin: n.origin, wallet: n.wallet, nonce: n.nonce, issuedAt: n.iat, expiresAt: n.exp });
  let signer = "";
  try { signer = lc(recoverSigner(message, input.signature)); } catch { signer = ""; }
  if (signer !== n.wallet) { await noteFailure("loginFail", dims, now); return bad(401, "Signature does not match the wallet."); }
  // read-only status lookup runs while the captcha is checked; it is only returned if every check below passes
  const meP = gateStatus(signer, { now, fetchImpl });
  meP.catch(() => {});
  const ts = await verifyTurnstile(input.turnstileToken, info.ip, { fetchImpl, nonce: n.nonce });
  if (!ts.ok) return bad(403, ts.error, { reason: "captcha", codes: ts.codes || [] });
  if (!(await putOnce(`gate/nonces/${n.nonce}.json`, { wallet: signer, at: now }))) return bad(409, "Sign-in nonce already used. Sign again.");
  const exp = now + gateConfig().session.ttlMs;
  const session = signBlob("play-session", { wallet: signer, exp, sid: randomBytes(8).toString("hex"), dev: info.device ? createHash("sha256").update(info.device).digest("hex").slice(0, 16) : "" });
  const me = await meP;
  return { status: 200, body: { session, wallet: signer, expiresAt: exp, ...me } };
}

export function readSession(headers = {}, body = {}, now = Date.now()) {
  const h = (k) => headers[k] ?? headers[k.toLowerCase()];
  const m = /^Bearer\s+(.+)$/i.exec(String(h("authorization") || ""));
  const token = m ? m[1] : body?.session || "";
  const s = openBlob("play-session", token);
  if (!s || now > s.exp || !isAddr(s.wallet)) return null;
  return s;
}

/** Signed-out sessions are revoked server-side by their sid (kept until the session would have expired anyway). */
const revokedKey = (sid) => `gate/revoked/${String(sid).replace(/[^a-f0-9]/g, "")}.json`;
/** Keys every status read needs: loaded together with ONE MGET (admin-store prefetch) instead of one GET each. */
const statusKeys = (w) => [`gate/history/${lc(w)}.json`, `gate/bind/wallet/${lc(w)}.json`, `passes/${lc(w)}.json`, `econ/wallet/${lc(w)}.json`];

export async function sessionRevoked(s) {
  if (!s?.sid) return false;
  return !!(await getJSON(revokedKey(s.sid)).catch(() => null));
}

/** readSession + server-side revocation check. */
export async function readLiveSession(headers = {}, body = {}, now = Date.now()) {
  const s = readSession(headers, body, now);
  if (!s) return null;
  await prefetch([s.sid ? revokedKey(s.sid) : "", ...statusKeys(s.wallet)]).catch(() => {});
  if (await sessionRevoked(s)) return null;
  return s;
}

/** Disconnect wallet: revoke this session on the server. The client also drops its copy and the wallet connection. */
export async function gateLogout(headers, body, { now = Date.now() } = {}) {
  const s = readSession(headers, body, now);
  if (!s) return { status: 200, body: { ok: true, already: true } };
  if (s.sid) await putJSON(`gate/revoked/${String(s.sid).replace(/[^a-f0-9]/g, "")}.json`, { wallet: s.wallet, at: now, exp: s.exp });
  return { status: 200, body: { ok: true } };
}

/**
 * Disconnect X: removes both bind directions so the X is free. The player can link it again to this wallet, or move it
 * to a different wallet once (see bindX). Tickets and credits stay on this wallet.
 */
export async function xDisconnect(headers, body, { now = Date.now(), fetchImpl = gf } = {}) {
  const s = await readLiveSession(headers, body, now);
  if (!s) return bad(401, "Sign in with your wallet first.", { reason: "session" });
  const rl = await rateLimit("auth", { wallet: s.wallet, ...clientInfo(headers) }, now);
  if (rl) return rl;
  const w = lc(s.wallet);
  const bind = await xBindingOf(w);
  if (bind) {
    const xid = String(bind.xid);
    await rememberXBinding(xid, { lastWallet: w, username: bind.username || "" }, now);
    await delKey(`gate/bind/wallet/${w}.json`);
    const xb = await getJSON(`gate/bind/x/${xid}.json`);
    if (xb && lc(xb.wallet) === w) await delKey(`gate/bind/x/${xid}.json`);
  }
  return { status: 200, body: { ok: true, removed: !!bind, wallet: s.wallet, expiresAt: s.exp, ...(await gateStatus(s.wallet, { now, fetchImpl })) } };
}

export async function xBindingOf(wallet) {
  return (await getJSON(`gate/bind/wallet/${lc(wallet)}.json`)) || null;
}

const xmovesKey = (xid) => `gate/bind/xmoves/${String(xid)}.json`;
const xmoveClaimKey = (xid) => `gate/bind/xmove-claim/${String(xid)}.json`;

/** Checksum-style short wallet for player-facing messages: 0x333D…9DBd */
export function shortWallet(a) {
  if (!isAddr(a)) return "another wallet";
  const c = checksum(a);
  return `${c.slice(0, 6)}…${c.slice(-4)}`;
}

export async function xMovesOf(xid) {
  const [row, claim] = await Promise.all([getJSON(xmovesKey(xid)), getJSON(xmoveClaimKey(xid))]);
  const stored = Math.max(0, Math.floor(Number(row?.moves) || 0));
  const claimed = claim && claim.wallet ? 1 : 0;
  return {
    // the putOnce claim key is the race-safe source of truth for "already moved once"
    moves: Math.max(stored, claimed),
    lastWallet: row?.lastWallet ? lc(row.lastWallet) : "",
    username: row?.username || "",
    at: row?.at || 0,
    lastMovedAt: row?.lastMovedAt || 0,
    claimWallet: claim?.wallet ? lc(claim.wallet) : "",
  };
}

/** Record last wallet for an X id without changing the player move count (disconnect + admin release). */
export async function rememberXBinding(xid, { lastWallet = "", username = "" } = {}, now = Date.now()) {
  const prev = await xMovesOf(xid);
  const next = {
    moves: prev.moves,
    lastWallet: lastWallet ? lc(lastWallet) : prev.lastWallet,
    username: username || prev.username,
    at: now,
    lastMovedAt: prev.lastMovedAt || 0,
  };
  await putJSON(xmovesKey(xid), next);
  return next;
}

async function ticketsBanked(w, now) {
  try {
    const { econOf } = await import("./tickets-core.mjs");
    return Math.max(0, Math.min(4, (await econOf(w, now)).banked % 5));
  } catch {
    return 0;
  }
}

/** Everything the UI needs, computed on the server. */
export async function gateStatus(wallet, { now = Date.now(), fetchImpl = gf } = {}) {
  const w = lc(wallet);
  await prefetch(statusKeys(w)).catch(() => {});
  const tp = await testPlayerOf(w); // PREVIEW ONLY pretend player: no chain read, fake X, never on boards
  const [hist, bind, credits, passes] = await Promise.all([
    tp ? { ok: true, holder: false, aliens: 0, txCount: 0 } : walletHistory(w, { fetchImpl, now }),
    tp ? null : xBindingOf(w),
    creditBalanceOf(w),
    passSummary(w),
  ]);
  const x = tp ? { status: "verified", id: `test-${w.slice(-8)}`, username: tp.username, test: true } : bind ? { status: "verified", id: bind.xid, username: bind.username } : xBypass() ? { status: "bypass" } : { status: xConfigured() ? "missing" : "unconfigured" };
  const blockers = [];
  if (!hist.ok) blockers.push({ code: "wallet-history", message: hist.reason });
  if (x.status === "missing") blockers.push({ code: "x", message: "Connect X to play. Runs need X + wallet connected." });
  if (x.status === "unconfigured") blockers.push({ code: "x-unconfigured", message: "X sign-in is not set up on this site yet." });
  return {
    gate: gateConfig().mode,
    canPlay: blockers.length === 0,
    blockers,
    x,
    xConfigured: xConfigured(),
    history: { ok: hist.ok, holder: hist.holder, aliens: hist.aliens, txCount: hist.txCount },
    credits,
    mintPasses: passes.held,
    // latest server-assigned pass number (engraved on the player card as MINT PASS GRANTED #0001); stays after redeem
    mintPassNo: passes.lastNo || 0,
    // tickets toward the next Mint Pass (0-4); never the hidden per-wallet pass cap
    ticketsTowardPass: await ticketsBanked(w, now),
    // owner gift credits (already in `credits`): the client shows "You received N gift credits" once per gift id
    gifts: (giftsSeenInRequest(w) || []).filter((g) => g.id && g.credits > 0 && now - g.at < GIFT_NOTICE_MS).map((g) => ({ id: g.id.slice(0, 64), credits: g.credits, at: g.at })).slice(-20),
    passMode: passMode(),
    ...(tp ? { test: true } : {}),
  };
}

/**
 * PREVIEW ONLY: one tap, no wallet, no X. Creates a test player (fake 0x7e57… wallet + fake @pretend_ handle, marked test)
 * in this deployment's own key space and returns a normal play session for it. 404 wherever pretend play is not allowed.
 */
export async function pretendLogin({ host = "", headers = {}, now = Date.now() } = {}) {
  if (!pretendAllowed(host)) return { status: 404, body: { error: "Not found." } };
  const info = clientInfo(headers);
  const rl = await rateLimit("login", { wallet: "pretend", ...info }, now);
  if (rl) return rl;
  const wallet = TEST_PREFIX + randomBytes(18).toString("hex");
  const username = `pretend_${wallet.slice(-4)}`;
  await putJSON(testKey(wallet), { test: true, username, at: now });
  const { ledgerCredit } = await import("./ledger-core.mjs");
  await ledgerCredit(wallet, 3, { ref: `pretend-seed:${wallet}`, source: "preview-seed", now });
  const exp = now + gateConfig().session.ttlMs;
  const session = signBlob("play-session", { wallet, exp, sid: randomBytes(8).toString("hex"), dev: "", test: 1 });
  return { status: 200, body: { session, wallet, expiresAt: exp, ...(await gateStatus(wallet, { now })) } };
}

export async function gateMe(headers, body, { now = Date.now(), fetchImpl = gf } = {}) {
  const s = await readLiveSession(headers, body, now);
  if (!s) return bad(401, "Sign in with your wallet.", { reason: "session" });
  return { status: 200, body: { wallet: s.wallet, expiresAt: s.exp, ...(await gateStatus(s.wallet, { now, fetchImpl })) } };
}

export function gatePublicConfig() {
  const cfg = gateConfig();
  return {
    status: 200,
    body: {
      gate: cfg.mode,
      turnstileSiteKey: turnstileKeys().siteKey,
      turnstileTest: turnstileKeys().test,
      xConfigured: xConfigured(),
      xBypass: xBypass(),
      passMode: passMode(),
    },
  };
}

/**
 * Guard for play/score/claim/award/transfer routes.
 * Returns { ok:true, wallet, status } or { ok:false, res } (res is an HTTP result to send back).
 */
export async function requirePlayer(action, { headers = {}, body = {}, now = Date.now(), fetchImpl = gf, needPlay = true, light = false } = {}) {
  const info = clientInfo(headers);
  if (!gateOn()) {
    const wallet = lc(body?.wallet);
    const rl = await rateLimit(action, { wallet, ...info }, now);
    if (rl) return { ok: false, res: rl };
    return { ok: true, wallet, legacy: true };
  }
  // light: read-only routes (mid-run ticket check) trust the signed session without the revocation lookup
  const s = light ? readSession(headers, body, now) : await readLiveSession(headers, body, now);
  if (!s) return { ok: false, res: bad(401, "Sign in with your wallet to play.", { reason: "session" }) };
  const rl = await rateLimit(action, { wallet: s.wallet, ...info }, now);
  if (rl) return { ok: false, res: rl };
  if (!needPlay) return { ok: true, wallet: s.wallet };
  const st = await gateStatus(s.wallet, { now, fetchImpl });
  if (!st.canPlay) return { ok: false, res: bad(403, st.blockers[0]?.message || "Not eligible to play.", { reason: st.blockers[0]?.code, blockers: st.blockers }) };
  return { ok: true, wallet: s.wallet, status: st };
}

/* ------------------------------------------------------------------ X OAuth 2.0 + PKCE */

const b64u = (buf) => Buffer.from(buf).toString("base64url");

export function xRedirectUri(origin) {
  return process.env.X_REDIRECT_URI || `${origin}/api/gate/x-callback`;
}

/** Where the X login page lives. env X_AUTHORIZE_URL can switch to https://twitter.com/i/oauth2/authorize. */
export function xAuthorizeUrl() {
  const u = process.env.X_AUTHORIZE_URL || gateConfig().x.authorizeUrl;
  return /^https:\/\/(x|twitter)\.com\/i\/oauth2\/authorize$/.test(u) ? u : gateConfig().x.authorizeUrl;
}

const cleanState = (v) => String(v || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);

/**
 * Start X OAuth 2.0 + PKCE. Same-tab redirect on every device (no popup, no window.opener). The verifier and the wallet
 * session id are stored server-side under the random state, so the callback finishes even if X opens it in another
 * browser (the X app's in-app browser on Android). The original tab polls /api/gate/x-status with the state.
 */
export async function xStart(headers, body, { now = Date.now(), origin = "" } = {}) {
  const s = await readLiveSession(headers, body, now);
  if (!s) return bad(401, "Sign in with your wallet first.", { reason: "session" });
  if (!xConfigured()) return bad(503, "X sign-in is not set up on this site yet.", { reason: "x-unconfigured" });
  const rl = await rateLimit("auth", { wallet: s.wallet, ...clientInfo(headers) }, now);
  if (rl) return rl;
  const verifier = b64u(randomBytes(48));
  const challenge = b64u(createHash("sha256").update(verifier).digest());
  const state = b64u(randomBytes(18));
  const redirectUri = xRedirectUri(origin);
  const exp = now + gateConfig().x.stateTtlMs;
  // The verifier never leaves the server: it is stored under the random state id, tied to the wallet session.
  await putJSON(`gate/xstate/${state}.json`, { wallet: s.wallet, sid: s.sid || "", verifier, redirectUri, exp, returnTo: origin || "" });
  const q = new URLSearchParams({
    response_type: "code",
    client_id: process.env.X_CLIENT_ID,
    redirect_uri: redirectUri,
    scope: gateConfig().x.scopes.join(" "),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return { status: 200, body: { url: `${xAuthorizeUrl()}?${q}`, state, expiresAt: exp, pollMs: 2000 } };
}

/** The original tab asks: did the X sign-in for this state finish (in any browser)? */
export async function xStatus(headers, body, query, { now = Date.now(), fetchImpl = gf } = {}) {
  const state = cleanState(body?.state || query?.get?.("state"));
  // session check and both lookups run together; nothing is returned unless the session is live and owns the result
  const [s, r, st] = await Promise.all([
    readLiveSession(headers, body, now),
    state ? getJSON(`gate/xresult/${state}.json`).catch(() => null) : null,
    state ? getJSON(`gate/xstate/${state}.json`).catch(() => null) : null,
  ]);
  if (!s) return bad(401, "Sign in with your wallet first.", { reason: "session" });
  if (!state) return bad(400, "Missing X sign-in id.");
  if (r) {
    if (lc(r.wallet) !== lc(s.wallet)) return bad(403, "That X sign-in belongs to another wallet.");
    if (r.reason === "x-move-confirm") {
      return {
        status: 200,
        body: {
          state: "move-confirm",
          reason: "x-move-confirm",
          username: r.username || "",
          otherWallet: r.otherWallet || "",
          otherWalletShort: r.otherWallet ? shortWallet(r.otherWallet) : "",
          message: X_MOVE_CONFIRM_TEXT,
        },
      };
    }
    const me = r.ok ? { wallet: s.wallet, expiresAt: s.exp, ...(await gateStatus(s.wallet, { now, fetchImpl })) } : {};
    const message = r.ok ? "" : xReasonText(r.reason, { otherWallet: r.otherWallet });
    return { status: 200, body: { ...me, state: r.ok ? "ok" : "fail", reason: r.reason || "", username: r.username || "", message, otherWallet: r.otherWallet || "", otherWalletShort: r.otherWallet ? shortWallet(r.otherWallet) : "" } };
  }
  if (st && lc(st.wallet) === lc(s.wallet) && now <= st.exp) return { status: 200, body: { state: "pending" } };
  return { status: 200, body: { state: "expired" } };
}

/** Pure check of an X profile against the minimums. */
export function xEligible(user, cfg = gateConfig().x, now = Date.now()) {
  const reasons = [];
  const ageDays = (now - Date.parse(user?.created_at || 0)) / 86_400_000;
  if (!(ageDays >= cfg.minAccountAgeDays)) reasons.push("x-too-new");
  if (!((user?.public_metrics?.followers_count ?? 0) >= cfg.minFollowers)) reasons.push("x-few-followers");
  if (cfg.rejectDefaultAvatar && (!user?.profile_image_url || /default_profile_images/.test(user.profile_image_url))) reasons.push("x-default-avatar");
  return { ok: reasons.length === 0, reasons, ageDays: Math.floor(ageDays) };
}

export const X_MOVE_CONFIRM_TEXT = "You can move your X to this wallet once. Tickets and credits stay on the old wallet.";

/** Bind one X id ↔ one wallet. Same pair may rebind. A free X that was last on a different wallet may move once. */
export async function bindX(wallet, user, now = Date.now(), opts = {}) {
  const w = lc(wallet);
  const xid = String(user.id);
  const username = user.username;
  const [prevW, prevX, hist] = await Promise.all([
    getJSON(`gate/bind/wallet/${w}.json`),
    getJSON(`gate/bind/x/${xid}.json`),
    xMovesOf(xid),
  ]);
  if (prevW && String(prevW.xid) !== xid) return { ok: false, reason: "wallet-has-other-x" };
  if (prevX && lc(prevX.wallet) !== w) {
    return { ok: false, reason: "x-has-other-wallet", otherWallet: prevX.wallet, moves: hist.moves };
  }
  if (prevW && prevX) {
    await rememberXBinding(xid, { lastWallet: w, username }, now);
    return { ok: true, already: true, moves: hist.moves };
  }
  const last = hist.lastWallet || "";
  const isMove = !!last && last !== w;
  if (isMove && hist.moves >= 1) {
    return { ok: false, reason: "x-moved-already", otherWallet: hist.claimWallet || last, moves: hist.moves };
  }
  if (isMove && !opts.confirmMove) {
    return { ok: false, reason: "x-move-confirm", otherWallet: last, username, moves: hist.moves };
  }
  // Race-safe one-move lock: putOnce so two wallets cannot both claim the same X.
  let claimedNow = false;
  if (isMove) {
    const gotClaim = await putOnce(xmoveClaimKey(xid), { wallet: w, username, at: now });
    if (!gotClaim) {
      const cur = await getJSON(xmoveClaimKey(xid));
      if (cur && lc(cur.wallet) !== w) {
        return { ok: false, reason: "x-moved-already", otherWallet: cur.wallet, moves: 1 };
      }
    } else claimedNow = true;
  }
  const gotX = prevX ? true : await putOnce(`gate/bind/x/${xid}.json`, { wallet: w, username, at: now });
  if (!gotX) {
    const again = await getJSON(`gate/bind/x/${xid}.json`);
    if (again && lc(again.wallet) !== w) {
      if (claimedNow) await delKey(xmoveClaimKey(xid));
      return { ok: false, reason: "x-has-other-wallet", otherWallet: again.wallet, moves: hist.moves };
    }
  }
  const gotW = prevW ? true : await putOnce(`gate/bind/wallet/${w}.json`, { xid, username, at: now });
  if (!gotW) {
    const again = await getJSON(`gate/bind/wallet/${w}.json`);
    if (again && String(again.xid) !== xid) {
      if (!prevX) await delKey(`gate/bind/x/${xid}.json`); // roll back our half
      if (claimedNow) await delKey(xmoveClaimKey(xid));
      return { ok: false, reason: "wallet-has-other-x" };
    }
  }
  const moves = isMove ? hist.moves + 1 : hist.moves;
  await putJSON(xmovesKey(xid), {
    moves,
    lastWallet: w,
    username,
    at: now,
    lastMovedAt: isMove ? now : hist.lastMovedAt || 0,
  });
  return { ok: true, moved: isMove, moves };
}

const X_REASON_TEXT = {
  "x-too-new": "This X account is too new to play yet.",
  "x-few-followers": "This X account needs more followers to play.",
  "x-default-avatar": "Set a profile picture on X, then try again.",
  "wallet-has-other-x": "This wallet is already linked to a different X account. One X per wallet.",
  denied: "X sign-in was cancelled.",
  expired: "This X sign-in timed out. Start again from the arcade.",
  replay: "This X sign-in link was already used. Start again from the arcade.",
  state: "This X sign-in link is not valid. Start again from the arcade.",
  session: "Your wallet signed out. Sign in again, then connect X.",
  token: "X did not accept the sign-in. Start again from the arcade.",
  profile: "X did not return your profile. Try again in a minute.",
  network: "Could not reach X. Try again.",
};
export const xReasonText = (reason, extra = {}) =>
  String(reason || "")
    .split(",")
    .map((r) => {
      if (r === "x-has-other-wallet") {
        const w = extra.otherWallet ? shortWallet(extra.otherWallet) : "another wallet";
        return `This X is already linked to wallet ${w}. Disconnect X there first to move it (you can only move it once).`;
      }
      if (r === "x-moved-already") return "This X already moved to a new wallet once. It can't move again.";
      if (r === "x-move-confirm") return X_MOVE_CONFIRM_TEXT;
      return X_REASON_TEXT[r] || "";
    })
    .filter(Boolean)
    .join(" ") || "X sign-in failed. Try again.";

const js = (v) => JSON.stringify(v).replace(/</g, "\\u003c");
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/**
 * Result page for the X callback. If it loads in the same tab that started the sign-in (sessionStorage has the state),
 * it goes straight back to the arcade. Anywhere else (the X app's in-app browser, another browser) it says
 * "X connected, return to your browser": the original tab picks the result up by polling.
 */
export function xResultPage({ ok, state, username = "", reason = "", returnTo = "", otherWallet = "", confirmMove = false }) {
  const confirm = confirmMove || reason === "x-move-confirm";
  const params = ok
    ? { x: "ok", u: username, xs: state }
    : confirm
      ? { x: "move-confirm", u: username, ow: otherWallet ? shortWallet(otherWallet) : "", xs: state }
      : { x: "fail", reason, xs: state, ...(otherWallet ? { ow: shortWallet(otherWallet) } : {}) };
  const back = `${returnTo || ""}/?${new URLSearchParams(params)}`;
  const title = ok ? "X connected" : confirm ? "Move this X once?" : "X not connected";
  const rawLine = ok
    ? `Connected as <b>@${esc(username)}</b>. This X is now linked to your wallet.`
    : (() => {
        const text = xReasonText(reason, { otherWallet });
        const ow = otherWallet ? shortWallet(otherWallet) : "";
        const escText = esc(text);
        return ow ? escText.replaceAll(esc(ow), `<span style="white-space:nowrap">${esc(ow)}</span>`) : escText;
      })();
  const line = rawLine;
  const color = ok ? "#3cff8a" : confirm ? "#ffd36a" : "#ff5a8a";
  const mark = ok ? "✓" : confirm ? "🎟️" : "✕";
  const dim = ok
    ? "Go back to the browser tab where the arcade is open (Chrome or Safari). It updates by itself."
    : confirm
      ? "Confirm in the arcade tab, or move it once here."
      : "Go back to the arcade tab in your browser and try again.";
  const confirmBtn = confirm
    ? `<p class="row"><button type="button" class="btn" id="moveonce" data-testid="x-move-confirm">Move X once</button></p>
<p id="cerr" class="dim" hidden></p>`
    : "";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${title} · The Unknowns Arcade</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#07050c;color:#f6f2f8;font:16px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
main{max-width:420px;margin:16px;padding:22px 20px;border:2px solid #3b2a6b;border-radius:14px;background:#0d0a15;text-align:center}
h1{font-size:20px;margin:6px 0 10px;color:${color}}p{margin:8px 0}.big{font-size:40px}.dim{color:#a99bc4;font-size:14px}
a.btn,button.btn{display:inline-block;margin-top:14px;padding:12px 16px;border-radius:10px;background:#ff148c;color:#fff;text-decoration:none;font-weight:700;border:0;font:inherit;cursor:pointer}
a.ghost,button.ghost{background:transparent;border:1px solid #3b2a6b;color:#cdbdf0;font-weight:500}</style></head>
<body><main data-testid="x-result" data-ok="${ok ? 1 : 0}" data-confirm="${confirm ? 1 : 0}"><div class="big">${mark}</div><h1>${title}</h1><p>${line}</p>
<p id="ret" class="dim">${dim}</p>
${confirmBtn}
<a class="btn ghost" id="here" href="${esc(back)}">${confirm ? "Open the arcade to confirm" : "Open the arcade here instead"}</a></main>
<script>(function(){var s=${js(state)};var same=false;try{same=sessionStorage.getItem("unknowns-x-tab")===s}catch(e){}
if(same){try{sessionStorage.removeItem("unknowns-x-tab")}catch(e){}location.replace(${js(back)});return;}
var b=document.getElementById("moveonce");if(!b)return;
b.addEventListener("click",async function(){b.disabled=true;b.textContent="Moving…";
try{var r=await fetch("/api/gate/x-move-confirm",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({state:s})});
var j=await r.json().catch(function(){return {};});
if(j&&j.ok){location.replace(${js(`${returnTo || ""}/?${new URLSearchParams({ x: "ok", u: username, xs: state })}`)});return;}
var e=document.getElementById("cerr");if(e){e.hidden=false;e.textContent=j.error||j.message||"Could not move X. Try again.";}
b.disabled=false;b.textContent="Move X once";}catch(err){var e2=document.getElementById("cerr");if(e2){e2.hidden=false;e2.textContent="Could not reach the arcade. Try again.";}b.disabled=false;b.textContent="Move X once";}});
})();</script></body></html>`;
  return { status: 200, html, noStore: true };
}

export async function xCallback(query, { now = Date.now(), fetchImpl = gf, origin = "" } = {}) {
  const state = cleanState(query.get("state"));
  const code = String(query.get("code") || "");
  const log = (reason, extra = {}) => console.warn(JSON.stringify({ evt: "x-callback-fail", reason, state: state.slice(0, 6), ...extra }));
  if (!state) {
    log("state");
    return xResultPage({ ok: false, state: "", reason: "state", returnTo: origin });
  }
  const st = await getJSON(`gate/xstate/${state}.json`);
  if (!st || now > st.exp) {
    log("expired", { found: !!st });
    return xResultPage({ ok: false, state, reason: "expired", returnTo: origin });
  }
  if (!(await putOnce(`gate/xstate-used/${state}.json`, { at: now }))) {
    log("replay");
    return xResultPage({ ok: false, state, reason: "replay", returnTo: st.returnTo });
  }
  const revokedP = st.sid ? sessionRevoked({ sid: st.sid }) : Promise.resolve(false);
  revokedP.catch(() => {});
  await delKey(`gate/xstate/${state}.json`);
  const done = async (ok, reason = "", username = "", extra = {}) => {
    if (!ok) log(reason, extra);
    await putJSON(`gate/xresult/${state}.json`, { ok, reason, username, wallet: st.wallet, otherWallet: extra.otherWallet || "", at: now }).catch(() => {});
    return xResultPage({ ok, state, reason, username, returnTo: st.returnTo, otherWallet: extra.otherWallet || "" });
  };
  if (query.get("error") || !code) return done(false, "denied", "", { xError: String(query.get("error") || "no-code").slice(0, 40) });
  if (st.sid && (await revokedP)) return done(false, "session");
  try {
    const form = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: st.redirectUri, code_verifier: st.verifier, client_id: process.env.X_CLIENT_ID });
    const hdr = { "content-type": "application/x-www-form-urlencoded" };
    if (process.env.X_CLIENT_SECRET) hdr.authorization = "Basic " + Buffer.from(`${process.env.X_CLIENT_ID}:${process.env.X_CLIENT_SECRET}`).toString("base64");
    const tr = await fetchImpl(gateConfig().x.tokenUrl, { method: "POST", headers: hdr, body: form });
    const tok = await tr.json().catch(() => ({}));
    if (!tok?.access_token) return done(false, "token", "", { http: tr.status, xError: String(tok?.error || "").slice(0, 40), xDesc: String(tok?.error_description || "").slice(0, 120) });
    const ur = await fetchImpl(gateConfig().x.meUrl, { headers: { authorization: `Bearer ${tok.access_token}` } });
    const uj = await ur.json().catch(() => ({}));
    const user = uj?.data;
    if (!user?.id) return done(false, "profile", "", { http: ur.status, xTitle: String(uj?.title || uj?.errors?.[0]?.message || "").slice(0, 120), xType: String(uj?.type || "").slice(0, 80) });
    const el = xEligible(user, gateConfig().x, now);
    if (!el.ok) return done(false, el.reasons.join(","), "", { ageDays: el.ageDays, followers: user?.public_metrics?.followers_count ?? null });
    const b = await bindX(st.wallet, user, now);
    if (!b.ok && b.reason === "x-move-confirm") {
      await putJSON(`gate/xmove-pending/${state}.json`, {
        wallet: st.wallet,
        xid: String(user.id),
        username: user.username,
        lastWallet: b.otherWallet || "",
        exp: now + 15 * 60_000,
      });
      await putJSON(`gate/xresult/${state}.json`, {
        ok: false,
        reason: "x-move-confirm",
        username: user.username,
        wallet: st.wallet,
        otherWallet: b.otherWallet || "",
        at: now,
      });
      return xResultPage({ ok: false, confirmMove: true, state, reason: "x-move-confirm", username: user.username, otherWallet: b.otherWallet || "", returnTo: st.returnTo });
    }
    if (!b.ok) return done(false, b.reason, "", { otherWallet: b.otherWallet || "" });
    // the access token is not stored
    return done(true, "", user.username);
  } catch (e) {
    return done(false, "network", "", { err: String(e?.message || e).slice(0, 120) });
  }
}

/** Confirm a pending one-time X move (arcade tab or the X callback page). The unguessable state is the capability. */
export async function xMoveConfirm(headers, body, { now = Date.now(), fetchImpl = gf } = {}) {
  const state = cleanState(body?.state);
  if (!state) return bad(400, "Missing X sign-in id.");
  const pending = await getJSON(`gate/xmove-pending/${state}.json`);
  if (!pending || now > pending.exp) return bad(400, "This move offer expired. Connect X again.");
  const s = await readLiveSession(headers, body, now);
  if (s && lc(s.wallet) !== lc(pending.wallet)) return bad(403, "That X sign-in belongs to another wallet.");
  const rl = await rateLimit("auth", { wallet: s?.wallet || pending.wallet, ...clientInfo(headers) }, now);
  if (rl) return rl;
  const b = await bindX(pending.wallet, { id: pending.xid, username: pending.username }, now, { confirmMove: true });
  if (!b.ok) {
    await putJSON(`gate/xresult/${state}.json`, { ok: false, reason: b.reason, username: pending.username, wallet: pending.wallet, otherWallet: b.otherWallet || "", at: now }).catch(() => {});
    return bad(409, xReasonText(b.reason, { otherWallet: b.otherWallet }), { reason: b.reason, otherWallet: b.otherWallet || "" });
  }
  await delKey(`gate/xmove-pending/${state}.json`);
  await putJSON(`gate/xresult/${state}.json`, { ok: true, reason: "", username: pending.username, wallet: pending.wallet, moved: true, at: now });
  const st = await gateStatus(pending.wallet, { now, fetchImpl });
  return {
    status: 200,
    body: {
      ok: true,
      state: "ok",
      username: pending.username,
      moved: true,
      wallet: pending.wallet,
      expiresAt: s?.exp,
      ...st,
    },
  };
}
