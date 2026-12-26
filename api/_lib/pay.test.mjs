import { test } from "node:test";
import assert from "node:assert/strict";
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { creditsFor, formatUnits, openBlob, payQuote, payVerify, priceFor, redeemReceipt, unitsFor } from "./pay-core.mjs";
import { _setSnapshot, claimMessage, holderClaim, holderStatus, recoverSigner } from "./holders-core.mjs";
import { _resetMemMarks as _resetRunMarks } from "./run-store.mjs";
import { _useMemoryStore } from "./admin-store.mjs";
const _resetMemMarks = () => {
  _resetRunMarks();
  _useMemoryStore(true);
};
import { assetById, TREASURY, MAX_CREDITS_PER_QUOTE } from "../../shared/pay-config.mjs";

const APE = assetById("ape-apechain");
const W = "0xa11e000000000000000000000000000000003339";
const T0 = 1_800_000_000_000;
const json = (o) => ({ json: async () => o });

/** price + RPC mock. prices: {coinbase, coingecko, kraken}; chain: {tx, receipt, head, ts} */
function mock({ prices = { coinbase: 0.1, coingecko: 0.1005, kraken: 0.0998 }, chain = null, delegations = null } = {}) {
  return async (url, init) => {
    const u = String(url);
    if (u.includes("coinbase")) return prices.coinbase == null ? Promise.reject(new Error("down")) : json({ data: { amount: String(prices.coinbase) } });
    if (u.includes("coingecko")) return prices.coingecko == null ? Promise.reject(new Error("down")) : json({ apecoin: { usd: prices.coingecko }, "usd-coin": { usd: 1 } });
    if (u.includes("kraken")) return prices.kraken == null ? Promise.reject(new Error("down")) : json({ result: { APEUSD: { c: [String(prices.kraken), "1"] } } });
    const body = JSON.parse(init.body);
    const r = (result) => json({ jsonrpc: "2.0", id: body.id, result });
    if (body.method === "eth_call") return r(delegations || "0x" + "0".repeat(63) + "2" + "0".repeat(64));
    if (!chain) throw new Error("no chain");
    if (body.method === "eth_getTransactionByHash") return r(chain.tx);
    if (body.method === "eth_getTransactionReceipt") return r(chain.receipt);
    if (body.method === "eth_blockNumber") return r(chain.head || "0x100");
    if (body.method === "eth_getBlockByNumber") return r({ timestamp: "0x" + Math.floor(chain.ts / 1000).toString(16) });
    throw new Error(body.method);
  };
}

test("25¢ in APE rounds up to 4 decimals and formats", () => {
  const u = unitsFor(APE, 25, 0.1);
  assert.equal(formatUnits(u, 18, 4), "2.5");
  const u2 = unitsFor(APE, 25, 0.10093);
  assert.equal(formatUnits(u2, 18, 4), "2.477");
  assert.ok(Number(u2) / 1e18 * 0.10093 >= 0.25);
  assert.equal(formatUnits(unitsFor(APE, 100, 0.10093), 18, 4), "9.9079");
});

test("price needs sources that agree", async () => {
  const p = await priceFor(APE, { fetchImpl: mock(), noCache: true });
  assert.equal(p.sources.length, 3);
  assert.ok(Math.abs(p.price - 0.1) < 1e-9);
  await assert.rejects(priceFor(APE, { fetchImpl: mock({ prices: { coinbase: 0.1, coingecko: 0.11, kraken: 0.1 } }), noCache: true }), /disagree/);
  process.env.PAY_MODE = "live";
  await assert.rejects(priceFor(APE, { fetchImpl: mock({ prices: { coinbase: 0.1, coingecko: null, kraken: null } }), noCache: true }), /unavailable/);
  delete process.env.PAY_MODE;
});

