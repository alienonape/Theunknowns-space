/**
 * USD-priced checkout. 1 credit = $0.25. The server quotes the live token amount, locks it
 * for QUOTE_TTL_MS, signs the quote, and later verifies the on-chain payment against it.
 *
 * PAY_MODE=live  → only real transactions are accepted (verified over the asset's RPC).
 * anything else  → preview: the "preview" tx is accepted so the flow can be tested with no funds.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  LATE_GRACE_MS,
  LATE_TOLERANCE,
  MAX_CREDITS_PER_QUOTE,
  MAX_SOURCE_SPREAD,
  PAY_ASSETS,
  QUOTE_TTL_MS,
  TREASURY,
  USD_PER_CREDIT,
  assetById,
} from "../../shared/pay-config.mjs";
import { markOnce } from "./run-store.mjs";
import { putJSON, putOnce } from "./admin-store.mjs";

const SECRET = process.env.RUN_TOKEN_SECRET || "dev-unknowns-signal-not-for-production";
const KEY = createHmac("sha256", "unknowns-pay-v1").update(SECRET).digest();
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const CENTS_PER_CREDIT = Math.round(USD_PER_CREDIT * 100);

export const payMode = () => (process.env.PAY_MODE === "live" ? "live" : "preview");
const isProd = () => process.env.VERCEL_ENV === "production";

/** Hosts that are production no matter what the env says. */
const PROD_HOST = /(^|\.)theunknowns\.space$/i;
/**
 * Pretend purchases (txHash "preview": coins credited, no wallet, no money) — Nov 12 2026.
 * Allowed ONLY when every guard passes, all server-side:
 *  - never on production: VERCEL_ENV=production, PAY_MODE=live, or a theunknowns.space host always refuse;
 *  - on Vercel (any non-production env) the Preview-scoped PRETEND_PAY=1 must be set;
 *  - local dev / tests (no VERCEL env at all) keep the old preview behaviour.
 * The preview's ledger lives in its own Upstash namespace (unknowns-preview:), so pretend coins never reach live.
 */
export function pretendAllowed(host = "") {
  if (isProd() || payMode() === "live") return false;
  const h = String(host || "").trim().toLowerCase().replace(/:\d+$/, "");
  if (h && PROD_HOST.test(h)) return false;
  const onVercel = !!(process.env.VERCEL || process.env.VERCEL_ENV);
  if (onVercel) return process.env.VERCEL_ENV === "preview" && process.env.PRETEND_PAY === "1";
  return true;
}

const bad = (status, error, extra = {}) => ({ status, body: { error, ...extra } });
const b64 = (s) => Buffer.from(s).toString("base64url");
const unb64 = (s) => Buffer.from(String(s), "base64url").toString("utf8");
const lc = (a) => String(a || "").toLowerCase();
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a || ""));

export function signBlob(kind, obj) {
  const body = b64(JSON.stringify({ k: kind, ...obj }));
  const mac = createHmac("sha256", KEY).update(body).digest("base64url");
  return `${body}.${mac}`;
}

