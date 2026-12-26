process.env.GATE_MODE = "off"; // legacy mechanics under test; the play gate has its own suite (gate.test.mjs)
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { _useMemoryStore } from "./admin-store.mjs";
import {
  CREDIT_TRANSFER_WARNING,
  MAX_MINT_PASSES_PER_WALLET,
  PASS_MAX_MESSAGE,
  awardMintPass,
  awardRoute,
  creditBalance,
  listTransfers,
  passCount,
  passesStatus,
  transferCredits,
  transferMessage,
  transferSignMessage,
  walletLedger,
  lastPassNo,
} from "./passes-core.mjs";
import { parseVip } from "./vip-card.mjs";
import { recoverSigner } from "./holders-core.mjs";

const T0 = Date.UTC(2026, 10, 10, 17, 30, 0);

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

beforeEach(() => {
  _useMemoryStore(true);
  delete process.env.PAY_MODE;
  delete process.env.VERCEL_ENV;
});

test("passes 1-32 award silently; the 33rd (hidden cap) returns the max message; 34th is blocked", async () => {
  const w = wallet();
  assert.equal(MAX_MINT_PASSES_PER_WALLET, 33);
  for (let i = 1; i <= 32; i++) {
    const r = await awardMintPass(w.address, { now: T0 + i });
    assert.equal(r.status, 200);
    assert.equal(r.body.awarded, true);
    assert.equal(r.body.justMaxed, false);
    assert.equal(r.body.mintPasses, i);
    assert.equal(r.body.message, undefined);
  }
  const tenth = await awardMintPass(w.address, { now: T0 + 33 });
  assert.equal(tenth.body.awarded, true);
  assert.equal(tenth.body.justMaxed, true);
  assert.equal(tenth.body.mintPasses, 33);
  assert.equal(tenth.body.message, PASS_MAX_MESSAGE);
  assert.doesNotMatch(tenth.body.message, /\d/, "the max message never names the cap");
  const eleventh = await awardMintPass(w.address, { now: T0 + 34 });
  assert.equal(eleventh.body.awarded, false);
  assert.equal(eleventh.body.alreadyMaxed, true);
  assert.equal(eleventh.body.justMaxed, false);
  assert.equal(eleventh.body.message, undefined);
  assert.equal(await passCount(w.address), 33);
  const later = await awardMintPass(w.address, { now: T0 + 35 });
  assert.equal(later.body.awarded, false);
  assert.equal(await passCount(w.address), MAX_MINT_PASSES_PER_WALLET);
});

test("preview award HTTP is blocked in live / production", async () => {
  const w = wallet();
  process.env.PAY_MODE = "live";
  const live = await awardRoute({ wallet: w.address }, T0);
  assert.equal(live.status, 403);
  delete process.env.PAY_MODE;
  process.env.VERCEL_ENV = "production";
  const prod = await awardRoute({ wallet: w.address }, T0);
  assert.equal(prod.status, 403);
  delete process.env.VERCEL_ENV;
  const preview = await awardRoute({ wallet: w.address }, T0);
  assert.equal(preview.status, 200);
  assert.equal(preview.body.awarded, true);
});

