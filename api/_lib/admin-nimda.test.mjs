import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { _useMemoryStore } from "./admin-store.mjs";
import { adminDispatch, adminWallets, checksumAddress, SESSION_COOKIE } from "./admin-core.mjs";
import { dispatchSignal } from "./routes.mjs";
import { NIMDA_HEADERS } from "../../shared/admin-csp.mjs";

/* /nimda on theunknowns.space: owner-wallet-only, cookie session bound to the host, origin-checked, strict headers. */
const SITE = { origin: "https://theunknowns.space", host: "theunknowns.space" };
const MIRROR = { origin: "https://theunknowns-space.example", host: "theunknowns-space.example" };
const OH = { origin: SITE.origin };

function wallet() {
  const priv = secp256k1.utils.randomPrivateKey();
  const pub = secp256k1.getPublicKey(priv, false).slice(1);
  const address = "0x" + Buffer.from(keccak_256(pub).slice(-20)).toString("hex");
  const sign = (msg) => {
    const m = new TextEncoder().encode(msg);
    const h = keccak_256(new Uint8Array([...new TextEncoder().encode(`\x19Ethereum Signed Message:\n${m.length}`), ...m]));
    const s = secp256k1.sign(h, priv);
    return "0x" + s.toCompactHex() + (27 + s.recovery).toString(16);
  };
  return { address, sign };
}
async function signIn(w, ctx = SITE, headers = { origin: ctx.origin }) {
  const n = await adminDispatch({ ...ctx, method: "POST", action: "nonce", body: { wallet: w.address }, headers });
  if (n.status !== 200) return n;
  return adminDispatch({ ...ctx, method: "POST", action: "login", body: { nonceToken: n.body.nonceToken, signature: w.sign(n.body.message) }, headers });
}
const cookieOf = (l) => String(l.headers["Set-Cookie"]).split(";")[0];

beforeEach(() => { _useMemoryStore(true); delete process.env.ADMIN_WALLETS; delete process.env.ADMIN_API_KEY; delete process.env.VERCEL_ENV; delete process.env.DISABLE_PUBLIC_ADMIN; });
afterEach(() => { delete process.env.ADMIN_WALLETS; delete process.env.VERCEL_ENV; });

test("nimda: SIWE message names the host, checksummed wallet, nonce and expiry", async () => {
  const w = wallet();
  const n = await adminDispatch({ ...SITE, method: "POST", action: "nonce", body: { wallet: w.address }, headers: OH });
  const lines = n.body.message.split("\n");
  assert.equal(lines[0], "theunknowns.space wants you to sign in with your Ethereum account:");
  assert.equal(lines[1], checksumAddress(w.address));
  assert.ok(n.body.message.includes("URI: https://theunknowns.space/nimda"));
  assert.match(n.body.message, /Nonce: [0-9a-f]{24}\nIssued At: .+\nExpiration Time: .+$/);
  assert.equal(checksumAddress("0xfb6916095ca1df60bb79ce92ce3ea74c37c5d359"), "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359"); // EIP-55 vector
});

test("nimda: production admits only the configured owner wallet (env extras ignored); others are refused", async () => {
  const w = wallet();
  process.env.VERCEL_ENV = "production";
  process.env.ADMIN_WALLETS = w.address;
  assert.deepEqual(adminWallets(), ["0xf563fac20fe0f85e573fefee0013d5a2062a41d3"]);
  const l = await signIn(w);
  assert.equal(l.status, 403);
  assert.equal(l.headers, undefined, "no cookie for a refused wallet");
});

test("nimda: login sets a host-only HttpOnly Secure SameSite=Strict short-lived cookie, no token in the body", async () => {
  const w = wallet(); process.env.ADMIN_WALLETS = w.address;
  const l = await signIn(w);
  assert.equal(l.status, 200);
  const c = l.headers["Set-Cookie"];
  assert.match(c, new RegExp(`^${SESSION_COOKIE}=[^;]+; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=3600$`));
  assert.ok(!/Domain=/i.test(c));
  assert.equal(l.body.session, undefined);
  assert.equal(JSON.stringify(l.body).includes(cookieOf(l).split("=")[1]), false);
  const me = await adminDispatch({ ...SITE, method: "GET", action: "me", headers: { cookie: cookieOf(l) } });
  assert.equal(me.status, 200);
  assert.equal(me.body.actor, w.address);
  // bearer tokens are no longer accepted
  assert.equal((await adminDispatch({ ...SITE, method: "GET", action: "me", headers: { authorization: `Bearer ${cookieOf(l).split("=")[1]}` } })).status, 401);
  // logout clears it
  const out = await adminDispatch({ ...SITE, method: "POST", action: "logout", headers: OH });
  assert.match(out.headers["Set-Cookie"], /Max-Age=0/);
});

