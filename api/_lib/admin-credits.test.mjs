import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { _useMemoryStore, listKeys, getJSON } from "./admin-store.mjs";
import { adminDispatch } from "./admin-core.mjs";
import { bindX } from "./gate-core.mjs";
import { _setFileLists, claimsClaim } from "./claims-core.mjs";
import { ledgerCredit, ledgerDebit } from "./ledger-core.mjs";
import { balancesFor, creditLookup, parseLookup } from "./admin-credits.mjs";

const T = { origin: "https://theunknowns.space", host: "theunknowns.space" };
const OH = { origin: T.origin };
const NOW = Date.UTC(2026, 10, 13, 19, 0, 0);
const W1 = "0x1111111111111111111111111111111111111111";
const W2 = "0x2222222222222222222222222222222222222222";
const W3 = "0x3333333333333333333333333333333333333333";
const noDeleg = async () => new Response(JSON.stringify({ result: [] }), { status: 200 });

function wallet() {
  const priv = secp256k1.utils.randomPrivateKey();
  const a = "0x" + Buffer.from(keccak_256(secp256k1.getPublicKey(priv, false).slice(1)).slice(12)).toString("hex");
  const sign = (msg) => {
    const m = new TextEncoder().encode(msg);
    const h = keccak_256(new Uint8Array([...new TextEncoder().encode(`\x19Ethereum Signed Message:\n${m.length}`), ...m]));
    const s = secp256k1.sign(h, priv);
    return "0x" + s.toCompactHex() + (27 + s.recovery).toString(16);
  };
  return { address: a, sign };
}
async function adminHeaders() {
  const w = wallet();
  process.env.ADMIN_WALLETS = w.address;
  const n = await adminDispatch({ ...T, method: "POST", action: "nonce", body: { wallet: w.address }, headers: OH });
  const l = await adminDispatch({ ...T, method: "POST", action: "login", body: { nonceToken: n.body.nonceToken, signature: w.sign(n.body.message) }, headers: OH });
  assert.equal(l.status, 200);
  return { cookie: String(l.headers["Set-Cookie"]).split(";")[0], origin: T.origin };
}
const lookup = (H, q) => adminDispatch({ ...T, method: "GET", action: "credit-lookup", headers: H, query: new URLSearchParams(q == null ? {} : { q }) });

beforeEach(() => {
  _useMemoryStore(true);
  _setFileLists([]);
  delete process.env.ADMIN_WALLETS;
  delete process.env.ADMIN_API_KEY;
});

test("parseLookup: handle with/without @, wallet, and rejects junk", () => {
  assert.deepEqual(parseLookup("@TestPlayer"), { kind: "handle", handle: "testplayer" });
  assert.deepEqual(parseLookup(" testplayer "), { kind: "handle", handle: "testplayer" });
  assert.deepEqual(parseLookup(W1.toUpperCase().replace("0X", "0x")), { kind: "wallet", wallet: W1 });
  for (const bad of ["", "   ", "0x123", "@", "bad handle", "a".repeat(16), "x".repeat(65), "<script>", "ledger/../mr:"]) assert.ok(parseLookup(bad).error, bad);
});

test("credit-lookup: 401 without the admin session, 403 for a non-admin session, 400 on bad input", async () => {
  assert.equal((await lookup({}, "@someone")).status, 401);
  assert.equal((await lookup({ cookie: "__Host-unk_nimda=forged.token" }, "@someone")).status, 401);
  assert.equal((await lookup({ "x-admin-key": "nope" }, "@someone")).status, 401);
  const H = await adminHeaders();
  process.env.ADMIN_WALLETS = W3; // the session's wallet is no longer an admin
  assert.equal((await lookup(H, "@someone")).status, 403);
  const H2 = await adminHeaders();
  const bad = await lookup(H2, "0x12");
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /wallet address is not valid/);
  assert.equal((await lookup(H2, "")).status, 400);
});

