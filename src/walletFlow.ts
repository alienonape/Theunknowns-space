/* Wallet sign-in for the arcade. Ported from alienonape.com (js/wallet.js, live Nov 1 2026) and
   Mud Run (public/app.js + wallet-guard.js): Glyph tap cards, in-app "needs Chrome or Safari",
   MetaMask on a phone over WalletConnect (never a dapp-browser link), Step 1 connect / Step 2 sign,
   relay revive when the tab returns, no dead spinner. */
import * as W from "../shared/wallet-guard.mjs";
import { toHex, setSession, type GateStatus } from "./gate";

export type Eip1193 = { request: (a: { method: string; params?: unknown[] }) => Promise<unknown>; isMetaMask?: boolean; isBraveWallet?: boolean; isRabby?: boolean; on?: (e: string, fn: (...a: unknown[]) => void) => void };
export type Via = "glyph" | "walletconnect" | "browser";
/** Turnstile token, or a getter that resolves once the human check passes (lets wallet steps start right away). */
export type HumanToken = string | (() => Promise<string>);
export type SignStep = {
  n: 1 | 2;
  title: string;
  wallet: string;
  href?: string | null;
  ready?: boolean;
  glyph?: boolean;
  actionLabel?: string;
  action?: (() => void) | null;
  waiting?: boolean;
  msg?: string;
  hint?: boolean;
};
export type FlowHandlers = {
  onStep?: (s: SignStep | null) => void;
  onMessage?: (m: string, err?: boolean) => void;
  onBusy?: (via: Via | "metamask" | "") => void;
  /** a Turnstile token is single-use: reset the widget and resolve with a fresh token (used after a failed check) */
  renewHuman?: () => Promise<string>;
};
type FlightTok = { id: string; n: number; cancelled: Promise<never>; live: () => boolean };

const WC_PROJECT_ID = "8d346f9560d43fa1958f51dcc9bab5fa"; // same Reown project as alienonape.com
const WC_BUNDLE = "/vendor/walletconnect/walletconnect.bundle.js";
const GLYPH_BUNDLE = "/admin-vendor/glyph.bundle.js";
const WC_ALLOWED = /^(www\.)?theunknowns\.space$|^unknowns-arcade-preview-alien-e91e\.vercel\.app$|^unknowns-signal-preview-[a-z0-9]+-alien-e91e\.vercel\.app$|^localhost$|^127\.0\.0\.1$/;
const VIA_KEY = "unknowns-play-via";
const WC_PENDING_KEY = "unk_wc_pending";
const WC_RESET_KEY = "unk_wc_reset";
const OPEN_CONNECT_KEY = "unk_open_connect";
const DL_CHOICE = "WALLETCONNECT_DEEPLINK_CHOICE";
const WC_LOAD_MS = 15000;
const WC_SIGN_MS = 4 * 60 * 1000;
const WC_RETURN_HINT_MS = 12000;
/** A new wallet request (pairing URI / sign publish) must be ready this fast, else the relay is restarted and it is retried once. */
const WC_REQ_MS = 8000;
/** A healthy relay hands out a pairing URI / publishes a request well within this; past it the socket is treated as dead. */
const WC_PAIR_MS = 2500;
/** Background this long and the relay socket is likely stale on a phone: restart it on return (shorter trips keep it). */
const RELAY_STALE_HIDDEN_MS = 25000;
/** A pre-warmed MetaMask pairing is used for this long (WalletConnect pairings expire after 5 min). */
const PRE_MAX_MS = 4 * 60_000;
const TRY_AGAIN = "Couldn't reach your wallet app. Tap Try again.";

export const APECHAIN = {
  chainId: 33139,
  hex: "0x8173",
  chainName: "ApeChain",
  nativeCurrency: { name: "APE", symbol: "APE", decimals: 18 },
  rpcUrls: ["https://rpc.apechain.com/http"],
  blockExplorerUrls: ["https://apescan.io"],
};

export const DEV = typeof window === "undefined" ? { mobile: false, android: false, ios: false, desktopSite: false } : W.thisDevice();
const flight = W.singleFlight();
const found: { info?: { name?: string; rdns?: string }; provider: Eip1193 }[] = [];

if (typeof window !== "undefined") {
  window.addEventListener("eip6963:announceProvider", ((e: Event) => {
    const d = (e as CustomEvent).detail;
    if (d?.provider) found.push(d);
  }) as EventListener);
  window.dispatchEvent(new Event("eip6963:requestProvider"));
}

export function pickProvider(): Eip1193 | null {
  const mm = found.find((x) => /metamask/i.test(x.info?.name || "") || /io.metamask/i.test(x.info?.rdns || ""));
  return (mm || found[0])?.provider || (typeof window !== "undefined" ? ((window as unknown as { ethereum?: Eip1193 }).ethereum ?? null) : null);
}
export function injectedName(): string {
  const mm = found.find((x) => /metamask/i.test(x.info?.name || "") || /io.metamask/i.test(x.info?.rdns || ""));
  if (mm?.info?.name) return mm.info.name;
  const eth = typeof window !== "undefined" ? (window as unknown as { ethereum?: Eip1193 }).ethereum : undefined;
  if (eth?.isMetaMask) return "MetaMask";
  if (found[0]?.info?.name) return found[0].info.name;
  return eth ? "Browser wallet" : "MetaMask";
}
export const isMobile = () => DEV.mobile;
export const webview = () => (typeof window === "undefined" ? null : W.webviewName(navigator.userAgent, pickProvider(), DEV.mobile));
export const inApp = () => (typeof window === "undefined" ? null : W.inAppWallet(navigator.userAgent, pickProvider(), DEV.mobile));
export const wcAllowed = () => typeof location !== "undefined" && WC_ALLOWED.test(location.hostname);
export const browserLink = () => (typeof location === "undefined" ? null : W.openInBrowserLink(location.origin + "/", DEV));
export const getVia = (): string => { try { return localStorage.getItem(VIA_KEY) || ""; } catch { return ""; } };
export const setVia = (v: string) => { try { localStorage.setItem(VIA_KEY, v); } catch {} };
export const shouldReopenConnect = () => { try { const v = sessionStorage.getItem(OPEN_CONNECT_KEY); if (v) sessionStorage.removeItem(OPEN_CONNECT_KEY); return !!v; } catch { return false; } };
export const needsChromeOrSafari = "needs Chrome or Safari";

type WC = {
  appKit?: { getUniversalProvider?: () => Promise<UP | null>; subscribeEvents?: (fn: (ev: unknown) => void) => void; getState?: () => { open?: boolean } };
  open: () => Promise<void>;
  close: () => void;
  disconnect: () => Promise<void>;
  address: () => string | null;
  personalSign?: (hex: string, addr: string) => Promise<string>;
  signMessage?: (msg: string, addr: string) => Promise<string>;
  pairWc?: () => Promise<unknown>;
  wcUri?: () => string | null;
  sendTransaction?: (tx: Record<string, string>, chainId: number) => Promise<string>;
  sessionChains?: () => Promise<number[]>;
  diag?: () => { wcUri?: boolean; state?: { open?: boolean } };
};
type UP = {
  session?: { topic?: string; namespaces?: { eip155?: { accounts?: string[] } }; expiry?: number; peer?: { metadata?: { name?: string; redirect?: { native?: string; universal?: string } } } };
  on?: (e: string, fn: (u: string) => void) => void;
  client?: { request?: (r: { topic: string; chainId: string; request: { method: string; params: unknown[] } }) => Promise<unknown>; disconnect?: (r: { topic: string; reason: { code: number; message: string } }) => Promise<void>; session?: { getAll?: () => { topic?: string; namespaces?: { eip155?: { accounts?: string[] } }; expiry?: number; pairingTopic?: string }[] }; core?: { pairing?: { disconnect?: (p: { topic: string }) => Promise<void> }; relayer?: { connected?: boolean; publish?: (topic: string, message: string, opts?: Record<string, unknown>) => Promise<void>; request?: (r: { method: string; params: unknown }) => Promise<unknown>; handleBatchMessageEvents?: (m: unknown[]) => Promise<void>; subscriber?: { topics?: string[] }; connectionAttemptInProgress?: boolean; restartTransport?: () => Promise<void>; transportOpen?: () => Promise<void>; publisher?: { checkQueue?: () => void }; subscribe?: (topic: string) => Promise<string>; provider?: { connection?: { socket?: { close?: () => void; onclose?: unknown } } }; events?: { once?: (e: string, fn: () => void) => void; on?: (e: string, fn: (m?: { topic?: string }) => void) => void; removeListener?: (e: string, fn: () => void) => void } }; history?: { records?: Map<unknown, { request?: unknown; response?: { result?: string; error?: unknown } }> }; storage?: { getItem?: (k: string) => Promise<unknown>; removeItem?: (k: string) => Promise<void> } }; events?: { once?: (e: string, fn: (...a: unknown[]) => void) => void } };
};

let handlers: FlowHandlers = {};
let glyphMod: { glyphProvider: (o?: { smartWalletMode?: boolean }) => Eip1193 } | null = null;
let glyphLoading: Promise<unknown> | null = null;
let glyphProv: Eip1193 | null = null;
let wc: WC | null = null;
let wcLoading: Promise<WC> | null = null;
let wcWait: ((a: string | null) => void) | null = null;
let wcPairedHere = false;
let wcSigning: { hex: string; tok: FlightTok; redirect: string | null; poke?: () => void; back?: () => void } | null = null;
let hiddenAt = 0, shownAt = 0, lastRevive = 0, returnHint: ReturnType<typeof setTimeout> | null = null, connectHint: ReturnType<typeof setTimeout> | null = null, refreshOnHideHint: ReturnType<typeof setTimeout> | null = null;
let wcName = "your wallet", lastWcUri: string | null = null, wcOpenedHref: string | null = null, wcChoice: string | null = null, wcConnectT0 = 0;
let openRefusedAt = 0;
/** set when the relay socket is likely dead (long background, a request that never got out); the next request restarts it first */
let staleSuspect = false;
/** Android: set by a WalletConnect reset. AppKit keeps reporting the old address until its (relay-bound) disconnect
 *  finishes, and a disconnect on a dead socket can hang; that stale address must not block the next pre-warm or turn the
 *  next Connect tap into a bare app link (MetaMask opens to its home screen with no Connect request). */
let addrReset = false;
/** Android: why this Connect step is showing again (the automatic re-connect after MetaMask lost the session). */
let connectNote: string | null = null;
const liveAddr = () => (DEV.android && addrReset ? null : wc?.address() || null);
/* Android: the MetaMask button waits ("Preparing MetaMask…") until a pairing is on the relay, so the tap always hands
   MetaMask a real Connect request instead of a bare app link. Never longer than PREP_MAX_MS (then the tap falls back). */
const PREP_MAX_MS = 10000;
let prepWaiting = false, prepTimer: ReturnType<typeof setTimeout> | null = null;
const prepL = new Set<(ready: boolean) => void>();
function setPrep(waiting: boolean) {
  if (prepTimer) { clearTimeout(prepTimer); prepTimer = null; }
  if (waiting) prepTimer = setTimeout(() => setPrep(false), PREP_MAX_MS);
  if (prepWaiting === waiting) return;
  prepWaiting = waiting;
  for (const f of prepL) { try { f(!waiting); } catch { /* ignore */ } }
}
/** Android only: is the MetaMask Connect request ready for the tap? (always true elsewhere) */
export const metaMaskPrepped = () => !DEV.android || !prepWaiting;
export function onMetaMaskPrep(fn: (ready: boolean) => void) { prepL.add(fn); return () => { prepL.delete(fn); }; }
let glyphTapPending: ((v: unknown) => void) | null = null;
const GLYPH_CANCEL = Symbol("glyph-cancel");

if (typeof window !== "undefined") {
  try {
    const o0 = window.open;
    window.open = function (this: Window, ...args: Parameters<typeof window.open>) {
      const r = o0.apply(this, args);
      if (!r) openRefusedAt = Date.now();
      return r;
    } as typeof window.open;
  } catch { /* ignore */ }
  document.addEventListener("visibilitychange", () => onReturn("visibility"));
  window.addEventListener("pageshow", (e) => { if ((e as PageTransitionEvent).persisted) { hiddenAt = Date.now(); onReturn("pageshow"); } });
  window.addEventListener("focus", () => { if (wcSigning || wcWait) onReturn("focus"); });
  window.addEventListener("online", () => onReturn("online"));
  window.addEventListener("pagehide", () => { hiddenAt = Date.now(); });
}

const tapLive = () => !(typeof navigator !== "undefined" && navigator.userActivation && navigator.userActivation.isActive === false);
const popupBlocked = (e: unknown, t0: number) => W.classify(e) === "popup" || openRefusedAt >= t0;
const say = (m: string, err = false) => handlers.onMessage?.(m, err);
let lastStep: SignStep | null = null;
const setStep = (s: SignStep | null) => { lastStep = s; handlers.onStep?.(s); };
const setBusy = (v: Via | "metamask" | "") => handlers.onBusy?.(v);

function apiErr(msg: string) { const e = new Error(msg); (e as Error & { mrApi: boolean }).mrApi = true; return e; }