test("nimda: mirrors and cross-site requests are refused", async () => {
  const w = wallet(); process.env.ADMIN_WALLETS = w.address;
  // unknown host (a mirror/proxy) gets nothing
  assert.equal((await signIn(w, MIRROR)).status, 404);
  // a page on another site posting to us: Origin mismatch
  assert.equal((await adminDispatch({ ...SITE, method: "POST", action: "nonce", body: { wallet: w.address }, headers: { origin: "https://evil.example" } })).status, 403);
  assert.equal((await adminDispatch({ ...SITE, method: "POST", action: "nonce", body: { wallet: w.address }, headers: {} })).status, 403);
  // nonce minted on one host can't be redeemed on another
  const n = await adminDispatch({ ...SITE, method: "POST", action: "nonce", body: { wallet: w.address }, headers: OH });
  const other = { origin: "https://www.theunknowns.space", host: "www.theunknowns.space" };
  assert.equal((await adminDispatch({ ...other, method: "POST", action: "login", body: { nonceToken: n.body.nonceToken, signature: w.sign(n.body.message) }, headers: { origin: other.origin } })).status, 401);
  // session from one host doesn't work on another
  const l = await signIn(w);
  assert.equal((await adminDispatch({ ...other, method: "GET", action: "me", headers: { cookie: cookieOf(l) } })).status, 401);
  // writes need our Origin even with a valid cookie (CSRF)
  const H = { cookie: cookieOf(l) };
  assert.equal((await adminDispatch({ ...SITE, method: "POST", action: "topup", body: { address: w.address, credits: 1, reason: "x" }, headers: { ...H, origin: "https://evil.example" } })).status, 403);
  assert.equal((await adminDispatch({ ...SITE, method: "POST", action: "topup", body: { address: w.address, credits: 1, reason: "x" }, headers: H })).status, 403);
  assert.equal((await adminDispatch({ ...SITE, method: "POST", action: "topup", body: { address: w.address, credits: 1, reason: "x" }, headers: { ...H, origin: SITE.origin } })).status, 200);
  // tampered cookie
  assert.equal((await adminDispatch({ ...SITE, method: "GET", action: "me", headers: { cookie: cookieOf(l) + "x" } })).status, 401);
  // owner removed from config: session dies on the next request
  delete process.env.ADMIN_WALLETS;
  assert.equal((await adminDispatch({ ...SITE, method: "GET", action: "me", headers: H })).status, 403);
});

test("nimda: session expires; every admin API is 401 without it", async () => {
  const w = wallet(); process.env.ADMIN_WALLETS = w.address;
  const l = await signIn(w);
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 61 * 60_000;
    assert.equal((await adminDispatch({ ...SITE, method: "GET", action: "me", headers: { cookie: cookieOf(l) } })).status, 401);
  } finally { Date.now = realNow; }
  for (const [method, action] of [["GET", "me"], ["GET", "lists"], ["GET", "stats"], ["GET", "audit"], ["GET", "xbinds"], ["GET", "transfers"], ["GET", "collabs"], ["GET", "pass-report"], ["POST", "topup"], ["POST", "list"], ["POST", "toggle"], ["POST", "snapshot"], ["POST", "xrelease"], ["POST", "grants"]])
    assert.equal((await adminDispatch({ ...SITE, method, action, body: {}, headers: OH })).status, 401, action);
});

test("nimda: /admin, /admin.html and the surface route are 404; JSON responses are no-store", async () => {
  for (const p of ["/api/admin/surface", "/api/admin/surface/"]) {
    const r = await dispatchSignal({ method: "GET", pathname: p, query: new URLSearchParams(), body: {}, headers: {}, ...SITE });
    assert.equal(r.status, 404, p);
  }
  const me = await dispatchSignal({ method: "GET", pathname: "/api/admin/me", query: new URLSearchParams(), body: {}, headers: {}, ...SITE });
  assert.equal(me.status, 401);
  assert.equal(me.noStore, true);
});