test("quote locks 2 minutes, preview verify works once and expires", async () => {
  _resetMemMarks();
  const q = await payQuote({ asset: "ape-apechain", credits: 4, wallet: W }, { now: T0, fetchImpl: mock() });
  assert.equal(q.status, 200);
  assert.equal(q.body.quote.cents, 100);
  assert.equal(q.body.quote.amountDisplay, "10");
  assert.equal(q.body.quote.expiresAt - T0, 120_000);
  assert.equal(q.body.quote.treasury, TREASURY);
  const wrong = await payVerify({ quoteToken: q.body.quoteToken, wallet: "0x" + "b".repeat(40), txHash: "preview" }, { now: T0 + 1000 });
  assert.equal(wrong.status, 403);
  const ok = await payVerify({ quoteToken: q.body.quoteToken, wallet: W, txHash: "preview" }, { now: T0 + 1000 });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.credits, 4);
  const again = await payVerify({ quoteToken: q.body.quoteToken, wallet: W, txHash: "preview" }, { now: T0 + 2000 });
  assert.equal(again.status, 409);
  const q2 = await payQuote({ asset: "ape-apechain", credits: 1, wallet: W }, { now: T0, fetchImpl: mock() });
  const late = await payVerify({ quoteToken: q2.body.quoteToken, wallet: W, txHash: "preview" }, { now: T0 + 121_000 });
  assert.equal(late.status, 410);
  const tampered = q2.body.quoteToken.replace(/^./, (c) => (c === "e" ? "f" : "e"));
  assert.equal((await payVerify({ quoteToken: tampered, wallet: W, txHash: "preview" }, { now: T0 })).status, 400);
  assert.equal((await payQuote({ asset: "usdc-base", credits: 1, wallet: W }, { now: T0, fetchImpl: mock() })).status, 400);
});

test("quote cap is 1–100 credits", async () => {
  assert.equal(MAX_CREDITS_PER_QUOTE, 100);
  assert.equal((await payQuote({ asset: "ape-apechain", credits: 0, wallet: W }, { now: T0, fetchImpl: mock() })).status, 400);
  assert.equal((await payQuote({ asset: "ape-apechain", credits: 101, wallet: W }, { now: T0, fetchImpl: mock() })).status, 400);
  assert.equal((await payQuote({ asset: "ape-apechain", credits: 400, wallet: W }, { now: T0, fetchImpl: mock() })).status, 400);
  const ok = await payQuote({ asset: "ape-apechain", credits: 100, wallet: W }, { now: T0, fetchImpl: mock() });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.quote.credits, 100);
  assert.equal(ok.body.quote.cents, 2500);
});

test("live mode: native APE payment verified against the locked quote", async () => {
  _resetMemMarks();
  process.env.PAY_MODE = "live";
  try {
    const q = await payQuote({ asset: "ape-apechain", credits: 1, wallet: W }, { now: T0, fetchImpl: mock() });
    const amount = BigInt(q.body.quote.amount);
    const hash = "0x" + "1".repeat(64);
    const chain = (over = {}) => ({
      tx: { from: W, to: TREASURY.toLowerCase(), value: "0x" + amount.toString(16), chainId: "0x8173", ...over.tx },
      receipt: { status: "0x1", blockNumber: "0x100", logs: [], ...over.receipt },
      head: "0x101",
      ts: over.ts ?? T0 + 30_000,
    });
    assert.equal((await payVerify({ quoteToken: q.body.quoteToken, wallet: W, txHash: "preview" }, { now: T0 })).status, 402);
    const toOther = await payVerify({ quoteToken: q.body.quoteToken, wallet: W, txHash: hash }, { now: T0 + 40_000, fetchImpl: mock({ chain: chain({ tx: { to: "0x" + "c".repeat(40) } }) }) });
    assert.equal(toOther.status, 400);
    const fromOther = await payVerify({ quoteToken: q.body.quoteToken, wallet: W, txHash: hash }, { now: T0 + 40_000, fetchImpl: mock({ chain: chain({ tx: { from: "0x" + "d".repeat(40) } }) }) });
    assert.equal(fromOther.status, 400);
    const failed = await payVerify({ quoteToken: q.body.quoteToken, wallet: W, txHash: hash }, { now: T0 + 40_000, fetchImpl: mock({ chain: chain({ receipt: { status: "0x0" } }) }) });
    assert.equal(failed.status, 400);
    const pending = await payVerify({ quoteToken: q.body.quoteToken, wallet: W, txHash: hash }, { now: T0 + 40_000, fetchImpl: mock({ chain: { ...chain(), receipt: null } }) });
    assert.equal(pending.status, 202);
    const ok = await payVerify({ quoteToken: q.body.quoteToken, wallet: W, txHash: hash }, { now: T0 + 40_000, fetchImpl: mock({ chain: chain() }) });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.credits, 1);
    const q3 = await payQuote({ asset: "ape-apechain", credits: 1, wallet: W }, { now: T0, fetchImpl: mock() });
    const reuseTx = await payVerify({ quoteToken: q3.body.quoteToken, wallet: W, txHash: hash }, { now: T0 + 40_000, fetchImpl: mock({ chain: chain() }) });
    assert.equal(reuseTx.status, 409);
  } finally {
    delete process.env.PAY_MODE;
  }
});

