import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { _useMemoryStore } from "./admin-store.mjs";
import { _setSnapshot, claimMessage } from "./holders-core.mjs";
import { _setFileLists, claimsClaim, claimsStatus } from "./claims-core.mjs";

const T = { origin: "https://theunknowns.space", host: "theunknowns.space" };
const OH = { origin: T.origin };
const sessionHeaders = (l) => ({ cookie: String(l.headers["Set-Cookie"]).split(";")[0], origin: T.origin });
import { adminDispatch, adminWallets, parseCsv } from "./admin-core.mjs";

const T0 = Date.UTC(2026, 10, 10, 15, 0, 0);
const noDeleg = async () => ({ json: async () => ({ result: "0x" }) });
const addr = (n) => "0x" + n.toString(16).padStart(40, "0");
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
const opts = { fetchImpl: noDeleg, now: T0 };

beforeEach(() => {
  _useMemoryStore(true);
  _setSnapshot(null);
  _setFileLists([]);
  delete process.env.PAY_MODE;
  delete process.env.ADMIN_WALLETS;
  delete process.env.ADMIN_API_KEY;
});

test("collab list: claim once per address; second claim gets 0 (double claim)", async () => {
  const A = addr(1);
  _setFileLists([{ name: "xyz", label: "XYZ collab", perAddress: 5, cap: 250, addresses: { [A]: 5 } }]);
  const st = await claimsStatus({ wallet: A }, opts);
  const xyz = st.body.lists.find((l) => l.list === "xyz");
  assert.equal(xyz.message, "XYZ collab: 5");
  assert.equal(st.body.lists.find((l) => l.list === "alien-holders").message, "Holder credits: snapshot coming soon");
  const c1 = await claimsClaim({ wallet: A, list: "xyz" }, opts);
  assert.equal(c1.body.credits, 5);
  const c2 = await claimsClaim({ wallet: A, list: "xyz" }, opts);
  assert.equal(c2.body.credits, 0);
  assert.deepEqual(c2.body.already, [{ list: "xyz", address: A }]);
  const c3 = await claimsClaim({ wallet: A }, opts); // "all" again
  assert.equal(c3.body.credits, 0);
});

test("desk shows each available claim: holder credits and collab", async () => {
  const A = addr(2);
  _setSnapshot({ block: 5, takenAt: "x", holders: { [A]: 12 } });
  _setFileLists([{ name: "xyz", label: "XYZ collab", addresses: { [A]: 5 } }]);
  const st = await claimsStatus({ wallet: A }, opts);
  assert.deepEqual(st.body.lists.map((l) => [l.label, l.available]), [["Holder credits", 12], ["XYZ collab", 5]]);
  const all = await claimsClaim({ wallet: A }, opts);
  assert.equal(all.body.credits, 17);
  assert.equal((await claimsStatus({ wallet: A }, opts)).body.available, 0);
});

test("address not on the list gets nothing", async () => {
  _setFileLists([{ name: "xyz", addresses: { [addr(3)]: 5 } }]);
  const stranger = addr(99);
  const st = await claimsStatus({ wallet: stranger }, opts);
  assert.equal(st.body.lists.some((l) => l.list === "xyz"), false);
  assert.equal(st.body.available, 0);
  const c = await claimsClaim({ wallet: stranger, list: "xyz" }, opts);
  assert.equal(c.status, 404);
  assert.equal((await claimsClaim({ wallet: stranger }, opts)).status, 404);
});

test("cap: list total stops at the cap, later claims get the remainder then nothing", async () => {
  const addresses = { [addr(10)]: 5, [addr(11)]: 5, [addr(12)]: 5 };
  _setFileLists([{ name: "capped", perAddress: 5, cap: 12, addresses }]);
  assert.equal((await claimsClaim({ wallet: addr(10), list: "capped" }, opts)).body.credits, 5);
  assert.equal((await claimsClaim({ wallet: addr(11), list: "capped" }, opts)).body.credits, 5);
  const third = await claimsClaim({ wallet: addr(12), list: "capped" }, opts);
  assert.equal(third.body.credits, 2); // 12 - 10
  _setFileLists([{ name: "capped", perAddress: 5, cap: 12, addresses: { ...addresses, [addr(13)]: 5 } }]);
  const fourth = await claimsClaim({ wallet: addr(13), list: "capped" }, opts);
  assert.equal(fourth.body.credits, 0);
  assert.equal(fourth.body.capped[0].reason, "cap reached");
});