async function j<T>(path: string, body?: unknown): Promise<{ status: number; data: T & { error?: string } }> {
  const res = await fetch(path, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as T & { error?: string } };
}

export async function ensureApeChain(p: Eip1193): Promise<void> {
  try {
    const id = String(await p.request({ method: "eth_chainId" }));
    if (parseInt(id, 16) === APECHAIN.chainId || id === String(APECHAIN.chainId) || id.toLowerCase() === APECHAIN.hex) return;
  } catch { /* some wallets skip eth_chainId; try the switch anyway */ }
  try {
    await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: APECHAIN.hex }] });
    return;
  } catch (e) {
    const code = W.codeOf(e);
    if (code === 4001 || W.classify(e) === "rejected") throw apiErr("Switch to ApeChain (33139) in your wallet, then try again.");
    if (code !== 4902 && !/unrecognized|not added|unrecognized chain/i.test(W.textOf(e))) {
      // method missing or a soft failure: do not block sign-in
      if (code === -32601 || /method not found|does not exist/i.test(W.textOf(e))) return;
    }
  }
  try {
    await p.request({
      method: "wallet_addEthereumChain",
      params: [{ chainId: APECHAIN.hex, chainName: APECHAIN.chainName, nativeCurrency: APECHAIN.nativeCurrency, rpcUrls: APECHAIN.rpcUrls, blockExplorerUrls: APECHAIN.blockExplorerUrls }],
    });
  } catch (e) {
    if (W.classify(e) === "rejected") throw apiErr("Add ApeChain (33139) in your wallet, then try again.");
  }
}

export function preloadGlyph() {
  if (webview()) return Promise.resolve(null);
  return (glyphLoading ||= import(/* @vite-ignore */ GLYPH_BUNDLE).then((m) => { glyphMod = m; glyphProv ||= m.glyphProvider({ smartWalletMode: false }); return m; }).catch((e) => { glyphLoading = null; throw e; }));
}
export function preloadWc() {
  if (wcAllowed()) import(/* @vite-ignore */ WC_BUNDLE).catch(() => {});
}
/** Warm the wallet SDKs before the tap: Glyph bundle, and on phones a fully started WalletConnect (relay open). */
let warmed = false;
export function warmWallets() {
  if (warmed || typeof window === "undefined") return;
  warmed = true;
  if (!webview()) preloadGlyph().catch(() => {});
  const phoneWc = DEV.mobile && !pickProvider() && !inApp() && wcAllowed();
  if (phoneWc) loadWc().catch(() => {});
  else preloadWc();
}

/* One-time sign-in message, fetched as soon as the wallet address is known (overlaps chain switch / relay revive). */
const NONCE_FRESH_MS = 4 * 60_000;
let noncePre: { acct: string; at: number; p: Promise<{ status: number; data: { message: string; nonceToken: string; error?: string } }> } | null = null;
function prefetchNonce(acct: string | undefined | null) {
  const a = String(acct || "").toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(a)) return;
  if (noncePre && noncePre.acct === a && Date.now() - noncePre.at < NONCE_FRESH_MS) return;
  const p = j<{ message: string; nonceToken: string }>("/api/gate/nonce", { wallet: a });
  p.catch(() => {});
  noncePre = { acct: a, at: Date.now(), p };
}
function takeNonce(acct: string) {
  const a = acct.toLowerCase();
  const pre = noncePre; noncePre = null;
  if (pre && pre.acct === a && Date.now() - pre.at < NONCE_FRESH_MS) return pre.p.then((r) => (r.status === 200 ? r : j<{ message: string; nonceToken: string }>("/api/gate/nonce", { wallet: acct })));
  return j<{ message: string; nonceToken: string }>("/api/gate/nonce", { wallet: acct });
}

/** Time from WalletConnect session approval to personal_sign (and publish). No addresses logged. */
let wcSessionT0 = 0;
function wcTime(label: string, extra?: Record<string, unknown>) {
  try {
    performance.mark("unk:" + label);
    const since = wcSessionT0 ? Math.round(performance.now() - wcSessionT0) : null;
    console.info("[unknowns] wc-timing", label, since != null ? `${since}ms after session` : "", extra || "");
  } catch { /* ignore */ }
}
function onSessionAddress(acct: string | undefined | null) {
  const a = String(acct || "");
  if (!a) return;
  addrReset = false;
  if (!wcSessionT0) wcSessionT0 = performance.now();
  prefetchNonce(a);
  wcTime("session-known", { prefetched: true });
}

/** Open the relay if it is down. Do not force a restart when the socket is already connected. */
async function ensureWcRelay() {
  const r = (await wcUp())?.client?.core?.relayer;
  if (r?.connected) return true;
  return reviveWc(false);
}

/** Quick health check before a request: restart only when the socket is down, stuck connecting, or suspected stale.
 *  A healthy socket is used as is (no restart delay); a dead one that still looks open is caught by the request watchdogs. */
async function healthyRelay(ms = 3000) {
  const r = (await wcUp())?.client?.core?.relayer;
  if (!r) return false;
  if (staleSuspect || (r.connectionAttemptInProgress && !r.connected)) return reviveWc(true, ms);
  if (!r.connected) return reviveWc(false, ms);
  return true;
}
/** Pairing-URI budget: 2.5 s on a socket that has been up a while; right after a restart the relay needs longer (~3.5 s). */
const pairBudget = () => (Date.now() - lastRevive < 5000 ? WC_REQ_MS : WC_PAIR_MS);
/** Deep link that makes the wallet show THIS request (WalletConnect's own format: <wallet>/wc?requestId=&sessionTopic=). */
function requestLink(base: string | null, info: { id: number | string; topic: string } | null) {
  if (!base) return null;
  if (!info) return base;
  // Android: a native scheme with a path (metamask://wc?requestId=…) does not bring MetaMask up; the bare app link does.
  if (DEV.android && !/^https:/i.test(base)) return base;
  const e = base.endsWith("/") ? base.slice(0, -1) : base;
  return `${e}/wc?requestId=${encodeURIComponent(String(info.id))}&sessionTopic=${encodeURIComponent(info.topic)}`;
}
/**
 * Send one WalletConnect request (sign / transaction), wait until it is really on the relay, THEN deep-link the wallet to
 * that request. Not on the relay within 2.5 s: restart the socket (the queued request goes out again, no second request)
 * and wait up to 5 s more. `onArmed` gets the request link either way, for the Open button.
 */
