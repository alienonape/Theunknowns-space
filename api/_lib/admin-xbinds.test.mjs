import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { _useMemoryStore } from "./admin-store.mjs";
import { adminDispatch } from "./admin-core.mjs";

const T = { origin: "https://theunknowns.space", host: "theunknowns.space" };
const OH = { origin: T.origin };
const sessionHeaders = (l) => ({ cookie: String(l.headers["Set-Cookie"]).split(";")[0], origin: T.origin });
import { bindX, xMovesOf } from "./gate-core.mjs";

const NOW = Date.UTC(2026, 10, 11, 12, 0, 0);
const W1 = "0x1111111111111111111111111111111111111111";
const W2 = "0x2222222222222222222222222222222222222222";
const XID = "9000000000000000001";
const USER = "testplayer";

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
  return sessionHeaders(l);
}

beforeEach(() => {
  _useMemoryStore(true);
  delete process.env.ADMIN_WALLETS;
  delete process.env.ADMIN_API_KEY;
});

test("admin xbinds: search by handle or wallet, includes move count", async () => {
  const H = await adminHeaders();
  assert.equal((await bindX(W1, { id: XID, username: USER }, NOW)).ok, true);
  const all = await adminDispatch({ ...T, method: "GET", action: "xbinds", headers: H, query: new URLSearchParams() });
  assert.equal(all.status, 200);
  assert.equal(all.body.x.length, 1);
  assert.equal(all.body.x[0].username, USER);
  assert.equal(all.body.x[0].wallet, W1);
  assert.equal(all.body.x[0].moves, 0);

  const byHandle = await adminDispatch({ ...T, method: "GET", action: "xbinds", headers: H, query: new URLSearchParams({ q: "@testplayer" }) });
  assert.equal(byHandle.body.x.length, 1);
  const byWallet = await adminDispatch({ ...T, method: "GET", action: "xbinds", headers: H, query: new URLSearchParams({ q: "0x1111" }) });
  assert.equal(byWallet.body.x.length, 1);
  const miss = await adminDispatch({ ...T, method: "GET", action: "xbinds", headers: H, query: new URLSearchParams({ q: "nope" }) });
  assert.equal(miss.body.x.length, 0);
  assert.equal((await adminDispatch({ ...T, method: "GET", action: "xbinds", headers: {} })).status, 401);
});

test("admin xrelease: clears both bind directions, is audited, and does not count as a player move", async () => {
  const H = await adminHeaders();
  assert.equal((await bindX(W1, { id: XID, username: USER }, NOW)).ok, true);
  const rel = await adminDispatch({ ...T, method: "POST", action: "xrelease", headers: H, body: { username: USER } });
  assert.equal(rel.status, 200);
  assert.equal(rel.body.ok, true);
  assert.equal(rel.body.releasedFrom, W1);
  assert.equal(rel.body.walletSideCleared, true);
  assert.equal(rel.body.moves, 0);
  assert.equal((await xMovesOf(XID)).moves, 0);

  const listed = await adminDispatch({ ...T, method: "GET", action: "xbinds", headers: H, query: new URLSearchParams() });
  assert.equal(listed.body.x.length, 0);

  // After admin release, the player can still make their one move (release is not a move).
  const need = await bindX(W2, { id: XID, username: USER }, NOW + 1);
  assert.equal(need.reason, "x-move-confirm");
  const moved = await bindX(W2, { id: XID, username: USER }, NOW + 1, { confirmMove: true });
  assert.equal(moved.ok, true);
  assert.equal(moved.moves, 1);

  // A second admin release still does not reset the move count.
  const rel2 = await adminDispatch({ ...T, method: "POST", action: "xrelease", headers: H, body: { xid: XID } });
  assert.equal(rel2.status, 200);
  assert.equal(rel2.body.moves, 1);
  assert.equal((await xMovesOf(XID)).moves, 1);
  const second = await bindX(W1, { id: XID, username: USER }, NOW + 2, { confirmMove: true });
  assert.equal(second.reason, "x-moved-already");

  const audit = await adminDispatch({ ...T, method: "GET", action: "audit", headers: H });
  const actions = audit.body.entries.map((e) => e.action);
  assert.ok(actions.includes("x-release"));
  const releases = audit.body.entries.filter((e) => e.action === "x-release");
  assert.equal(releases.length, 2);
  assert.equal(releases[0].detail.xid, XID);
});

test("admin xrelease by wallet, and missing target 404", async () => {
  const H = await adminHeaders();
  assert.equal((await bindX(W1, { id: XID, username: USER }, NOW)).ok, true);
  const rel = await adminDispatch({ ...T, method: "POST", action: "xrelease", headers: H, body: { wallet: W1 } });
  assert.equal(rel.status, 200);
  assert.equal(rel.body.releasedFrom, W1);
  const miss = await adminDispatch({ ...T, method: "POST", action: "xrelease", headers: H, body: { username: "nobody" } });
  assert.equal(miss.status, 404);
});

test("admin xrelease/xbinds: 401 without a session, 401 on a bad token, 403 for a non-admin session, no-store via router", async () => {
  const { dispatchSignal } = await import("./routes.mjs");
  const noAuth = await dispatchSignal({ method: "POST", pathname: "/api/admin/xrelease", query: new URLSearchParams(), body: { username: "x" }, headers: {}, origin: "https://t", host: "t" });
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.noStore, true);
  const junk = await dispatchSignal({ method: "GET", pathname: "/api/admin/xbinds", query: new URLSearchParams(), body: {}, headers: { authorization: "Bearer junk.junk" }, origin: "https://t", host: "t" });
  assert.equal(junk.status, 401);
  assert.equal(junk.noStore, true);

  const w = wallet();
  process.env.ADMIN_WALLETS = "0xf563fac20fe0f85e573fefee0013d5a2062a41d3"; // not w
  const n = await adminDispatch({ ...T, method: "POST", action: "nonce", body: { wallet: w.address }, headers: OH });
  const l = await adminDispatch({ ...T, method: "POST", action: "login", body: { nonceToken: n.body.nonceToken, signature: w.sign(n.body.message) }, headers: OH });
  assert.equal(l.status, 403, "non-admin cannot mint a session");
  const fake = await adminDispatch({ ...T, method: "POST", action: "xrelease", headers: { authorization: "Bearer not-a-session" }, body: { username: USER } });
  assert.equal(fake.status, 401);
});

test("admin xrelease is rate-limited", async () => {
  const H = await adminHeaders();
  H["x-forwarded-for"] = "198.51.100.9";
  let hit = 0;
  for (let i = 0; i < 80; i++) {
    const r = await adminDispatch({ ...T, method: "POST", action: "xrelease", headers: H, body: { username: "nobody" } });
    if (r.status === 429) { hit = i; break; }
  }
  assert.ok(hit > 0 && hit <= 60, "should 429 within the admin IP window, got hit=" + hit);
});
