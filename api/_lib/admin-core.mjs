/**
 * Owner admin API. Every /api/admin/* call (except nonce/login) is authorized on the server:
 *  - wallet session: POST /api/admin/nonce → sign the message (nonce + expiry) → POST /api/admin/login verifies the
 *    personal_sign signature, the nonce (once), the expiry and the allowlist, and returns an HMAC session token
 *    (Authorization: Bearer …). Actor = the wallet address.
 *  - owner CLI: header x-admin-key = ADMIN_API_KEY (server env secret). Actor = "assistant-cli".
 * Every write is appended to the audit log (audit/<time>-<rand>.json in the admin store).
 */
import { backfillPassNumbers } from "./passes-core.mjs";
import { adminStats } from "./stats-core.mjs";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { keccak_256 } from "@noble/hashes/sha3";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { ADMIN_NONCE_MS, ADMIN_SESSION_MS, ADMIN_WALLETS, CLI_ACTOR, NEVER_ADMIN } from "../../shared/admin-config.mjs";
import { GRANTS_LIST, HOLDER_LIST, MAX_CREDITS_PER_ADDRESS, MAX_LIST_ADDRESSES, RESERVED_LISTS, slugList } from "../../shared/claims-config.mjs";
import { claimedStats, collabLists, holderToggle } from "./claims-core.mjs";
import { indexSnapshot, loadSnapshotAny, recoverSigner } from "./holders-core.mjs";
import { adminTransfers, listPassSends, RESERVED_PASS_CAP, reservedPassesSent, sendReservedPasses } from "./passes-core.mjs";
import { getJSON, listJSON, listKeys, putJSON, putOnce, storeKind } from "./admin-store.mjs";
import { rememberXBinding, xMovesOf } from "./gate-core.mjs";
import { clientInfo, rateLimit } from "./ratelimit.mjs";
import { openBlob, signBlob } from "./pay-core.mjs";
import { collabDispatch } from "./collab-rosters.mjs";

const lc = (a) => String(a || "").toLowerCase();
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a || ""));
const bad = (status, error, extra = {}) => ({ status, body: { error, ...extra } });

/** Public arcade host: set DISABLE_PUBLIC_ADMIN=1 to 404 /api/admin/* (and the /admin UI via /api/admin/surface).
 *  The protected admin project sets ADMIN_APP=1 so the surface stays on. */
export function adminSurfaceDisabled() {
  if (process.env.ADMIN_APP === "1") return false;
  return process.env.DISABLE_PUBLIC_ADMIN === "1";
}

export function adminPage() {
  // the admin page is only the static /nimda shell; /admin, /admin.html and this route are 404 everywhere
  return { status: 404, body: { error: "Not found." }, noStore: true };
}




export function adminWallets() {
  // production: exactly the wallet(s) in shared/admin-config.mjs (the env list is for local QC only)
  const extra = String(process.env.VERCEL_ENV === "production" ? "" : process.env.ADMIN_WALLETS || "")
    .split(/[\s,]+/)
    .map(lc)
    .filter(isAddr);
  return [...new Set([...ADMIN_WALLETS.map(lc), ...extra])].filter((a) => !NEVER_ADMIN.includes(a));
}
export const isAdminWallet = (a) => adminWallets().includes(lc(a));

/** Hosts the admin may be signed into (the signed message names the host, so a copy on another domain can't use it). */
const ADMIN_HOSTS = ["theunknowns.space", "www.theunknowns.space", "unknowns-admin.vercel.app"];
const DEV_HOST = /^(localhost|127\.0\.0\.1)(:\d+)?$/;
export function adminHostOk(host) {
  const h = String(host || "").toLowerCase();
  if (ADMIN_HOSTS.includes(h)) return true;
  return process.env.VERCEL_ENV !== "production" && DEV_HOST.test(h);
}
export const SESSION_COOKIE = "__Host-unk_nimda";

