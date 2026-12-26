// Play gate, server credit ledger, rate limits and Mint Pass vouchers.
import test from "node:test";
import assert from "node:assert/strict";
import { keccak_256 } from "@noble/hashes/sha3";
import { secp256k1 } from "@noble/curves/secp256k1";
import { _useMemoryStore } from "./admin-store.mjs";
import { _resetMemMarks } from "./run-store.mjs";
import { _setGateFetch, bindX, gateLogin, gateLogout, gateMe, gateNonce, gateStatus, requirePlayer, shortWallet, xCallback, xDisconnect, xEligible, xMoveConfirm, xMovesOf, xReasonText, xStart, xStatus, siweMessage, checksum } from "./gate-core.mjs";
import { creditBalanceOf, ledgerCredit, ledgerDebit, ledgerMove } from "./ledger-core.mjs";
import { awardMintPass } from "./passes-core.mjs";
import { redeemPass, voucherDigest, addressOf } from "./voucher-core.mjs";
import { rateLimit } from "./ratelimit.mjs";
import { dispatchSignal } from "./routes.mjs";
import { GATE } from "../../shared/gate-config.mjs";

delete process.env.GATE_MODE;
delete process.env.VERCEL_ENV;
delete process.env.PAY_MODE;
_useMemoryStore(true);

const KEY = "0x" + "11".repeat(32);
const KEY2 = "0x" + "22".repeat(32);
const W = addressOf(KEY);
const W2 = addressOf(KEY2);
const DAY = 86_400_000;
const NOW = Date.now();

function personalSign(message, key) {
  const msg = new TextEncoder().encode(message);
  const prefix = new TextEncoder().encode(`\x19Ethereum Signed Message:\n${msg.length}`);
  const hash = keccak_256(new Uint8Array([...prefix, ...msg]));
  const sig = secp256k1.sign(hash, key.slice(2));
  return "0x" + sig.toCompactHex() + (27 + sig.recovery).toString(16);
}

/** Mock for RPC + Turnstile + X. chain: { [wallet]: { aliens, txCount, txAtCutoff } } */
function mockNet({ chain = {}, turnstileOk = true, xUser = null, calls = [] } = {}) {
  return async (url, init = {}) => {
    calls.push(String(url));
    const json = (o) => ({ ok: true, json: async () => o });
    if (String(url).includes("turnstile")) return json({ success: turnstileOk });
    if (String(url).includes("oauth2/token")) return json({ access_token: "tok" });
    if (String(url).includes("users/me")) return json({ data: xUser });
    const req = JSON.parse(init.body);
    const [p0, p1] = req.params || [];
    const who = (req.method === "eth_call" ? "0x" + p0.data.slice(-40) : String(p0)).toLowerCase();
    const c = chain[who] || { aliens: 0, txCount: 0, txAtCutoff: 0 };
    if (req.method === "eth_call") return json({ result: "0x" + c.aliens.toString(16) });
    if (req.method === "eth_blockNumber") return json({ result: "0x" + (1000).toString(16) });
    if (req.method === "eth_getBlockByNumber") {
      const n = parseInt(p0, 16);
      return json({ result: { timestamp: "0x" + Math.floor((NOW - (1000 - n) * 3_600_000) / 1000).toString(16) } }); // 1 block per hour
    }
    if (req.method === "eth_getTransactionCount") return json({ result: "0x" + (p1 === "latest" ? c.txCount : c.txAtCutoff).toString(16) });
    throw new Error("unexpected " + req.method);
  };
}

async function login(key, { chain, turnstileOk = true, device = "dev-1", ip = "1.1.1.1" } = {}) {
  const wallet = addressOf(key);
  const headers = { "x-forwarded-for": ip, "x-device-id": device };
  const n = await gateNonce({ wallet }, { now: NOW, origin: "https://preview.test", host: "preview.test", headers });
  assert.equal(n.status, 200);
  const signature = personalSign(n.body.message, key);
  return gateLogin({ nonceToken: n.body.nonceToken, signature, turnstileToken: "XXXX.DUMMY.TOKEN.XXXX" }, { now: NOW, headers, fetchImpl: mockNet({ chain, turnstileOk }) });
}

function reset() {
  _useMemoryStore(true);
  _resetMemMarks();
  delete process.env.X_CLIENT_ID;
  delete process.env.X_CLIENT_SECRET;
  delete process.env.GATE_X_PREVIEW_BYPASS;
}

const goodX = { id: "42", username: "realplayer", created_at: new Date(NOW - 400 * DAY).toISOString(), public_metrics: { followers_count: 300 }, profile_image_url: "https://pbs.twimg.com/profile_images/1/me.jpg" };

test("config: every threshold lives in shared/gate-config.mjs", () => {
  assert.equal(GATE.x.minAccountAgeDays, 30);
  assert.equal(GATE.x.minFollowers, 25);
  assert.equal(GATE.x.rejectDefaultAvatar, true);
  assert.equal(GATE.wallet.minTx, 5);
  assert.equal(GATE.wallet.minFirstTxAgeDays, 7);
  assert.equal(GATE.wallet.alienContract, "0xf32af230cb32db30e81dcc8fc88b88dbe989cae6");
  for (const a of ["start", "claim", "award", "transfer"]) assert.ok(GATE.rateLimits[a].wallet && GATE.rateLimits[a].ip && GATE.rateLimits[a].device, a);
  // score / continue ride on a run token from a limited start: per wallet only (fewer Upstash commands per run)
  for (const a of ["score", "continue"]) assert.ok(GATE.rateLimits[a].wallet, a);
});