test("bad signature is rejected (live mode, and in preview when one is sent); good one works once", async () => {
  const w = wallet();
  _setFileLists([{ name: "xyz", addresses: { [w.address]: 5 } }]);
  const issuedAt = T0;
  const good = w.sign(claimMessage(w.address, "xyz", issuedAt));
  const other = wallet().sign(claimMessage(w.address, "xyz", issuedAt));
  assert.equal((await claimsClaim({ wallet: w.address, list: "xyz", issuedAt, signature: other }, opts)).status, 403);
  process.env.PAY_MODE = "live";
  assert.equal((await claimsClaim({ wallet: w.address, list: "xyz" }, opts)).status, 400); // unsigned on live
  assert.equal((await claimsClaim({ wallet: w.address, list: "xyz", issuedAt, signature: "0x" + "1".repeat(130) }, opts)).status, 403);
  assert.equal((await claimsClaim({ wallet: w.address, list: "xyz", issuedAt: T0 - 11 * 60_000, signature: good }, opts)).status, 400); // stale
  const ok = await claimsClaim({ wallet: w.address, list: "xyz", issuedAt, signature: good }, opts);
  assert.equal(ok.body.credits, 5);
  assert.equal((await claimsClaim({ wallet: w.address, list: "xyz", issuedAt, signature: good }, opts)).status, 409); // replay
});

/* ---------------- admin ---------------- */
async function loginAs(w) {
  const n = await adminDispatch({ ...T, method: "POST", action: "nonce", body: { wallet: w.address }, headers: OH });
  assert.equal(n.status, 200);
  assert.match(n.body.message, /Nonce: [0-9a-f]{24}/);
  assert.match(n.body.message, /^theunknowns\.space wants you to sign in with your Ethereum account:\n0x[0-9a-fA-F]{40}\n/);
  assert.match(n.body.message, /Expiration Time: /);
  return adminDispatch({ ...T, method: "POST", action: "login", body: { nonceToken: n.body.nonceToken, signature: w.sign(n.body.message) }, headers: OH });
}

test("admin: keymaster is the only default admin; old owner wallet can never be admin", () => {
  assert.deepEqual(adminWallets(), ["0xf563fac20fe0f85e573fefee0013d5a2062a41d3"]);
  process.env.ADMIN_WALLETS = "0x3c10ff39F8E372c03e8Ed03b241655c1BB0ad2bA";
  assert.deepEqual(adminWallets(), ["0xf563fac20fe0f85e573fefee0013d5a2062a41d3"]);
});

test("admin: non-admin wallet gets 403; no session gets 403 on every admin API", async () => {
  const w = wallet();
  assert.equal((await loginAs(w)).status, 403);
  for (const [method, action] of [["GET", "lists"], ["GET", "audit"], ["POST", "topup"], ["POST", "list"], ["POST", "toggle"], ["POST", "snapshot"], ["GET", "me"]])
    assert.equal((await adminDispatch({ ...T, method, action, body: {}, headers: {} })).status, 401, action);
  assert.equal((await adminDispatch({ ...T, method: "GET", action: "lists", headers: { cookie: "__Host-unk_nimda=junk.junk" } })).status, 401);
});

test("admin: allowlisted wallet signs in, nonce works once, session drives every action, all audited", async () => {
  const w = wallet();
  process.env.ADMIN_WALLETS = w.address; // test key added through server config
  const n = await adminDispatch({ ...T, method: "POST", action: "nonce", body: { wallet: w.address }, headers: OH });
  const sig = w.sign(n.body.message);
  const l = await adminDispatch({ ...T, method: "POST", action: "login", body: { nonceToken: n.body.nonceToken, signature: sig }, headers: OH });
  assert.equal(l.status, 200);
  assert.equal((await adminDispatch({ ...T, method: "POST", action: "login", body: { nonceToken: n.body.nonceToken, signature: sig }, headers: OH })).status, 409);
  const H = sessionHeaders(l);
  const csv = `address,credits\n${addr(21)}\n${addr(22)},7\nnot-an-address\n${addr(21)}`;
  const mk = await adminDispatch({ ...T, method: "POST", action: "list", headers: H, body: { name: "XYZ Collab", label: "XYZ collab", csv, perAddress: 5, cap: 250 } });
  assert.equal(mk.status, 200);
  assert.deepEqual([mk.body.name, mk.body.addresses, mk.body.total, mk.body.rejectedCount, mk.body.duplicates], ["xyz-collab", 2, 12, 1, 1]);
  assert.equal((await claimsClaim({ wallet: addr(22) }, opts)).body.credits, 7);
  const lists = (await adminDispatch({ ...T, method: "GET", action: "lists", headers: H })).body.lists;
  const row = lists.find((x) => x.name === "xyz-collab");
  assert.deepEqual([row.claimedCredits, row.claimedAddresses, row.remaining], [7, 1, 5]);
  assert.equal((await adminDispatch({ ...T, method: "POST", action: "toggle", headers: H, body: { name: "xyz-collab", enabled: false } })).status, 200);
  assert.equal((await claimsClaim({ wallet: addr(21) }, opts)).body.credits, 0); // paused
  assert.equal((await adminDispatch({ ...T, method: "POST", action: "topup", headers: H, body: { address: addr(30), credits: 3 } })).status, 400); // reason required
  assert.equal((await adminDispatch({ ...T, method: "POST", action: "topup", headers: H, body: { address: addr(30), credits: 3, reason: "space winner" } })).status, 200);
  const st = await claimsStatus({ wallet: addr(30) }, opts);
  assert.equal(st.body.lists.find((x) => x.list === "owner-grants").message, "Owner grant: 3");
  assert.equal((await claimsClaim({ wallet: addr(30) }, opts)).body.credits, 3);
  assert.equal((await claimsClaim({ wallet: addr(30) }, opts)).body.credits, 0);
  const snapBad = await adminDispatch({ ...T, method: "POST", action: "snapshot", headers: H, body: { snapshot: { block: 1, holders: { [addr(40)]: 4000 } } } });
  assert.equal(snapBad.status, 400);
  assert.equal((await adminDispatch({ ...T, method: "POST", action: "snapshot", headers: H, body: { snapshot: JSON.stringify({ block: 9, takenAt: "x", holders: { [addr(40)]: 4 } }) } })).status, 200);
  const audit = (await adminDispatch({ ...T, method: "GET", action: "audit", headers: H })).body.entries.map((e) => [e.actor, e.action]);
  for (const a of ["login", "list-create", "list-toggle", "topup", "snapshot-upload"]) assert.ok(audit.some(([who, act]) => who === w.address && act === a), a);
  delete process.env.ADMIN_WALLETS;
  assert.equal((await adminDispatch({ ...T, method: "GET", action: "lists", headers: H })).status, 403); // removed from config → session dead
});