test("credit-lookup: handle → linked wallet, coins, pending grant then claimed; audited", async () => {
  const H = await adminHeaders();
  assert.equal((await bindX(W1, { id: "900001", username: "TestPlayer" }, NOW)).ok, true);
  await ledgerCredit(W1, 10, { ref: "pay:1", source: "purchase", now: NOW });
  await ledgerDebit(W1, 3, { ref: "run1", reason: "play:x", now: NOW + 1 });
  const g = await adminDispatch({ ...T, method: "POST", action: "topup", headers: H, body: { address: W1, credits: 5, reason: "Space winner" } });
  assert.equal(g.status, 200);

  const a = await lookup(H, "@testplayer");
  assert.equal(a.status, 200);
  assert.equal(a.body.found, true);
  assert.equal(a.body.wallet, W1);
  assert.equal(a.body.x.username, "TestPlayer");
  assert.equal(a.body.coins, 7);
  assert.equal(a.body.pending, 5);
  assert.equal(a.body.grants.length, 1);
  assert.equal(a.body.grants[0].claimed, false);
  assert.equal(a.body.grants[0].reason, "Space winner");

  // player claims at the desk (same path the route uses: claim marker, then ledger credit)
  const c = await claimsClaim({ wallet: W1, list: "owner-grants" }, { fetchImpl: noDeleg, now: NOW + 5 });
  assert.equal(c.status, 200);
  await ledgerCredit(W1, c.body.credits, { ref: `claim:${c.body.receipt.rid}`, source: "claim", now: NOW + 5 });

  const b = await lookup(H, W1);
  assert.equal(b.body.coins, 12);
  assert.equal(b.body.pending, 0);
  assert.equal(b.body.grants[0].claimed, true);
  assert.equal(b.body.grants[0].claimedAt, NOW + 5);
  assert.equal(b.body.x.username, "TestPlayer");
  assert.equal(b.body.received[0].source, "claim");

  const audits = await Promise.all((await listKeys("audit/")).map((k) => getJSON(k)));
  const looks = audits.filter((e) => e.action === "credit-lookup");
  assert.equal(looks.length, 2);
  assert.equal(looks[0].detail.wallet, W1);
});

test("credit-lookup: clear not-found for an unlinked handle and an empty wallet", async () => {
  const H = await adminHeaders();
  const a = await lookup(H, "@nobodyhere");
  assert.equal(a.status, 200);
  assert.equal(a.body.found, false);
  assert.match(a.body.message, /No wallet is linked to @nobodyhere/);
  const b = await lookup(H, W2);
  assert.equal(b.body.found, false);
  assert.match(b.body.message, /No coins/);
});

test("balancesFor (batched) matches per-wallet balances; xbinds rows carry coins + pending", async () => {
  const H = await adminHeaders();
  await bindX(W1, { id: "900001", username: "one" }, NOW);
  await bindX(W2, { id: "900002", username: "two" }, NOW);
  await ledgerCredit(W1, 4, { ref: "a", source: "purchase", now: NOW });
  for (let i = 0; i < 3; i++) await ledgerDebit(W1, 1, { ref: `r${i}`, now: NOW + i });
  await ledgerCredit(W2, 9, { ref: "b", source: "purchase", now: NOW });
  await adminDispatch({ ...T, method: "POST", action: "topup", headers: H, body: { address: W2, credits: 2, reason: "gift" } });
  const bal = await balancesFor([W1, W2, W3, "junk"]);
  assert.deepEqual(bal, { [W1]: { coins: 1, pending: 0 }, [W2]: { coins: 9, pending: 2 }, [W3]: { coins: 0, pending: 0 } });
  const r = await adminDispatch({ ...T, method: "GET", action: "xbinds", headers: H, query: new URLSearchParams() });
  const byU = Object.fromEntries(r.body.x.map((x) => [x.username, x]));
  assert.equal(byU.one.coins, 1);
  assert.equal(byU.two.coins, 9);
  assert.equal(byU.two.pending, 2);
});