test("SIWE: EIP-4361 message, signature must match, nonce is single-use, captcha required", async () => {
  reset();
  const msg = siweMessage({ domain: "d.test", origin: "https://d.test", wallet: W, nonce: "abc", issuedAt: NOW, expiresAt: NOW + 1 });
  assert.match(msg, /^d\.test wants you to sign in with your Ethereum account:\n0x[0-9a-fA-F]{40}\n/);
  assert.ok(msg.includes(checksum(W)) && msg.includes("Nonce: abc") && msg.includes("Chain ID: 33139"));
  const chain = { [W]: { aliens: 0, txCount: 9, txAtCutoff: 0 } };
  const ok = await login(KEY, { chain });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.wallet, W);
  assert.ok(ok.body.session);

  // wrong signer
  const headers = { "x-forwarded-for": "2.2.2.2", "x-device-id": "dev-2" };
  const n = await gateNonce({ wallet: W }, { now: NOW, origin: "https://p", host: "p", headers });
  const wrong = await gateLogin({ nonceToken: n.body.nonceToken, signature: personalSign(n.body.message, KEY2), turnstileToken: "t" }, { now: NOW, headers, fetchImpl: mockNet({ chain }) });
  assert.equal(wrong.status, 401);
  // replayed nonce
  const sig = personalSign(n.body.message, KEY);
  const first = await gateLogin({ nonceToken: n.body.nonceToken, signature: sig, turnstileToken: "t" }, { now: NOW, headers, fetchImpl: mockNet({ chain }) });
  assert.equal(first.status, 200);
  const replay = await gateLogin({ nonceToken: n.body.nonceToken, signature: sig, turnstileToken: "t" }, { now: NOW, headers, fetchImpl: mockNet({ chain }) });
  assert.equal(replay.status, 409);
  // expired nonce
  const late = await gateLogin({ nonceToken: n.body.nonceToken, signature: sig, turnstileToken: "t" }, { now: NOW + 11 * 60_000, headers, fetchImpl: mockNet({ chain }) });
  assert.equal(late.status, 401);
  // captcha fails
  const bot = await login(KEY, { chain, turnstileOk: false, device: "dev-3", ip: "3.3.3.3" });
  assert.equal(bot.status, 403);
  assert.equal(bot.body.reason, "captcha");
});

test("X is required: without X keys play is blocked (not faked); preview bypass is labelled bypass, never verified", async () => {
  reset();
  const chain = { [W]: { aliens: 0, txCount: 9, txAtCutoff: 0 } };
  const st = await gateStatus(W, { now: NOW, fetchImpl: mockNet({ chain }) });
  assert.equal(st.x.status, "unconfigured");
  assert.equal(st.canPlay, false);
  process.env.GATE_X_PREVIEW_BYPASS = "1";
  const by = await gateStatus(W, { now: NOW, fetchImpl: mockNet({ chain }) });
  assert.equal(by.x.status, "bypass");
  assert.equal(by.canPlay, true);
  process.env.VERCEL_ENV = "production";
  const prod = await gateStatus(W, { now: NOW, fetchImpl: mockNet({ chain }) });
  assert.equal(prod.x.status, "unconfigured", "bypass is ignored in production");
  delete process.env.VERCEL_ENV;
  process.env.X_CLIENT_ID = "cid";
  const need = await gateStatus(W, { now: NOW, fetchImpl: mockNet({ chain }) });
  assert.equal(need.x.status, "missing", "bypass is off once X keys exist");
  assert.equal(need.canPlay, false);
});

test("X minimums: 30 days, 25 followers, no default avatar", () => {
  assert.equal(xEligible(goodX, GATE.x, NOW).ok, true);
  assert.deepEqual(xEligible({ ...goodX, created_at: new Date(NOW - 10 * DAY).toISOString() }, GATE.x, NOW).reasons, ["x-too-new"]);
  assert.deepEqual(xEligible({ ...goodX, public_metrics: { followers_count: 24 } }, GATE.x, NOW).reasons, ["x-few-followers"]);
  assert.deepEqual(xEligible({ ...goodX, profile_image_url: "https://abs.twimg.com/sticky/default_profile_images/default_profile_normal.png" }, GATE.x, NOW).reasons, ["x-default-avatar"]);
  assert.equal(xEligible({ ...goodX, public_metrics: { followers_count: 25 }, created_at: new Date(NOW - 30 * DAY).toISOString() }, GATE.x, NOW).ok, true);
});

test("one X per wallet and one wallet per X", async () => {
  reset();
  assert.equal((await bindX(W, goodX, NOW)).ok, true);
  assert.equal((await bindX(W, goodX, NOW)).ok, true, "same pair again is fine");
  assert.equal((await bindX(W2, goodX, NOW)).reason, "x-has-other-wallet");
  assert.equal((await bindX(W, { ...goodX, id: "99", username: "alt" }, NOW)).reason, "wallet-has-other-x");
  assert.equal((await bindX(W2, { ...goodX, id: "99", username: "alt" }, NOW)).ok, true);
});