function sendThenOpen<T>(up: UP | null, redirect: string | null, label: string, send: () => Promise<T>, onArmed?: (href: string | null, published: boolean) => void, wanted: () => boolean = () => true): Promise<T> {
  // "session_request_sent" fires for THIS request only, after the relay acked its publish (a bare relayer_publish can be
  // some other message, e.g. a session ack, even while this request is stuck on a dead socket)
  const ev = up?.client?.events;
  let info: { id: number | string; topic: string } | null = null;
  let acked: () => void = () => {};
  const sentP = new Promise<void>((r) => { acked = r; });
  const onSent = (e: { id?: number | string; topic?: string }) => { if (!info && e?.id != null && e.topic) { info = { id: e.id, topic: e.topic }; acked(); } };
  try { ev?.once?.("session_request_sent", onSent as (...a: unknown[]) => void); } catch { /* ignore */ }
  const within = (ms: number) => Promise.race([sentP.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);
  // The SDK keeps an unacked publish on the (maybe dead) socket for 15 s before it queues it for a re-send; match our
  // 2.5 s watchdog so the request is queued in time to go out again on the restarted socket.
  try { const pub = up?.client?.core?.relayer?.publisher as { initialPublishTimeout?: number } | undefined; if (pub && (pub.initialPublishTimeout ?? 0) > WC_PAIR_MS) pub.initialPublishTimeout = WC_PAIR_MS; } catch { /* ignore */ }
  const t0 = performance.now();
  const p = send();
  p.catch(() => {}).finally(() => acked());
  (async () => {
    let ok = ev?.once ? await within(WC_PAIR_MS) : await waitPublished(up, WC_PAIR_MS);
    if (!ok && wanted()) {
      // not on the relay: the socket is dead. Restart it; the SDK re-publishes the queued request (no duplicate request)
      console.warn(`[unknowns] ${label} request not on the relay after ${WC_PAIR_MS}ms, restarting the relay`);
      staleSuspect = true;
      const tr = performance.now();
      const up2 = await reviveWc(true, 3000);
      const rl = up?.client?.core?.relayer;
      wcTime(`${label}-relay-restart`, { connected: up2, ms: Math.round(performance.now() - tr), attempt: !!rl?.connectionAttemptInProgress, queue: (rl?.publisher as { queue?: Map<unknown, unknown> } | undefined)?.queue?.size });
      // re-send once on the fresh socket (same request id, so the wallet shows it once), instead of waiting for the SDK's 5 s retry tick
      if (!info) await new Promise((r) => setTimeout(r, 150)); // let the timed-out publish land in the queue
      try { const pub = up?.client?.core?.relayer?.publisher; if (!info && pub?.checkQueue) pub.checkQueue(); } catch { /* ignore */ }
      ok = await within(5000);
    }
    if (!wanted()) return;
    ok = ok && !!info;
    const href = requestLink(redirect, info);
    wcTime(`${label}-published`, { ok, ms: Math.round(performance.now() - t0), requestLink: !!info });
    onArmed?.(href, ok);
    if (!ok || !href || document.visibilityState !== "visible" || tapOpenedRecently()) return;
    const ua = navigator.userActivation;
    if (!ua || ua.isActive) openWallet(href, label);
  })().catch(() => {});
  return p;
}
/** Forget every in-memory WalletConnect step (pending connect, pending sign, chosen wallet, old URIs, prefetched nonce). */
function resetWcState() {
  const w = wcWait; wcWait = null; if (w) { try { w(null); } catch { /* ignore */ } }
  wcSigning = null; wcPairedHere = false; lastWcUri = null; wcOpenedHref = null; wcChoice = null; wcSessionT0 = 0; noncePre = null;
  if (connectHint) { clearTimeout(connectHint); connectHint = null; }
  if (refreshOnHideHint) { clearTimeout(refreshOnHideHint); refreshOnHideHint = null; }
  if (returnHint) { clearTimeout(returnHint); returnHint = null; }
  try { sessionStorage.removeItem(WC_PENDING_KEY); localStorage.removeItem(DL_CHOICE); } catch { /* ignore */ }
  pre = null; payHref = null; tapOpened = null; deliveredConnectUri = null; refreshPairBusy = null; oldConnectUris = []; pickupGen++;
  try { localStorage.removeItem(OPEN_KEY); } catch { /* ignore */ }
  staleSuspect = true; // the next pairing (usually the pre-warm, off the tap path) restarts the relay socket first
  addrReset = true;
  lastReqPub = null;
  connectNote = null;
}
/** Drop the WalletConnect session (bounded: a stale socket must never hang a disconnect) and all local state. */
async function hardResetWc() {
  const uri = lastWcUri;
  if (DEV.android) { await androidDropAll(); resetWcState(); return; }
  if (wc) { try { await W.withTimeout(wc.disconnect(), 3000); } catch (e) { console.warn("[unknowns] WalletConnect disconnect", e); } }
  await expirePairing(uri);
  resetWcState();
}
/** Android reset: end EVERY WalletConnect session this page holds, on the relay (wc_sessionDelete), so MetaMask drops
 *  them and any sign request it still queues for them (an unanswered request holds back every later one), plus every
 *  pairing of the attempt. All in parallel and bounded: a dead socket can never hang Start over. */
async function androidDropAll() {
  const up = await wcUp();
  const c = up?.client;
  const cur = up?.session?.topic;
  const tasks: Promise<unknown>[] = [];
  if (wc) tasks.push(W.withTimeout(wc.disconnect(), 3000).catch((e) => console.warn("[unknowns] WalletConnect disconnect", e)));
  let n = 0;
  try {
    for (const x of c?.session?.getAll?.() || []) {
      if (!x.topic || x.topic === cur || !c?.disconnect) continue;
      n++;
      tasks.push(W.withTimeout(c.disconnect({ topic: x.topic, reason: { code: 6000, message: "User disconnected." } }), 3000).catch(() => {}));
    }
  } catch { /* ignore */ }
  const uris = new Set([lastWcUri, deliveredConnectUri, pre?.uri || null, ...oldConnectUris].filter(Boolean) as string[]);
  for (const u of uris) tasks.push(expirePairing(u));
  await Promise.all(tasks);
  wcTime("reset-dropped", { sessions: n + (cur ? 1 : 0), pairings: uris.size });
}
const curWcUri = () => { try { return wc?.wcUri?.() || null; } catch { return null; } };
/** Start a pairing and wait for ITS uri (never an older one still sitting in AppKit's state). */
function pairFresh() {
  const prev = curWcUri();
  lastWcUri = null;
  let err: unknown = null;
  const p = wc!.pairWc!().catch((e: unknown) => { err = e || new Error("WalletConnect pairing failed"); });
  return { prev, p, err: () => err };
}
/* ---- Opening the wallet app INSIDE the tap ----
   Android Chrome (and iOS) only launch an app link from a user gesture; a link opened after awaits (pairing, relay ack)
   is silently blocked ("Not allowed to launch"). So the tap handlers call openWalletInTap() synchronously, first thing:
   Connect opens the pre-warmed MetaMask pairing link, Pay brings the connected wallet app forward, and the request
   then lands in the wallet while it is in the foreground. Late auto-opens are skipped; the Open button stays as fallback. */
const OPEN_KEY = "unknowns-wc-open"; // the connected wallet's app link (metamask://), not a secret
let tapOpened: { href: string; at: number } | null = null;
/** The wc: URI already handed to MetaMask in this connect attempt. Re-opening it after a locked unlock is a no-op
 *  (MM parses then drops/dedupes the proposal). A later Open must use a fresh pairing. */
let deliveredConnectUri: string | null = null;
let connectPairGen = 0;
let refreshPairBusy: Promise<string | null> | null = null;
const tapOpenedRecently = () => !!tapOpened && Date.now() - tapOpened.at < 15000;
let payHref: string | null = null;
function rememberOpenBase(href: string | null) { if (href) { try { localStorage.setItem(OPEN_KEY, href); } catch { /* ignore */ } } }
function storedOpenBase() { try { return localStorage.getItem(OPEN_KEY); } catch { return null; } }
/** Call synchronously at the very start of the Connect-with-MetaMask / Pay tap handler. Returns true if it opened the app.
 *  Android only (iOS unchanged): every tap opens MetaMask. A fresh pairing URI is used when we have one and there is no
 *  stale session we are about to drop; otherwise the bare app link, so a consumed pre-warm or leftover address can never
 *  swallow the gesture. */
export function openWalletInTap(kind: "connect" | "pay"): boolean {
  if (typeof window === "undefined" || !DEV.android || pickProvider() || inApp()) return false; // Android only; iOS unchanged
  let href: string | null = null;
  if (kind === "connect") {
    const stale = !!liveAddr();
    // the pre-warmed pairing (adopted by the new attempt), or the pairing a still-running attempt is waiting on.
    // Never a leftover URI from an attempt that already ended: nobody would be listening for its approval.
    const uri = preFresh() ? pre!.uri : (wcWait ? lastWcUri : null);
    href = W.androidOpenHref({ uri, staleSession: stale });
  } else {
    payHref = null;
    href = storedOpenBase() || W.METAMASK_NATIVE;
  }
  if (!href) return false;
  tapOpened = { href, at: Date.now() };
  if (kind === "connect") markConnectDelivered(preFresh() ? pre!.uri : lastWcUri, href);
  wcTime("tap-open", { kind, bare: href === W.METAMASK_NATIVE });
  location.href = href;
  return true;
}
function markConnectDelivered(uri: string | null, href?: string | null) {
  const u = (uri && W.wcPairingTopic(uri) ? uri : null) || W.uriFromWcLink(href || "");
  if (u) deliveredConnectUri = u;
}
async function expirePairing(uri: string | null) {
  const topic = W.wcPairingTopic(uri);
  if (!topic) return;
  try {
    const up = await wcUp();
    const pairing = up?.client?.core?.pairing;
    if (pairing?.disconnect) await W.withTimeout(pairing.disconnect({ topic }), 3000);
  } catch (e) { console.warn("[unknowns] expire pairing", e); }
}
function showContinueFresh(uri: string | null = lastWcUri, why = "refresh") {
  const link = (uri && W.metaMaskWcLink(uri)) || W.METAMASK_NATIVE;
  const msg = connectNote
    ? `${connectNote} Tap “Continue in MetaMask”, approve “Connect”, then come back here.`
    : `Tap “Continue in MetaMask” to send a new Connect request (the last one was dropped when the app was locked). Approve it there, then come back here.`;
  setStep({ n: 1, wallet: wcName, title: `Approve “Connect” in ${wcName}`, href: link, ready: true, action: androidConnectAction(link), actionLabel: "Continue in MetaMask", hint: true, msg });
  say(msg);
  wcTime("connect-continue-ready", { why, hasUri: !!uri });
}
/** When a pairing was already handed to a locked MetaMask, drop it and start a new one so Open can send a URI MM has never seen. */
async function refreshConnectPairing() {
  if (!DEV.android || !wcWait) return null;
  if (refreshPairBusy) return refreshPairBusy;
  refreshPairBusy = (async () => {
    const old = lastWcUri;
    const gen = ++connectPairGen;
    wcTime("connect-refresh-start");
    setStep({ n: 1, wallet: wcName, title: `Approve “Connect” in ${wcName}`, href: null, ready: false, msg: "Preparing a new MetaMask request…" });
    say("Preparing a new MetaMask request… Tap “Continue in MetaMask” when it appears.");
    const dropLeftover = (liveAddr() && !wcPairedHere) ? W.withTimeout(wc!.disconnect(), 3000).catch(() => {}) : Promise.resolve();
    // keep the old pairing (no expire): if MetaMask did get it after all, its late approval still connects
    if (old && !oldConnectUris.includes(old)) oldConnectUris.push(old);
    await dropLeftover;
    await healthyRelay();
    if (!wcWait || connectPairGen !== gen) return null;
    const pr = pairFresh();
    const uri = await waitFreshUri({ live: () => !!wcWait && connectPairGen === gen } as FlightTok, pr.prev, pairBudget(), pr.err);
    if (!wcWait || connectPairGen !== gen) return null;
    if (uri && !pr.err()) {
      lastWcUri = uri;
      deliveredConnectUri = null;
      ensurePairingSub(uri);
      // a new pairing makes the SDK unsubscribe pending ones: listen on the earlier ones again
      for (const ms of [0, 1500, 4000]) setTimeout(() => { if (wcWait) for (const o of oldConnectUris) ensurePairingSub(o); }, ms);
      showContinueFresh(uri, "refresh");
      wcTime("connect-refresh-ready");
      return uri;
    }
    staleSuspect = true;
    setStep({ n: 1, wallet: wcName, title: `Approve “Connect” in ${wcName}`, href: W.METAMASK_NATIVE, ready: true, action: androidConnectAction(W.METAMASK_NATIVE), actionLabel: "Continue in MetaMask", hint: true, msg: "Couldn't prepare a new request. Tap “Continue in MetaMask” to try again, or Start over." });
    return null;
  })();
  try { return await refreshPairBusy; } finally { refreshPairBusy = null; }
}
/** Open MetaMask inside the tap with a pairing URI it has not already been given. Never re-opens a burned (locked-drop) URI. */
function androidConnectAction(link: string) {
  return () => {
    if (lastWcUri && deliveredConnectUri === lastWcUri) {
      wcTime("connect-tap-burned");
      void refreshConnectPairing();
      return;
    }
    const href = (lastWcUri && W.metaMaskWcLink(lastWcUri)) || link || W.METAMASK_NATIVE;
    markConnectDelivered(lastWcUri, href);
    tapOpened = { href, at: Date.now() };
    location.href = href; // inside the tap
    wcTime("connect-tap-open");
    ensurePairingSub(lastWcUri);
    void ensureWcRelay().then(() => ensurePairingSub(lastWcUri)).catch(() => {});
  };
}
/** Link for the pay sheet's "Open wallet" button: THIS payment request once it is on the relay, else the wallet app. */
export function payOpenHref() { return payHref || storedOpenBase(); }
/** Make sure the page listens on the pairing topic on the CURRENT socket (a subscribe sent on a dead socket is lost in a
 *  restart; the relay keeps MetaMask's approval for this topic, so a late subscribe still receives it). Idempotent. */
function ensurePairingSub(uri: string | null) {
  const m = uri && /^wc:([0-9a-f]{64})@/i.exec(uri);
  if (!m) return;
  wcUp().then((up) => {
    const r = up?.client?.core?.relayer;
    if (r?.subscribe) return W.withTimeout(r.subscribe(m[1]), 5000);
  }).catch(() => {});
}
/* Pre-warmed MetaMask pairing: made when the connect sheet opens, so the tap deep-links MetaMask instantly (inside the tap's
   user activation, which a slow pairing would miss). */
let pre: { uri: string; at: number; p: Promise<unknown>; err: () => unknown } | null = null;
let preBusy: Promise<void> | null = null;
const preFresh = () => !!pre && Date.now() - pre.at < PRE_MAX_MS && !pre.err();
export function prewarmMetaMask() {
  if (typeof window === "undefined" || preBusy || preFresh() || !DEV.mobile || pickProvider() || inApp() || !wcAllowed()) return;
  if (DEV.android && !flight.busy()) setPrep(true);
  preBusy = (async () => {
    try {
      await loadWc();
      if (typeof wc?.pairWc !== "function" || liveAddr() || flight.busy()) return;
      await healthyRelay();
      // ONE attempt: a tap during the pre-warm adopts it (two pairings in flight would share AppKit's URI state)
      const any = { live: () => true } as FlightTok;
      const pr = pairFresh();
      const uri = await waitFreshUri(any, pr.prev, pairBudget(), pr.err);
      if (uri && !pr.err()) { pre = { uri, at: Date.now(), p: pr.p, err: pr.err }; wcTime("prewarm-ready"); }
      else staleSuspect = true; // no URI from the relay: the tap restarts it before its own pairing
    } catch (e) { console.warn("[unknowns] MetaMask pre-warm", e); } finally { preBusy = null; if (DEV.android) setPrep(false); }
  })();
}
function waitFreshUri(tok: FlightTok, prev: string | null, ms: number, failed: () => unknown) {
  return new Promise<string | null>((res) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      const c = [lastWcUri, curWcUri()].find((u) => u && /^wc:/.test(u) && u !== prev) || null;
      if (c) { clearInterval(iv); res(c); }
      else if (!tok.live() || failed() || Date.now() - t0 > ms) { clearInterval(iv); res(null); }
    }, 100);
  });
}

/** Deep-link to the already-paired wallet (session native / metamask://), never a new wc: pairing URI. */
function sessionOpenHref(up: UP | null) {
  return walletRedirect(up);
}

async function loadWc(): Promise<WC> {
  if (wc) return wc;
  wcLoading ||= import(/* @vite-ignore */ WC_BUNDLE).then((m) => m.initWalletConnect({
    projectId: WC_PROJECT_ID,
    metadata: {
      name: "The Unknowns Arcade",
      description: "Sign in with one free message. Coins are a normal transfer to the arcade treasury.",
      url: location.origin,
      icons: [location.origin + "/coins/coin_gold.png"],
    },
    themeVariables: {
      "--w3m-accent": "#ff148c",
      "--w3m-color-mix": "#0d0a15",
      "--w3m-color-mix-strength": 28,
      "--w3m-font-family": "system-ui, sans-serif",
      "--w3m-border-radius-master": "8px",
    },
    onAddress: (a: string) => {
      addrReset = false;
      if (wcWait) {
        wcUp().then((up) => {
          const fresh = W.freshSessionAddress(up?.session, wcConnectT0);
          if (!fresh || !wcWait) return;
          onSessionAddress(fresh);
          const r = wcWait; wcWait = null; r(fresh);
        }).catch(() => {});
        return;
      }
      if (wcSigning || wcPairedHere) onSessionAddress(a);
    },
    onDisconnect: () => {},
    onProblem: (msg: string) => {
      console.warn("[unknowns] WalletConnect (AppKit)", msg);
      if (wcSigning) return;
      const k = W.classify(msg);
      if (k === "rejected" || k === "unknown") return;
      say(/origin|allow/i.test(msg) ? `WalletConnect: this site is not on the Reown project's allowed origins (${location.hostname}). Add the preview alias in Reown, or use Glyph.` : W.friendly(msg, "wc"), true);
    },
  })).then((k: WC) => {
    wc = k;
    try { performance.mark("unk:wc-ready"); } catch { /* ignore */ }
    lastRevive = Date.now(); // the relay socket was just opened: no restart needed on the first tap
    Promise.resolve(k.appKit?.getUniversalProvider?.()).then((up) => up?.on?.("display_uri", (u) => { lastWcUri = u; })).catch(() => {});
    try { k.appKit?.subscribeEvents?.((ev) => { const d = (ev as { data?: { event?: string; properties?: { name?: string } } })?.data || ev as { event?: string; properties?: { name?: string } }; if (d && (d as { event?: string }).event === "SELECT_WALLET" && (d as { properties?: { name?: string } }).properties?.name) wcName = W.walletLabel((d as { properties: { name: string } }).properties.name); }); } catch { /* ignore */ }
    watchWcOpen();
    if (DEV.android) hookPublish(); // Android only (iOS unchanged)
    return k;
  }).catch((e) => { wcLoading = null; throw e; });
  return W.withTimeout(wcLoading, WC_LOAD_MS, W.LOAD_TIMEOUT);
}