export function checksumAddress(a) {
  const lower = lc(a).replace(/^0x/, "");
  const hash = Buffer.from(keccak_256(lower)).toString("hex");
  let out = "0x";
  for (let i = 0; i < 40; i++) out += parseInt(hash[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
  return out;
}

/** EIP-4361 (Sign-In with Ethereum) message: MetaMask shows the domain and warns when the page asking isn't that domain. */
export function loginMessage({ wallet, nonce, issuedAt, expiresAt, host, origin }) {
  return [
    `${host} wants you to sign in with your Ethereum account:`,
    checksumAddress(wallet),
    "",
    "Unknowns Arcade owner admin sign-in. Signing is free and sends no transaction.",
    "",
    `URI: ${origin}/nimda`,
    "Version: 1",
    "Chain ID: 1",
    `Nonce: ${nonce}`,
    `Issued At: ${new Date(issuedAt).toISOString()}`,
    `Expiration Time: ${new Date(expiresAt).toISOString()}`,
  ].join("\n");
}

const hdr = (headers, k) => String(headers?.[k] ?? headers?.[k.toLowerCase()] ?? "");
/** The browser's Origin header must be this site (blocks other sites posting with the admin's cookie, and mirrors). */
function sameOrigin(headers, origin) {
  const o = hdr(headers, "origin");
  return !!o && o === origin;
}

export async function adminNonce(input = {}, { now = Date.now(), origin = "", host = "", headers = {} } = {}) {
  if (!adminHostOk(host)) return bad(404, "Not found.");
  if (!sameOrigin(headers, origin)) return bad(403, "Sign in from the admin page.");
  const wallet = lc(input.wallet);
  if (!isAddr(wallet)) return bad(400, "Connect a wallet first.");
  const nonce = randomBytes(12).toString("hex");
  const expiresAt = now + ADMIN_NONCE_MS;
  const message = loginMessage({ wallet, nonce, issuedAt: now, expiresAt, host, origin });
  return { status: 200, body: { message, nonceToken: signBlob("admin-nonce", { wallet, nonce, iat: now, exp: expiresAt, host, origin }) } };
}

function sessionCookie(value, maxAgeSec) {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSec}`;
}

export async function adminLogin(input = {}, { now = Date.now(), origin = "", host = "", headers = {} } = {}) {
  if (!adminHostOk(host)) return bad(404, "Not found.");
  if (!sameOrigin(headers, origin)) return bad(403, "Sign in from the admin page.");
  const n = openBlob("admin-nonce", input.nonceToken);
  if (!n) return bad(400, "Bad or missing login nonce. Start again.");
  if (now > n.exp) return bad(401, "Login message expired. Sign again.");
  if (n.host !== host || n.origin !== origin) return bad(401, "This sign-in was started on another site. Start again.");
  const message = loginMessage({ wallet: n.wallet, nonce: n.nonce, issuedAt: n.iat, expiresAt: n.exp, host: n.host, origin: n.origin });
  const signer = lc(recoverSigner(message, input.signature));
  if (signer !== n.wallet) return bad(401, "Signature does not match the wallet.");
  if (!isAdminWallet(signer)) {
    await audit(signer, "login-denied", { host });
    return bad(403, "This wallet is not an admin.");
  }
  if (!(await putOnce(`nonces/${n.nonce}.json`, { wallet: signer, at: now }))) return bad(409, "Login nonce already used. Sign again.");
  const exp = now + ADMIN_SESSION_MS;
  await audit(signer, "login", { host });
  const token = signBlob("admin-session", { wallet: signer, exp, host, sid: randomBytes(9).toString("hex") });
  return { status: 200, body: { ok: true, wallet: signer, expiresAt: exp }, headers: { "Set-Cookie": sessionCookie(token, Math.floor(ADMIN_SESSION_MS / 1000)) } };
}

export function adminLogout() {
  return { status: 200, body: { ok: true }, headers: { "Set-Cookie": sessionCookie("", 0) } };
}

function readCookie(headers, name) {
  for (const part of hdr(headers, "cookie").split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
  }
  return "";
}

function keyOk(given) {
  const want = process.env.ADMIN_API_KEY || "";
  if (want.length < 32 || !given) return false;
  const a = createHash("sha256").update(String(given)).digest();
  const b = createHash("sha256").update(want).digest();
  return timingSafeEqual(a, b);
}

/**
 * Admin authorization. Every privileged /api/admin action must go through this (wallet session re-checked against
 * the allowlist, or the owner CLI key). Returns { ok:true, actor, via, exp } or { ok:false, status, error }:
 *  401 = missing, bad, or expired credentials; 403 = a valid session whose wallet is not an admin.
 */
export function adminAuthResult(headers = {}, now = Date.now(), { host = "", origin = "", method = "GET" } = {}) {
  const h = (k) => headers[k] ?? headers[k.toLowerCase()];
  if (keyOk(h("x-admin-key"))) return { ok: true, actor: CLI_ACTOR, via: "api-key", exp: null };
  // wallet session: HttpOnly host-only cookie only (no bearer tokens), bound to this host, re-checked every request
  const token = readCookie(headers, SESSION_COOKIE);
  if (!token) return { ok: false, status: 401, error: "Admin only. Sign in with the admin wallet." };
  const s = openBlob("admin-session", token);
  if (!s || now > s.exp) return { ok: false, status: 401, error: "Admin session ended. Sign in again." };
  if (!host || s.host !== host) return { ok: false, status: 401, error: "Admin session ended. Sign in again." };
  if (method !== "GET" && method !== "HEAD" && !sameOrigin(headers, origin)) return { ok: false, status: 403, error: "Blocked: the request did not come from the admin page." };
  if (!isAdminWallet(s.wallet)) return { ok: false, status: 403, error: "This wallet is not an admin." };
  return { ok: true, actor: s.wallet, via: "wallet", exp: s.exp };
}

/** Returns { actor, via, exp } or null. Prefer adminAuthResult when the 401/403 distinction matters. */
export function adminAuth(headers = {}, now = Date.now(), ctx = {}) {
  const r = adminAuthResult(headers, now, ctx);
  return r.ok ? { actor: r.actor, via: r.via, exp: r.exp } : null;
}

export async function audit(actor, action, detail) {
  const at = Date.now();
  const key = `audit/${String(at).padStart(15, "0")}-${randomBytes(4).toString("hex")}.json`;
  await putJSON(key, { at, iso: new Date(at).toISOString(), actor, action, detail });
}

export function parseCsv(text, perAddress) {
  const per = Math.floor(Number(perAddress) || 0);
  const addresses = {};
  const rejected = [];
  let duplicates = 0;
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [a, c] = line.split(/[,;\t ]+/);
    if (/^address$/i.test(a)) continue; // header
    if (!isAddr(a)) {
      rejected.push(line.slice(0, 80));
      continue;
    }
    const n = c !== undefined && c !== "" ? Math.floor(Number(c)) : per;
    if (!(n > 0) || n > MAX_CREDITS_PER_ADDRESS) {
      rejected.push(line.slice(0, 80));
      continue;
    }
    if (addresses[lc(a)]) duplicates += 1;
    addresses[lc(a)] = n; // last one wins
  }
  return { addresses, rejected, duplicates };
}

async function listStats() {
  const out = [];
  const snap = await loadSnapshotAny();
  const hs = await claimedStats(HOLDER_LIST);
  out.push({
    name: HOLDER_LIST,
    label: "Holder credits",
    kind: "holders",
    enabled: await holderToggle(),
    ready: !!snap,
    addresses: snap ? snap.counts.size : 0,
    total: snap ? snap.total : 0,
    cap: snap ? snap.total : 0,
    claimedAddresses: hs.addresses,
    claimedCredits: hs.credits,
    remaining: snap ? Math.max(0, snap.total - hs.credits) : 0,
  });
  for (const l of await collabLists()) {
    const s = await claimedStats(l.name);
    out.push({ name: l.name, label: l.label, kind: "collab", enabled: l.enabled, ready: true, source: l.source, perAddress: l.perAddress, addresses: Object.keys(l.addresses).length, total: l.total, cap: l.cap, claimedAddresses: s.addresses, claimedCredits: s.credits, remaining: Math.max(0, Math.min(l.cap, l.total) - s.credits), createdAt: l.createdAt, createdBy: l.createdBy });
  }
  const gs = await claimedStats(GRANTS_LIST);
  const grants = await listKeys("grants/");
  out.push({ name: GRANTS_LIST, label: "Owner grants", kind: "grants", enabled: true, ready: true, addresses: new Set(grants.map((k) => k.split("/")[1])).size, grants: grants.length, claimedAddresses: gs.addresses, claimedCredits: gs.credits });
  return out;
}

async function upsertList(actor, b) {
  const name = slugList(b.name);
  if (!name) return bad(400, "Give the list a name.");
  if (RESERVED_LISTS.includes(name)) return bad(400, `"${name}" is reserved.`);
  const { addresses, rejected, duplicates } = parseCsv(b.csv, b.perAddress);
  const count = Object.keys(addresses).length;
  if (!count) return bad(400, "No valid addresses in the list.", { rejected: rejected.slice(0, 20) });
  if (count > MAX_LIST_ADDRESSES) return bad(400, `Max ${MAX_LIST_ADDRESSES} addresses per list.`);
  const total = Object.values(addresses).reduce((t, n) => t + n, 0);
  const cap = Number(b.cap) > 0 ? Math.floor(Number(b.cap)) : total;
  const prev = await getJSON(`lists/${name}.json`);
  const list = { name, label: String(b.label || b.name).slice(0, 60), enabled: b.enabled !== false, perAddress: Math.floor(Number(b.perAddress) || 0) || null, cap, addresses, createdAt: prev?.createdAt || Date.now(), createdBy: prev?.createdBy || actor, updatedAt: Date.now(), updatedBy: actor };
  await putJSON(`lists/${name}.json`, list);
  const toggles = (await getJSON("toggles.json")) || {};
  toggles[name] = list.enabled;
  await putJSON("toggles.json", toggles);
  await audit(actor, prev ? "list-replace" : "list-create", { name, label: list.label, addresses: count, total, cap, perAddress: list.perAddress, enabled: list.enabled, rejected: rejected.length, duplicates });
  return { status: 200, body: { ok: true, name, addresses: count, total, cap, rejected: rejected.slice(0, 20), rejectedCount: rejected.length, duplicates } };
}

async function toggleList(actor, b) {
  const name = b.name === HOLDER_LIST ? HOLDER_LIST : slugList(b.name);
  const known = name === HOLDER_LIST || (await collabLists()).some((l) => l.name === name);
  if (!known) return bad(404, "No such list.");
  const toggles = (await getJSON("toggles.json")) || {};
  toggles[name] = !!b.enabled;
  await putJSON("toggles.json", toggles);
  await audit(actor, "list-toggle", { name, enabled: !!b.enabled });
  return { status: 200, body: { ok: true, name, enabled: !!b.enabled } };
}

async function topUp(actor, b) {
  const address = lc(b.address);
  const credits = Math.floor(Number(b.credits));
  const reason = String(b.reason || "").trim().slice(0, 200);
  if (!isAddr(address)) return bad(400, "Enter a valid 0x address.");
  if (!(credits > 0) || credits > MAX_CREDITS_PER_ADDRESS) return bad(400, `Credits must be 1–${MAX_CREDITS_PER_ADDRESS}.`);
  if (!reason) return bad(400, "A reason is required.");
  const at = Date.now();
  const id = `${at}-${randomBytes(4).toString("hex")}`;
  const grant = { id, address, credits, reason, actor, at };
  await putJSON(`grants/${address}/${id}.json`, grant);
  await audit(actor, "topup", { address, credits, reason, grantId: id });
  return { status: 200, body: { ok: true, grant } };
}

async function snapshotStatus() {
  const snap = await loadSnapshotAny();
  const s = await claimedStats(HOLDER_LIST);
  if (!snap) return { status: 200, body: { ready: false, message: "Holder credits: snapshot coming soon", claimed: s } };
  return { status: 200, body: { ready: true, source: snap.source, block: snap.block, takenAt: snap.takenAt, holders: snap.counts.size, totalAliens: snap.total, merkleRoot: snap.merkleRoot || null, partial: !!snap.partial, claimed: s, enabled: await holderToggle() } };
}

async function snapshotUpload(actor, b) {
  let snap = b.snapshot;
  if (typeof snap === "string") {
    try {
      snap = JSON.parse(snap);
    } catch {
      return bad(400, "Snapshot is not valid JSON.");
    }
  }
  const idx = indexSnapshot(snap);
  if (!idx) return bad(400, 'Snapshot needs "block" and a "holders" map (address -> Aliens held).');
  if (idx.total > 3333) return bad(400, `Snapshot totals ${idx.total} Aliens; the collection has 3,333.`);
  await putJSON("snapshot/holder-snapshot.json", { ...snap, uploadedAt: Date.now(), uploadedBy: actor });
  await audit(actor, "snapshot-upload", { block: idx.block, holders: idx.counts.size, totalAliens: idx.total, merkleRoot: snap.merkleRoot || null });
  return { status: 200, body: { ok: true, block: idx.block, holders: idx.counts.size, totalAliens: idx.total } };
}

export async function adminDispatch({ method, action, body = {}, query, headers = {}, origin = "", host = "" }) {
  if ((action === "surface" || action === "surface/") && (method === "GET" || method === "HEAD")) return adminPage();
  if (adminSurfaceDisabled()) return bad(404, "Not found.");
  if (method === "POST" && (action === "nonce" || action === "login")) {
    const rl = await rateLimit("adminauth", clientInfo(headers), Date.now());
    if (rl) return rl;
    return action === "nonce" ? adminNonce(body, { origin, host, headers }) : adminLogin(body, { origin, host, headers });
  }
  if (method === "POST" && action === "logout") return sameOrigin(headers, origin) ? adminLogout() : bad(403, "Blocked.");
  const whoRes = adminAuthResult(headers, Date.now(), { host, origin, method });
  if (!whoRes.ok) return bad(whoRes.status, whoRes.error);
  const who = whoRes;
  if (action === "xrelease" || action === "xbinds") {
    const rl = await rateLimit("admin", { wallet: who.actor, ...clientInfo(headers) }, Date.now());
    if (rl) return { ...rl, noStore: true };
  }
  if (action === "gift" || action === "gift-reverse" || action === "gifts" || action === "gift-wallet") {
    // Gift credits: owner → any wallet, straight onto the server ledger. Admin session (re-checked above) or owner CLI only;
    // rate limited per admin + IP; every send/reverse is audited.
    const info = clientInfo(headers);
    const rl = await rateLimit(method === "POST" ? "admingift" : "admingiftread", { wallet: who.actor, ...info }, Date.now());
    if (rl) return { ...rl, noStore: true };
    const g = await import("./gift-core.mjs");
    if (method === "POST" && action === "gift") {
      const r = await g.sendGift(who.actor, body || {});
      if (r.status === 200 && !r.body.idempotent) await audit(who.actor, "gift", { wallet: r.body.gift.wallet, credits: r.body.gift.credits, note: r.body.gift.note, giftId: r.body.gift.id, via: who.via });
      return r;
    }
    if (method === "POST" && action === "gift-reverse") {
      const r = await g.reverseGift(who.actor, body || {});
      if (r.status === 200 && !r.body.idempotent) await audit(who.actor, "gift-reverse", { wallet: r.body.gift.wallet, credits: r.body.gift.credits, giftId: r.body.gift.id, via: who.via });
      return r;
    }
    if (method === "GET" && action === "gifts") return await g.listGifts({ limit: Number(query?.get?.("limit")) || 100 });
    if (method === "GET" && action === "gift-wallet") return await g.giftWallet(query?.get?.("wallet"));
    return bad(405, "Method not allowed.");
  }
  if (method === "GET" && action === "credit-lookup") {
    // read-only: one player's coins by X handle or wallet (admin wallet session or owner CLI only; rate limited; audited)
    const rl = await rateLimit("admin", { wallet: who.actor, ...clientInfo(headers) }, Date.now());
    if (rl) return { ...rl, noStore: true };
    const { creditLookup } = await import("./admin-credits.mjs");
    const q = String(query?.get?.("q") ?? "").slice(0, 80);
    const r = await creditLookup(q);
    await audit(who.actor, "credit-lookup", { q: q.trim().slice(0, 64), wallet: r.body?.wallet || null, found: !!r.body?.found, status: r.status });
    return { ...r, noStore: true };
  }
  if (method === "GET" && action === "me") return { status: 200, body: { actor: who.actor, via: who.via, expiresAt: who.exp || null, store: storeKind(), admins: adminWallets().length } };
  if (method === "GET" && action === "pass-report") {
    const rl = await rateLimit("admin", { wallet: who.actor, ...clientInfo(headers) }, Date.now());
    if (rl) return { ...rl, noStore: true };
    const { passReport } = await import("./pass-report.mjs");
    return passReport();
  }
  if (method === "GET" && action === "lists") return { status: 200, body: { lists: await listStats() } };
  if (method === "POST" && action === "xrelease") {
    // Shared owner-admin API (ships with the admin app, not the public arcade). Owner-approved reset of ONE X
    // account's link (both directions). Credits, ledger and other users are untouched.
    // Does not count as a player move and does not reset the move count.
    const { delKey } = await import("./admin-store.mjs");
    const uname = String(body?.username || "").replace(/^@/, "").toLowerCase();
    const xidIn = String(body?.xid || "").replace(/[^0-9]/g, "");
    const walletIn = lc(body?.wallet || "");
    if (!uname && !xidIn && !isAddr(walletIn)) return bad(400, "Give an X username, X id, or wallet.");
    const byX = await listJSON("gate/bind/x/");
    const hit = byX.find((e) =>
      (xidIn && e.key.endsWith(`/${xidIn}.json`))
      || (uname && String(e.value?.username || "").toLowerCase() === uname)
      || (isAddr(walletIn) && lc(e.value?.wallet) === walletIn)
    );
    if (!hit) return { status: 404, body: { error: "No link for that X account." } };
    const xid = hit.key.split("/").pop().replace(/\.json$/, "");
    const wallet = String(hit.value.wallet || "").toLowerCase();
    const wb = wallet ? await getJSON(`gate/bind/wallet/${wallet}.json`) : null;
    await rememberXBinding(xid, { lastWallet: wallet, username: hit.value.username || "" });
    await delKey(hit.key);
    if (wb && String(wb.xid) === xid) await delKey(`gate/bind/wallet/${wallet}.json`);
    await audit(who.actor, "x-release", { xid, username: hit.value.username, wallet });
    return { status: 200, body: { ok: true, xid, username: hit.value.username, releasedFrom: wallet, walletSideCleared: !!(wb && String(wb.xid) === xid), moves: (await xMovesOf(xid)).moves } };
  }
  if (method === "GET" && action === "xbinds") {
    // read-only: X ↔ wallet links, move counts, and the latest X sign-in results (reasons only, never tokens)
    const { listJSON: lj } = await import("./admin-store.mjs");
    const q = String(query?.get?.("q") || body?.q || "").replace(/^@/, "").trim().toLowerCase();
    const [byX, byWallet, results, moves] = await Promise.all([lj("gate/bind/x/"), lj("gate/bind/wallet/"), lj("gate/xresult/"), lj("gate/bind/xmoves/")]);
    const tail = (k) => k.split("/").pop().replace(/\.json$/, "");
    const moveByXid = Object.fromEntries(moves.map((e) => [tail(e.key), e.value || {}]));
    const rows = byX.map((e) => {
      const xid = tail(e.key);
      const m = moveByXid[xid] || {};
      return { xid, wallet: e.value.wallet, username: e.value.username, at: e.value.at, moves: Math.max(0, Math.floor(Number(m.moves) || 0)) };
    });
    const match = (r) => {
      if (!q) return true;
      const uname = String(r.username || "").toLowerCase();
      const wallet = String(r.wallet || "").toLowerCase();
      return uname === q || uname.includes(q) || wallet === q || wallet.includes(q) || String(r.xid) === q;
    };
    const shown = (q ? rows.filter(match) : rows).sort((a, b) => (b.at || 0) - (a.at || 0));
    // live coins per row: batched (one ledger/ + grants/ index read, chunked MGETs), never one call per row
    const { balancesFor } = await import("./admin-credits.mjs");
    const bal = await balancesFor(shown.map((r) => r.wallet)).catch(() => null);
    for (const r of shown) {
      const b = bal?.[String(r.wallet || "").toLowerCase()];
      r.coins = b ? b.coins : null;
      r.pending = b ? b.pending : null;
    }
    return {
      status: 200,
      noStore: true,
      body: {
        x: shown,
        wallets: byWallet.map((e) => ({ wallet: tail(e.key), xid: e.value.xid, username: e.value.username, at: e.value.at })),
        results: results.map((e) => ({ ok: e.value.ok, reason: e.value.reason, username: e.value.username, wallet: e.value.wallet, at: e.value.at })).sort((p, q2) => q2.at - p.at).slice(0, 50),
        query: q,
      },
    };
  }
  if (method === "GET" && action === "list") {
    const l = (await collabLists()).find((x) => x.name === slugList(query?.get?.("name")));
    return l ? { status: 200, body: { list: l } } : bad(404, "No such list.");
  }
  if (method === "POST" && action === "list") return await upsertList(who.actor, body);
  if (method === "POST" && action === "toggle") return await toggleList(who.actor, body);
  if (method === "POST" && action === "topup") return await topUp(who.actor, body);
  if (method === "POST" && action === "pass-send") {
    const rl = await rateLimit("admin", { wallet: who.actor, ...clientInfo(headers) }, Date.now());
    if (rl) return { ...rl, noStore: true };
    const r = await sendReservedPasses(who.actor, body);
    if (r.body?.send?.qty) await audit(who.actor, "pass-send", { wallet: r.body.send.wallet, qty: r.body.send.qty, note: r.body.send.note, nos: r.body.send.nos, sendId: r.body.send.id });
    return { ...r, noStore: true };
  }
  if (method === "GET" && action === "pass-sends") {
    const sent = await reservedPassesSent().catch(() => null);
    return { status: 200, body: { sends: await listPassSends(), sent, cap: RESERVED_PASS_CAP, remaining: sent == null ? null : Math.max(0, RESERVED_PASS_CAP - sent) }, noStore: true };
  }
  if (method === "GET" && action === "grants") {
    const a = lc(query?.get?.("address"));
    return { status: 200, body: { grants: (await listJSON(isAddr(a) ? `grants/${a}/` : "grants/")).map((g) => g.value).sort((x, y) => y.at - x.at).slice(0, 200) } };
  }
  if (method === "GET" && action === "snapshot") return await snapshotStatus();
  if (method === "POST" && action === "snapshot") return await snapshotUpload(who.actor, body);
  if (method === "GET" && action === "transfers") return await adminTransfers(query);
  if (method === "GET" && action === "stats") return { status: 200, body: await adminStats({ fresh: query?.get?.("fresh") === "1" }) };
  if (method === "GET" && action === "passno-backfill") return { status: 200, body: await backfillPassNumbers({ dryRun: true }) };
  if (method === "POST" && action === "passno-backfill") {
    const r = await backfillPassNumbers({ dryRun: !(body && body.apply === true) });
    if (!r.dryRun) await audit(who.actor, "passno-backfill", r.applied);
    return { status: 200, body: r };
  }
  if (action === "collabs") return await collabDispatch({ method, body, query, actor: who.actor });
  if (method === "GET" && action === "audit") {
    const limit = Math.min(500, Number(query?.get?.("limit")) || 100);
    const keys = (await listKeys("audit/")).slice(-limit).reverse();
    const entries = (await Promise.all(keys.map((k) => getJSON(k).catch(() => null)))).filter(Boolean);
    return { status: 200, body: { entries } };
  }
  return bad(404, "Unknown admin action.");
}