test("X OAuth PKCE: start → callback binds the account; verifier stays server-side; state is single-use", async () => {
  reset();
  process.env.X_CLIENT_ID = "cid";
  process.env.X_CLIENT_SECRET = "csecret";
  const chain = { [W]: { aliens: 0, txCount: 9, txAtCutoff: 0 } };
  const l = await login(KEY, { chain });
  const s = await xStart({ authorization: `Bearer ${l.body.session}` }, {}, { now: NOW, origin: "https://preview.test" });
  assert.equal(s.status, 200);
  const u = new URL(s.body.url);
  assert.equal(u.origin + u.pathname, "https://x.com/i/oauth2/authorize");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("redirect_uri"), "https://preview.test/api/gate/x-callback");
  assert.ok(!s.body.url.includes("verifier"));
  const state = u.searchParams.get("state");
  const calls = [];
  const cb = await xCallback(new URLSearchParams({ state, code: "c0de" }), { now: NOW, origin: "https://preview.test", fetchImpl: mockNet({ xUser: goodX, calls }) });
  assert.equal(cb.status, 200);
  assert.match(cb.html, /x=ok/);
  const again = await xCallback(new URLSearchParams({ state, code: "c0de" }), { now: NOW, origin: "https://preview.test", fetchImpl: mockNet({ xUser: goodX }) });
  assert.match(again.html, /x=fail/);
  const st = await gateStatus(W, { now: NOW, fetchImpl: mockNet({ chain }) });
  assert.equal(st.x.status, "verified");
  assert.equal(st.x.username, "realplayer");
  assert.equal(st.canPlay, true);

  // a too-new X account is refused and not bound
  const l2 = await login(KEY2, { chain: { [W2]: { aliens: 1, txCount: 0, txAtCutoff: 0 } }, device: "d2", ip: "9.9.9.9" });
  const s2 = await xStart({ authorization: `Bearer ${l2.body.session}` }, {}, { now: NOW, origin: "https://preview.test" });
  const st2 = new URL(s2.body.url).searchParams.get("state");
  const young = await xCallback(new URLSearchParams({ state: st2, code: "c" }), { now: NOW, origin: "https://preview.test", fetchImpl: mockNet({ xUser: { ...goodX, id: "7", created_at: new Date(NOW - DAY).toISOString() } }) });
  assert.match(young.html, /x=fail&amp;reason=x-too-new/);
});

test("ApeChain history: 5+ tx OR first tx 7+ days old; Alien holders bypass", async () => {
  reset();
  process.env.GATE_X_PREVIEW_BYPASS = "1";
  const a = (k) => addressOf("0x" + k.repeat(32));
  const fresh = a("33"), old = a("44"), busy = a("55"), holder = a("66"), empty = a("77");
  const chain = {
    [fresh]: { aliens: 0, txCount: 2, txAtCutoff: 0 },
    [old]: { aliens: 0, txCount: 2, txAtCutoff: 1 },
    [busy]: { aliens: 0, txCount: 5, txAtCutoff: 0 },
    [holder]: { aliens: 1, txCount: 0, txAtCutoff: 0 },
    [empty]: { aliens: 0, txCount: 0, txAtCutoff: 0 },
  };
  const f = mockNet({ chain });
  assert.equal((await gateStatus(fresh, { now: NOW, fetchImpl: f })).canPlay, false);
  assert.equal((await gateStatus(old, { now: NOW, fetchImpl: f })).canPlay, true);
  assert.equal((await gateStatus(busy, { now: NOW, fetchImpl: f })).canPlay, true);
  const h = await gateStatus(holder, { now: NOW, fetchImpl: f });
  assert.equal(h.canPlay, true);
  assert.equal(h.history.holder, true);
  assert.equal((await gateStatus(empty, { now: NOW, fetchImpl: f })).blockers[0].code, "wallet-history");
});

test("server credit ledger: credit once per ref, never below zero, concurrent spends cannot double-spend", async () => {
  reset();
  assert.equal((await ledgerCredit(W, 3, { ref: "pay:a" })).balance, 3);
  assert.equal((await ledgerCredit(W, 3, { ref: "pay:a" })).idempotent, true);
  assert.equal(await creditBalanceOf(W), 3);
  const spends = await Promise.all(Array.from({ length: 8 }, (_, i) => ledgerDebit(W, 1, { ref: `s${i}` })));
  assert.equal(spends.filter((x) => x.ok).length, 3);
  assert.equal(await creditBalanceOf(W), 0);
  assert.equal((await ledgerDebit(W, 1, { ref: "z" })).ok, false);
  await ledgerCredit(W, 4, { ref: "pay:b" });
  assert.equal((await ledgerMove(W, W2, 3, { ref: "t1" })).ok, true);
  assert.equal(await creditBalanceOf(W), 1);
  assert.equal(await creditBalanceOf(W2), 3);
  assert.equal((await ledgerMove(W, W2, 5, { ref: "t2" })).ok, false);
});

test("rate limits: per wallet, per IP and per device", async () => {
  reset();
  const [max] = GATE.rateLimits.transfer.wallet;
  for (let i = 0; i < max; i++) assert.equal(await rateLimit("transfer", { wallet: W, ip: `ip${i}`, device: `d${i}` }, NOW), null);
  assert.equal((await rateLimit("transfer", { wallet: W, ip: "fresh", device: "fresh" }, NOW)).status, 429);
  const [ipMax] = GATE.rateLimits.transfer.ip;
  for (let i = 0; i < ipMax; i++) await rateLimit("transfer", { wallet: `0x${String(i).padStart(40, "a")}`, ip: "same-ip", device: `x${i}` }, NOW);
  assert.equal((await rateLimit("transfer", { wallet: W2, ip: "same-ip", device: "new" }, NOW)).status, 429);
  const [devMax] = GATE.rateLimits.transfer.device;
  for (let i = 0; i < devMax; i++) await rateLimit("transfer", { wallet: `0x${String(i).padStart(40, "b")}`, ip: `q${i}`, device: "same-dev" }, NOW);
  assert.equal((await rateLimit("transfer", { wallet: W2, ip: "other", device: "same-dev" }, NOW)).status, 429);
  assert.equal(await rateLimit("transfer", { wallet: W, ip: "fresh", device: "fresh" }, NOW + 3_600_000), null, "window resets");
});