async function wcUp(): Promise<UP | null> {
  if (!wc?.appKit?.getUniversalProvider) return null;
  try { return await W.withTimeout(wc.appKit.getUniversalProvider(), 5000); } catch { return null; }
}
function fastCloseOnRestart(r: NonNullable<NonNullable<UP["client"]>["core"]>["relayer"]) {
  try {
    const so = r?.provider?.connection?.socket as { __unkFast?: number; close?: () => void; onclose?: unknown } | undefined;
    if (!so || so.__unkFast || typeof so.close !== "function") return;
    so.__unkFast = 1;
    const P = Object.getPrototypeOf(so);
    so.close = function () {
      try { P.close.call(so); } catch { /* ignore */ }
      const h = so.onclose; so.onclose = null;
      if (typeof h === "function") { try { (h as (e: CloseEvent) => void)(new CloseEvent("close", { code: 1006, reason: "stale after background" })); } catch { /* ignore */ } }
    };
  } catch { /* ignore */ }
}
async function reviveWc(force: boolean, ms = 10000) {
  const r = (await wcUp())?.client?.core?.relayer; if (!r) return false;
  try {
    if (force) {
      fastCloseOnRestart(r);
      // a connect attempt hung on a stale socket (waiting forever for subscribe acks) makes restartTransport a silent no-op:
      // close that socket so the attempt fails over to a new one
      if (r.connectionAttemptInProgress) { try { r.provider?.connection?.socket?.close?.(); } catch { /* ignore */ } }
    }
    if (force && typeof r.restartTransport === "function") await W.withTimeout(r.restartTransport(), ms);
    else if (!r.connected && typeof r.transportOpen === "function") await W.withTimeout(r.transportOpen(), ms);
    lastRevive = Date.now();
    if (r.connected) staleSuspect = false;
  } catch (e) { console.warn("[unknowns] WalletConnect relay reconnect", e); }
  return !!r.connected;
}

function watchWcOpen() {
  if (typeof window === "undefined" || (window as unknown as { __unkWcOpenWatch?: number }).__unkWcOpenWatch) return;
  (window as unknown as { __unkWcOpenWatch: number }).__unkWcOpenWatch = 1;
  const o = window.open;
  window.open = function (this: Window, u?: string | URL, ...rest: unknown[]) {
    try {
      const t = String(u || ""), i = t.indexOf("wc?uri=");
      if (i > 0) {
        const h = W.safeDeepLink(t.slice(0, i)); if (h) wcOpenedHref = h;
        const x = decodeURIComponent(t.slice(i + 7)); if (/^wc:/.test(x)) lastWcUri = x;
      }
    } catch { /* ignore */ }
    return o.apply(this, [u, ...(rest as [])] as unknown as Parameters<typeof window.open>);
  } as typeof window.open;
}
function peekWcChoice() {
  let j: { name?: string; href?: string } | null = null;
  try { j = JSON.parse(localStorage.getItem(DL_CHOICE) || "null"); } catch { /* ignore */ }
  if (j?.name) wcName = W.walletLabel(j.name);
  return typeof j?.href === "string" ? j.href : null;
}
function showConnectStep(back: boolean) {
  if (!wcWait || !DEV.mobile) return;
  // Android: a URI already delivered to a locked MetaMask is burned — don't offer to re-open it.
  if (DEV.android && back && deliveredConnectUri && lastWcUri && deliveredConnectUri === lastWcUri) {
    void refreshConnectPairing();
    return;
  }
  const href = peekWcChoice() || wcOpenedHref || wcChoice;
  const link = W.wcConnectLink(href, lastWcUri) || (DEV.android ? W.METAMASK_NATIVE : null);
  const msg = back
    ? (DEV.android ? `Finishing the connection with ${wcName}… If no request appeared, unlock it if needed, then tap “Open ${wcName}”.` : `Finishing the connection with ${wcName}…`)
    : "Then come back here. Step 2 is one free sign message (no gas).";
  setStep({ n: 1, wallet: wcName, title: `Approve “Connect” in ${wcName}`, href: link, ready: !!link, action: DEV.android && link ? androidConnectAction(link) : undefined, msg });
  say(msg);
}
async function takeWcDeepLinkChoice(up: UP | null) {
  let raw: string | null = null;
  try { raw = localStorage.getItem(DL_CHOICE); localStorage.removeItem(DL_CHOICE); } catch { /* ignore */ }
  const st = up?.client?.core?.storage;
  if (st) { try { raw = raw || ((await st.getItem?.(DL_CHOICE)) as string); await st.removeItem?.(DL_CHOICE); } catch { /* ignore */ } }
  let href: string | null = null;
  try { const j = typeof raw === "string" ? JSON.parse(raw) : raw; href = j && j.href; if (j && j.name) wcName = W.walletLabel(j.name); } catch { /* ignore */ }
  if (href) wcChoice = href;
  return wcChoice;
}
function walletRedirect(up: UP | null) {
  if (!DEV.mobile) return null;
  const md = up?.session?.peer?.metadata, rd = md?.redirect || {};
  return W.pickWalletRedirect({ choice: wcChoice || undefined, native: rd.native, universal: rd.universal }, DEV.android);
}
function waitPublished(up: UP | null, ms: number) {
  const ev = up?.client?.core?.relayer?.events;
  if (!ev?.once) return new Promise<boolean>((r) => setTimeout(() => r(false), 1500));
  return new Promise<boolean>((r) => {
    let done = false;
    const h = () => { if (!done) { done = true; r(true); } };
    ev.once?.("relayer_publish", h);
    setTimeout(() => { if (!done) { done = true; try { ev.removeListener?.("relayer_publish", h); } catch { /* ignore */ } r(false); } }, ms);
  });
}
function openWallet(url: string | null, _why: string) { if (url) location.href = url; }

async function wcAnswerFromHistory(hex: string) {
  const up = await wcUp(); const h = up?.client?.core?.history;
  if (!h?.records) return null;
  for (const rec of h.records.values()) {
    let req = ""; try { req = JSON.stringify(rec.request || {}); } catch { /* ignore */ }
    if (!req.includes("personal_sign") || !req.includes(hex)) continue;
    if (rec.response && typeof rec.response.result === "string" && /^0x[0-9a-f]{130}$/i.test(rec.response.result)) return { sig: rec.response.result };
    if (rec.response && rec.response.error) return { error: rec.response.error };
  }
  return null;
}

async function wcPersonalSign(hex: string, acct: string, nonce: string, tok: FlightTok) {
  wcTime("sign-enter");
  // Do not block the sign request on a forced relay restart (that can take seconds after the tab was backgrounded).
  // If the socket is already up, send immediately; if not, only open the transport.
  await healthyRelay();
  wcTime("relay-ready");
  const up = await wcUp();
  await takeWcDeepLinkChoice(up);
  const redirect = sessionOpenHref(up);
  rememberOpenBase(redirect);
  if (wcName === "your wallet") { const pm = up?.session?.peer?.metadata; if (pm?.name) wcName = W.walletLabel(pm.name); }
  const step2 = `Sign the free message in ${wcName}`;
  const sentMsg = `Request sent. Tap “Open ${wcName}”, sign the free message (no gas), then come back here.`;
  // The Open button arms with the request link (…/wc?requestId=&sessionTopic=) as soon as the request is on the relay.
  setStep({ n: 2, wallet: wcName, title: step2, href: redirect, ready: false, msg: redirect ? `Sending the sign request to ${wcName}…` : `Open ${wcName} and sign the free message there (no gas), then come back here.` });
  say(redirect ? `Sending the sign request to ${wcName}…` : `Open ${wcName} and sign the free message there (no gas), then come back here.`);
  try { sessionStorage.setItem(WC_PENDING_KEY, JSON.stringify({ nonce, hex, acct, t: Date.now() })); } catch { /* ignore */ }
  wcSigning = { hex, tok, redirect };
  if (DEV.android && redirect) return androidSign(hex, acct, tok, up, redirect, step2);
  const once = () => {
    wcTime("sign-send");
    // the request goes out right away; MetaMask is deep-linked to THIS request once it is on the relay
    return sendThenOpen(up, redirect, "sign", () => (wc!.personalSign ? wc!.personalSign(hex, acct) : wc!.signMessage!(hex, acct)), (href, ok) => {
      if (!wcSigning || wcSigning.hex !== hex) return;
      if (href) wcSigning.redirect = href;
      if (href) setStep({ n: 2, wallet: wcName, title: step2, href, ready: true, msg: ok ? sentMsg : `Tap “Open ${wcName}” and sign the free message there (no gas), then come back here.` });
      say(ok ? sentMsg : `Tap “Open ${wcName}” and sign the free message there (no gas), then come back here.`);
    }, () => !!wcSigning && wcSigning.hex === hex);
  };
  const fromHistory = new Promise<string>((res, rej) => {
    wcSigning!.poke = async () => {
      const a = await wcAnswerFromHistory(hex).catch(() => null);
      if (a && a.sig) res(a.sig); else if (a && a.error) rej(a.error);
    };
  });
  const send = (async () => {
    try { return await once(); }
    catch (e) {
      if (W.classify(e) !== "publish") throw e;
      console.warn("[unknowns] WalletConnect publish failed, reconnecting + retrying once", e);
      await reviveWc(true);
      const again = await wcAnswerFromHistory(hex).catch(() => null);
      if (again && again.sig) return again.sig;
      await takeWcDeepLinkChoice(up);
      return await once();
    }
  })();
  try { return await W.withTimeout(Promise.race([send, fromHistory]), WC_SIGN_MS); }
  finally { wcSigning = null; if (returnHint) clearTimeout(returnHint); if (connectHint) clearTimeout(connectHint); }
}

/* ---- Android Step 2 (sign) ----
   The sign request goes out as soon as the session lands and we wait for the relay's ack, so the "Open MetaMask" tap
   only opens the app (inside the tap) and MetaMask finds the request when it comes forward. No answer after a trip to
   MetaMask: pull the relay (an answer sent while our socket was dead is still there), then publish the SAME request again
   (same id and bytes, so MetaMask never shows it twice). A "session" error only ends the attempt after a real check. */
/** The last sign/transaction request handed to the relay (encrypted bytes + publish options), for an exact re-send. */
let lastReqPub: { topic: string; message: string; opts: Record<string, unknown>; at: number } | null = null;
/** Android: when the relay last handed the SDK a message (any topic). */
let lastInboundAt = 0;
/** Android Step 2 return: after a live socket answered a fetch, wait this long (nothing arriving) before re-sending. */
const SIGN_QUIET_MS = 2500;
function hookPublish() {
  wcUp().then((up) => {
    const r = up?.client?.core?.relayer as (NonNullable<NonNullable<NonNullable<UP["client"]>["core"]>["relayer"]> & { __unkPub?: number }) | undefined;
    if (!r?.publish || r.__unkPub) return;
    r.__unkPub = 1;
    // any message the relay hands the SDK (pushed or pulled): while one is arriving, a re-send would be wrong
    try { r.events?.on?.("relayer_message", () => { lastInboundAt = Date.now(); }); } catch { /* ignore */ }
    const p0 = r.publish.bind(r);
    r.publish = (topic: string, message: string, opts?: Record<string, unknown>) => {
      try { if (opts && opts.tag === 1108) lastReqPub = { topic, message, opts, at: Date.now() }; } catch { /* ignore */ }
      return p0(topic, message, opts);
    };
  }).catch(() => {});
}
/** Publish the captured request again on the current socket. MetaMask's SDK drops a copy it already has. */
async function republishSign(why: string) {
  const x = lastReqPub;
  if (!x || Date.now() - x.at > 4 * 60_000) return false;
  try {
    await healthyRelay(3000);
    const r = (await wcUp())?.client?.core?.relayer;
    if (!r?.publish) return false;
    const internal = { ...((x.opts.internal as Record<string, unknown>) || {}), throwOnFailedPublish: true };
    await W.withTimeout(r.publish(x.topic, x.message, { ...x.opts, internal }), 5000);
    wcTime("sign-resent", { why });
    return true;
  } catch (e) { wcTime("sign-resend-failed", { why, msg: W.textOf(e).slice(0, 80) }); return false; }
}
function logSignErr(e: unknown) {
  try { wcTime("sign-error", { kind: W.classify(e), code: W.codeOf(e), msg: W.textOf(e).replace(/0x[0-9a-f]{6,}/gi, "0x…").slice(0, 160) }); } catch { /* ignore */ }
}
/** The approved session for this account in the SDK's own store (newest first). */
async function storeSessionFor(acct: string) {
  const up = await wcUp();
  const a = acct.toLowerCase();
  let hit: { topic?: string; namespaces?: { eip155?: { accounts?: string[] } }; expiry?: number } | null = null;
  try {
    for (const x of up?.client?.session?.getAll?.() || []) {
      if ((x.namespaces?.eip155?.accounts || []).some((y) => y.toLowerCase().endsWith(":" + a)) && (!x.expiry || x.expiry * 1000 > Date.now())) hit = x;
    }
  } catch { /* ignore */ }
  return { up, s: hit };
}
/** personal_sign through AppKit's provider; if that provider lost (or never got) the session while the SDK still holds
 *  it, send the same request through the SDK on that session instead of failing with "connection lost". */