test("signed leftover transfer moves credits; self and unsigned-live are blocked; double submit is idempotent", async () => {
  const from = wallet();
  const to = wallet();
  process.env.PAY_MODE = "live";
  for (let i = 0; i < MAX_MINT_PASSES_PER_WALLET; i++) await awardMintPass(from.address, { now: T0 + i });

  const noCap = wallet();
  const earlyMsg = transferSignMessage({ wallet: noCap.address, to: to.address, credits: 3 }, { now: T0 });
  const earlySig = noCap.sign(earlyMsg.body.message);
  const early = await transferCredits({ wallet: noCap.address, to: to.address, credits: 3, issuedAt: T0, signature: earlySig }, { now: T0 });
  assert.equal(early.status, 403);

  const self = await transferCredits({ wallet: from.address, to: from.address, credits: 4, issuedAt: T0 }, { now: T0 });
  assert.equal(self.status, 400);
  assert.match(self.body.error, /same wallet/i);

  const badAddr = await transferSignMessage({ wallet: from.address, to: "0xnope", credits: 4 }, { now: T0 });
  assert.equal(badAddr.status, 400);

  const unsigned = await transferCredits({ wallet: from.address, to: to.address, credits: 7, issuedAt: T0 }, { now: T0 });
  assert.equal(unsigned.status, 400);
  assert.match(unsigned.body.error, /sign/i);

  const msg = transferSignMessage({ wallet: from.address, to: to.address, credits: 7 }, { now: T0 });
  assert.equal(msg.status, 200);
  assert.match(msg.body.message, new RegExp(`To: ${to.address.toLowerCase()}`));
  assert.match(msg.body.message, /Credits: 7/);
  assert.equal(msg.body.warning, CREDIT_TRANSFER_WARNING);
  const sig = from.sign(msg.body.message);
  assert.equal(recoverSigner(msg.body.message, sig).toLowerCase(), from.address.toLowerCase());

  const wrong = to.sign(msg.body.message);
  const badSig = await transferCredits({ wallet: from.address, to: to.address, credits: 7, issuedAt: T0, signature: wrong }, { now: T0 });
  assert.equal(badSig.status, 403);

  const first = await transferCredits({ wallet: from.address, to: to.address, credits: 7, issuedAt: T0, signature: sig }, { now: T0 });
  assert.equal(first.status, 200);
  assert.equal(first.body.ok, true);
  assert.equal(first.body.idempotent, false);
  assert.equal(first.body.transfer.credits, 7);
  assert.equal(first.body.transfer.from, from.address.toLowerCase());
  assert.equal(first.body.transfer.to, to.address.toLowerCase());
  assert.equal(await creditBalance(from.address), -7);
  assert.equal(await creditBalance(to.address), 7);

  const again = await transferCredits({ wallet: from.address, to: to.address, credits: 7, issuedAt: T0, signature: sig }, { now: T0 + 1000 });
  assert.equal(again.status, 200);
  assert.equal(again.body.idempotent, true);
  assert.equal(again.body.transfer.id, first.body.transfer.id);
  assert.equal(await creditBalance(to.address), 7);

  const otherTo = wallet();
  const msg2 = transferSignMessage({ wallet: from.address, to: otherTo.address, credits: 3 }, { now: T0 + 5000 });
  const second = await transferCredits({ wallet: from.address, to: otherTo.address, credits: 3, issuedAt: T0 + 5000, signature: from.sign(msg2.body.message) }, { now: T0 + 5000 });
  assert.equal(second.status, 409);
  assert.equal(await creditBalance(to.address), 7);
  assert.equal(await creditBalance(otherTo.address), 0);

  const listed = await listTransfers();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, first.body.transfer.id);

  const st = await passesStatus({ wallet: to.address });
  assert.equal(st.body.incoming.length, 1);
  assert.equal(st.body.incoming[0].credits, 7);
  const src = await walletLedger(from.address);
  assert.equal(src.leftoverTransferred, true);
  assert.equal(src.outgoing[0].credits, 7);
});

test("preview (no signature) transfer still moves credits when a wallet is already at the cap", async () => {
  const from = wallet();
  const to = wallet();
  for (let i = 0; i < MAX_MINT_PASSES_PER_WALLET; i++) await awardMintPass(from.address, { now: T0 + i });
  const r = await transferCredits({ wallet: from.address, to: to.address, credits: 5, issuedAt: T0 }, { now: T0 });
  assert.equal(r.status, 200);
  assert.equal(r.body.transfer.credits, 5);
  assert.equal(await creditBalance(to.address), 5);
  const again = await transferCredits({ wallet: from.address, to: to.address, credits: 5, issuedAt: T0 }, { now: T0 });
  assert.equal(again.body.idempotent, true);
  assert.equal(await creditBalance(to.address), 5);
});

test("transfer message includes destination and amount; warning text is exact", () => {
  const msg = transferMessage({ wallet: "0x" + "11".repeat(20), to: "0x" + "22".repeat(20), credits: 4, issuedAt: 1 });
  assert.match(msg, /To: 0x2222222222222222222222222222222222222222/);
  assert.match(msg, /Credits: 4/);
  assert.equal(CREDIT_TRANSFER_WARNING, "Make sure this is the correct address. Credits are not refundable.");
  assert.equal(PASS_MAX_MESSAGE, "You've maxed out: this wallet holds the most Mint Passes it can. Keep playing for the leaderboard.");
});

