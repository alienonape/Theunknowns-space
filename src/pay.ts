import { useCallback, useEffect, useRef, useState } from "react";
import { PAY_ASSETS, QUOTE_TTL_MS, type PayAsset } from "../shared/pay-config.mjs";

export type Quote = {
  qid: string;
  asset: string;
  chainId: number;
  symbol: string;
  credits: number;
  cents: number;
  priceUsd: number;
  sources: string[];
  amount: string;
  amountDisplay: string;
  treasury: string;
  wallet: string;
  issuedAt: number;
  expiresAt: number;
  purpose: "credits" | "continue";
};

export type PayResult = { credits: number; late: boolean; preview: boolean; receiptToken: string };

export const ENABLED_ASSETS: PayAsset[] = PAY_ASSETS.filter((a) => a.enabled);
export const SOON_ASSETS: PayAsset[] = PAY_ASSETS.filter((a) => !a.enabled);

async function post<T>(url: string, body: unknown): Promise<{ status: number; data: T & { error?: string } }> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  return { status: res.status, data };
}

export async function requestQuote(credits: number, wallet: string, asset = "ape-apechain", purpose: "credits" | "continue" = "credits") {
  return post<{ quote: Quote; quoteToken: string; serverNow: number; mode: string }>("/api/pay/quote", { credits, wallet, asset, purpose });
}

/** Verify a payment tx against its locked quote. The checkout always sends a real tx (payWithWallet). */
export async function verifyPayment(quoteToken: string, wallet: string, txHash: string) {
  const r = await post<PayResult>("/api/pay/verify", { quoteToken, wallet, txHash });
  // a quote is single-use on the server: once the server has answered for it (paid, used or expired), never offer it again
  if (r.status !== 202 && r.status !== 503 && r.status !== 0) dropQuote(quoteToken);
  return r;
}

/* ---------- PREVIEW ONLY pretend purchases (server decides; production always answers pretend:false) ---------- */
let pretendState: boolean | null = null;
let pretendLoad: Promise<boolean> | null = null;
const pretendSubs = new Set<(on: boolean) => void>();
export function loadPretend(): Promise<boolean> {
  if (pretendState !== null) return Promise.resolve(pretendState);
  pretendLoad ||= fetch("/api/pay/config", { cache: "no-store" })
    .then((r) => r.json())
    .then((d) => !!d?.pretend)
    .catch(() => false)
    .then((on) => { pretendState = on; pretendSubs.forEach((f) => f(on)); return on; });
  return pretendLoad;
}
export function usePretend() {
  const [on, setOn] = useState<boolean>(pretendState === true);
  useEffect(() => {
    pretendSubs.add(setOn);
    void loadPretend().then(setOn);
    return () => void pretendSubs.delete(setOn);
  }, []);
  return on;
}
/** PREVIEW ONLY: empty this wallet's coins (server refuses outside the preview). */
export async function pretendZero(wallet: string) {
  return post<{ credits: number }>("/api/pay/pretend-zero", { wallet });
}

/* ---------- real checkout: send the native transfer, then wait for the server to see it confirmed ---------- */
const PENDING_KEY = "unk_pay_pending";
type PendingPay = { token: string; wallet: string; txHash: string; asset: string; at: number };
const readPending = (): PendingPay[] => { try { return JSON.parse(localStorage.getItem(PENDING_KEY) || "[]") as PendingPay[]; } catch { return []; } };
const writePending = (l: PendingPay[]) => { try { localStorage.setItem(PENDING_KEY, JSON.stringify(l.slice(-10))); } catch { /* ignore */ } };
const dropPending = (txHash: string) => writePending(readPending().filter((x) => x.txHash !== txHash));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Keep asking the server until the tx has enough confirmations (202 = pending). */
async function pollVerify(token: string, wallet: string, txHash: string, onNote?: (m: string) => void, maxMs = 6 * 60_000) {
  const t0 = Date.now();
  let wait = 3000;
  for (;;) {
    const r = await verifyPayment(token, wallet, txHash).catch(() => ({ status: 0, data: { error: "Could not reach the server." } as PayResult & { error?: string; pending?: boolean } }));
    if (r.status !== 202 && r.status !== 503 && r.status !== 0 && r.status !== 429) { dropPending(txHash); return r; }
    if (Date.now() - t0 > maxMs) return { status: 202, data: { error: "Still waiting for confirmations. Your coins will be added when the payment confirms; reopen the arcade to check." } as PayResult & { error?: string } };
    onNote?.(r.status === 202 ? `${r.data.error || "Waiting for confirmations…"}` : "Checking the payment…");
    await sleep(wait);
    wait = Math.min(8000, wait + 1000);
  }
}