test("slippage guard: late payments are re-priced live, on-time ones honour the lock", () => {
  const q = { credits: 4, amount: (10n * 10n ** 18n).toString(), expiresAt: T0 + 120_000 };
  const paid = 10n * 10n ** 18n;
  assert.deepEqual(creditsFor(q, paid, T0 + 100_000, 0.07, APE), { credits: 4, late: false });
  // APE fell 30% and the tx landed 10 minutes late: $0.70 of APE buys 2 credits, not 4
  assert.equal(creditsFor(q, paid, T0 + 720_000, 0.07, APE).credits, 2);
  // APE rose: never more than quoted
  assert.equal(creditsFor(q, paid, T0 + 720_000, 0.2, APE).credits, 4);
  // short payment on time is pro-rata
  assert.equal(creditsFor(q, paid / 2n, T0 + 1000, 0.1, APE).credits, 2);
});

test("receipts redeem once and only for their wallet", async () => {
  _resetMemMarks();
  const q = await payQuote({ asset: "ape-apechain", credits: 1, wallet: W, purpose: "continue" }, { now: T0, fetchImpl: mock() });
  const v = await payVerify({ quoteToken: q.body.quoteToken, wallet: W, txHash: "preview" }, { now: T0 });
  assert.equal(openBlob("receipt", v.body.receiptToken).purpose, "continue");
  assert.equal((await redeemReceipt(v.body.receiptToken, { wallet: "0x" + "e".repeat(40) })).ok, false);
  assert.equal((await redeemReceipt(v.body.receiptToken, { wallet: W })).ok, true);
  assert.equal((await redeemReceipt(v.body.receiptToken, { wallet: W })).ok, false);
});

test("holder credits: coming soon without a snapshot", async () => {
  _setSnapshot(null);
  const s = await holderStatus({ wallet: W }, { fetchImpl: mock() });
  assert.equal(s.body.ready, false);
  assert.equal(s.body.message, "Holder credits: snapshot coming soon");
  assert.equal((await holderClaim({ wallet: W }, { fetchImpl: mock() })).status, 409);
});

