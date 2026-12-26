import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { _useMemoryStore, listKeys, getJSON, withReadCache } from "./admin-store.mjs";
import { adminDispatch, checksumAddress } from "./admin-core.mjs";
import { creditBalanceOf, giftsSeenInRequest, ledgerDebit } from "./ledger-core.mjs";
import { parseGiftWallet, cleanNote } from "./gift-core.mjs";
import { GIFT_DEFAULT } from "../../shared/gift-config.mjs";

const T = { origin: "https://theunknowns.space", host: "theunknowns.space" };
const OH = { origin: T.origin };
const W1 = "0x1111111111111111111111111111111111111111";
const W3 = "0x3333333333333333333333333333333333333333";
let n = 0;
const rid = () => `qcgift${Date.now().toString(36)}${(n++).toString(36)}xx`;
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
async function login(w) {
  const n1 = await adminDispatch({ ...T, method: "POST", action: "nonce", body: { wallet: w.address }, headers: OH });
  return adminDispatch({ ...T, method: "POST", action: "login", body: { nonceToken: n1.body.nonceToken, signature: w.sign(n1.body.message) }, headers: OH });
}
async function adminHeaders() {
  const w = wallet();
  process.env.ADMIN_WALLETS = w.address;
  const l = await login(w);
  assert.equal(l.status, 200);
  return { cookie: String(l.headers["Set-Cookie"]).split(";")[0], origin: T.origin, "x-forwarded-for": `10.0.0.${n++ % 250}` };
}
const gift = (H, body) => adminDispatch({ ...T, method: "POST", action: "gift", headers: H, body });
const get = (H, action, q = {}) => adminDispatch({ ...T, method: "GET", action, headers: H, query: new URLSearchParams(q) });

beforeEach(() => {
  _useMemoryStore(true);
  delete process.env.ADMIN_WALLETS;
  delete process.env.ADMIN_API_KEY;
});

test("default gift is 20 credits", () => assert.equal(GIFT_DEFAULT, 20));

test("wallet parsing: format, EIP-55 checksum, zero address; note default + cleaning", () => {
  const cs = checksumAddress("0x52908400098527886e0f7030069857d2e4169ee7");
  assert.equal(parseGiftWallet(cs).wallet, cs.toLowerCase());
  assert.equal(parseGiftWallet(cs.toLowerCase()).wallet, cs.toLowerCase());
  const i = [...cs].findIndex((ch, k) => k > 1 && /[a-fA-F]/.test(ch));
  const broken = cs.slice(0, i) + (cs[i] === cs[i].toUpperCase() ? cs[i].toLowerCase() : cs[i].toUpperCase()) + cs.slice(i + 1);
  assert.match(parseGiftWallet(broken).error, /Checksum/);
  for (const bad of ["", "0x12", "hello", "0x" + "g".repeat(40), " 0x" + "1".repeat(41)]) assert.ok(parseGiftWallet(bad).error, bad);
  assert.ok(parseGiftWallet("0x" + "0".repeat(40)).error);
  assert.equal(cleanNote(""), "Scrapyard winner");
  assert.equal(cleanNote("  <b>hi</b>\n"), "b hi /b");
  assert.equal(cleanNote("x".repeat(200)).length, 80);
});

test("gift is admin-only on the server: no session 401, forged 401, wrong CLI key 401, non-admin wallet 403, cross-origin POST 403", async () => {
  const body = { wallet: W1, credits: 20, requestId: rid() };
  assert.equal((await gift({}, body)).status, 401);
  assert.equal((await gift({ cookie: "__Host-unk_nimda=forged.token", origin: T.origin }, body)).status, 401);
  assert.equal((await gift({ "x-admin-key": "nope".repeat(10) }, body)).status, 401);
  // a non-admin wallet can't even get a session
  const outsider = wallet();
  process.env.ADMIN_WALLETS = W3;
  const l = await login(outsider);
  assert.equal(l.status, 403);
  // a session whose wallet was removed from the allowlist is refused
  const H = await adminHeaders();
  process.env.ADMIN_WALLETS = W3;
  assert.equal((await gift(H, body)).status, 403);
  const H2 = await adminHeaders();
  assert.equal((await gift({ ...H2, origin: "https://evil.example" }, body)).status, 403);
  assert.equal((await get({}, "gifts")).status, 401);
  assert.equal((await get({}, "gift-wallet", { wallet: W1 })).status, 401);
  assert.equal(await creditBalanceOf(W1), 0, "nothing was credited by refused calls");
});