test("HTTP: /api/arcade/start needs a session, an eligible wallet and a server credit; it spends exactly 1", async () => {
  reset();
  process.env.GATE_X_PREVIEW_BYPASS = "1";
  const chain = { [W]: { aliens: 0, txCount: 9, txAtCutoff: 0 } };
  _setGateFetch(mockNet({ chain }));
  try {
    const headers = { "x-forwarded-for": "5.5.5.5", "x-device-id": "dev-5" };
    const call = (pathname, body, h = headers) => dispatchSignal({ method: "POST", pathname, query: new URLSearchParams(), body, host: "p.test", origin: "https://p.test", headers: h });
    assert.equal((await call("/api/arcade/start", { game: "stack", wallet: W })).status, 401);
    const l = await login(KEY, { chain });
    const auth = { ...headers, authorization: `Bearer ${l.body.session}` };
    const noCredit = await call("/api/arcade/start", { game: "stack", wallet: W }, auth);
    assert.equal(noCredit.status, 402);
    await ledgerCredit(W, 2, { ref: "pay:x" });
    const ok = await call("/api/arcade/start", { game: "stack", wallet: "0x" + "9".repeat(40) }, auth);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.credits, 1);
    const badGame = await call("/api/arcade/start", { game: "nope" }, auth);
    assert.equal(badGame.status, 400);
    assert.equal(await creditBalanceOf(W), 1, "a refused start is refunded");
    // client-claimed wallet is ignored: the run belongs to the signed-in wallet
    const die = await call("/api/arcade/end", { token: ok.body.token, inputs: [], endTick: 0 });
    assert.equal(die.status, 401, "score submit needs the session too");
  } finally {
    _setGateFetch(null);
  }
});

test("HTTP: preview purchase credits the server ledger; continue payments stay one-time receipts", async () => {
  reset();
  const { payQuote } = await import("./pay-core.mjs");
  const chain = { [W]: { aliens: 0, txCount: 9, txAtCutoff: 0 } };
  const l = await login(KEY, { chain });
  const auth = { authorization: `Bearer ${l.body.session}` };
  const call = (pathname, body, headers = auth) => dispatchSignal({ method: "POST", pathname, query: new URLSearchParams(), body, host: "p", origin: "https://p", headers });
  const fake = async (url) => ({ ok: true, json: async () => (String(url).includes("coinbase") ? { data: { amount: "0.5" } } : String(url).includes("coingecko") ? { apecoin: { usd: 0.5 } } : { result: { APEUSD: { c: ["0.5"] } } }) });
  const q = await payQuote({ asset: "ape-apechain", credits: 4, wallet: W }, { fetchImpl: fake });
  assert.equal(q.status, 200);
  // payments are tied to the signed-in wallet: no session → 401, another wallet → 403
  assert.equal((await call("/api/pay/verify", { quoteToken: q.body.quoteToken, wallet: W, txHash: "preview" }, {})).status, 401);
  assert.equal((await call("/api/pay/quote", { asset: "ape-apechain", credits: 1, wallet: W }, {})).status, 401);
  assert.equal((await call("/api/pay/verify", { quoteToken: q.body.quoteToken, wallet: "0x" + "7".repeat(40), txHash: "preview" })).status, 403);
  assert.equal((await call("/api/pay/quote", { asset: "ape-apechain", credits: 1, wallet: "0x" + "7".repeat(40) })).status, 403);
  const v = await call("/api/pay/verify", { quoteToken: q.body.quoteToken, wallet: W, txHash: "preview" });
  assert.equal(v.status, 200);
  assert.equal(v.body.ledgerBalance, 4);
  const qc = await payQuote({ asset: "ape-apechain", credits: 1, wallet: W, purpose: "continue" }, { fetchImpl: fake });
  const vc = await call("/api/pay/verify", { quoteToken: qc.body.quoteToken, wallet: W, txHash: "preview" });
  assert.equal(vc.status, 200);
  assert.equal(vc.body.ledgerBalance, undefined);
  assert.equal(await creditBalanceOf(W), 4);
});

test("requirePlayer: award / claim / transfer need the signed-in wallet", async () => {
  reset();
  process.env.GATE_X_PREVIEW_BYPASS = "1";
  const r = await requirePlayer("award", { headers: {}, body: { wallet: W } });
  assert.equal(r.ok, false);
  assert.equal(r.res.status, 401);
});

test("off-chain mode: redeem burns 1 ledger pass, signs a voucher with a unique nonce; no pass → 403", async () => {
  reset();
  delete process.env.PASS_MODE;
  for (let i = 0; i < 2; i++) await awardMintPass(W, { now: NOW });
  const a = await redeemPass(W, { now: NOW });
  assert.equal(a.status, 200);
  assert.equal(a.body.mode, "offchain");
  assert.equal(a.body.mintPassesLeft, 1);
  const b = await redeemPass(W, { now: NOW });
  assert.notEqual(a.body.voucher.nonce, b.body.voucher.nonce);
  assert.equal((await redeemPass(W, { now: NOW })).status, 403);
  // the voucher recovers to the signer
  const v = a.body.voucher;
  const d = voucherDigest({ chainId: v.chainId, contract: v.contract, to: v.to, quantity: 1, nonce: BigInt(v.nonce), deadline: v.deadline });
  const sig = v.signature.slice(2);
  const rec = secp256k1.Signature.fromCompact(sig.slice(0, 128)).addRecoveryBit(parseInt(sig.slice(128), 16) - 27).recoverPublicKey(d).toRawBytes(false).slice(1);
  assert.equal("0x" + Buffer.from(keccak_256(rec).slice(12)).toString("hex"), v.signer);
  // burning does not reopen the hidden 33 cap
  for (let i = 0; i < 35; i++) await awardMintPass(W, { now: NOW });
  const st = await awardMintPass(W, { now: NOW });
  assert.equal(st.body.awarded, false);
  assert.equal(st.body.mintPasses, 33);
});

test("on-chain mode: server never burns or signs; the mint contract burns the soulbound pass", async () => {
  reset();
  process.env.PASS_MODE = "onchain";
  await awardMintPass(W, { now: NOW });
  const r = await redeemPass(W, { now: NOW });
  assert.equal(r.body.mode, "onchain");
  assert.equal(r.body.burned, false);
  assert.equal(r.body.voucher, undefined);
  delete process.env.PASS_MODE;
});