test("holder credits by ADDRESS: each snapshot address claims its count once, ever", async () => {
  _resetMemMarks();
  const big = "0x" + "9".repeat(40);
  const holders = { [big]: 490, [W]: 5 };
  let left = 3333 - 495;
  for (let i = 1; left > 0; i += 1) {
    const n = Math.min(left, (i % 4) + 1);
    holders["0x" + i.toString(16).padStart(40, "0")] = n;
    left -= n;
  }
  _setSnapshot({ block: 123, takenAt: "x", holders });
  const st = await holderStatus({ wallet: big }, { fetchImpl: mock() });
  assert.equal(st.body.totalAliens, 3333);
  assert.equal(st.body.claimable, 490);
  assert.equal(st.body.message, "490 credits for this wallet from the snapshot");
  const c1 = await holderClaim({ wallet: big }, { fetchImpl: mock() });
  assert.equal(c1.body.credits, 490);
  // claimed once, ever: a second claim pays 0
  const c2 = await holderClaim({ wallet: big }, { fetchImpl: mock() });
  assert.equal(c2.body.credits, 0);
  assert.deepEqual(c2.body.alreadyClaimed, [big]);
  const after = await holderStatus({ wallet: big }, { fetchImpl: mock() });
  assert.equal(after.body.claimable, 0);
  assert.equal(after.body.message, "Holder credits for this wallet already claimed");
  // not in the snapshot (e.g. bought an Alien after it): 0
  const late = "0x" + "7".repeat(40);
  const st0 = await holderStatus({ wallet: late }, { fetchImpl: mock() });
  assert.equal(st0.body.claimable, 0);
  assert.equal(st0.body.message, "This wallet is not in the snapshot: 0 holder credits");
  assert.equal((await holderClaim({ wallet: late }, { fetchImpl: mock() })).status, 404);
  // delegate.xyz is ignored: W is a hot wallet for vault `big` → only W's own 5
  const vaultWord = "0".repeat(24) + big.slice(2);
  const deleg = "0x" + "0".repeat(62) + "20" + "0".repeat(63) + "1" + ["0".repeat(63) + "1", "0".repeat(24) + W.slice(2), vaultWord, "0".repeat(64), "0".repeat(64), "0".repeat(64), "0".repeat(64)].join("");
  const c3 = await holderClaim({ wallet: W }, { fetchImpl: mock({ delegations: deleg }) });
  assert.equal(c3.body.credits, 5);
  assert.deepEqual(c3.body.alreadyClaimed, []);
  // claiming every address totals exactly 3,333
  let total = c1.body.credits + c3.body.credits;
  for (const addr of Object.keys(holders)) if (addr !== big && addr !== W) total += (await holderClaim({ wallet: addr }, { fetchImpl: mock() })).body.credits;
  assert.equal(total, 3333);
  _setSnapshot(undefined);
});

test("holder credits: only the exact snapshot address can claim (no delegate.xyz hot wallets)", async () => {
  _resetMemMarks();
  const vault = "0x" + "8".repeat(40);
  const hot = "0x" + "6".repeat(40);
  _setSnapshot({ block: 9, takenAt: "x", holders: { [vault]: 12 } });
  const deleg = "0x" + "0".repeat(62) + "20" + "0".repeat(63) + "1" + ["0".repeat(63) + "1", "0".repeat(24) + hot.slice(2), "0".repeat(24) + vault.slice(2), "0".repeat(64), "0".repeat(64), "0".repeat(64), "0".repeat(64)].join("");
  const st = await holderStatus({ wallet: hot }, { fetchImpl: mock({ delegations: deleg }) });
  assert.equal(st.body.claimable, 0);
  assert.equal((await holderClaim({ wallet: hot }, { fetchImpl: mock({ delegations: deleg }) })).body.credits || 0, 0);
  assert.equal((await holderClaim({ wallet: vault }, { fetchImpl: mock() })).body.credits, 12);
  _setSnapshot(undefined);
});

test("holder claim signature is checked in live mode", async () => {
  _resetMemMarks();
  const priv = secp256k1.utils.randomPrivateKey();
  const pub = secp256k1.getPublicKey(priv, false).slice(1);
  const addr = "0x" + Buffer.from(keccak_256(pub).slice(12)).toString("hex");
  _setSnapshot({ block: 7, takenAt: "x", holders: { [addr]: 3 } });
  const issuedAt = T0;
  const msg = claimMessage(addr, "alien-holders", issuedAt);
  const m = new TextEncoder().encode(msg);
  const h = keccak_256(new Uint8Array([...new TextEncoder().encode(`\x19Ethereum Signed Message:\n${m.length}`), ...m]));
  const sig = secp256k1.sign(h, priv);
  const hex = "0x" + sig.toCompactHex() + (27 + sig.recovery).toString(16);
  assert.equal(recoverSigner(msg, hex), addr);
  process.env.PAY_MODE = "live";
  try {
    assert.equal((await holderClaim({ wallet: addr, issuedAt, signature: "0x" + "1".repeat(130) }, { fetchImpl: mock(), now: T0 })).status, 403);
    const ok = await holderClaim({ wallet: addr, issuedAt, signature: hex }, { fetchImpl: mock(), now: T0 });
    assert.equal(ok.body.credits, 3);
  } finally {
    delete process.env.PAY_MODE;
    _setSnapshot(undefined);
  }
});

