/* /nimda "Send Mint Pass": reserved passes (activations / collabs) sent by the owner wallet only, same session +
   origin check + audit as credit top-ups. Atomic 333 cap in its own counter (never the 3,000 play counter), skips the
   hidden per-wallet cap, source "admin", global pass numbers, idempotent per request id. */
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { _useMemoryStore, getJSON, listJSON, putJSON } from "./admin-store.mjs";
import { _resetMemMarks, hasCounter, readCounter, seedCounter } from "./run-store.mjs";
import { adminDispatch } from "./admin-core.mjs";
import { awardMintPass, passCount, RESERVED_PASS_CAP } from "./passes-core.mjs";
import { MAX_MINT_PASSES_PER_WALLET } from "../../shared/pass-config.mjs";

const SITE = { origin: "https://theunknowns.space", host: "theunknowns.space" };
let ipN = 0;
const H = () => ({ origin: SITE.origin, "x-forwarded-for": `10.0.${Math.floor(ipN / 250)}.${(ipN++ % 250) + 1}` });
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
async function signIn(w) {
  const h = H();
  const n = await adminDispatch({ ...SITE, method: "POST", action: "nonce", body: { wallet: w.address }, headers: h });
  if (n.status !== 200) return n;
  return adminDispatch({ ...SITE, method: "POST", action: "login", body: { nonceToken: n.body.nonceToken, signature: w.sign(n.body.message) }, headers: h });
}
const cookieOf = (l) => String(l.headers["Set-Cookie"]).split(";")[0];
async function admin() {
  const w = wallet(); process.env.ADMIN_WALLETS = w.address;
  const l = await signIn(w);
  assert.equal(l.status, 200);
  const c = cookieOf(l);
  const send = (body, extra = {}) => adminDispatch({ ...SITE, method: "POST", action: "pass-send", body, headers: { ...H(), cookie: c, ...extra } });
  const list = () => adminDispatch({ ...SITE, method: "GET", action: "pass-sends", headers: { ...H(), cookie: c } });
  return { w, c, send, list };
}
const target = () => wallet().address;

beforeEach(async () => {
  _resetMemMarks(); _useMemoryStore(true);
  delete process.env.ADMIN_WALLETS; delete process.env.VERCEL_ENV; delete process.env.DISABLE_PUBLIC_ADMIN;
  await putJSON("passno/backfill-done.json", { at: 1 });
});
afterEach(() => { delete process.env.ADMIN_WALLETS; delete process.env.VERCEL_ENV; });

test("auth: no session -> 401; non-admin wallet refused at login (403, no cookie); forged cookie -> 401; cross-origin POST -> 403", async () => {
  for (const [method, action] of [["POST", "pass-send"], ["GET", "pass-sends"]])
    assert.equal((await adminDispatch({ ...SITE, method, action, body: { wallet: target(), qty: 1 }, headers: H() })).status, 401, action);
  const owner = wallet(); process.env.ADMIN_WALLETS = owner.address;
  const stranger = wallet();
  const l = await signIn(stranger);
  assert.equal(l.status, 403);
  assert.equal(l.headers, undefined);
  assert.equal((await adminDispatch({ ...SITE, method: "POST", action: "pass-send", body: { wallet: target(), qty: 1 }, headers: { ...H(), cookie: "unknowns_admin=forged.token" } })).status, 401);
  const a = await admin();
  const x = await a.send({ wallet: target(), qty: 1 }, { origin: "https://evil.example" });
  assert.equal(x.status, 403);
  assert.equal(await hasCounter("passes-reserved"), false, "nothing reserved by refused calls");
});

test("send: passes land on the wallet with source admin + global numbers; play counter untouched; audited; listed", async () => {
  const a = await admin();
  await seedCounter("passes-won", 42);
  const earned = target();
  const e = await awardMintPass(earned, { source: "tickets", playCap: 3000 });
  const to = target();
  const r = await a.send({ wallet: to.toUpperCase().replace("0X", "0x"), qty: 3, note: "Activation: ApeFest booth" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.send.nos, [e.body.passNo + 1, e.body.passNo + 2, e.body.passNo + 3]);
  assert.equal(r.body.sent, 3); assert.equal(r.body.remaining, RESERVED_PASS_CAP - 3);
  assert.equal(await passCount(to), 3);
  for (let n = 1; n <= 3; n++) assert.equal((await getJSON(`passes/${to}/n/${n}.json`)).source, "admin");
  assert.equal(await readCounter("passes-won"), 43, "play counter only moved for the earned pass");
  const audit = (await listJSON("audit/")).map((x) => x.value).filter((v) => v.action === "pass-send");
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor, a.w.address.toLowerCase());
  assert.deepEqual(audit[0].detail?.nos ?? audit[0].nos, r.body.send.nos);
  const l = await a.list();
  assert.equal(l.status, 200);
  assert.equal(l.body.sent, 3); assert.equal(l.body.cap, 333); assert.equal(l.body.remaining, 330);
  assert.equal(l.body.sends[0].note, "Activation: ApeFest booth");
  assert.equal(l.body.sends[0].wallet, to);
  const rep = await adminDispatch({ ...SITE, method: "GET", action: "pass-report", headers: { ...H(), cookie: a.c } });
  assert.equal(rep.body.playWon.reservedSent, 3);
  assert.ok(rep.body.passes.filter((p) => p.source === "admin").every((p) => p.flags.includes("admin send (reserved)")));
});