test("gift lands on a never-seen wallet's ledger; balance + toast data in the same read; audited; nothing else touched", async () => {
  const H = await adminHeaders();
  const fresh = wallet().address;
  const r = await gift(H, { wallet: checksumAddress(fresh), credits: 20, note: "", requestId: rid() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.balance, 20);
  assert.equal(r.body.gift.note, "Scrapyard winner");
  assert.equal(await creditBalanceOf(fresh), 20);
  await withReadCache(async () => {
    await creditBalanceOf(fresh);
    const g = giftsSeenInRequest(fresh);
    assert.equal(g.length, 1);
    assert.equal(g[0].credits, 20);
    assert.equal(g[0].id, r.body.gift.id);
  });
  const audits = await Promise.all((await listKeys("audit/")).map((k) => getJSON(k)));
  const a = audits.find((x) => x.action === "gift");
  assert.equal(a.detail.wallet, fresh);
  assert.equal(a.detail.credits, 20);
  for (const p of ["passes/", "claims/", "grants/", "econ/", "tickets/"]) assert.equal((await listKeys(p)).length, 0, p);
  const list = await get(H, "gifts");
  assert.equal(list.body.gifts.length, 1);
  const w = await get(H, "gift-wallet", { wallet: fresh });
  assert.equal(w.body.balance, 20);
  assert.equal(w.body.giftedTotal, 20);
});

test("amount bounds: 1..100 whole credits", async () => {
  const H = await adminHeaders();
  for (const c of [0, -5, 101, 1000, 2.5, "abc", null]) assert.equal((await gift(H, { wallet: W1, credits: c, requestId: rid() })).status, 400, String(c));
  assert.equal((await gift(H, { wallet: W1, credits: 100, requestId: rid() })).status, 200);
  assert.equal((await gift(H, { wallet: W1, credits: 5 })).status, 400, "request id required");
});

test("double submit (same request id, sequential and concurrent) credits once", async () => {
  const H = await adminHeaders();
  const id = rid();
  const body = { wallet: W1, credits: 25, requestId: id };
  const [a, b, c] = await Promise.all([gift(H, body), gift(H, body), gift(H, body)]);
  assert.deepEqual([a.status, b.status, c.status].sort(), [200, 200, 200]);
  const again = await gift(H, body);
  assert.equal(again.status, 200);
  assert.equal(again.body.idempotent, true);
  assert.equal(await creditBalanceOf(W1), 25);
  assert.equal((await listKeys(`ledger/${W1}/in/`)).length, 1);
  assert.equal((await get(H, "gifts")).body.gifts.length, 1);
  // same id reused for a different gift is refused
  assert.equal((await gift(H, { ...body, credits: 50 })).status, 409);
  assert.equal(await creditBalanceOf(W1), 25);
});

test("second gift to the same wallet within 10 min needs confirmRepeat", async () => {
  const H = await adminHeaders();
  assert.equal((await gift(H, { wallet: W1, credits: 20, requestId: rid() })).status, 200);
  const r = await gift(H, { wallet: W1, credits: 20, requestId: rid() });
  assert.equal(r.status, 409);
  assert.equal(r.body.reason, "recent-gift");
  assert.equal(await creditBalanceOf(W1), 20);
  assert.equal((await gift(H, { wallet: W1, credits: 20, requestId: rid(), confirmRepeat: true })).status, 200);
  assert.equal(await creditBalanceOf(W1), 40);
});

test("reverse: takes an unspent gift back once; refuses if already played", async () => {
  const H = await adminHeaders();
  const r = await gift(H, { wallet: W1, credits: 20, requestId: rid() });
  const rev = (id) => adminDispatch({ ...T, method: "POST", action: "gift-reverse", headers: H, body: { wallet: W1, id } });
  const x = await rev(r.body.gift.id);
  assert.equal(x.status, 200);
  assert.equal(x.body.balance, 0);
  const y = await rev(r.body.gift.id);
  assert.equal(y.status, 200);
  assert.equal(y.body.idempotent, true);
  assert.equal(await creditBalanceOf(W1), 0);
  assert.equal((await get(H, "gift-wallet", { wallet: W1 })).body.giftedTotal, 0);
  const W2 = wallet().address;
  const g2 = await gift(H, { wallet: W2, credits: 5, requestId: rid() });
  assert.equal((await ledgerDebit(W2, 1, { ref: "run", reason: "play:stack" })).ok, true);
  const z = await adminDispatch({ ...T, method: "POST", action: "gift-reverse", headers: H, body: { wallet: W2, id: g2.body.gift.id } });
  assert.equal(z.status, 409);
  assert.equal(await creditBalanceOf(W2), 4);
});

test("gift writes are rate limited per admin", async () => {
  const H = await adminHeaders();
  let last;
  for (let i = 0; i < 21; i++) last = await gift(H, { wallet: wallet().address, credits: 1, requestId: rid() });
  assert.equal(last.status, 429);
});

test("owner CLI key (server secret) can gift; actor is assistant-cli", async () => {
  process.env.ADMIN_API_KEY = "k".repeat(40);
  const r = await gift({ "x-admin-key": "k".repeat(40) }, { wallet: W1, credits: 3, requestId: rid() });
  assert.equal(r.status, 200);
  assert.equal(r.body.gift.actor, "assistant-cli");
});