test("admin: CLI key acts as assistant-cli and is audited; wrong or short key is 403", async () => {
  process.env.ADMIN_API_KEY = "k".repeat(43);
  assert.equal((await adminDispatch({ ...T, method: "GET", action: "lists", headers: { "x-admin-key": "nope" } })).status, 401);
  const r = await adminDispatch({ ...T, method: "POST", action: "topup", headers: { "x-admin-key": "k".repeat(43) }, body: { address: addr(50), credits: 2, reason: "cli test" } });
  assert.equal(r.status, 200);
  assert.equal(r.body.grant.actor, "assistant-cli");
  const e = (await adminDispatch({ ...T, method: "GET", action: "audit", headers: { "x-admin-key": "k".repeat(43) } })).body.entries[0];
  assert.deepEqual([e.actor, e.action, e.detail.credits], ["assistant-cli", "topup", 2]);
  process.env.ADMIN_API_KEY = "short";
  assert.equal((await adminDispatch({ ...T, method: "GET", action: "lists", headers: { "x-admin-key": "short" } })).status, 401);
});

test("parseCsv: per-address default, explicit credits, header and junk", () => {
  const r = parseCsv(`address\n${addr(1)}\n${addr(2)},9\n0x123\n${addr(3)},0`, 4);
  assert.deepEqual(r.addresses, { [addr(1)]: 4, [addr(2)]: 9 });
  assert.equal(r.rejected.length, 2);
});

test("live: a wallet-signed session claims without a second signature, once, and only for its own wallet", async () => {
  process.env.PAY_MODE = "live";
  const A = addr(41);
  const B = addr(42);
  _setSnapshot({ block: 5, takenAt: "x", holders: { [A]: 3, [B]: 2 } });
  _setFileLists([{ name: "xyz", label: "XYZ", addresses: { [A]: 4 } }]);
  assert.equal((await claimsClaim({ wallet: A, list: "alien-holders" }, opts)).status, 400, "no session, no signature: refused");
  assert.equal((await claimsClaim({ wallet: A, list: "alien-holders" }, { ...opts, sessionWallet: B })).status, 400, "another wallet's session does not count");
  const ok = await claimsClaim({ wallet: A }, { ...opts, sessionWallet: A });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.credits, 7, "holder + collab claimed together in one batch");
  const again = await claimsClaim({ wallet: A }, { ...opts, sessionWallet: A });
  assert.equal(again.body.credits, 0);
  assert.equal(again.body.already.length, 2);
  // concurrent double-tap: exactly one grant
  const [x, y] = await Promise.all([claimsClaim({ wallet: B }, { ...opts, sessionWallet: B }), claimsClaim({ wallet: B }, { ...opts, sessionWallet: B })]);
  assert.equal(x.body.credits + y.body.credits, 2);
});

test("cap is applied once per list inside a batch", async () => {
  _setFileLists([{ name: "c", label: "C", cap: 6, addresses: { [addr(50)]: 4, [addr(51)]: 4 } }]);
  assert.equal((await claimsClaim({ wallet: addr(50), list: "c" }, opts)).body.credits, 4);
  const second = await claimsClaim({ wallet: addr(51), list: "c" }, opts);
  assert.equal(second.body.credits, 2);
  assert.equal((await claimsClaim({ wallet: addr(51), list: "c" }, opts)).body.credits, 0);
});