test("checkout lists exactly 4 live options: APE on ApeChain, ETH on Ethereum / Robinhood Chain / Base", async () => {
  const { PAY_ASSETS } = await import("../../shared/pay-config.mjs");
  const { payConfig } = await import("./pay-core.mjs");
  assert.deepEqual(PAY_ASSETS.map((a) => a.label), ["APE · APECHAIN", "ETH · ETHEREUM", "ETH · ROBINHOOD CHAIN", "ETH · BASE"]);
  assert.deepEqual(PAY_ASSETS.filter((a) => a.enabled).map((a) => a.id), ["ape-apechain", "eth-ethereum", "eth-robinhood", "eth-base"]);
  assert.equal(assetById("eth-ethereum").chainId, 1);
  assert.equal(assetById("eth-robinhood").chainId, 4663);
  assert.equal(assetById("eth-base").chainId, 8453);
  assert.ok(!PAY_ASSETS.some((a) => /USDC|USDT/.test(a.label + a.symbol)));
  const cfg = payConfig();
  assert.equal(cfg.status, 200);
  assert.deepEqual(cfg.body.assets.filter((a) => a.enabled).map((a) => a.id), ["ape-apechain", "eth-ethereum", "eth-robinhood", "eth-base"]);
});

test("erc20 path (no erc20 listed; synthetic USDC) reads Transfer logs to the treasury", async () => {
  const { readChainPayment } = await import("./pay-core.mjs");
  const usdc = { id: "usdc-test", chainId: 8453, symbol: "USDC", kind: "erc20", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", decimals: 6, rpc: "https://mainnet.base.org", confirmations: 3 };
  const pad = (a) => "0x" + a.toLowerCase().slice(2).padStart(64, "0");
  const log = { address: usdc.address, topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", pad(W), pad(TREASURY)], data: "0x" + (250000).toString(16) };
  const chain = { tx: { from: W, to: usdc.address, value: "0x0", chainId: "0x2105" }, receipt: { status: "0x1", blockNumber: "0x100", logs: [log] }, head: "0x110", ts: T0 };
  const r = await readChainPayment(usdc, "0x" + "2".repeat(64), W, mock({ chain }));
  assert.equal(r.paid, 250000n);
  const r2 = await readChainPayment(usdc, "0x" + "2".repeat(64), W, mock({ chain: { ...chain, receipt: { ...chain.receipt, logs: [{ ...log, topics: [log.topics[0], log.topics[1], pad("0x" + "f".repeat(40))] }] } } }));
  assert.ok(r2.failed);
});

test("payments go to the new treasury 0xf563…41d3, and the old wallet is rejected", async () => {
  _resetMemMarks();
  assert.equal(TREASURY, "0xf563fac20FE0f85E573fEFEe0013d5a2062A41d3");
  process.env.PAY_MODE = "live";
  try {
    const q = await payQuote({ asset: "ape-apechain", credits: 1, wallet: W }, { now: T0, fetchImpl: mock() });
    assert.equal(q.body.quote.treasury, TREASURY);
    const amt = "0x" + BigInt(q.body.quote.amount).toString(16);
    const chain = (to) => ({ tx: { from: W, to, value: amt, chainId: "0x8173" }, receipt: { status: "0x1", blockNumber: "0x100", logs: [] }, head: "0x101", ts: T0 + 10_000 });
    const old = await payVerify({ quoteToken: q.body.quoteToken, wallet: W, txHash: "0x" + "3".repeat(64) }, { now: T0 + 20_000, fetchImpl: mock({ chain: chain("0x3c10ff39f8e372c03e8ed03b241655c1bb0ad2ba") }) });
    assert.equal(old.status, 400);
    const ok = await payVerify({ quoteToken: q.body.quoteToken, wallet: W, txHash: "0x" + "4".repeat(64) }, { now: T0 + 20_000, fetchImpl: mock({ chain: chain(TREASURY.toLowerCase()) }) });
    assert.equal(ok.status, 200);
  } finally {
    delete process.env.PAY_MODE;
  }
});

test("live mode: wrong chain, too few confirmations, short and stale payments; ETH on Ethereum needs 6 confirmations", async () => {
  _resetMemMarks();
  process.env.PAY_MODE = "live";
  try {
    const q = await payQuote({ asset: "ape-apechain", credits: 4, wallet: W }, { now: T0, fetchImpl: mock() });
    const amount = BigInt(q.body.quote.amount);
    const base = (over = {}) => ({
      tx: { from: W, to: TREASURY.toLowerCase(), value: "0x" + amount.toString(16), chainId: "0x8173", ...over.tx },
      receipt: { status: "0x1", blockNumber: "0x100", logs: [], ...over.receipt },
      head: over.head || "0x101",
      ts: over.ts ?? T0 + 30_000,
    });
    const v = (hash, chain, now = T0 + 40_000) => payVerify({ quoteToken: q.body.quoteToken, wallet: W, txHash: hash }, { now, fetchImpl: mock({ chain }) });
    assert.equal((await v("0x" + "2".repeat(64), base({ tx: { chainId: "0x1" } }))).status, 400, "tx from another chain");
    assert.equal((await v("0x" + "3".repeat(64), base({ ts: T0 - 5 * 60_000 }))).status, 400, "tx mined before the quote");
    const short = await v("0x" + "4".repeat(64), base({ tx: { value: "0x" + (amount / 2n).toString(16) } }));
    assert.equal(short.status, 200);
    assert.equal(short.body.credits, 2, "half the amount on time = half the coins");
    const q2 = await payQuote({ asset: "ape-apechain", credits: 1, wallet: W }, { now: T0, fetchImpl: mock() });
    const tiny = await payVerify({ quoteToken: q2.body.quoteToken, wallet: W, txHash: "0x" + "5".repeat(64) }, { now: T0 + 40_000, fetchImpl: mock({ chain: base({ tx: { value: "0x1" } }) }) });
    assert.equal(tiny.status, 400, "dust pays nothing");
    const q3 = await payQuote({ asset: "ape-apechain", credits: 1, wallet: W }, { now: T0, fetchImpl: mock() });
    const stale = await payVerify({ quoteToken: q3.body.quoteToken, wallet: W, txHash: "0x" + "6".repeat(64) }, { now: T0 + 20 * 60_000, fetchImpl: mock({ chain: base() }) });
    assert.equal(stale.status, 410);
    // ETH on Ethereum: 6 confirmations
    const eth = await payQuote({ asset: "eth-ethereum", credits: 1, wallet: W }, { now: T0, fetchImpl: mock({ prices: { coinbase: 3000, coingecko: 3001, kraken: 2999 } }) });
    assert.equal(eth.status, 200, JSON.stringify(eth.body));
    const ea = BigInt(eth.body.quote.amount);
    const ech = (head) => ({ tx: { from: W, to: TREASURY.toLowerCase(), value: "0x" + ea.toString(16), chainId: "0x1" }, receipt: { status: "0x1", blockNumber: "0x100", logs: [] }, head, ts: T0 + 30_000 });
    const ev = (head) => payVerify({ quoteToken: eth.body.quoteToken, wallet: W, txHash: "0x" + "7".repeat(64) }, { now: T0 + 60_000, fetchImpl: mock({ prices: { coinbase: 3000, coingecko: 3001, kraken: 2999 }, chain: ech(head) }) });
    assert.equal((await ev("0x103")).status, 202, "4 confirmations is still pending");
    const okEth = await ev("0x105");
    assert.equal(okEth.status, 200, JSON.stringify(okEth.body));
    assert.equal(okEth.body.credits, 1);
    assert.equal((await ev("0x110")).status, 409, "the same tx is credited once");
  } finally {
    delete process.env.PAY_MODE;
  }
});

test("tx lock: one chain tx credits once across servers and quotes; ledger ref is chainId+txHash", async () => {
  _resetMemMarks();
  process.env.PAY_MODE = "live";
  try {
    const { ledgerCredit, creditBalanceOf } = await import("./ledger-core.mjs");
    const q = await payQuote({ asset: "ape-apechain", credits: 1, wallet: W }, { now: T0, fetchImpl: mock() });
    const amount = BigInt(q.body.quote.amount);
    const hash = "0x" + "AB".repeat(32);
    const chain = { tx: { from: W, to: TREASURY.toLowerCase(), value: "0x" + amount.toString(16), chainId: "0x8173" }, receipt: { status: "0x1", blockNumber: "0x100", logs: [] }, head: "0x101", ts: T0 + 30_000 };
    const ok = await payVerify({ quoteToken: q.body.quoteToken, wallet: W, txHash: hash }, { now: T0 + 40_000, fetchImpl: mock({ chain }) });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.receipt.ref, `pay:33139:${hash.toLowerCase()}`, "ledger ref = chain + lowercased tx hash");
    // another server (KV/memory marks gone) with a fresh quote: the durable lock still refuses it
    _resetRunMarks();
    const q2 = await payQuote({ asset: "ape-apechain", credits: 1, wallet: W }, { now: T0, fetchImpl: mock() });
    const again = await payVerify({ quoteToken: q2.body.quoteToken, wallet: W, txHash: hash.toLowerCase() }, { now: T0 + 40_000, fetchImpl: mock({ chain }) });
    assert.equal(again.status, 409, "same tx (any case) refused on another server");
    // ...and the same quote replayed is refused too
    _resetRunMarks();
    assert.equal((await payVerify({ quoteToken: q.body.quoteToken, wallet: W, txHash: hash }, { now: T0 + 40_000, fetchImpl: mock({ chain }) })).status, 409);
    // the ledger credit itself is idempotent on that ref
    const a = await ledgerCredit(W, 1, { ref: ok.body.receipt.ref, source: "purchase" });
    const b = await ledgerCredit(W, 1, { ref: ok.body.receipt.ref, source: "purchase" });
    assert.equal(a.ok && b.ok, true);
    assert.equal(await creditBalanceOf(W), 1, "one tx = one credit row");
    // pending / short payments never take the lock
    const hash2 = "0x" + "cd".repeat(32);
    const q4 = await payQuote({ asset: "ape-apechain", credits: 1, wallet: W }, { now: T0, fetchImpl: mock() });
    assert.equal((await payVerify({ quoteToken: q4.body.quoteToken, wallet: W, txHash: hash2 }, { now: T0 + 40_000, fetchImpl: mock({ chain: { ...chain, receipt: null } }) })).status, 202);
    assert.equal((await payVerify({ quoteToken: q4.body.quoteToken, wallet: W, txHash: hash2 }, { now: T0 + 40_000, fetchImpl: mock({ chain }) })).status, 200, "pending then confirmed still credits");
  } finally {
    delete process.env.PAY_MODE;
  }
});

test("production never accepts the preview tx marker, even without PAY_MODE", async () => {
  _resetMemMarks();
  const prev = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = "production";
  try {
    const q = await payQuote({ asset: "ape-apechain", credits: 1, wallet: W }, { now: T0, fetchImpl: mock() });
    assert.equal(q.status, 200);
    assert.equal((await payVerify({ quoteToken: q.body.quoteToken, wallet: W, txHash: "preview" }, { now: T0 })).status, 402);
  } finally {
    if (prev === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prev;
  }
});