/**
 * The real checkout: the wallet sends `quote.amount` of the native coin to the treasury on the quote's chain,
 * then the server verifies the tx (recipient, amount, confirmations, sender = signed-in wallet, tx used once).
 */
export async function payWithWallet(quote: Quote, token: string, wallet: string, onNote?: (m: string) => void) {
  const asset = PAY_ASSETS.find((a) => a.id === quote.asset);
  if (!asset) return { status: 400, data: { error: "Unknown payment option." } as PayResult & { error?: string } };
  if (await loadPretend()) {
    // PREVIEW ONLY: no wallet, no transfer. The server credits the coins only where pretend purchases are allowed.
    onNote?.("Pretend purchase (preview): no money moves.");
    const r = await verifyPayment(token, wallet, "preview");
    return { ...r, txHash: "", explorer: "" };
  }
  const { sendNativePayment } = await import("./walletFlow");
  let txHash: string;
  try {
    txHash = await sendNativePayment({ from: wallet, to: quote.treasury, value: quote.amount, chain: { chainId: asset.chainId, chain: asset.chain, symbol: asset.symbol, decimals: asset.decimals, rpc: asset.rpc, explorer: asset.explorer } }, onNote);
  } catch (e) {
    return { status: 0, data: { error: (e as Error)?.message || "The wallet couldn't send the payment.", notSent: true } as PayResult & { error?: string; notSent?: boolean } };
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) return { status: 0, data: { error: "The wallet didn't return a transaction hash." } as PayResult & { error?: string } };
  writePending([...readPending().filter((x) => x.txHash !== txHash), { token, wallet: wallet.toLowerCase(), txHash, asset: asset.id, at: Date.now() }]);
  onNote?.("Payment sent. Waiting for the network to confirm it…");
  const r = await pollVerify(token, wallet, txHash, onNote);
  return { ...r, txHash, explorer: asset.explorer + txHash };
}

/** On load: finish crediting any payment that was sent but not confirmed before the page closed (credit buys only). */
export async function resumePendingPayments(wallet: string) {
  const mine = readPending().filter((x) => x.wallet === wallet.toLowerCase() && Date.now() - x.at < 20 * 60_000);
  writePending(readPending().filter((x) => Date.now() - x.at < 20 * 60_000));
  let credits = 0;
  for (const p of mine) {
    const r = await pollVerify(p.token, p.wallet, p.txHash, undefined, 60_000);
    if (r.status === 200) credits += Number((r.data as PayResult).credits) || 0;
  }
  return credits;
}

type QuoteMemo = { quote: Quote; token: string; skew: number };
const QUOTE_MEMO = new Map<string, QuoteMemo>();
/** Drop every locked quote for a purpose (checkout closed / cancelled): the next checkout starts a fresh lock. */
export function releaseQuotes(purpose: "credits" | "continue" = "credits") {
  for (const k of [...QUOTE_MEMO.keys()]) if (k.startsWith(`${purpose}:`)) QUOTE_MEMO.delete(k);
}
/** Forget a quote token everywhere (it was spent or refused). */
export function dropQuote(token: string) {
  if (!token) return;
  for (const [k, m] of [...QUOTE_MEMO.entries()]) if (m.token === token) QUOTE_MEMO.delete(k);
}
const quoteKey = (credits: number, wallet: string, asset: string, purpose: string) =>
  `${purpose}:${asset}:${credits}:${String(wallet).toLowerCase()}`;

/**
 * Live quote for `credits`, refreshed when the 2-minute lock runs out.
 * Reuses a still-valid quote, backs off on 429/errors, and never surfaces raw rate-limit text.
 */