test("voucher digest matches TheUnknowns.voucherDigest (forge parity value)", () => {
  const d = voucherDigest({ chainId: 31337, contract: "0x00000000000000000000000000000000000c0de1", to: "0x1111111111111111111111111111111111111111", quantity: 2, nonce: 42n, deadline: 1_900_000_000 });
  assert.equal("0x" + Buffer.from(d).toString("hex"), "0x9e15b073277506c26cb05f38369813f7e7a9cf03efddcfc585ed863e944bc358");
});

test("production: no preview voucher key, no test captcha keys", async () => {
  reset();
  process.env.VERCEL_ENV = "production";
  try {
    const { voucherSigner } = await import("./voucher-core.mjs");
    const { turnstileKeys } = await import("./gate-core.mjs");
    assert.equal(voucherSigner(), null);
    assert.equal(turnstileKeys().secret, "");
  } finally {
    delete process.env.VERCEL_ENV;
  }
});

test("X callback rejects a missing or unknown state and never talks to X", async () => {
  reset();
  process.env.X_CLIENT_ID = "cid";
  process.env.X_CLIENT_SECRET = "csecret";
  const calls = [];
  const missing = await xCallback(new URLSearchParams({ code: "c0de" }), { now: NOW, origin: "https://preview.test", fetchImpl: mockNet({ xUser: goodX, calls }) });
  assert.equal(missing.status, 200);
  assert.match(missing.html, /x=fail/);
  assert.match(missing.html, /reason=state/);
  const bad = await xCallback(new URLSearchParams({ state: "no-such-state", code: "c0de" }), { now: NOW, origin: "https://preview.test", fetchImpl: mockNet({ xUser: goodX, calls }) });
  assert.equal(bad.status, 200);
  assert.match(bad.html, /x=fail/);
  assert.match(bad.html, /reason=expired/);
  assert.equal(calls.length, 0, "a bad state must not hit the token endpoint");
});

test("X token exchange uses confidential-client Basic auth and PKCE", async () => {
  reset();
  process.env.X_CLIENT_ID = "cid";
  process.env.X_CLIENT_SECRET = "csecret";
  const chain = { [W]: { aliens: 0, txCount: 9, txAtCutoff: 0 } };
  const l = await login(KEY, { chain });
  const s = await xStart({ authorization: `Bearer ${l.body.session}` }, {}, { now: NOW, origin: "https://preview.test" });
  const state = new URL(s.body.url).searchParams.get("state");
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    seen.push({ url: String(url), hasAuth: !!(init.headers && init.headers.authorization), body: String(init.body || "") });
    const json = (o) => ({ ok: true, json: async () => o });
    if (String(url).includes("oauth2/token")) {
      const auth = init.headers.authorization || "";
      assert.match(auth, /^Basic /);
      const decoded = Buffer.from(auth.slice(6), "base64").toString();
      assert.equal(decoded.split(":")[0], "cid");
      assert.equal(decoded.split(":").slice(1).join(":").length, "csecret".length);
      assert.match(String(init.body), /code_verifier=/);
      assert.match(String(init.body), /grant_type=authorization_code/);
      return json({ access_token: "tok" });
    }
    if (String(url).includes("users/me")) return json({ data: goodX });
    throw new Error("unexpected " + url);
  };
  const cb = await xCallback(new URLSearchParams({ state, code: "c0de" }), { now: NOW, origin: "https://preview.test", fetchImpl });
  assert.equal(cb.status, 200);
  assert.match(cb.html, /x=ok/);
  assert.equal(seen.filter((x) => x.url.includes("oauth2/token")).length, 1);
});

test("quote limits allow a burst of continue / insert-coin quotes", async () => {
  const Wq = "0xabc0000000000000000000000000000000000339";
  const t0 = NOW + 86_400_000;
  for (let i = 0; i < 40; i++) {
    assert.equal(await rateLimit("quote", { wallet: Wq, ip: "203.0.113.9", device: "fold-test" }, t0 + i), null, "quote " + i);
  }
  assert.equal(await rateLimit("continue", { wallet: Wq, ip: "203.0.113.9", device: "fold-test" }, t0), null);
});

test("X in another browser: callback finishes server-side, the original tab polls x-status; disconnect + logout", async () => {
  reset();
  process.env.X_CLIENT_ID = "cid";
  process.env.X_CLIENT_SECRET = "csecret";
  const chain = { [W]: { aliens: 0, txCount: 9, txAtCutoff: 0 }, [W2]: { aliens: 1, txCount: 0, txAtCutoff: 0 } };
  _setGateFetch(mockNet({ chain }));
  const l = await login(KEY, { chain });
  const auth = { authorization: `Bearer ${l.body.session}` };
  const s = await xStart(auth, {}, { now: NOW, origin: "https://preview.test" });
  assert.equal(s.status, 200);
  assert.ok(s.body.state && s.body.expiresAt > NOW);
  assert.equal(new URL(s.body.url).searchParams.get("state"), s.body.state);
  const q = new URLSearchParams({ state: s.body.state });
  assert.equal((await xStatus(auth, { state: s.body.state }, null, { now: NOW })).body.state, "pending");
  // the callback arrives with NO session / cookie at all (X app's in-app browser)
  const cb = await xCallback(new URLSearchParams({ state: s.body.state, code: "c0de" }), { now: NOW, origin: "https://preview.test", fetchImpl: mockNet({ xUser: goodX, chain }) });
  assert.equal(cb.status, 200);
  assert.match(cb.html, /X connected/);
  assert.match(cb.html, /return|Go back/i);
  assert.match(cb.html, /unknowns-x-tab/); // same-tab detection → straight back to the arcade
  const polled = await xStatus(auth, { state: s.body.state }, null, { now: NOW, fetchImpl: mockNet({ chain }) });
  assert.equal(polled.body.state, "ok");
  assert.equal(polled.body.username, "realplayer");
  assert.equal(polled.body.x.status, "verified");
  // another wallet cannot read this result
  const l2 = await login(KEY2, { chain, device: "d2", ip: "9.9.9.9" });
  const auth2 = { authorization: `Bearer ${l2.body.session}` };
  assert.equal((await xStatus(auth2, { state: s.body.state }, q, { now: NOW })).status, 403);
  // Disconnect X: both sides are freed. Re-linking to the same wallet is not a move.
  const d = await xDisconnect(auth, {}, { now: NOW, fetchImpl: mockNet({ chain }) });
  assert.equal(d.status, 200);
  assert.equal(d.body.removed, true);
  assert.equal(d.body.x.status, "missing");
  assert.equal((await bindX(W, goodX, NOW)).ok, true);
  assert.equal((await xMovesOf(goodX.id)).moves, 0);
  // Disconnect wallet: the session is revoked on the server
  assert.equal((await gateLogout(auth, {}, { now: NOW })).status, 200);
  assert.equal((await gateMe(auth, {}, { now: NOW, fetchImpl: mockNet({ chain }) })).status, 401);
  assert.equal((await xStart(auth, {}, { now: NOW, origin: "https://preview.test" })).status, 401);
  assert.equal((await requirePlayer("start", { headers: auth, now: NOW, fetchImpl: mockNet({ chain }) })).ok, false);
  // the other wallet's session is untouched
  assert.equal((await gateMe(auth2, {}, { now: NOW, fetchImpl: mockNet({ chain }) })).status, 200);
  _setGateFetch(null);
});