test("nimda: vercel.json headers for /nimda equal the shared CSP set", () => {
  const cfg = JSON.parse(readFileSync(new URL("../../vercel.json", import.meta.url), "utf8"));
  for (const src of ["/nimda", "/nimda.html"]) {
    const h = cfg.headers.find((x) => x.source === src);
    assert.ok(h, src);
    assert.deepEqual(Object.fromEntries(h.headers.map((x) => [x.key, x.value])), NIMDA_HEADERS);
  }
  assert.match(NIMDA_HEADERS["Content-Security-Policy"], /frame-ancestors 'none'/);
  assert.match(NIMDA_HEADERS["Content-Security-Policy"], /script-src 'self'(;|$)/);
});

test("nimda: Mint Passes report (admin session only): spend, free credits, runs, tickets skill vs streak, flags", async () => {
  const { putJSON } = await import("./admin-store.mjs");
  const w = wallet(); process.env.ADMIN_WALLETS = w.address;
  const P = "0x" + "ab".repeat(20);
  const t0 = Date.parse("2026-11-12T18:00:00Z");
  await putJSON(`gate/bind/wallet/${P}.json`, { xid: "1", username: "tester", at: t0 });
  await putJSON(`gate/history/${P}.json`, { result: { aliens: 4 } });
  await putJSON(`ledger/${P}/in/claim:c1.json`, { credits: 4, source: "claim", at: t0 });
  await putJSON(`ledger/${P}/in/pay:33139:0xaa.json`, { credits: 5, source: "purchase", at: t0 + 1000 });
  await putJSON(`paytx/33139/0x${"aa".repeat(32)}.json`, { wallet: P, credits: 5, cents: 125, asset: "ape-apechain", at: t0 + 1000 });
  let n = 0;
  const out = (reason, at) => putJSON(`ledger/${P}/out/${String(++n).padStart(9, "0")}.json`, { credits: 1, reason, at });
  for (let i = 0; i < 9; i++) await out("play:stack", t0 + 60_000 * (i + 1));
  await putJSON(`econ/tlog/${P}.json`, { t: [1, 2, 3, 4, 5].map((k) => ({ at: t0 + 60_000 * k + 30_000, game: "stack", skill: 10, line: 62, pity: k !== 1, plays: 1 })) });
  const passAt = t0 + 5 * 60_000 + 30_000;
  await putJSON(`econ/wallet/${P}.json`, { earnedAt: [Date.now() - 1000], dry: 0, banked: 0, passAt: [passAt] });
  await putJSON(`passes/${P}/n/1.json`, { wallet: P, n: 1, no: 1, source: "tickets", at: passAt });
  assert.equal((await adminDispatch({ ...SITE, method: "GET", action: "pass-report", headers: OH })).status, 401);
  const l = await signIn(w);
  const r = await adminDispatch({ ...SITE, method: "GET", action: "pass-report", headers: { ...OH, cookie: cookieOf(l) } });
  assert.equal(r.status, 200);
  const pw = r.body.playWon;
  assert.equal(pw.cap, 3000);
  assert.equal(typeof pw.won, "number");
  assert.equal(pw.remaining, 3000 - pw.won);
  assert.equal(pw.reserved, 333);
  const row = r.body.passes[0];
  assert.equal(row.no, 1);
  assert.equal(row.x, "tester");
  assert.equal(row.aliens, 4);
  assert.equal(row.coinsToPass, 5);
  assert.equal(row.coinsToPassCents, 125);
  assert.deepEqual(row.freeCredits, { granted: 4, usedForPass: 4 });
  assert.equal(row.bought.cents, 125);
  assert.match(row.bought.txs[0].link, /^https:\/\/apescan\.io\/tx\/0x/);
  assert.deepEqual(row.tickets, { skill: 1, streak: 4, exact: true });
  assert.ok(row.flags.includes("pass in < 15 min"));
  assert.deepEqual(r.body.baseLines, { stack: 62, pilot: 45, orbit: 25, beam: 65, flip: 68 });
  assert.equal(row.ticketRuns.length, 5);
  assert.equal(row.ticketRuns[0].kind, "skill");
  const pl = r.body.players.find((x) => x.wallet === P);
  assert.ok(pl && pl.tickets24h === 1 && pl.lines.stack === 65);
  assert.ok(!JSON.stringify(r.body).match(/secret|token|signature/i));
});