import { dispatchSignal } from "./routes.mjs";

test("HTTP routes: 33rd pass message, 34th blocked, leftover transfer logged for admin", async () => {
  // 33 award calls from one wallet would trip the award rate limit (12/h); this test is about the cap, not the limiter
  const prevRl = process.env.RATE_LIMITS;
  process.env.RATE_LIMITS = "off";
  try {
  const from = wallet();
  const to = wallet();
  const q = (wallet) => ({ get: (k) => (k === "wallet" ? wallet : null) });
  for (let i = 0; i < 32; i++) {
    const r = await dispatchSignal({ method: "POST", pathname: "/api/arcade/award-pass", query: q(), body: { wallet: from.address }, host: "127.0.0.1", origin: "" });
    assert.equal(r.body.awarded, true);
    assert.equal(r.body.justMaxed, false);
  }
  const tenth = await dispatchSignal({ method: "POST", pathname: "/api/arcade/award-pass", query: q(), body: { wallet: from.address }, host: "127.0.0.1", origin: "" });
  assert.equal(tenth.body.justMaxed, true);
  assert.equal(tenth.body.message, PASS_MAX_MESSAGE);
  const eleventh = await dispatchSignal({ method: "POST", pathname: "/api/arcade/award-pass", query: q(), body: { wallet: from.address }, host: "127.0.0.1", origin: "" });
  assert.equal(eleventh.body.awarded, false);
  assert.equal(eleventh.body.alreadyMaxed, true);
  const moved = await dispatchSignal({
    method: "POST",
    pathname: "/api/arcade/transfer",
    query: q(),
    body: { wallet: from.address, to: to.address, credits: 4, issuedAt: T0 },
    host: "127.0.0.1",
    origin: "",
  });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.transfer.credits, 4);
  process.env.ADMIN_API_KEY = "test-admin-key-for-passes-list-32";
  const listed = await dispatchSignal({
    method: "GET",
    pathname: "/api/admin/transfers",
    query: { get: (k) => (k === "limit" ? "200" : null) },
    body: {},
    host: "127.0.0.1",
    origin: "",
    headers: { "x-admin-key": "test-admin-key-for-passes-list-32" },
  });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.transfers.length, 1);
  assert.equal(listed.body.transfers[0].to, to.address.toLowerCase());
  const dest = await dispatchSignal({ method: "GET", pathname: "/api/arcade/wallet", query: q(to.address), body: {}, host: "127.0.0.1", origin: "" });
  assert.equal(dest.body.incoming[0].credits, 4);
  } finally {
    if (prevRl === undefined) delete process.env.RATE_LIMITS;
    else process.env.RATE_LIMITS = prevRl;
  }
});

test("Mint Pass numbers: global, server-assigned, counting up; a wallet shows its latest number", async () => {
  const a = wallet().address;
  const b = wallet().address;
  assert.equal(await lastPassNo(a), 0);
  const r1 = await awardMintPass(a, { source: "tickets", now: T0 });
  const r2 = await awardMintPass(b, { source: "tickets", now: T0 + 1 });
  const r3 = await awardMintPass(a, { source: "tickets", now: T0 + 2 });
  const nos = [r1.body.passNo, r2.body.passNo, r3.body.passNo];
  assert.ok(nos.every((n) => Number.isInteger(n) && n > 0));
  assert.deepEqual(nos, [nos[0], nos[0] + 1, nos[0] + 2], "one shared counter across wallets, +1 per granted pass");
  assert.equal(await lastPassNo(a), nos[2], "multiple passes: the latest number wins");
  assert.equal(await lastPassNo(b), nos[1]);
  assert.equal((await walletLedger(a)).passNo, nos[2]);
  assert.equal((await passesStatus({ wallet: a })).body.passNo, nos[2]);
});

test("share card payload carries the pass number; no number = no engraving", () => {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  assert.equal(parseVip(`x.${enc({ t: "roller", n: "A", h: "@a", c: 2, no: "1", p: 7 })}`).pass, 7);
  assert.equal(parseVip(`x.${enc({ t: "roller", n: "A", h: "@a", c: 2, no: "1" })}`).pass, 0);
  assert.equal(parseVip(`x.${enc({ t: "guest", n: "A", h: "", c: 0, no: "1", p: "nope" })}`).pass, 0);
});