test("X callback with a revoked session or denied consent shows a clear failure page", async () => {
  reset();
  process.env.X_CLIENT_ID = "cid";
  const chain = { [W]: { aliens: 0, txCount: 9, txAtCutoff: 0 } };
  const l = await login(KEY, { chain });
  const auth = { authorization: `Bearer ${l.body.session}` };
  const s = await xStart(auth, {}, { now: NOW, origin: "https://preview.test" });
  const denied = await xCallback(new URLSearchParams({ state: s.body.state, error: "access_denied" }), { now: NOW, origin: "https://preview.test", fetchImpl: mockNet({ xUser: goodX, chain }) });
  assert.match(denied.html, /cancelled/);
  assert.equal((await xStatus(auth, { state: s.body.state }, null, { now: NOW })).body.state, "fail");
  const s2 = await xStart(auth, {}, { now: NOW, origin: "https://preview.test" });
  await gateLogout(auth, {}, { now: NOW });
  const late = await xCallback(new URLSearchParams({ state: s2.body.state, code: "c" }), { now: NOW, origin: "https://preview.test", fetchImpl: mockNet({ xUser: goodX, chain }) });
  assert.match(late.html, /signed out/);
});

test("rule: buying coins needs only a wallet session; starting a run needs wallet + X", async () => {
  reset();
  process.env.X_CLIENT_ID = "cid";
  process.env.X_CLIENT_SECRET = "csecret";
  const chain = { [W]: { aliens: 0, txCount: 9, txAtCutoff: 0 } };
  _setGateFetch(mockNet({ chain }));
  try {
    const { payQuote } = await import("./pay-core.mjs");
    const l = await login(KEY, { chain });
    assert.equal(l.status, 200, "wallet-only sign-in works without X");
    const headers = { "x-forwarded-for": "6.6.6.6", "x-device-id": "dev-6", authorization: `Bearer ${l.body.session}` };
    const call = (pathname, body) => dispatchSignal({ method: "POST", pathname, query: new URLSearchParams(), body, host: "p.test", origin: "https://p.test", headers });
    const fake = async (url) => ({ ok: true, json: async () => (String(url).includes("coinbase") ? { data: { amount: "0.5" } } : String(url).includes("coingecko") ? { apecoin: { usd: 0.5 } } : { result: { APEUSD: { c: ["0.5"] } } }) });
    const q = await payQuote({ asset: "ape-apechain", credits: 2, wallet: W }, { fetchImpl: fake });
    const v = await call("/api/pay/verify", { quoteToken: q.body.quoteToken, wallet: W, txHash: "preview" });
    assert.equal(v.status, 200, "wallet-only can buy");
    assert.equal(await creditBalanceOf(W), 2);
    const blocked = await call("/api/arcade/start", { game: "stack", wallet: W });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.reason, "x");
    assert.match(blocked.body.error, /Connect X to play/);
    assert.equal(await creditBalanceOf(W), 2, "a blocked start spends nothing");
    assert.equal((await bindX(W, goodX, NOW)).ok, true);
    const ok = await call("/api/arcade/start", { game: "stack", wallet: W });
    assert.equal(ok.status, 200, "wallet + X can play");
    assert.equal(await creditBalanceOf(W), 1);
  } finally {
    _setGateFetch(null);
  }
});


test("shortWallet uses checksum 0x333D…9DBd style", () => {
  assert.equal(shortWallet("0x333D927a7783921Cd5fC0F4A3ce8BFB7f6c19DBd"), "0x333D…9DBd");
});

test("xReasonText: still-bound and already-moved messages are clear", () => {
  const w = "0x333D927a7783921Cd5fC0F4A3ce8BFB7f6c19DBd";
  assert.equal(
    xReasonText("x-has-other-wallet", { otherWallet: w }),
    "This X is already linked to wallet 0x333D…9DBd. Disconnect X there first to move it (you can only move it once).",
  );
  assert.equal(xReasonText("x-moved-already"), "This X already moved to a new wallet once. It can't move again.");
  assert.equal(xReasonText("x-move-confirm"), "You can move your X to this wallet once. Tickets and credits stay on the old wallet.");
});