async function signCall(hex: string, acct: string): Promise<string> {
  try { return String(await (wc!.personalSign ? wc!.personalSign(hex, acct) : wc!.signMessage!(hex, acct))); }
  catch (e) {
    if (W.classify(e) !== "session") throw e;
    logSignErr(e);
    const { up, s } = await storeSessionFor(acct);
    // the provider had this very session: the error is real (or came from the wallet), don't send it again
    if (!s?.topic || !up?.client?.request || (up.session?.topic && up.session.topic === s.topic)) throw e;
    const accts = s.namespaces?.eip155?.accounts || [];
    const hit = accts.find((x) => x.toLowerCase().endsWith(":" + acct.toLowerCase())) || accts[0];
    const chainId = hit ? hit.split(":").slice(0, 2).join(":") : "eip155:33139";
    wcTime("sign-via-store");
    return String(await up.client.request({ topic: s.topic, chainId, request: { method: "personal_sign", params: [hex, acct] } }));
  }
}
/** A sign failure that is the connection's fault, not the player's: the session is gone or expired, or the wallet's SDK
 *  bounced the request on its own with no pop-up (an error with no reason, e.g. "Record was recently deleted" arrives
 *  as an empty error). A rejection, a cancel, a timeout or a server error never counts. */
const isSessionLost = (e: unknown) => { const k = W.classify(e); return k === "session" || k === "expired" || (k === "unknown" && !(e as { mrApi?: boolean })?.mrApi); };
async function androidSign(hex: string, acct: string, tok: FlightTok, up: UP | null, redirect: string, step2: string): Promise<string> {
  const s = wcSigning!;
  const openMsg = `Tap “Open ${wcName}” and sign the free message there (no gas), then come back here.`;
  let published = false, done = false, opens = 0, backGen = 0;
  const live = () => wcSigning === s && !done && tok.live();
  const tap = () => {
    if (!live()) return;
    tapOpened = { href: redirect, at: Date.now() };
    location.href = redirect; // inside the tap; the request is already on the relay (or right behind)
    opens++;
    wcTime("sign-tap-open", { published, opens });
    if (!published) void republishSign("tap-before-ack");
  };
  const show = (msg: string, hint = false) => {
    if (!live()) return;
    setStep({ n: 2, wallet: wcName, title: step2, href: redirect, ready: true, action: tap, msg, hint });
    say(msg);
  };
  // the button works right away: a tap before the ack still opens MetaMask, and the request lands while it is in front
  show(`Sending the sign request to ${wcName}… Tap “Open ${wcName}”, sign the free message (no gas), then come back here.`);
  wcTime("sign-send", { prepublish: true, visible: document.visibilityState === "visible" });
  const p = sendThenOpen(up, null, "sign", () => signCall(hex, acct), (_h, ok) => {
    published = ok;
    wcTime("sign-armed", { ok, opens });
    if (!opens) show(ok ? `Request sent. Tap “Open ${wcName}”, sign the free message (no gas), then come back here.` : openMsg);
  }, live);
  const fromHistory = new Promise<string>((res, rej) => {
    s.poke = async () => {
      const a = await wcAnswerFromHistory(hex).catch(() => null);
      if (a && a.sig) res(a.sig); else if (a && a.error) rej(a.error);
    };
  });
  s.back = () => {
    const g = ++backGen;
    const here = () => live() && g === backGen && document.visibilityState === "visible";
    void (async () => {
      const t0 = performance.now(), ms = () => Math.round(performance.now() - t0);
      wcTime("sign-return", { published, opens });
      if (opens) show(`Checking ${wcName}’s answer…`);
      s.poke?.();
      const r = (await wcUp())?.client?.core?.relayer;
      // Fast pickup, like Step 1: probe the socket right away (no answer within PROBE_MS → replace it), pull the relay's
      // queued messages for the session and pairing topics, and keep pulling + checking every few hundred ms. MetaMask's
      // answer usually sits on the relay because our socket died while Chrome was in the background.
      let liveAt = 0, lastPull = -1e9, kicks = 0, slowShown = false;
      while (here()) {
        if (r?.connected && performance.now() - lastPull >= 400) {
          lastPull = performance.now();
          const ok = await pullPending(PROBE_MS).catch(() => false);
          if (!here()) return;
          s.poke?.();
          if (ok) {
            staleSuspect = false;
            if (!liveAt) { liveAt = performance.now(); wcTime("sign-pulled", { ms: ms(), kicks }); }
          } else {
            liveAt = 0; kicks++;
            wcTime("sign-socket-silent", { ms: ms() });
            await kickRelay(r);
            continue;
          }
        } else if (r && !r.connected && !kickBusy) {
          kicks++;
          wcTime("sign-socket-down", { ms: ms() });
          await kickRelay(r);
          continue;
        }
        if (!here()) return;
        if (!liveAt && !slowShown && ms() > 6000) { slowShown = true; show(`Reconnecting to ${wcName}… keep this page open.`); }
        // re-send only when a live socket has been quiet for a while and the answer is not already here
        if (liveAt && performance.now() - liveAt >= SIGN_QUIET_MS && Date.now() - lastInboundAt >= 1500) break;
        await new Promise((res) => setTimeout(res, 150));
        s.poke?.();
      }
      if (!here()) return;
      const have = await wcAnswerFromHistory(hex).catch(() => null);
      if (have || !here()) { s.poke?.(); return; }
      wcTime("sign-none", { ms: ms(), kicks });
      // still no answer on a live socket: the request may never have reached MetaMask (dead socket during the tap). Same one again.
      const again = await republishSign("return");
      await new Promise((res) => setTimeout(res, 300));
      if (!here() || Date.now() - lastInboundAt < 1500 || await wcAnswerFromHistory(hex).catch(() => null)) { s.poke?.(); return; }
      show(opens
        ? `No answer from ${wcName} yet${again ? ", so we sent the sign request again" : ""}. Tap “Open ${wcName}”, sign the free message (no gas), then come back here.`
        : openMsg, !!opens);
    })();
  };
  const send = (async () => {
    try { return await p; }
    catch (e) {
      if (W.classify(e) !== "publish") throw e;
      console.warn("[unknowns] WalletConnect publish failed, reconnecting + retrying once", e);
      await reviveWc(true);
      const again = await wcAnswerFromHistory(hex).catch(() => null);
      if (again && again.sig) return again.sig;
      return await signCall(hex, acct);
    }
  })();
  try { return await W.withTimeout(Promise.race([send, fromHistory]), WC_SIGN_MS); }
  catch (e) { logSignErr(e); throw e; }
  finally { done = true; if (wcSigning === s) wcSigning = null; if (returnHint) clearTimeout(returnHint); }
}

type LoginRes = { status: number; data: GateStatus & { session: string } & { error?: string; reason?: string } };
/** Login with the signed message. Each Turnstile token is spent by one verify, so the widget is always reset after use;
 *  if the check failed (expired / already used), a fresh token is fetched and the SAME signature is retried, no re-sign. */
async function loginWithHuman(tok: FlightTok | null, nonceToken: string, signature: string, human: string): Promise<LoginRes> {
  let t = human;
  for (let i = 0; ; i++) {
    const l = (await j<GateStatus & { session: string }>("/api/gate/login", { nonceToken, signature, turnstileToken: t })) as LoginRes;
    const renew = handlers.renewHuman;
    if (l.status !== 403 || l.data.reason !== "captcha" || !renew || i >= 2) {
      if (renew && l.status !== 200) renew().catch(() => {}); // the token is spent either way: get the next one ready
      return l;
    }
    say("Refreshing the human check…");
    const next = renew();
    t = tok ? await flight.guard(tok, next) : await next;
    if (tok && !tok.live()) throw W.mrError(W.CANCELLED);
  }
}

async function signIn(acct: string, signFn: (hex: string, a: string, nonce: string) => Promise<string>, how: Via | "wc" | "injected" | "glyph", tok: FlightTok, turnstileToken: HumanToken, prep?: () => Promise<unknown>): Promise<GateStatus & { session: string }> {
  if (!acct) throw apiErr("No account selected.");
  const [n] = await Promise.all([takeNonce(acct), prep ? prep().catch(() => null) : null]);
  if (!tok.live()) throw W.mrError(W.CANCELLED);
  if (n.status !== 200) throw apiErr(n.data.error || "Could not start sign-in.");
  if (how === "wc" || how === "walletconnect") wcTime("nonce-ready", { prefetched: true });
  say(how === "wc" || how === "walletconnect" ? "Waiting for your wallet… approve the sign request in your wallet app (free, no gas), then come back here." : "Waiting for your wallet… sign the message there (free, no gas).");
  const signature = await flight.guard(tok, signFn(toHex(n.data.message), acct, n.data.nonceToken));
  if (!tok.live()) throw W.mrError(W.CANCELLED);
  say("Signature received. Signing you in…");
  // the human check is only needed here, for the server login — if it wasn't finished before the wallet opened,
  // wait for it in the open tab (a hidden tab often never completes Turnstile)
  if (typeof turnstileToken !== "string") say("Waiting for the human check to finish…");
  const human = typeof turnstileToken === "string" ? turnstileToken : await flight.guard(tok, turnstileToken());
  if (!tok.live()) throw W.mrError(W.CANCELLED);
  const l = await loginWithHuman(tok, n.data.nonceToken, signature, human);
  if (l.status !== 200) throw apiErr(l.data.error || "Sign-in failed.");
  try { sessionStorage.removeItem(WC_PENDING_KEY); } catch { /* ignore */ }
  setSession(l.data.session);
  setVia(how === "wc" ? "walletconnect" : how === "injected" ? "browser" : how);
  setStep(null);
  return l.data;
}

function cancelGlyphTap() {
  const p = glyphTapPending; glyphTapPending = null;
  if (p) { setStep(null); p(GLYPH_CANCEL); }
}
function glyphTap<T>(n: 1 | 2, title: string, label: string, note: string, fn: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    let settled = false;
    glyphTapPending = (v) => { if (!settled) { settled = true; if (v === GLYPH_CANCEL) reject(W.mrError(W.CANCELLED)); } };
    const step: SignStep = { n, wallet: "Glyph", glyph: true, title, href: null, ready: true, actionLabel: label, msg: note };
    step.action = () => {
      if (settled) return;
      glyphTapPending = null;
      setStep({ ...step, action: null, waiting: true, ready: false, actionLabel: "Waiting for Glyph…", msg: "Finish in the Glyph window (free, no gas)." });
      say("Finish in the Glyph window (free, no gas).");
      let pr: Promise<T>;
      try { pr = fn(); } catch (e) { pr = Promise.reject(e); }
      settled = true; resolve(pr);
    };
    setStep(step);
    say(note);
  });
}
async function glyphCall<T>(tok: FlightTok, fn: () => Promise<T>, step: [1 | 2, string, string, string]): Promise<T> {
  const t0 = Date.now();
  if (tapLive()) {
    try { return await flight.guard(tok, fn()); }
    catch (e) { if (!popupBlocked(e, t0)) throw e; console.warn("[unknowns] Glyph popup blocked, asking for a tap", e); }
  }
  return await flight.guard(tok, glyphTap(step[0], step[1], step[2], step[3], fn));
}

async function connectGlyph(tok: FlightTok, turnstileToken: HumanToken) {
  if (webview()) throw apiErr(`Glyph ${needsChromeOrSafari}. It can't sign in inside ${webview() === "this app" ? "an in-app browser" : webview() + "'s browser"}. Open this page in Chrome or Safari (where you're logged into X).`);
  say("Opening Glyph… (finish in the Glyph window)");
  if (!glyphMod) await flight.guard(tok, preloadGlyph());
  const p = (glyphProv ||= glyphMod!.glyphProvider({ smartWalletMode: false }));
  let accts = await glyphCall(tok, () => p.request({ method: "eth_requestAccounts" }) as Promise<string[]>, [1, "Connect Glyph", "Open Glyph", "Your browser needs one more tap to open Glyph."]);
  if (!accts?.length) accts = await p.request({ method: "eth_accounts" }) as string[];
  prefetchNonce(accts?.[0]);
  await ensureApeChain(p).catch((e) => { if (W.classify(e) === "api") throw e; });
  return signIn(accts?.[0], (hex, a) => glyphCall(tok, () => p.request({ method: "personal_sign", params: [hex, a] }) as Promise<string>,
    [2, "Sign in with Glyph", "Sign with Glyph", "Glyph is connected. Tap Sign with Glyph to sign the free sign-in message."]), "glyph", tok, turnstileToken);
}

async function connectInjected(tok: FlightTok, turnstileToken: HumanToken) {
  const p = pickProvider();
  if (!p) {
    if (DEV.mobile && !inApp()) return connectMetaMaskWc(tok, turnstileToken);
    throw apiErr("No browser wallet found. Use Glyph or WalletConnect, or open this page in Chrome or Safari.");
  }
  say("Connecting…");
  (p.request({ method: "eth_accounts" }) as Promise<string[]>).then((a) => prefetchNonce(a?.[0])).catch(() => {});
  await ensureApeChain(p);
  const accts = await flight.guard(tok, p.request({ method: "eth_requestAccounts" })) as string[];
  prefetchNonce(accts?.[0]);
  return signIn(accts?.[0], (hex, a) => p.request({ method: "personal_sign", params: [hex, a] }) as Promise<string>, "injected", tok, turnstileToken);
}

