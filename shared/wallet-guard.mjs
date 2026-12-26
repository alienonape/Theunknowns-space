/**
 * Wallet sign-in helpers ported from Mud Run (public/wallet-guard.js) and
 * alienonape.com (js/wallet_guard.js, live Nov 1 2026). Pure functions only: no DOM, no network.
 */
export const POPUP_BLOCKED = "UNK_POPUP_BLOCKED";
export const CANCELLED = "UNK_CANCELLED";
export const TIMEOUT = "UNK_TIMEOUT";
export const LOAD_TIMEOUT = "UNK_LOAD_TIMEOUT";
export const METAMASK_NATIVE = "metamask://";
export const WC_IDB = "WALLET_CONNECT_V2_INDEXED_DB";

export function mrError(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

function parseJsonish(s) {
  if (typeof s !== "string") return null;
  const i = s.indexOf("{");
  if (i < 0) return null;
  try { return JSON.parse(s.slice(i)); } catch { return null; }
}
function walk(e, fn, depth = 0) {
  if (e == null || depth > 4) return undefined;
  const direct = fn(e);
  if (direct !== undefined) return direct;
  if (typeof e === "string") return walk(parseJsonish(e), fn, depth + 1);
  if (typeof e !== "object") return undefined;
  for (const k of ["error", "data", "cause", "originalError"]) {
    const r = walk(e[k], fn, depth + 1);
    if (r !== undefined) return r;
  }
  if (typeof e.message === "string") {
    const j = parseJsonish(e.message);
    if (j) return walk(j, fn, depth + 1);
  }
  return undefined;
}
export function codeOf(e) {
  return walk(e, (x) => (x && typeof x === "object" && x.code != null && x.code !== "" ? x.code : undefined));
}
export function textOf(e) {
  const parts = [];
  walk(e, (x) => {
    if (typeof x === "string") parts.push(x);
    else if (x && typeof x.message === "string") parts.push(x.message);
    return undefined;
  });
  return parts.join(" | ");
}

export function classify(e) {
  const code = codeOf(e), t = textOf(e);
  if (code === CANCELLED) return "cancelled";
  if (code === LOAD_TIMEOUT) return "load_timeout";
  if (code === TIMEOUT) return "timeout";
  if (e && e.mrApi) return "api";
  if (code === -32002 || code === "-32002" || /already pending|request.{0,40}pending for origin/i.test(t)) return "pending";
  if (code === 4001 || code === "4001" || code === "ACTION_REJECTED" || (code === 5000 && /reject/i.test(t)) ||
      /user (rejected|denied|cancel+ed)|rejected by (the )?user|request (was )?rejected|user disapproved|denied/i.test(t)) return "rejected";
  if (code === POPUP_BLOCKED || /failed to initialize request|pop-?up.{0,20}block/i.test(t)) return "popup";
  if (/failed (initial )?publish|publish payload|socket connection to the relay|relay server|websocket|transport (closed|not open)|network (error|request failed)/i.test(t)) return "publish";
  if (/expired/i.test(t)) return "expired";
  if (/no account selected|not connected|no matching key|session (topic )?doesn't exist|missing or invalid/i.test(t)) return "session";
  return "unknown";
}

export const MSG = {
  pending: "A sign request is already waiting in your wallet app. Open it to approve or reject, then try again.",
  pendingReset: "A sign request was already waiting in your wallet app, so we reset WalletConnect. Tap WalletConnect to try again with a fresh connection.",
  rejected: "You rejected the sign request in your wallet. Pick a wallet to try again.",
  timeout: "Your wallet didn't answer the sign request in time, so we reset WalletConnect. Tap WalletConnect to try again with a fresh connection.",
  load_timeout: "WalletConnect is taking too long to load. Check your connection and tap WalletConnect to try again.",
  publish: "Lost the connection to your wallet app. Tap WalletConnect to try again (or Start over).",
  expired: "That sign request expired. Pick a wallet to try again.",
  session: "The wallet connection was lost. Tap Start over, then pick a wallet again.",
  popup: "Your browser blocked the Glyph window. Tap Glyph to try again (allow pop-ups for this site if it keeps happening).",
  unknown: "Sign-in didn't go through. Pick a wallet to try again, or tap Start over.",
};

export function friendly(e, wallet) {
  const k = classify(e);
  if (k === "cancelled") return "";
  if (k === "api") return String((e && e.message) || MSG.unknown);
  if (k === "pending") return wallet === "wc" ? MSG.pendingReset : MSG.pending;
  if (k === "timeout" && wallet !== "wc") return "Your wallet didn't answer the sign request in time. Pick a wallet to try again.";
  if (k === "publish" && wallet !== "wc") return MSG.unknown;
  if (k === "rejected" && wallet === "glyph") return "You rejected the request in Glyph. Pick a wallet to try again.";
  return MSG[k] || MSG.unknown;
}

export function isPopupBlocked(e) { return classify(e) === "popup"; }

export function withTimeout(p, ms, code = TIMEOUT) {
  let t;
  return Promise.race([Promise.resolve(p), new Promise((_, rej) => { t = setTimeout(() => rej(mrError(code, code + " after " + ms + "ms")), ms); })])
    .finally(() => clearTimeout(t));
}

export function singleFlight() {
  let cur = null, n = 0;
  return {
    current: () => cur,
    busy: () => !!cur,
    begin(id) {
      if (cur && cur.id === id) return null;
      if (cur) this.cancel("superseded");
      let reject;
      const cancelled = new Promise((_, r) => { reject = r; });
      cancelled.catch(() => {});
      const tok = { id, n: ++n, cancelled, live: () => cur === tok, _reject: reject };
      cur = tok; return tok;
    },
    end(tok) { if (tok && cur === tok) cur = null; },
    cancel(reason) { const t = cur; cur = null; if (t) t._reject(mrError(CANCELLED, reason || "cancelled")); return t; },
    guard(tok, p) { return Promise.race([p, tok.cancelled]); },
  };
}

export const isWcStorageKey = (k) => /^(wc@2|@appkit\/|@appkit-wallet\/|W3M|@w3m|WCM_|WALLETCONNECT)/.test(String(k));

export function inAppWallet(ua, eth, mobile) {
  ua = String(ua || "");
  if (/MetaMaskMobile/i.test(ua)) return "MetaMask";
  if (!mobile || !eth || eth.isBraveWallet) return null;
  if (eth.isMetaMask && !eth.isBraveWallet && !eth.isRabby) return "MetaMask";
  if (eth.isCoinbaseWallet || eth.isCoinbaseBrowser) return "Coinbase Wallet";
  if (eth.isTrust || eth.isTrustWallet) return "Trust Wallet";
  if (eth.isRainbow) return "Rainbow";
  if (eth.isRabby) return "Rabby";
  return "this wallet";
}

export function webviewName(ua, eth, mobile) {
  ua = String(ua || "");
  const w = inAppWallet(ua, eth, mobile); if (w) return w;
  if (/Twitter for iPhone|TwitterAndroid|\bTwitter\//i.test(ua)) return "X";
  if (/FBAN|FBAV|FB_IAB|FBIOS/i.test(ua)) return "Facebook";
  if (/Instagram/i.test(ua)) return "Instagram";
  if (/\bLine\//i.test(ua)) return "LINE";
  if (/Telegram/i.test(ua)) return "Telegram";
  if (/Discord/i.test(ua)) return "Discord";
  if (/Android/i.test(ua) && /; wv\)/.test(ua)) return "this app";
  if (/iPhone|iPad|iPod/i.test(ua) && /AppleWebKit/i.test(ua) && !/Safari\//i.test(ua)) return "this app";
  return null;
}

export function openInBrowserLink(url, { android, ios } = {}) {
  const u = String(url || ""); if (!/^https:\/\/[^\s]+$/i.test(u)) return null;
  if (android) return "intent://" + u.replace(/^https:\/\//i, "") + "#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=" + encodeURIComponent(u) + ";end";
  if (ios) return "x-safari-" + u;
  return null;
}

export function isDappLink(u) { return /^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#]*\/)?dapp(?:[/?#]|$)/i.test(String(u || "").trim()); }

export function safeDeepLink(u) {
  if (typeof u !== "string" || !u) return null;
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(u.trim()); if (!m) return null;
  const s = m[1].toLowerCase();
  if (["javascript", "data", "vbscript", "file", "blob", "about", "http"].includes(s)) return null;
  if (isDappLink(u)) return null;
  return u.trim();
}

export function wcConnectLink(href, uri) {
  const h = safeDeepLink(href); if (!h || !/^wc:[0-9a-f]{64}@2\?/i.test(String(uri || ""))) return null;
  const base = /\/$/.test(h) ? h : h + "/";
  return base + "wc?uri=" + encodeURIComponent(uri);
}
export function metaMaskWcLink(uri) { return wcConnectLink(METAMASK_NATIVE, uri); }

/** Android Connect/Open tap: use the current pairing URI when we can; if the session is stale (about
 *  to be dropped) or there is no URI yet, fall back to the bare MetaMask app link so the tap always
 *  opens the app. iOS never uses this. */
export function androidOpenHref({ uri, staleSession } = {}) {
  if (!staleSession) {
    const link = metaMaskWcLink(uri);
    if (link) return link;
  }
  return METAMASK_NATIVE;
}

/** Pairing topic (64-hex) from a wc: URI. */
export function wcPairingTopic(uri) {
  const m = /^wc:([0-9a-f]{64})@/i.exec(String(uri || ""));
  return m ? m[1] : null;
}
/** Recover the wc: pairing URI from a metamask://wc?uri= or https://metamask.app.link/wc?uri= link. */
export function uriFromWcLink(href) {
  try {
    const s = String(href || "");
    const i = s.indexOf("uri=");
    if (i < 0) return null;
    const u = decodeURIComponent(s.slice(i + 4).split("&")[0]);
    return wcPairingTopic(u) ? u : null;
  } catch { return null; }
}

export function pickWalletRedirect({ choice, native, universal } = {}, android) {
  const c = [choice, native, universal].map(safeDeepLink).filter(Boolean);
  const isHttps = (u) => /^https:/i.test(u);
  const order = android ? [...c.filter((u) => !isHttps(u)), ...c.filter(isHttps)] : [...c.filter(isHttps), ...c.filter((u) => !isHttps(u))];
  return order[0] || null;
}

export function deviceKind({ ua, uaMobile, uaPlatform, coarse, touchPoints } = {}) {
  ua = String(ua || ""); const plat = String(uaPlatform || "");
  const touch = !!coarse && Number(touchPoints || 0) > 0;
  const phoneUa = /Android|iPhone|iPad|iPod/i.test(ua) || uaMobile === true;
  const mobile = phoneUa || touch;
  const android = /Android/i.test(ua) || /^Android$/i.test(plat) || (mobile && !phoneUa && /Linux/i.test(ua) && !/CrOS/i.test(ua));
  const ios = /iPhone|iPad|iPod/i.test(ua) || (mobile && !android && /Macintosh/i.test(ua));
  return { mobile, android, ios, desktopSite: mobile && !phoneUa };
}

export function thisDevice() {
  const d = typeof navigator !== "undefined" ? navigator : {};
  return deviceKind({
    ua: d.userAgent,
    uaMobile: d.userAgentData?.mobile,
    uaPlatform: d.userAgentData?.platform,
    coarse: typeof matchMedia === "function" && matchMedia("(pointer:coarse)").matches,
    touchPoints: d.maxTouchPoints,
  });
}

export function walletLabel(name) {
  const n = String(name || "").replace(/<[^>]*>/g, "").replace(/[^\p{L}\p{N} .'-]/gu, "").replace(/\s*wallet$/i, "").trim().slice(0, 20);
  return n || "your wallet";
}

/** A WalletConnect session made in THIS connect attempt (expiry = settle time + 7 days), never a stale restored one. */
export function freshSessionAddress(session, t0) {
  const a = session?.namespaces?.eip155?.accounts;
  const m = a?.length && String(a[0]).match(/^eip155:\d+:(0x[0-9a-fA-F]{40})$/);
  return m && session.expiry * 1000 > t0 + 7 * 86400e3 - 120e3 ? m[1] : null;
}