export function openBlob(kind, token) {
  const [body, mac] = String(token || "").split(".");
  if (!body || !mac) return null;
  const expect = createHmac("sha256", KEY).update(body).digest();
  const got = Buffer.from(mac, "base64url");
  if (got.length !== expect.length || !timingSafeEqual(got, expect)) return null;
  try {
    const obj = JSON.parse(unb64(body));
    return obj.k === kind ? obj : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ prices */

const SOURCES = {
  coinbase: async (id, f) => Number((await (await f(`https://api.coinbase.com/v2/prices/${id}/spot`)).json())?.data?.amount),
  coingecko: async (id, f) => Number((await (await f(`https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd`)).json())?.[id]?.usd),
  kraken: async (id, f) => {
    const r = (await (await f(`https://api.kraken.com/0/public/Ticker?pair=${id}`)).json())?.result || {};
    const first = Object.values(r)[0];
    return Number(first?.c?.[0]);
  },
};

const cache = new Map();
/** Reuse a fresh price so each quote does not hit the feeds. */
const FRESH_MS = 60_000;
/** If feeds fail, serve the last good price for up to 15 minutes. */
const LAST_KNOWN_MS = 15 * 60_000;

async function readFeeds(feeds, fetchImpl) {
  const f = (url) => fetchImpl(url, { signal: AbortSignal.timeout(3500), headers: { accept: "application/json" } });
  const entries = Object.entries(feeds).filter(([src]) => SOURCES[src]);
  const got = await Promise.all(
    entries.map(async ([src, id]) => {
      try {
        const v = await SOURCES[src](id, f);
        return Number.isFinite(v) && v > 0 ? { src, price: v } : null;
      } catch {
        return null;
      }
    }),
  );
  return got.filter(Boolean);
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Live USD price for an asset. Fails closed if sources are missing or disagree. */
export async function priceFor(asset, { fetchImpl = fetch, now = Date.now(), noCache = false } = {}) {
  const hit = cache.get(asset.id);
  if (!noCache && hit && now - hit.at < FRESH_MS) return hit.value;
  const minSources = isProd() || payMode() === "live" ? 2 : 1;
  const fallback = () => {
    if (!noCache && hit && now - hit.at < LAST_KNOWN_MS) return hit.value;
    return null;
  };
  try {
    let value;
    if (asset.price.fixedUsd) {
      const peg = asset.price.peg ? await readFeeds(asset.price.peg, fetchImpl) : [];
      if (peg.length < Math.min(minSources, 1) && (isProd() || payMode() === "live")) throw priceErr("Stablecoin peg check unavailable.");
      const off = peg.find((p) => Math.abs(p.price - asset.price.fixedUsd) / asset.price.fixedUsd > 0.01);
      if (off) throw priceErr(`${asset.symbol} is off its peg (${off.src} ${off.price}). Checkout paused.`);
      value = { price: asset.price.fixedUsd, sources: [{ src: "peg", price: asset.price.fixedUsd }, ...peg], spread: 0 };
    } else {
      const got = await readFeeds(asset.price, fetchImpl);
      if (got.length < minSources) throw priceErr("Price feed unavailable. Try again in a moment.");
      const mid = median(got.map((g) => g.price));
      const spread = (Math.max(...got.map((g) => g.price)) - Math.min(...got.map((g) => g.price))) / mid;
      if (spread > MAX_SOURCE_SPREAD) throw priceErr("Price sources disagree. Checkout paused for a moment.");
      value = { price: mid, sources: got, spread };
    }
    cache.set(asset.id, { at: now, value });
    return value;
  } catch (e) {
    const last = fallback();
    if (last) return last;
    throw e;
  }
}

function priceErr(msg) {
  return Object.assign(new Error(msg), { code: "PRICE" });
}

/** Token base units for `cents` at `price` USD, rounded UP to the asset's display step. */
export function unitsFor(asset, cents, price) {
  const p = BigInt(Math.round(price * 1e12));
  if (p <= 0n) throw priceErr("Bad price.");
  const scale = 10n ** BigInt(asset.decimals);
  const num = BigInt(cents) * scale * 10n ** 12n;
  const den = 100n * p;
  let units = (num + den - 1n) / den;
  const step = 10n ** BigInt(Math.max(0, asset.decimals - asset.displayDecimals));
  units = ((units + step - 1n) / step) * step;
  return units;
}

export function formatUnits(units, decimals, dp) {
  const s = BigInt(units).toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).slice(0, dp).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

/* ------------------------------------------------------------------ quote */

export function payConfig(host = "") {
  return {
    status: 200,
    body: {
      mode: payMode(),
      pretend: pretendAllowed(host),
      usdPerCredit: USD_PER_CREDIT,
      treasury: TREASURY,
      quoteSeconds: QUOTE_TTL_MS / 1000,
      assets: PAY_ASSETS.map((a) => ({ id: a.id, label: a.label, chainId: a.chainId, chain: a.chain, symbol: a.symbol, kind: a.kind, address: a.address || null, decimals: a.decimals, enabled: a.enabled })),
    },
  };
}

export async function payQuote(input = {}, { now = Date.now(), fetchImpl = fetch } = {}) {
  const asset = assetById(String(input.asset || "ape-apechain"));
  if (!asset || !asset.enabled) return bad(400, "That payment option is not available yet.");
  const credits = Math.floor(Number(input.credits));
  if (!Number.isFinite(credits) || credits < 1 || credits > MAX_CREDITS_PER_QUOTE) return bad(400, `Pick 1 to ${MAX_CREDITS_PER_QUOTE} credits.`);
  const wallet = lc(input.wallet);
  if (!isAddr(wallet)) return bad(400, "Connect a wallet first.");
  let px;
  try {
    px = await priceFor(asset, { fetchImpl, now });
  } catch (e) {
    return bad(503, e.message, { reason: "price" });
  }
  const cents = credits * CENTS_PER_CREDIT;
  const units = unitsFor(asset, cents, px.price);
  const q = {
    v: 1,
    qid: randomBytes(9).toString("base64url"),
    asset: asset.id,
    chainId: asset.chainId,
    symbol: asset.symbol,
    decimals: asset.decimals,
    token: asset.address || null,
    credits,
    cents,
    priceUsd: px.price,
    sources: px.sources.map((s) => s.src),
    amount: units.toString(),
    amountDisplay: formatUnits(units, asset.decimals, asset.displayDecimals),
    treasury: TREASURY,
    wallet,
    issuedAt: now,
    expiresAt: now + QUOTE_TTL_MS,
    purpose: input.purpose === "continue" ? "continue" : "credits",
  };
  return { status: 200, body: { quote: q, quoteToken: signBlob("quote", q), mode: payMode(), serverNow: now } };
}

/* ------------------------------------------------------------------ verify */

async function rpc(url, method, params, fetchImpl) {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json();
  if (data.error) throw new Error(data.error.message || "rpc error");
  return data.result;
}

/** Reads a mined payment and returns the amount that reached the treasury from `wallet`. */
export async function readChainPayment(asset, txHash, wallet, fetchImpl = fetch) {
  const [tx, receipt, head] = await Promise.all([
    rpc(asset.rpc, "eth_getTransactionByHash", [txHash], fetchImpl),
    rpc(asset.rpc, "eth_getTransactionReceipt", [txHash], fetchImpl),
    rpc(asset.rpc, "eth_blockNumber", [], fetchImpl),
  ]);
  if (!tx) return { pending: true, why: "Transaction not found yet." };
  if (!receipt || !receipt.blockNumber) return { pending: true, why: "Waiting for the transaction to be mined." };
  if (receipt.status !== "0x1") return { failed: "That transaction failed on-chain." };
  if (tx.chainId && Number(BigInt(tx.chainId)) !== asset.chainId) return { failed: "Wrong network." };
  if (lc(tx.from) !== wallet) return { failed: "That payment came from a different wallet." };
  const conf = Number(BigInt(head) - BigInt(receipt.blockNumber)) + 1;
  if (conf < asset.confirmations) return { pending: true, why: `Waiting for ${asset.confirmations} confirmations.` };
  let paid = 0n;
  if (asset.kind === "native") {
    if (lc(tx.to) !== lc(TREASURY)) return { failed: "That payment did not go to the treasury." };
    paid = BigInt(tx.value);
  } else {
    const pad = (a) => "0x" + lc(a).slice(2).padStart(64, "0");
    for (const log of receipt.logs || []) {
      if (lc(log.address) !== lc(asset.address)) continue;
      if (lc(log.topics?.[0]) !== TRANSFER_TOPIC) continue;
      if (lc(log.topics?.[1]) !== pad(wallet) || lc(log.topics?.[2]) !== pad(TREASURY)) continue;
      paid += BigInt(log.data);
    }
    if (paid === 0n) return { failed: `No ${asset.symbol} transfer to the treasury in that transaction.` };
  }
  const block = await rpc(asset.rpc, "eth_getBlockByNumber", [receipt.blockNumber, false], fetchImpl);
  return { paid, minedAt: Number(BigInt(block.timestamp)) * 1000 };
}

/**
 * Credits owed for a verified payment against a locked quote.
 * On time (mined before expiry + grace): full credits if the quoted amount arrived, pro-rata if short.
 * Late: re-priced at the live price (slippage guard) with a 1% tolerance, never more than quoted.
 */
export function creditsFor(q, paid, minedAt, livePrice, asset) {
  const amount = BigInt(q.amount);
  if (minedAt <= q.expiresAt + LATE_GRACE_MS) {
    if (paid >= amount) return { credits: q.credits, late: false };
    return { credits: Number((paid * BigInt(q.credits)) / amount), late: false, short: true };
  }
  const usd = (Number(paid) / 10 ** asset.decimals) * livePrice;
  const credits = Math.min(q.credits, Math.floor((usd * (1 + LATE_TOLERANCE)) / USD_PER_CREDIT + 1e-9));
  return { credits: Math.max(0, credits), late: true };
}

export async function payVerify(input = {}, { now = Date.now(), fetchImpl = fetch, host } = {}) {
  const q = openBlob("quote", input.quoteToken);
  if (!q) return bad(400, "That quote is not valid.");
  const wallet = lc(input.wallet);
  if (wallet !== q.wallet) return bad(403, "That quote belongs to another wallet.");
  const asset = assetById(q.asset);
  if (!asset) return bad(400, "Unknown payment option.");
  const txHash = String(input.txHash || "");
  let credits;
  let preview = false;
  let late = false;
  let ref = "";
  if (txHash === "preview") {
    if (payMode() === "live" || isProd() || (host !== undefined && !pretendAllowed(host))) return bad(402, "A real transaction is required.");
    if (now > q.expiresAt) return bad(410, "Quote expired. Get a new quote.", { reason: "expired" });
    if (!(await markOnce(`quote:${q.qid}`, 3600))) return bad(409, "That quote was already used.");
    credits = q.credits;
    preview = true;
  } else {
    if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) return bad(400, "Send the transaction hash.");
    if (now > q.expiresAt + 15 * 60_000) return bad(410, "Quote is too old. Contact support with your tx hash.", { reason: "stale" });
    let pay;
    try {
      pay = await readChainPayment(asset, txHash, wallet, fetchImpl);
    } catch (e) {
      return bad(503, `Could not read ${asset.chain}: ${e.message}`);
    }
    if (pay.pending) return bad(202, pay.why, { pending: true });
    if (pay.failed) return bad(400, pay.failed);
    if (pay.minedAt < q.issuedAt - 60_000) return bad(400, "That transaction is older than the quote.");
    let live = q.priceUsd;
    if (pay.minedAt > q.expiresAt + LATE_GRACE_MS) {
      try {
        live = (await priceFor(asset, { fetchImpl, now, noCache: true })).price;
      } catch (e) {
        return bad(503, e.message, { pending: true });
      }
    }
    const out = creditsFor(q, pay.paid, pay.minedAt, live, asset);
    if (out.credits <= 0) return bad(400, "That payment was below the price of one coin.", { reason: "short" });
    // tx lock: one chain tx credits once, ever, across servers and quotes. Durable store first (admin store, shared by
    // every instance: Upstash in production), then the KV once-marker. Either one already set → refused.
    const txId = `${asset.chainId}:${lc(txHash)}`;
    let locked;
    try {
      locked = await putOnce(`paytx/${asset.chainId}/${lc(txHash)}.json`, { wallet, qid: q.qid, purpose: q.purpose, asset: asset.id, at: now });
    } catch (e) {
      return bad(503, "Could not record the payment yet. Try again in a moment.", { pending: true });
    }
    if (!locked) return bad(409, "That transaction was already credited.");
    // stats: keep what this payment was worth on the same lock row (USD at the locked quote, native amount paid)
    await putJSON(`paytx/${asset.chainId}/${lc(txHash)}.json`, { wallet, qid: q.qid, purpose: q.purpose, asset: asset.id, at: now, credits: out.credits, cents: out.credits * CENTS_PER_CREDIT, paidWei: String(pay.paid), priceUsd: live }).catch(() => {});
    if (!(await markOnce(`tx:${txId}`))) return bad(409, "That transaction was already credited.");
    await markOnce(`quote:${q.qid}`, 86400);
    credits = out.credits;
    late = out.late;
    ref = `pay:${txId}`;
  }
  const receipt = {
    rid: randomBytes(9).toString("base64url"),
    // ledger ref for a real payment is the chain tx itself, so a credit can never be written twice for one tx
    ref,
    wallet,
    credits,
    cents: credits * CENTS_PER_CREDIT,
    asset: asset.id,
    purpose: q.purpose,
    txHash,
    preview,
    late,
    at: now,
  };
  return { status: 200, body: { credits, late, preview, receipt, receiptToken: signBlob("receipt", receipt) } };
}

/** One-time use of a signed receipt (e.g. a paid continue). */
export async function redeemReceipt(token, { wallet, minCredits = 1 } = {}) {
  const r = openBlob("receipt", token);
  if (!r) return { ok: false, error: "Payment receipt is not valid." };
  if (wallet && lc(wallet) !== r.wallet) return { ok: false, error: "Payment receipt belongs to another wallet." };
  if (r.credits < minCredits) return { ok: false, error: "Payment did not cover a play." };
  if (!(await markOnce(`receipt:${r.rid}`, 86400 * 30))) return { ok: false, error: "Payment receipt was already used." };
  return { ok: true, receipt: r };
}