async function connectMetaMaskWc(tok: FlightTok, turnstileToken: HumanToken) {
  if (!wcAllowed()) throw apiErr(`MetaMask over WalletConnect is not enabled on ${location.hostname} yet. Use Glyph.`);
  say("Preparing the MetaMask request…");
  const title = "Approve “Connect” in MetaMask";
  await flight.guard(tok, loadWc());
  if (typeof wc?.pairWc !== "function") throw apiErr("WalletConnect bundle without pairWc");
  let acct = liveAddr();
  // Android: one automatic re-connect when MetaMask turns out to have lost the session at the sign step (Step 2)
  for (let round = 0; ; round++) {
  // If this Connect tap already deep-linked a pre-warmed URI, keep that pairing even if we have to drop a
  // stale restored session afterwards — sending MetaMask a different URI than the one we just opened is why
  // the app comes up with no pop-up. Only restore it when we did NOT have an old address (hardReset would
  // kill a pairing that belonged to a session we just deleted).
  const openedHref = tapOpened && Date.now() - tapOpened.at < 20000 ? tapOpened.href : null;
  const keepPre = !acct && preFresh() && openedHref && W.metaMaskWcLink(pre!.uri) === openedHref ? pre : null;
  // an address without a live session (or from an older page state) is stale: drop it and pair fresh
  if (acct && (!wcPairedHere || !(await wcUp())?.session)) { await hardResetWc(); acct = null; }
  if (keepPre && !pre) pre = keepPre;
  if (!acct && preBusy) await Promise.race([preBusy, new Promise((r) => setTimeout(r, 12000))]); // adopt an in-flight pre-warm (bounded: restart 3 s + pairing 8 s)
  if (!(acct || preFresh())) await flight.guard(tok, healthyRelay());
  if (!acct) {
    try { localStorage.removeItem(DL_CHOICE); } catch { /* ignore */ }
    wcName = "MetaMask"; wcChoice = W.METAMASK_NATIVE; wcOpenedHref = W.METAMASK_NATIVE; lastWcUri = null;
    wcConnectT0 = Date.now();
    wcSessionT0 = 0;
    oldConnectUris = [];
    const got = new Promise<string | null>((res) => { wcWait = res; });
    // Android: no bare app link while the request is still being prepared (MetaMask would open with nothing to approve)
    const prepHref = (keepPre && W.metaMaskWcLink(keepPre.uri)) || null;
    setStep({ n: 1, wallet: wcName, title, href: prepHref, ready: !!prepHref, action: DEV.android && prepHref ? androidConnectAction(prepHref) : undefined, msg: round ? reMsg : "Preparing the MetaMask request…" });
    let pr: { prev: string | null; p: Promise<unknown>; err: () => unknown };
    let uri: string | null = null;
    try { performance.mark("unk:wc-pair"); } catch { /* ignore */ }
    if (preFresh()) { const w = pre!; pre = null; pr = { prev: null, p: w.p, err: w.err }; uri = w.uri; wcTime("connect-prewarmed"); }
    else { pr = pairFresh(); uri = await flight.guard(tok, waitFreshUri(tok, pr.prev, pairBudget(), pr.err)); }
    if (!uri && tok.live() && !pr.err()) {
      // no URI in 2.5 s: restart the relay socket but keep THIS pairing (a second pairing in flight would share AppKit's
      // URI state, and the first one's late URI would point MetaMask at a pairing nobody listens on)
      setStep({ n: 1, wallet: wcName, title, href: null, ready: false, msg: "Still preparing… reconnecting to the wallet network." });
      await flight.guard(tok, reviveWc(true, 3000));
      uri = await flight.guard(tok, waitFreshUri(tok, pr.prev, 3000, pr.err));
    }
    if (!uri && tok.live()) {
      // still nothing: start ONE fresh pairing on a fresh socket.
      console.warn("[unknowns] MetaMask request not ready in time, restarting the relay and retrying once", pr.err());
      setStep({ n: 1, wallet: wcName, title, href: null, ready: false, msg: "Still preparing… reconnecting to the wallet network." });
      await flight.guard(tok, reviveWc(true, 3000));
      pr = pairFresh();
      uri = await flight.guard(tok, waitFreshUri(tok, pr.prev, WC_REQ_MS, pr.err));
    }
    try { performance.mark("unk:wc-uri"); } catch { /* ignore */ }
    if (!uri) { wcWait = null; staleSuspect = true; setStep(null); throw apiErr(TRY_AGAIN); } // next try restarts the relay first
    const pairing = pr.p, pairErrOf = pr.err;
    { const opened = openedHref && W.uriFromWcLink(openedHref); if (opened && opened !== uri && !oldConnectUris.includes(opened)) { oldConnectUris.push(opened); ensurePairingSub(opened); } }
    const gen0 = ++connectPairGen;
    lastWcUri = uri;
    ensurePairingSub(uri);
    const link = W.metaMaskWcLink(uri);
    if (!link) throw apiErr("WalletConnect could not start a connection. Try again, or use Glyph.");
    const connectMsg = DEV.android
      ? (round ? `${reMsg} Tap “Open MetaMask”, approve “Connect”, then come back here.` : "Approve “Connect” in MetaMask, then come back here. If MetaMask is locked or no request appears, unlock it, come back, and tap “Continue in MetaMask” for a new request.")
      : "Approve “Connect” in MetaMask, then come back here. Step 2 is one free sign message (no gas).";
    setStep({ n: 1, wallet: wcName, title, href: link, ready: true, action: DEV.android ? androidConnectAction(link) : undefined, msg: connectMsg });
    say(connectMsg);
    const ua = navigator.userActivation;
    // Android: a bare app link (no wc: URI) never delivered this request; keep Open MetaMask armed with the real link
    if (tapOpened && (tapOpened.href === link || (!DEV.android && tapOpened.href === W.METAMASK_NATIVE) || W.uriFromWcLink(tapOpened.href) === uri)) {
      markConnectDelivered(uri, tapOpened.href);
      wcTime("connect-opened-in-tap");
    } else if (document.visibilityState === "visible" && (!ua || ua.isActive)) {
      markConnectDelivered(uri, link);
      openWallet(link, "metamask-connect");
    }
    const ignoreIfRefreshed = (p: Promise<unknown>) => p.then(
      () => { if (connectPairGen !== gen0) return new Promise<null>(() => {}); return pairErrOf() ? Promise.reject(pairErrOf()) : new Promise<null>(() => {}); },
      (e) => { if (connectPairGen !== gen0) return new Promise<null>(() => {}); throw e; },
    );
    acct = await Promise.race([got, tok.cancelled,
      ignoreIfRefreshed(pairing),
      new Promise<null>((res) => setTimeout(() => res(null), 180000))]) as string | null;
    if (connectHint) clearTimeout(connectHint);
    wcWait = null;
    if (!acct) { setStep(null); throw apiErr("MetaMask didn't connect in time. Tap MetaMask to try again."); }
    wcPairedHere = true;
    connectNote = null;
    prefetchNonce(acct);
    setStep({ n: 2, wallet: wcName, title: `Sign the free message in ${wcName}`, href: null, ready: false, msg: "Connected. Preparing the sign request…" });
    say("Connected. Preparing the sign request…");
  }
  try {
    return await signIn(acct, (hex, a, nonce) => wcPersonalSign(hex, a, nonce, tok), "wc", tok, turnstileToken, () => ensureWcRelay());
  } catch (e) {
    // Android: MetaMask (or the SDK) says this session is gone. Not a dead end: end it on the relay (MetaMask also drops
    // any request it queued for it), then go straight back to Step 1 with a fresh Connect request, one tap away.
    if (!(DEV.android && round === 0 && tok.live() && isSessionLost(e))) throw e;
    wcTime("sign-session-lost-reconnect");
    setStep({ n: 1, wallet: "MetaMask", title, href: null, ready: false, msg: reMsg });
    say(reMsg);
    await flight.guard(tok, hardResetWc());
    connectNote = reMsg;
    acct = null;
  }
  }
}
const reMsg = "MetaMask dropped the connection, so here is a fresh one.";

async function connectWc(tok: FlightTok, turnstileToken: HumanToken) {
  if (inApp()) throw apiErr("WalletConnect doesn't work inside a wallet's own browser. Open this page in Chrome or Safari (where you're logged into X) and use WalletConnect to your wallet app.");
  if (!wcAllowed()) throw apiErr(`WalletConnect is not enabled on ${location.hostname} yet. Use Glyph or a browser wallet.`);
  say("Starting WalletConnect…");
  await flight.guard(tok, loadWc());
  let acct = wc!.address();
  if (acct && (!wcPairedHere || !(await wcUp())?.session)) { await hardResetWc(); acct = null; }
  await flight.guard(tok, healthyRelay());
  if (!acct) {
    const got = new Promise<string | null>((res) => { wcWait = res; });
    wcConnectT0 = Date.now(); wcSessionT0 = 0; wcName = "your wallet"; lastWcUri = null; wcOpenedHref = null; setStep(null);
    const prevUri = curWcUri();
    try { await flight.guard(tok, W.withTimeout(wc!.open(), WC_LOAD_MS, W.LOAD_TIMEOUT)); } catch (e) { throw e; }
    // watchdog: if the modal has no fresh pairing after 8 s (stale relay), restart the relay and start one fresh pairing
    setTimeout(() => {
      const u = [lastWcUri, curWcUri()].find((x) => x && x !== prevUri);
      if (u || !wcWait || !tok.live() || typeof wc?.pairWc !== "function") return;
      console.warn("[unknowns] WalletConnect modal has no pairing yet, restarting the relay and retrying once");
      reviveWc(true, 3000).then(() => { if (wcWait && tok.live()) wc!.pairWc!().catch(() => {}); }).catch(() => {});
    }, WC_REQ_MS);
    const t0 = Date.now(); let seenOpen = false;
    acct = await Promise.race([got, tok.cancelled, new Promise<string | null>((res) => {
      const iv = setInterval(() => {
        let d: { state?: { open?: boolean }; wcUri?: boolean } | null = null; try { d = wc!.diag?.() || null; } catch { /* ignore */ }
        const open = d?.state?.open;
        if (open) seenOpen = true;
        if (!wcWait || !tok.live()) { clearInterval(iv); return; }
        if ((seenOpen && !open) || Date.now() - t0 > 180000) { clearInterval(iv); wcWait = null; res(null); }
      }, 800);
    })]);
    try { wc!.close(); } catch { /* ignore */ }
    if (connectHint) clearTimeout(connectHint);
    if (acct && DEV.mobile) { setStep({ n: 2, wallet: wcName, title: `Sign the free message in ${wcName}`, href: null, ready: false, msg: "Connected. Preparing the sign request…" }); say("Connected. Preparing the sign request…"); }
    if (!acct) throw apiErr("WalletConnect closed before a wallet connected. Tap WalletConnect to try again.");
    wcPairedHere = true;
    prefetchNonce(acct);
  }
  return signIn(acct, (hex, a, nonce) => wcPersonalSign(hex, a, nonce, tok), "wc", tok, turnstileToken, () => ensureWcRelay());
}

/** Approved session already in the SDK's stores (UniversalProvider, or the sign client's session store a moment
 *  before the provider sees it)? Resolve the pending Connect with it. Only sessions made in THIS attempt count. */
async function takeSettled(label: string) {
  if (!wcWait) return false;
  const up = await wcUp();
  let a = W.freshSessionAddress(up?.session, wcConnectT0);
  if (!a) { try { for (const x of up?.client?.session?.getAll?.() || []) { a = W.freshSessionAddress(x, wcConnectT0); if (a) break; } } catch { /* ignore */ } }
  if (!a || !wcWait) return false;
  onSessionAddress(a);
  wcTime("connect-picked-up", { label });
  const r = wcWait; wcWait = null; r(a);
  return true;
}
/** Topics to pull: the pairing(s) MetaMask may answer on, plus every subscribed topic (the new session topic is added
 *  as soon as the pairing answer is read; its settle message then comes on the next pull or as a push). */
function pickupTopics(up: UP | null) {
  const t = new Set<string>();
  for (const u of [lastWcUri, deliveredConnectUri, ...oldConnectUris]) { const x = W.wcPairingTopic(u); if (x) t.add(x); }
  try { for (const x of up?.client?.core?.relayer?.subscriber?.topics || []) t.add(x); } catch { /* ignore */ }
  return [...t];
}
/** Ask the relay for messages it is holding for our topics and feed them to the SDK right away (the SDK's own fetch
 *  waits an extra second; a push after a socket restart can take longer). Duplicates are ignored by the SDK.
 *  Resolves true if the relay answered (the socket is alive). */
async function pullPending(ms: number) {
  const up = await wcUp(); const r = up?.client?.core?.relayer;
  if (!r?.request || !r.connected) return false;
  const topics = pickupTopics(up);
  const subbed = new Set(r.subscriber?.topics || []);
  for (const x of topics) if (!subbed.has(x)) { try { void r.subscribe?.(x)?.catch?.(() => {}); } catch { /* ignore */ } }
  if (!topics.length) return true;
  try {
    for (let i = 0; i < 3; i++) {
      const res = await W.withTimeout(r.request({ method: "irn_batchFetchMessages", params: { topics } }), ms) as { messages?: unknown[]; hasMore?: boolean } | null;
      const m = res?.messages || [];
      if (m.length && r.handleBatchMessageEvents) await W.withTimeout(r.handleBatchMessageEvents(m), 3000).catch(() => {});
      if (!res?.hasMore) break;
    }
    return true;
  } catch { return false; }
}
/** Relay for the pickup: a socket that answers a fetch within PROBE_MS is kept (no restart); a closed one, or one that
 *  stays silent (Android often leaves a dead socket that still looks open), is replaced right away. */