test("one-time X move: disconnect frees X; first move needs confirm; second move is refused", async () => {
  reset();
  const W3 = "0xabc0000000000000000000000000000000000003";
  assert.equal((await bindX(W, goodX, NOW)).ok, true);
  // still bound: other wallet is blocked with the disconnect-first message
  const blocked = await bindX(W2, goodX, NOW);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "x-has-other-wallet");
  assert.equal(
    xReasonText(blocked.reason, { otherWallet: blocked.otherWallet }),
    `This X is already linked to wallet ${shortWallet(W)}. Disconnect X there first to move it (you can only move it once).`,
  );

  // disconnect frees both sides; history is kept; same-wallet rebind is not a move
  process.env.X_CLIENT_ID = "cid";
  const chain = { [W]: { aliens: 0, txCount: 9, txAtCutoff: 0 }, [W2]: { aliens: 1, txCount: 0, txAtCutoff: 0 } };
  const l = await login(KEY, { chain });
  const auth = { authorization: `Bearer ${l.body.session}` };
  const d = await xDisconnect(auth, {}, { now: NOW, fetchImpl: mockNet({ chain }) });
  assert.equal(d.status, 200);
  assert.equal((await bindX(W, goodX, NOW)).ok, true);
  assert.equal((await bindX(W, goodX, NOW)).already, true);
  assert.equal((await xMovesOf(goodX.id)).moves, 0);
  // disconnect again so we can move
  assert.equal((await xDisconnect(auth, {}, { now: NOW, fetchImpl: mockNet({ chain }) })).status, 200);

  const need = await bindX(W2, goodX, NOW);
  assert.equal(need.ok, false);
  assert.equal(need.reason, "x-move-confirm");
  assert.equal(need.otherWallet, W);
  const moved = await bindX(W2, goodX, NOW, { confirmMove: true });
  assert.equal(moved.ok, true);
  assert.equal(moved.moved, true);
  assert.equal(moved.moves, 1);
  assert.equal((await xMovesOf(goodX.id)).moves, 1);
  assert.equal((await xMovesOf(goodX.id)).lastWallet, W2);

  // still bound to W2: W3 is told to disconnect first
  const still = await bindX(W3, goodX, NOW + 1);
  assert.equal(still.reason, "x-has-other-wallet");

  // after disconnect, a second move is refused
  const l2 = await login(KEY2, { chain, device: "d2", ip: "9.9.9.9" });
  const auth2 = { authorization: `Bearer ${l2.body.session}` };
  assert.equal((await xDisconnect(auth2, {}, { now: NOW + 2, fetchImpl: mockNet({ chain }) })).status, 200);
  const second = await bindX(W3, goodX, NOW + 3, { confirmMove: true });
  assert.equal(second.ok, false);
  assert.equal(second.reason, "x-moved-already");
  assert.equal(xReasonText(second.reason), "This X already moved to a new wallet once. It can't move again.");
  // can still return to the last wallet
  assert.equal((await bindX(W2, goodX, NOW + 4)).ok, true);
});

test("X OAuth callback: pending move is confirmed through x-move-confirm; the original tab polls move-confirm then ok", async () => {
  reset();
  process.env.X_CLIENT_ID = "cid";
  process.env.X_CLIENT_SECRET = "csecret";
  const chain = { [W]: { aliens: 0, txCount: 9, txAtCutoff: 0 }, [W2]: { aliens: 1, txCount: 0, txAtCutoff: 0 } };
  assert.equal((await bindX(W, goodX, NOW)).ok, true);
  const l = await login(KEY, { chain });
  await xDisconnect({ authorization: `Bearer ${l.body.session}` }, {}, { now: NOW, fetchImpl: mockNet({ chain }) });

  const l2 = await login(KEY2, { chain, device: "d2", ip: "9.9.9.9" });
  const auth2 = { authorization: `Bearer ${l2.body.session}` };
  const s = await xStart(auth2, {}, { now: NOW, origin: "https://preview.test" });
  const cb = await xCallback(new URLSearchParams({ state: s.body.state, code: "c0de" }), { now: NOW, origin: "https://preview.test", fetchImpl: mockNet({ xUser: goodX, chain }) });
  assert.equal(cb.status, 200);
  assert.match(cb.html, /Move this X once/);
  assert.match(cb.html, /You can move your X to this wallet once/);
  assert.match(cb.html, /data-confirm="1"/);
  const polled = await xStatus(auth2, { state: s.body.state }, null, { now: NOW });
  assert.equal(polled.body.state, "move-confirm");
  assert.equal(polled.body.message, "You can move your X to this wallet once. Tickets and credits stay on the old wallet.");
  // not bound yet
  const st = await gateStatus(W2, { now: NOW, fetchImpl: mockNet({ chain }) });
  assert.notEqual(st.x.status, "verified");

  const conf = await xMoveConfirm(auth2, { state: s.body.state }, { now: NOW, fetchImpl: mockNet({ chain }) });
  assert.equal(conf.status, 200);
  assert.equal(conf.body.ok, true);
  assert.equal(conf.body.moved, true);
  assert.equal(conf.body.x.status, "verified");
  const polled2 = await xStatus(auth2, { state: s.body.state }, null, { now: NOW, fetchImpl: mockNet({ chain }) });
  assert.equal(polled2.body.state, "ok");
  assert.equal((await xMovesOf(goodX.id)).moves, 1);
});