export function useQuote(credits: number, wallet: string, asset: string, purpose: "credits" | "continue" = "credits", active = true) {
  const key = quoteKey(credits, wallet, asset, purpose);
  const [quote, setQuote] = useState<Quote | null>(() => QUOTE_MEMO.get(key)?.quote ?? null);
  const [token, setToken] = useState(() => QUOTE_MEMO.get(key)?.token ?? "");
  const [err, setErr] = useState("");
  const [left, setLeft] = useState(0);
  const [pending, setPending] = useState(false);
  const skew = useRef(QUOTE_MEMO.get(key)?.skew ?? 0);
  const seq = useRef(0);
  const attempt = useRef(0);
  const retryAt = useRef(0);
  const retryTimer = useRef(0);
  const inflight = useRef(false);
  const refreshing = useRef(false);

  const apply = (q: Quote, tok: string, serverNow: number) => {
    skew.current = serverNow - Date.now();
    QUOTE_MEMO.set(key, { quote: q, token: tok, skew: skew.current });
    setQuote(q);
    setToken(tok);
    setErr("");
    setLeft(Math.max(0, Math.ceil((q.expiresAt - (Date.now() + skew.current)) / 1000)));
    attempt.current = 0;
    retryAt.current = 0;
  };

  const refresh = useCallback(async (force = false) => {
    if (!wallet) return;
    const k = quoteKey(credits, wallet, asset, purpose);
    const memo = QUOTE_MEMO.get(k);
    const now = Date.now();
    const remain = memo ? memo.quote.expiresAt - (now + memo.skew) : 0;
    if (!force && memo && remain > 8_000) {
      skew.current = memo.skew;
      setQuote(memo.quote);
      setToken(memo.token);
      setErr("");
      setLeft(Math.max(0, Math.ceil(remain / 1000)));
      return;
    }
    if (inflight.current) return;
    if (!force && now < retryAt.current) return;
    inflight.current = true;
    const my = ++seq.current;
    setPending(true);
    if (!memo || remain <= 0) setErr("");
    try {
      const { status, data } = await requestQuote(credits, wallet, asset, purpose);
      if (my !== seq.current) return;
      if (status === 200 && data.quote && data.quoteToken) {
        apply(data.quote, data.quoteToken, data.serverNow);
        return;
      }
      const keep = memo && memo.quote.expiresAt - (Date.now() + memo.skew) > 0;
      if (!keep && status !== 429) setErr("Could not get a price. Try again.");
      if (!keep && status === 429) setErr(""); // silent retry, no raw 429
      attempt.current += 1;
      const wait = Math.min(status === 429 ? 15_000 : 8_000, (status === 429 ? 1000 : 1500) * 2 ** Math.min(5, attempt.current - 1));
      retryAt.current = Date.now() + wait;
      window.clearTimeout(retryTimer.current);
      retryTimer.current = window.setTimeout(() => { inflight.current = false; void refresh(); }, wait);
    } catch {
      if (my !== seq.current) return;
      const keep = memo && memo.quote.expiresAt - (Date.now() + memo.skew) > 0;
      if (!keep) setErr("Could not get a price. Try again.");
      attempt.current += 1;
      const wait = Math.min(8_000, 1500 * 2 ** Math.min(5, attempt.current - 1));
      retryAt.current = Date.now() + wait;
      window.clearTimeout(retryTimer.current);
      retryTimer.current = window.setTimeout(() => { inflight.current = false; void refresh(); }, wait);
    } finally {
      if (my === seq.current) {
        setPending(false);
        if (Date.now() >= retryAt.current) inflight.current = false;
      }
    }
  }, [credits, wallet, asset, purpose, key]);

  // Never leave You pay / Confirm on a previous credit count's quote.
  useEffect(() => {
    const memo = QUOTE_MEMO.get(key);
    const remain = memo ? memo.quote.expiresAt - (Date.now() + memo.skew) : 0;
    if (memo && remain > 0) {
      skew.current = memo.skew;
      setQuote(memo.quote);
      setToken(memo.token);
      setErr("");
      setLeft(Math.max(0, Math.ceil(remain / 1000)));
    } else {
      setQuote(null);
      setToken("");
      setLeft(0);
    }
  }, [key]);

  useEffect(() => {
    if (!active) return;
    const memo = QUOTE_MEMO.get(key);
    const remain = memo ? memo.quote.expiresAt - (Date.now() + memo.skew) : 0;
    const delay = memo && remain > 8_000 ? 0 : 280;
    const id = window.setTimeout(() => { void refresh(); }, delay);
    return () => {
      window.clearTimeout(id);
      window.clearTimeout(retryTimer.current);
      seq.current += 1;
      inflight.current = false;
    };
  }, [refresh, active, key]);

  useEffect(() => {
    if (!quote || !active) return;
    const tick = () => {
      const ms = quote.expiresAt - (Date.now() + skew.current);
      setLeft(Math.max(0, Math.ceil(ms / 1000)));
      if (ms <= 0 && !inflight.current && !refreshing.current) {
        refreshing.current = true;
        void refresh().finally(() => { refreshing.current = false; });
      }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [quote, refresh, active]);

  /** The current quote was spent or refused: clear it at once and lock a fresh one. */
  const consume = useCallback(() => {
    const m = QUOTE_MEMO.get(key);
    if (m) QUOTE_MEMO.delete(key);
    setQuote(null);
    setToken("");
    setLeft(0);
    inflight.current = false;
    retryAt.current = 0;
    if (active) void refresh(true);
  }, [key, active, refresh]);
  // never hand out a token the memo no longer holds (spent elsewhere)
  const live = !!token && QUOTE_MEMO.get(key)?.token === token;
  return { quote: live ? quote : null, token: live ? token : "", err, left: live ? left : 0, pending, refresh, consume, lockSeconds: QUOTE_TTL_MS / 1000 };
}

export const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

export type HolderStatus = {
  ready: boolean;
  message: string;
  block?: number;
  totalAliens?: number;
  holders?: number;
  addresses?: { address: string; count: number; credits: number; via: "owner" | "delegate"; claimed: boolean }[];
  snapshotCredits?: number;
  claimable?: number;
};

export async function holderStatus(wallet: string): Promise<HolderStatus> {
  const res = await fetch(`/api/holders/status?wallet=${encodeURIComponent(wallet)}`);
  return (await res.json()) as HolderStatus;
}

export async function claimHolderCredits(wallet: string) {
  return post<{ credits: number; granted: { address: string; count: number }[]; alreadyClaimed: string[] }>("/api/holders/claim", { wallet });
}

/* ---------- off-chain free-credit claims (holder snapshot, collab lists, owner grants) ---------- */
export type ClaimList = {
  list: string;
  label: string;
  kind: "holders" | "collab" | "grants";
  ready: boolean;
  enabled: boolean;
  available: number;
  onList: number;
  message: string;
  block?: number;
  holders?: number;
  items: { address: string; credits: number; via: string; claimed: boolean }[];
};
export type ClaimsStatus = { wallet: string; signatureRequired: boolean; lists: ClaimList[]; available: number; error?: string };

export async function claimsStatus(wallet: string): Promise<ClaimsStatus> {
  const res = await fetch(`/api/claims/status?wallet=${encodeURIComponent(wallet)}`);
  return (await res.json()) as ClaimsStatus;
}

type ClaimResult = { credits: number; granted: { list: string; label: string; credits: number }[]; already: { list: string }[]; capped: { list: string; reason: string }[]; error?: string };

/** Claims one list. A signed-in session is already proof of this wallet, so no second signature. Without a session, live still asks for a free (no-transaction) wallet signature. */
export async function claimList(wallet: string, list: string, signatureRequired: boolean) {
  let extra: Record<string, unknown> = {};
  const { getSession } = await import("./gate");
  if (signatureRequired && !getSession()) {
    const m = await (await fetch(`/api/claims/message?wallet=${encodeURIComponent(wallet)}&list=${encodeURIComponent(list)}`)).json();
    const { signWithWallet } = await import("./walletFlow");
    try {
      extra = { issuedAt: m.issuedAt, signature: await signWithWallet(wallet, m.message) };
    } catch (e) {
      return { status: 0, data: { error: (e as Error)?.message || "Sign with your wallet to claim.", credits: 0, granted: [], already: [], capped: [] } as ClaimResult };
    }
  }
  return post<ClaimResult>("/api/claims/claim", { wallet, list, ...extra });
}

export type PassAward = {
  awarded: boolean;
  alreadyMaxed: boolean;
  justMaxed: boolean;
  mintPasses: number;
  passNo?: number;
  message?: string;
  error?: string;
};

export type CreditTransfer = { id: string; from: string; to: string; credits: number; at: number };
export type WalletLedger = {
  wallet: string;
  mintPasses: number;
  passNo?: number;
  incoming: CreditTransfer[];
  outgoing: CreditTransfer[];
  leftoverTransferred: boolean;
  signatureRequired: boolean;
  error?: string;
};

export async function walletLedger(wallet: string) {
  const res = await fetch(`/api/arcade/wallet?wallet=${encodeURIComponent(wallet)}`);
  const data = (await res.json().catch(() => ({}))) as WalletLedger;
  return { status: res.status, data };
}

export async function awardPreviewPass(wallet: string) {
  return post<PassAward>("/api/arcade/award-pass", { wallet, source: "preview" });
}


/** Sign with the injected EVM provider when one exists (Glyph / WalletConnect / browser). */
export async function signPersonal(wallet: string, message: string) {
  const { signWithWallet } = await import("./walletFlow");
  return await signWithWallet(wallet, message);
}

export async function transferLeftoverCredits(wallet: string, to: string, credits: number, signatureRequired: boolean) {
  const m = await (await fetch("/api/arcade/transfer-message", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ wallet, to, credits }),
  })).json() as { message?: string; issuedAt?: number; warning?: string; error?: string };
  if (m.error || !m.message) return { status: 400, data: { error: m.error || "Could not build the transfer message.", transfer: undefined as CreditTransfer | undefined } };
  let signature: string | null = null;
  if (signatureRequired) {
    let why = "";
    signature = await signPersonal(wallet, m.message).catch((e) => ((why = (e as Error)?.message || ""), null));
    if (!signature) return { status: 0, data: { error: why || "Sign with your wallet to transfer.", transfer: undefined as CreditTransfer | undefined } };
  } else {
    signature = await signPersonal(wallet, m.message).catch(() => null);
  }
  return post<{ ok?: boolean; idempotent?: boolean; transfer?: CreditTransfer }>("/api/arcade/transfer", {
    wallet,
    to,
    credits,
    issuedAt: m.issuedAt,
    ...(signature ? { signature } : {}),
  });
}