const PROBE_MS = 800;
async function pickupRelay() {
  const r = (await wcUp())?.client?.core?.relayer;
  if (!r) return false;
  if (r.connected && !(r.connectionAttemptInProgress) && await pullPending(PROBE_MS)) { wcTime("pickup-socket-alive"); return true; }
  staleSuspect = true;
  await reviveWc(true, 3000);
  if (!r.connected && typeof r.transportOpen === "function") { try { await W.withTimeout(r.transportOpen(), 3000); } catch { /* ignore */ } }
  wcTime("pickup-socket-restarted", { connected: !!r.connected });
  if (!r.connected) return false;
  staleSuspect = false;
  await pullPending(1500);
  return true;
}
/** Android Step 2: get a working socket quickly. A socket that stays silent is replaced; a connect attempt that has not
 *  opened a socket within ~1 s is abandoned (a phone that just woke up can leave the first socket stuck "connecting" for
 *  15 s, and the SDK ignores restarts while an attempt runs), so the SDK opens a new one. Returns within ~2 s. */
let kickBusy = false;
type Relayer = NonNullable<NonNullable<NonNullable<UP["client"]>["core"]>["relayer"]>;
const relaySocket = (r: Relayer) => r.provider?.connection?.socket;
/** Wait (up to ms) for an open socket other than `old` (the dead one still reports "connected" until it is torn down). */
async function waitOpen(r: Relayer, ms: number, old?: unknown) {
  const ok = () => !!r.connected && (!old || relaySocket(r) !== old);
  const t = performance.now();
  while (!ok() && performance.now() - t < ms) await new Promise((res) => setTimeout(res, 50));
  return ok();
}
async function kickRelay(r: Relayer) {
  if (kickBusy) { const t = performance.now(); while (kickBusy && performance.now() - t < 2500) await new Promise((res) => setTimeout(res, 50)); return; }
  kickBusy = true;
  try {
    staleSuspect = true;
    const old = r.connected ? relaySocket(r) : undefined;
    if (!r.connectionAttemptInProgress) void reviveWc(true, 15000); // runs on in the background; we only wait for the socket
    if (await waitOpen(r, KICK_OPEN_MS, old)) { wcTime("sign-socket-kicked", { connected: true }); return; }
    if (r.connectionAttemptInProgress) {
      // stuck connecting: make the SDK give up on this attempt; it starts a fresh socket right after
      try { (r.provider as { events?: { emit?: (e: string) => void } } | undefined)?.events?.emit?.("disconnect"); } catch { /* ignore */ }
      wcTime("sign-socket-abandoned");
    } else if (typeof r.transportOpen === "function") void r.transportOpen().catch(() => {});
    await waitOpen(r, 1500, old);
    wcTime("sign-socket-kicked", { connected: !!r.connected });
  } finally { kickBusy = false; }
}
const KICK_OPEN_MS = 1000;
let pickupGen = 0, pickupBusy = false;
/** Pairing URIs from earlier tries in this Connect (a late approval of one of them still counts). */
let oldConnectUris: string[] = [];
const PICKUP_MS = 2500;
/** Android, back in Chrome while Connect is pending: approval first (stores → live socket or fresh one → pull the
 *  relay's queued messages → short poll), and only if nothing was approved offer a fresh request (locked MetaMask). */
async function androidConnectReturn(away: number) {
  const gen = ++pickupGen;
  const live = () => !!wcWait && gen === pickupGen && document.visibilityState === "visible";
  pickupBusy = true;
  const t0 = performance.now();
  try {
    if (connectHint) { clearTimeout(connectHint); connectHint = null; }
    const msg = `Finishing the connection with ${wcName}…`;
    setStep({ n: 1, wallet: wcName, title: `Approve “Connect” in ${wcName}`, href: null, ready: false, waiting: true, msg });
    say(msg);
    wcTime("pickup-start", { away });
    if (await takeSettled("stores")) return;
    await pickupRelay();
    if (!live()) return;
    if (await takeSettled("relay")) return;
    let lastPull = performance.now();
    while (live() && performance.now() - t0 < PICKUP_MS) {
      await new Promise((r) => setTimeout(r, 100));
      if (await takeSettled("poll")) return;
      if (performance.now() - lastPull > 600) { lastPull = performance.now(); void pullPending(1200); }
    }
    if (!live()) return;
    wcTime("pickup-none", { ms: Math.round(performance.now() - t0) });
    // Nothing approved yet. A URI already handed to MetaMask was most likely dropped (locked app): prepare a fresh
    // one behind "Continue in MetaMask". The old pairing stays subscribed, so a late approval still connects.
    if (deliveredConnectUri && lastWcUri && deliveredConnectUri === lastWcUri) void refreshConnectPairing();
    else if (lastWcUri && deliveredConnectUri !== lastWcUri && connectPairGen > 0) showContinueFresh(lastWcUri, "return");
    else showConnectStep(true);
    checkConnectAfterReturn();
  } finally { if (gen === pickupGen) pickupBusy = false; }
}
function checkConnectAfterReturn() {
  // Android: poll immediately and often — the connect approval may already be on the relay after unlock,
  // and waiting on the old 0.5–2.5 s cadence is why "the site takes a while" despite a fast network.
  const times = DEV.android ? [0, 150, 400, 800, 1500, 2500, 4000, 8000, 15000] : [0, 500, 1200, 2500, 4500, 8000, 15000];
  for (const ms of times) setTimeout(async () => {
    if (!wcWait) return;
    const a = W.freshSessionAddress((await wcUp())?.session, wcConnectT0);
    if (a) onSessionAddress(a);
    if (a && wcWait) { const r = wcWait; wcWait = null; r(a); }
  }, ms);
}
function onReturn(why: string) {
  if (typeof document === "undefined") return;
  if (document.visibilityState === "hidden") {
    hiddenAt = Date.now();
    if (wcWait) {
      // Android: never replace the pairing MetaMask is approving while we are away. A new pairing makes the SDK
      // unsubscribe the old one, so the approval that lands while we are in the background was lost (19 s+ / never).
      // A locked-and-dropped request is handled on return, after we have checked for an approval.
      if (refreshOnHideHint) { clearTimeout(refreshOnHideHint); refreshOnHideHint = null; }
      pickupGen++; // a pickup still running from an earlier return stops here
      showConnectStep(false);
    }
    return;
  }
  const away = hiddenAt > shownAt ? Date.now() - hiddenAt : 0; // only for a real hidden → visible trip
  shownAt = Date.now();
  if (refreshOnHideHint) { clearTimeout(refreshOnHideHint); refreshOnHideHint = null; }
  if (why === "pageshow" || away > RELAY_STALE_HIDDEN_MS) staleSuspect = true; // bfcache restore or a long trip away
  if (!wc) return;
  if (wcWait && DEV.android) {
    // Android: pick up an approval that landed while Chrome was in the background, within ~1-2 s of coming back
    // only after a real trip away (a bare focus, e.g. Android's "Open with" sheet closing, is not a return)
    if (away > 0 || why === "pageshow" || (why === "online" && !pickupBusy)) void androidConnectReturn(away);
    return;
  }
  if (DEV.android && wcSigning?.back) {
    // Android Step 2: back from MetaMask (a real trip away) → pull its answer, else re-send the same request
    if (away > 0 || why === "pageshow" || why === "online") wcSigning.back();
    return;
  }
  if (wcWait) {
    showConnectStep(true);
    ensurePairingSub(lastWcUri);
    checkConnectAfterReturn();
  }
  if (wcSigning?.poke) wcSigning.poke();
  const waiting = !!(wcWait || wcSigning);
  // back from the wallet while we wait for its answer after a real trip away: phones often kill the socket in the
  // background, so restart right away (about 0.5 s) instead of waiting out the 2.5 s health check (any real trip to the wallet app)
  if (waiting && away > 1500) staleSuspect = true;
  // Android: reconnect the relay immediately on return (don't wait 2.5 s) so a connect approval already on the
  // relay is fetched as soon as Chrome is in front again.
  if (waiting && DEV.android && away > 1500) {
    void healthyRelay(3000).then(() => {
      if (wcWait) { ensurePairingSub(lastWcUri); checkConnectAfterReturn(); }
      if (wcSigning?.poke) wcSigning.poke();
    }).catch(() => {});
  }
  // health check instead of a restart on every return: restart now only if the socket is suspect or down; if we are
  // waiting for the wallet and nothing arrives within 2.5 s, restart then (a dead socket that still looks open)
  if (waiting) setTimeout(() => { if ((wcWait || wcSigning) && Date.now() - lastRevive > WC_PAIR_MS) { staleSuspect = true; reviveWc(true, 3000).then(() => { if (wcWait) { ensurePairingSub(lastWcUri); checkConnectAfterReturn(); } if (wcSigning?.poke) wcSigning.poke(); }).catch(() => {}); } }, WC_PAIR_MS);
  healthyRelay().then(() => {
    if (wcWait) ensurePairingSub(lastWcUri);
    if (wcWait) {
      checkConnectAfterReturn();
      if (connectHint) clearTimeout(connectHint);
      if (DEV.android) {
        // Only retry a pairing that was already handed to MetaMask (burned). A fresh unused URI must stay tappable.
        if (deliveredConnectUri && lastWcUri && deliveredConnectUri === lastWcUri && !refreshPairBusy) {
          connectHint = setTimeout(() => { if (wcWait) void refreshConnectPairing(); }, 4000);
        }
        return;
      }
      const hintHref = W.wcConnectLink(peekWcChoice() || wcOpenedHref || wcChoice, lastWcUri);
      connectHint = setTimeout(() => { if (wcWait) { setStep({ n: 1, wallet: wcName, title: `Approve “Connect” in ${wcName}`, href: hintHref, ready: true, hint: true, msg: `No connection yet. Tap “Open ${wcName}”, approve “Connect”, then come back here.` }); say(`No connection yet. Tap “Open ${wcName}”, approve “Connect”, then come back here.`); } }, WC_RETURN_HINT_MS);
      return;
    }
    const s = wcSigning; if (!s) return;
    say(`Checking ${wcName}’s answer…`);
    for (const ms of [0, 500, 1200, 2500, 4500, 8000]) setTimeout(() => { if (wcSigning === s && s.poke) s.poke(); }, ms);
    if (returnHint) clearTimeout(returnHint);
    returnHint = setTimeout(() => {
      if (wcSigning !== s) return;
      if (s.poke) s.poke();
      say((s.redirect ? `No answer yet. Tap “Open ${wcName}”` : `No answer yet. Open ${wcName}`) + " and sign there (if you already did, just open it for a second so it sends the answer), then come back. Still nothing? Tap Start over.", true);
      if (s.redirect) setStep({ n: 2, wallet: wcName, title: `Sign the free message in ${wcName}`, href: s.redirect, ready: true, hint: true });
    }, WC_RETURN_HINT_MS);
  });
}

async function softResetWc() { await hardResetWc(); }
function wipeWcStorage() {
  try { for (const k of Object.keys(localStorage)) if (W.isWcStorageKey(k)) localStorage.removeItem(k); } catch { /* ignore */ }
  try { indexedDB.deleteDatabase(W.WC_IDB); } catch { /* ignore */ }
  try { sessionStorage.removeItem(WC_PENDING_KEY); } catch { /* ignore */ }
}

export async function startOver() {
  cancelGlyphTap();
  flight.cancel("start over");
  setBusy(""); setStep(null);
  if (!wc) { resetWcState(); say("Pick a wallet to try again."); return; }
  say("Resetting the wallet connection…");
  // in-page reset: drop the session and every pending step, then a fresh relay socket. No reload needed.
  await hardResetWc();
  const ok = await reviveWc(true, 5000).catch(() => false);
  if (ok) { say("Reset done. Pick a wallet to try again."); prewarmMetaMask(); return; }
  // relay still unreachable: last resort, a clean reload that reopens this sheet
  try { sessionStorage.setItem(WC_RESET_KEY, "1"); sessionStorage.setItem(OPEN_CONNECT_KEY, "1"); } catch { /* ignore */ }
  wipeWcStorage();
  location.reload();
}