test("admin sends skip the hidden per-wallet cap; play grants to that wallet still stop at the cap", async () => {
  const a = await admin();
  await seedCounter("passes-won", 0);
  const to = target();
  for (let i = 0; i < MAX_MINT_PASSES_PER_WALLET; i++) await awardMintPass(to, { source: "tickets" });
  assert.equal(await passCount(to), MAX_MINT_PASSES_PER_WALLET);
  const r = await a.send({ wallet: to, qty: 2, note: "collab" });
  assert.equal(r.status, 200);
  assert.equal(await passCount(to), MAX_MINT_PASSES_PER_WALLET + 2);
  assert.equal(r.body.send.nos.length, 2);
  const p = await awardMintPass(to, { source: "tickets" });
  assert.equal(p.body.awarded, false); assert.equal(p.body.alreadyMaxed, true);
});

test("validation: address, quantity 1..remaining, request id", async () => {
  const a = await admin();
  for (const body of [{ wallet: "0x123", qty: 1 }, { wallet: target(), qty: 0 }, { wallet: target(), qty: 1.5 }, { wallet: target(), qty: 334 }, { wallet: target(), qty: "abc" }, { wallet: target(), qty: 1, requestId: "x" }])
    assert.equal((await a.send(body)).status, 400, JSON.stringify(body));
  await seedCounter("passes-reserved", 330);
  const over = await a.send({ wallet: target(), qty: 4 });
  assert.equal(over.status, 409); assert.equal(over.body.remaining, 3);
  assert.equal(await readCounter("passes-reserved"), 330, "a refused send reserves nothing");
});

test("boundary race at 333: 12 concurrent sends of 1 with 3 left -> exactly 3; counter 333; passes on record match", async () => {
  const a = await admin();
  await seedCounter("passes-reserved", 330);
  const ws = Array.from({ length: 12 }, target);
  const rs = await Promise.all(ws.map((w, i) => a.send({ wallet: w, qty: 1, note: `race ${i}` })));
  assert.equal(rs.filter((r) => r.status === 200).length, 3);
  assert.equal(rs.filter((r) => r.status === 409).length, 9);
  assert.equal(await readCounter("passes-reserved"), RESERVED_PASS_CAP);
  let held = 0; for (const w of ws) held += await passCount(w);
  assert.equal(held, 3);
  const nos = rs.filter((r) => r.status === 200).flatMap((r) => r.body.send.nos);
  assert.equal(new Set(nos).size, 3, "distinct global numbers");
  assert.equal((await a.send({ wallet: target(), qty: 1 })).status, 409);
});

test("boundary race with quantities: 5 concurrent sends of 2 with 5 left -> exactly 2 sends (4 passes), then 1 more fits", async () => {
  const a = await admin();
  await seedCounter("passes-reserved", 328);
  const ws = Array.from({ length: 5 }, target);
  const rs = await Promise.all(ws.map((w) => a.send({ wallet: w, qty: 2 })));
  assert.equal(rs.filter((r) => r.status === 200).length, 2);
  assert.equal(await readCounter("passes-reserved"), 332);
  assert.equal((await a.send({ wallet: target(), qty: 2 })).status, 409);
  assert.equal((await a.send({ wallet: target(), qty: 1 })).status, 200);
  assert.equal(await readCounter("passes-reserved"), 333);
});

test("same request id twice (double click / retry): one send only", async () => {
  const a = await admin();
  const to = target();
  const [r1, r2] = await Promise.all([a.send({ wallet: to, qty: 2, requestId: "req-abcdef12" }), a.send({ wallet: to, qty: 2, requestId: "req-abcdef12" })]);
  assert.ok([r1.status, r2.status].includes(200));
  const r3 = await a.send({ wallet: to, qty: 2, requestId: "req-abcdef12" });
  assert.equal(r3.status, 200); assert.equal(r3.body.idempotent, true);
  assert.equal(await passCount(to), 2);
  assert.equal(await readCounter("passes-reserved"), 2);
});

test("counter seeds once from admin passes already on record", async () => {
  const a = await admin();
  const w = target();
  await putJSON(`passes/${w}.json`, { wallet: w, count: 2 });
  await putJSON(`passes/${w}/n/1.json`, { wallet: w, n: 1, no: 1, source: "admin" });
  await putJSON(`passes/${w}/n/2.json`, { wallet: w, n: 2, no: 2, source: "tickets" });
  const l = await a.list();
  assert.equal(l.body.sent, 1); assert.equal(l.body.remaining, 332);
});