test("one-time X move is race-safe: two wallets cannot both claim the same move", async () => {
  reset();
  const W3 = "0xabc0000000000000000000000000000000000003";
  assert.equal((await bindX(W, goodX, NOW)).ok, true);
  process.env.X_CLIENT_ID = "cid";
  const chain = { [W]: { aliens: 0, txCount: 9, txAtCutoff: 0 } };
  const l = await login(KEY, { chain });
  assert.equal((await xDisconnect({ authorization: `Bearer ${l.body.session}` }, {}, { now: NOW, fetchImpl: mockNet({ chain }) })).status, 200);
  const [a, b] = await Promise.all([
    bindX(W2, goodX, NOW + 1, { confirmMove: true }),
    bindX(W3, goodX, NOW + 1, { confirmMove: true }),
  ]);
  const wins = [a, b].filter((r) => r.ok);
  const loses = [a, b].filter((r) => !r.ok);
  assert.equal(wins.length, 1, JSON.stringify({ a, b }));
  assert.equal(loses.length, 1);
  // Loser is refused either by the race-safe claim (x-moved-already) or, if the winner already bound, as still-linked.
  assert.ok(["x-moved-already", "x-has-other-wallet"].includes(loses[0].reason), loses[0].reason);
  assert.equal((await xMovesOf(goodX.id)).moves, 1);
  const winnerWallet = wins[0] === a ? W2 : W3;
  const other = winnerWallet === W2 ? W3 : W2;
  assert.equal((await bindX(winnerWallet, goodX, NOW + 2)).ok, true);
  const after = await bindX(other, goodX, NOW + 3, { confirmMove: true });
  assert.equal(after.ok, false);
  assert.ok(["x-moved-already", "x-has-other-wallet"].includes(after.reason), after.reason);
  // after the winner disconnects, the claim still blocks a second move
  process.env.X_CLIENT_ID = "cid";
  const chain2 = { [W]: { aliens: 0, txCount: 9, txAtCutoff: 0 }, [W2]: { aliens: 1, txCount: 0, txAtCutoff: 0 }, [W3]: { aliens: 1, txCount: 0, txAtCutoff: 0 } };
  // winner may not have a session here; unlink by bindX state via disconnect needs a session.
  // Directly verify the claim: binding the other wallet after deleting the winner bind is still refused.
  const { delKey, getJSON } = await import("./admin-store.mjs");
  const bind = await getJSON(`gate/bind/x/${goodX.id}.json`);
  if (bind) {
    await delKey(`gate/bind/x/${goodX.id}.json`);
    await delKey(`gate/bind/wallet/${bind.wallet}.json`);
  }
  const second = await bindX(other, goodX, NOW + 4, { confirmMove: true });
  assert.equal(second.ok, false);
  assert.equal(second.reason, "x-moved-already");
});

test("sign-in: human-check failure keeps the nonce, a fresh token with the same signature passes; refreshes and captcha retries never lock out", async () => {
  reset();
  const chain = { [W.toLowerCase()]: { aliens: 0, txCount: 10, txAtCutoff: 10 } };
  const headers = { "x-forwarded-for": "9.9.9.9", "x-device-id": "dev-ts" };
  // 30 page refreshes (nonce requests) in one window are fine
  for (let i = 0; i < 30; i++) assert.equal((await gateNonce({ wallet: W }, { now: NOW, origin: "https://p", host: "p", headers })).status, 200);
  const n = await gateNonce({ wallet: W }, { now: NOW, origin: "https://p", host: "p", headers });
  const sig = personalSign(n.body.message, KEY);
  const bodies = [];
  const net = (ok) => async (url, init) => { if (String(url).includes("turnstile")) bodies.push(String(init.body)); return mockNet({ chain, turnstileOk: ok })(url, init); };
  for (let i = 0; i < 12; i++) {
    const r = await gateLogin({ nonceToken: n.body.nonceToken, signature: sig, turnstileToken: `spent-${i}` }, { now: NOW, headers, fetchImpl: net(false) });
    assert.equal(r.status, 403);
    assert.equal(r.body.reason, "captcha");
  }
  const ok = await gateLogin({ nonceToken: n.body.nonceToken, signature: sig, turnstileToken: "fresh" }, { now: NOW, headers, fetchImpl: net(true) });
  assert.equal(ok.status, 200, "same nonce + signature passes once a fresh token verifies");
  assert.ok(bodies.every((b) => !b.includes("remoteip=") && b.includes("idempotency_key=")), "no remoteip; token tied to the nonce");
  const again = await gateLogin({ nonceToken: n.body.nonceToken, signature: sig, turnstileToken: "fresh" }, { now: NOW, headers, fetchImpl: net(true) });
  assert.equal(again.status, 409, "nonce is still single-use");
});

test("sign-in: only bad signatures count toward the lockout, and it clears after a short window", async () => {
  reset();
  const chain = { [W.toLowerCase()]: { aliens: 0, txCount: 10, txAtCutoff: 10 } };
  const headers = { "x-forwarded-for": "8.8.8.8", "x-device-id": "dev-bad" };
  const [max, win] = GATE.rateLimits.loginFail.wallet;
  for (let i = 0; i < max; i++) {
    const n = await gateNonce({ wallet: W }, { now: NOW, origin: "https://p", host: "p", headers });
    const r = await gateLogin({ nonceToken: n.body.nonceToken, signature: personalSign(n.body.message, KEY2), turnstileToken: "t" }, { now: NOW, headers, fetchImpl: mockNet({ chain }) });
    assert.equal(r.status, 401);
  }
  const n = await gateNonce({ wallet: W }, { now: NOW, origin: "https://p", host: "p", headers });
  const locked = await gateLogin({ nonceToken: n.body.nonceToken, signature: personalSign(n.body.message, KEY), turnstileToken: "t" }, { now: NOW, headers, fetchImpl: mockNet({ chain }) });
  assert.equal(locked.status, 429);
  const later = NOW + win * 1000;
  const n2 = await gateNonce({ wallet: W }, { now: later, origin: "https://p", host: "p", headers });
  const ok = await gateLogin({ nonceToken: n2.body.nonceToken, signature: personalSign(n2.body.message, KEY), turnstileToken: "t" }, { now: later, headers, fetchImpl: mockNet({ chain }) });
  assert.equal(ok.status, 200);
});