export async function startWalletSignIn(via: Via, turnstileToken: HumanToken, h: FlowHandlers = {}): Promise<GateStatus & { session: string }> {
  handlers = h;
  const id = via === "walletconnect" ? "walletconnect" : via === "glyph" ? "glyph" : "browser";
  const tok = flight.begin(id) as FlightTok | null;
  if (!tok) {
    // The connect sheet was closed and opened again (or re-rendered) while this wallet attempt is still running: join
    // it instead of failing with "Still waiting". Its steps go to the sheet on screen now, and the tap already opened
    // MetaMask with the pairing this attempt is waiting on.
    if (inflight && inflight.id === id) {
      handlers = h; setBusy(via);
      if (lastStep) handlers.onStep?.(lastStep);
      return inflight.p;
    }
    say("Still waiting for your wallet. Approve or reject the request there, or tap Start over."); throw apiErr("Still waiting for your wallet.");
  }
  const p = runWalletSignIn(via, tok, turnstileToken);
  inflight = { id, p };
  p.catch(() => {}).finally(() => { if (inflight?.p === p) inflight = null; });
  return p;
}
let inflight: { id: string; p: Promise<GateStatus & { session: string }> } | null = null;
async function runWalletSignIn(via: Via, tok: FlightTok, turnstileToken: HumanToken): Promise<GateStatus & { session: string }> {
  setBusy(via); say("");
  try {
    if (via === "glyph") return await connectGlyph(tok, turnstileToken);
    if (via === "walletconnect") return await connectWc(tok, turnstileToken);
    return await connectInjected(tok, turnstileToken);
  } catch (e) {
    const k = W.classify(e);
    if (k === "cancelled") throw e;
    if ((via === "walletconnect" || (via === "browser" && !pickProvider())) && (k === "pending" || k === "timeout" || k === "session" || k === "expired")
        && !/human check/i.test(W.textOf(e))) {
      console.warn("[unknowns] WalletConnect reset after", k, e);
      await softResetWc();
    }
    const t = W.friendly(e, via === "walletconnect" || (via === "browser" && !pickProvider()) ? "wc" : via === "glyph" ? "glyph" : "injected");
    say(t || "", true);
    setStep(null);
    throw t ? apiErr(t) : e;
  } finally {
    flight.end(tok);
    setBusy("");
    prewarmMetaMask(); // next Connect tap should have a fresh pairing URI (no-ops if already signed in)
  }
}

export async function disconnectWallet() {
  const via = getVia();
  cancelGlyphTap();
  flight.cancel("disconnect");
  // any via: the WalletConnect session (if any) and every pending step are dropped, so a reconnect always pairs fresh
  try { localStorage.removeItem(VIA_KEY); } catch { /* ignore */ }
  await hardResetWc();
  if (via.startsWith("glyph")) {
    try { for (const k of Object.keys(localStorage)) if (k.startsWith("privy-caw:")) localStorage.removeItem(k); } catch { /* ignore */ }
    glyphProv = null;
  }
  if (via === "browser") {
    // injected wallet (MetaMask extension / in-app): drop the site permission where the wallet supports it
    try { await (window as unknown as { ethereum?: Eip1193 }).ethereum?.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] }); } catch { /* not supported */ }
  }
  try { localStorage.removeItem(VIA_KEY); } catch { /* ignore */ }
  prewarmMetaMask();
}

// After a reload mid-sign: pick up a WalletConnect answer that already landed.
export async function resumeWcAfterReload(turnstileToken: string, h: FlowHandlers = {}) {
  let p: { hex?: string; nonce?: string; acct?: string; t?: number } | null = null;
  try { p = JSON.parse(sessionStorage.getItem(WC_PENDING_KEY) || "null"); } catch { /* ignore */ }
  if (!p?.hex || !p.nonce || !p.acct || Date.now() - (p.t || 0) > 9 * 60 * 1000 || !wcAllowed()) { try { sessionStorage.removeItem(WC_PENDING_KEY); } catch { /* ignore */ } return null; }
  handlers = h;
  const tok = flight.begin("walletconnect") as FlightTok | null; if (!tok) return null;
  setBusy("walletconnect"); say("Checking your wallet's answer…");
  try {
    await loadWc();
    await reviveWc(true);
    const fromHist = await wcAnswerFromHistory(p.hex);
    if (fromHist?.sig) {
      const l = await loginWithHuman(tok, p.nonce, fromHist.sig, turnstileToken);
      if (l.status === 200) { setSession(l.data.session); setVia("walletconnect"); try { sessionStorage.removeItem(WC_PENDING_KEY); } catch { /* ignore */ } setStep(null); return l.data; }
    }
    say("Still waiting for your wallet. Tap Start over to try again.", true);
    return null;
  } catch (e) {
    console.warn("[unknowns] resume after reload", e);
    return null;
  } finally { flight.end(tok); setBusy(""); }
}


/* ------------------------------------------------------------------ coin checkout: a real native transfer */

export type PayChain = { chainId: number; chain: string; symbol: string; decimals: number; rpc: string; explorer: string };
export type PayTx = { from: string; to: string; value: string; chain: PayChain };
const hexChain = (id: number) => "0x" + id.toString(16);
const payErr = (msg: string, code = "") => Object.assign(apiErr(msg), { payCode: code });

async function switchChain(p: Eip1193, c: PayChain) {
  try {
    const id = String(await p.request({ method: "eth_chainId" }));
    if (parseInt(id, 16) === c.chainId || id === String(c.chainId)) return;
  } catch { /* try the switch */ }
  try {
    await p.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hexChain(c.chainId) }] });
    return;
  } catch (e) {
    if (W.classify(e) === "rejected") throw payErr(`Switch your wallet to ${c.chain}, then tap Confirm again.`, "rejected");
    const code = W.codeOf(e);
    if (code !== 4902 && !/unrecognized|not added|unknown chain|unsupported/i.test(W.textOf(e))) throw payErr(`Your wallet couldn't switch to ${c.chain}. Switch it there, then tap Confirm again.`, "chain");
  }
  try {
    await p.request({
      method: "wallet_addEthereumChain",
      params: [{ chainId: hexChain(c.chainId), chainName: c.chain, nativeCurrency: { name: c.symbol, symbol: c.symbol, decimals: c.decimals }, rpcUrls: [c.rpc], blockExplorerUrls: [c.explorer.replace(/\/tx\/?$/, "")] }],
    });
  } catch (e) {
    throw payErr(W.classify(e) === "rejected" ? `Add ${c.chain} in your wallet, then tap Confirm again.` : `This wallet can't pay on ${c.chain}. Pick another network.`, "chain");
  }
}

async function accountsOf(p: Eip1193, ask: boolean) {
  let a = (await p.request({ method: "eth_accounts" }).catch(() => [])) as string[];
  if ((!a || !a.length) && ask) a = (await p.request({ method: "eth_requestAccounts" })) as string[];
  return (a || []).map((x) => String(x).toLowerCase());
}

/**
 * Sends `value` (base units) of the chain's native coin from the signed-in wallet to `to`, through the wallet the
 * player signed in with (Glyph, WalletConnect, or the browser wallet). Returns the tx hash. Call it from a tap.
 */
export async function sendNativePayment(tx: PayTx, onNote?: (m: string) => void): Promise<string> {
  const from = tx.from.toLowerCase();
  const body = { from, to: tx.to, value: "0x" + BigInt(tx.value).toString(16), chainId: hexChain(tx.chain.chainId) };
  const via = getVia();
  const note = (m: string) => onNote?.(m);
  try {
    if (via === "walletconnect") {
      if (!wcAllowed()) throw payErr(`WalletConnect isn't enabled on ${location.hostname}.`, "wc");
      await loadWc();
      await healthyRelay();
      const up = await wcUp();
      const accts = (up?.session?.namespaces?.eip155?.accounts || []).map((x) => x.toLowerCase());
      if (!up?.session || !accts.length) throw payErr("Your WalletConnect session ended. Disconnect and sign in again, then buy.", "session");
      if (!accts.some((x) => x.endsWith(":" + from))) throw payErr(`Your wallet app is connected with a different account. Use ${from.slice(0, 6)}…${from.slice(-4)}.`, "account");
      const chains = (await wc!.sessionChains?.()) || [];
      if (!chains.includes(tx.chain.chainId)) throw payErr(`Your wallet app didn't allow ${tx.chain.chain} for this connection. Pick ${chains.includes(33139) ? "APE · ApeChain" : "another network"}, or disconnect and sign in again.`, "chain");
      await takeWcDeepLinkChoice(up);
      const redirect = walletRedirect(up);
      if (wcName === "your wallet") { const pm = up?.session?.peer?.metadata; if (pm?.name) wcName = W.walletLabel(pm.name); }
      note(`Approve the payment in ${wcName}, then come back here.`);
      rememberOpenBase(redirect);
      const sent = sendThenOpen(up, redirect, "pay", () => wc!.sendTransaction!(body, tx.chain.chainId), (href, ok) => {
        payHref = href;
        if (!ok) note(`Open ${wcName} and approve the payment there, then come back here.`);
        else if (href && navigator.userActivation && !navigator.userActivation.isActive) note(`Payment request sent. Open ${wcName} to approve it, then come back here.`);
      });
      return String(await W.withTimeout(sent, WC_SIGN_MS));
    }
    let p: Eip1193 | null;
    if (via.startsWith("glyph")) {
      if (!glyphMod) await preloadGlyph();
      p = (glyphProv ||= glyphMod!.glyphProvider({ smartWalletMode: false }));
      note("Approve the payment in the Glyph window.");
    } else {
      p = pickProvider();
      if (!p) throw payErr("No browser wallet found. Disconnect and sign in again with the wallet you want to pay with.", "wallet");
      note("Approve the payment in your wallet.");
    }
    const accts = await accountsOf(p, true);
    if (!accts.includes(from)) throw payErr(`Your wallet is on a different account. Switch it to ${from.slice(0, 6)}…${from.slice(-4)}, then tap Confirm again.`, "account");
    await switchChain(p, tx.chain);
    return String(await p.request({ method: "eth_sendTransaction", params: [body] }));
  } catch (e) {
    if ((e as { payCode?: string }).payCode) throw e;
    const k = W.classify(e);
    if (k === "rejected") throw payErr("You rejected the payment in your wallet. Nothing was sent.", "rejected");
    if (k === "popup") throw payErr("Your browser blocked the wallet window. Tap Confirm again.", "popup");
    if (k === "timeout") throw payErr("Your wallet didn't answer in time. Check your wallet's activity before you try again.", "timeout");
    if (/insufficient/i.test(W.textOf(e))) throw payErr(`Not enough ${tx.chain.symbol} on ${tx.chain.chain} for this payment plus gas.`, "funds");
    if (k === "session") throw payErr("The wallet connection was lost. Disconnect and sign in again, then buy.", "session");
    console.warn("[unknowns] payment send failed", e);
    throw payErr(W.textOf(e) ? `Wallet: ${W.textOf(e).slice(0, 140)}` : "The wallet couldn't send the payment.", "unknown");
  }
}

/** Free EIP-191 signature (claims, transfers) from the wallet the player signed in with: WalletConnect, Glyph or browser. */
export async function signWithWallet(wallet: string, message: string, onNote?: (m: string) => void): Promise<string> {
  const addr = wallet.toLowerCase();
  const hex = "0x" + Array.from(new TextEncoder().encode(message)).map((b) => b.toString(16).padStart(2, "0")).join("");
  const via = getVia();
  const note = (m: string) => onNote?.(m);
  try {
    if (via === "walletconnect") {
      if (!wcAllowed()) throw payErr(`WalletConnect isn't enabled on ${location.hostname}.`, "wc");
      await loadWc();
      await healthyRelay();
      const up = await wcUp();
      const accts = (up?.session?.namespaces?.eip155?.accounts || []).map((x) => x.toLowerCase());
      if (!up?.session || !accts.length) throw payErr("Your WalletConnect session ended. Disconnect and sign in again, then claim.", "session");
      if (!accts.some((x) => x.endsWith(":" + addr))) throw payErr(`Your wallet app is connected with a different account. Use ${addr.slice(0, 6)}…${addr.slice(-4)}.`, "account");
      await takeWcDeepLinkChoice(up);
      const redirect = walletRedirect(up);
      if (wcName === "your wallet") { const pm = up?.session?.peer?.metadata; if (pm?.name) wcName = W.walletLabel(pm.name); }
      note(`Sign the free message in ${wcName} (no gas), then come back here.`);
      const p = sendThenOpen(up, redirect, "claim-sign", () => (wc!.personalSign ? wc!.personalSign(hex, addr) : wc!.signMessage!(hex, addr)));
      return String(await W.withTimeout(p, WC_SIGN_MS));
    }
    let p: Eip1193 | null;
    if (via.startsWith("glyph")) {
      if (!glyphMod) await preloadGlyph();
      p = (glyphProv ||= glyphMod!.glyphProvider({ smartWalletMode: false }));
      note("Sign the free message in the Glyph window.");
    } else {
      p = pickProvider();
      if (!p) throw payErr("No browser wallet found. Disconnect and sign in again with your wallet.", "wallet");
      note("Sign the free message in your wallet.");
    }
    const accts = await accountsOf(p, true);
    if (!accts.includes(addr)) throw payErr(`Your wallet is on a different account. Switch it to ${addr.slice(0, 6)}…${addr.slice(-4)}, then try again.`, "account");
    return String(await p.request({ method: "personal_sign", params: [hex, addr] }));
  } catch (e) {
    if ((e as { payCode?: string }).payCode) throw e;
    const k = W.classify(e);
    if (k === "rejected") throw payErr("Signature rejected. Nothing was claimed.", "rejected");
    if (k === "popup") throw payErr("Your browser blocked the wallet window. Tap Claim again.", "popup");
    if (k === "timeout") throw payErr("Your wallet didn't answer in time. Tap Claim again.", "timeout");
    if (k === "session") throw payErr("The wallet connection was lost. Disconnect and sign in again, then claim.", "session");
    throw payErr(W.textOf(e) ? `Wallet: ${W.textOf(e).slice(0, 140)}` : "The wallet couldn't sign.", "unknown");
  }
}
