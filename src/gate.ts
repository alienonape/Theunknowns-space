/* Play gate client: real wallet sign-in (Glyph / WalletConnect, SIWE message verified on the server), Cloudflare
   Turnstile, real X OAuth 2.0 (PKCE runs on the server). The browser never decides eligibility or balances. */

export type Eip1193 = { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> };
export type GateConfig = { gate: "enforce" | "off"; turnstileSiteKey: string; turnstileTest: boolean; xConfigured: boolean; xBypass: boolean; passMode: "offchain" | "onchain" };
export type GateStatus = {
  wallet: string;
  expiresAt: number;
  gate: string;
  canPlay: boolean;
  blockers: { code: string; message: string }[];
  x: { status: "verified" | "bypass" | "missing" | "unconfigured"; id?: string; username?: string };
  xConfigured: boolean;
  history: { ok: boolean; holder: boolean; aliens: number; txCount: number };
  credits: number;
  mintPasses: number;
  /** latest server-assigned Mint Pass number (0 = none granted) */
  mintPassNo?: number;
  ticketsTowardPass?: number;
  passMode: string;
  /** owner gift credits (already counted in credits); shown once as a toast */
  gifts?: { id: string; credits: number; at: number }[];
};

const SKEY = "unknowns-play-session";
const DKEY = "unknowns-device-id";

export const toHex = (s: string) => "0x" + Array.from(new TextEncoder().encode(s)).map((b) => b.toString(16).padStart(2, "0")).join("");

export function deviceId(): string {
  let d = localStorage.getItem(DKEY) || "";
  if (!d) {
    d = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(DKEY, d);
  }
  return d;
}
export const getSession = () => localStorage.getItem(SKEY) || "";
export const setSession = (s: string) => (s ? localStorage.setItem(SKEY, s) : localStorage.removeItem(SKEY));

/** Every same-origin /api call (except /api/admin) carries the play session and the device id. */
export function installApiHeaders() {
  const w = window as unknown as { __gateFetch?: boolean };
  if (w.__gateFetch) return;
  w.__gateFetch = true;
  const orig = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const u = new URL(url, location.href);
    if (u.origin === location.origin && u.pathname.startsWith("/api/") && !u.pathname.startsWith("/api/admin")) {
      const h = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
      h.set("x-device-id", deviceId());
      const s = getSession();
      if (s && !h.has("authorization")) h.set("authorization", `Bearer ${s}`);
      init = { ...init, headers: h };
    }
    return orig(input, init);
  };
}

async function j<T>(path: string, body?: unknown): Promise<{ status: number; data: T & { error?: string; reason?: string } }> {
  const res = await fetch(path, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: (await res.json().catch(() => ({}))) as T & { error?: string } };
}

export const gateConfig = () => j<GateConfig>("/api/gate/config");
export const gateMe = () => j<GateStatus>("/api/gate/me", {});
/** PREVIEW ONLY: one-tap test player (no wallet, no X). The server answers 404 anywhere pretend play is off. */
export const pretendSignIn = () => j<GateStatus & { session: string }>("/api/gate/pretend", {});
export const xStart = () => j<{ url: string; state?: string; expiresAt?: number; pollMs?: number }>("/api/gate/x-start", {});
export type XPoll = { state: "pending" | "ok" | "fail" | "expired" | "move-confirm"; reason?: string; username?: string; message?: string; otherWallet?: string; otherWalletShort?: string } & Partial<GateStatus>;
export const xStatus = (state: string) => j<XPoll>("/api/gate/x-status", { state });
export const xDisconnect = () => j<GateStatus & { ok: boolean; removed: boolean }>("/api/gate/x-disconnect", {});
export const xMoveConfirm = (state: string) => j<GateStatus & { ok: boolean; state: string; username?: string; moved?: boolean; error?: string }>("/api/gate/x-move-confirm", { state });

/* X sign-in in flight: the state lives in this tab (sessionStorage, so a callback page in the SAME tab returns straight
   to the arcade) and in localStorage (so this tab keeps polling after a reload or after the X app took over). */
const XPEND = "unknowns-x-pending";
const XTAB = "unknowns-x-tab";
export function setXPending(state: string, expiresAt: number) {
  try { localStorage.setItem(XPEND, JSON.stringify({ state, exp: expiresAt || Date.now() + 10 * 60_000 })); } catch { /* ignore */ }
  try { sessionStorage.setItem(XTAB, state); } catch { /* ignore */ }
}
export function getXPending(): { state: string; exp: number } | null {
  try {
    const p = JSON.parse(localStorage.getItem(XPEND) || "null");
    if (p?.state && Date.now() < (p.exp || 0) + 60_000) return p;
  } catch { /* ignore */ }
  clearXPending();
  return null;
}
export function clearXPending() {
  try { localStorage.removeItem(XPEND); } catch { /* ignore */ }
  try { sessionStorage.removeItem(XTAB); } catch { /* ignore */ }
}

export type Via = "glyph" | "walletconnect" | "browser";

/** Connect + sign the SIWE message. Returns the session payload from /api/gate/login. */
export async function walletSignIn(via: Via, turnstileToken: string, onProblem: (m: string) => void = () => {}) {
  const { startWalletSignIn } = await import("./walletFlow");
  return startWalletSignIn(via, turnstileToken, { onMessage: (m, err) => { if (err && m) onProblem(m); } });
}

export async function signOut() {
  // revoke the session on the server first (best effort), then drop it here and disconnect the wallet
  if (getSession()) await j("/api/gate/logout", {}).catch(() => null);
  setSession("");
  clearXPending();
  const { disconnectWallet } = await import("./walletFlow");
  await disconnectWallet();
}

/* ---- Cloudflare Turnstile ---- */
type TS = { render: (el: HTMLElement, o: Record<string, unknown>) => string; remove: (id: string) => void; reset: (id: string) => void };
let tsLoad: Promise<TS> | null = null;
export function loadTurnstile(): Promise<TS> {
  const w = window as unknown as { turnstile?: TS };
  if (w.turnstile) return Promise.resolve(w.turnstile);
  return (tsLoad ||= new Promise<TS>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => (w.turnstile ? resolve(w.turnstile) : reject(new Error("Turnstile did not load")));
    s.onerror = () => reject(new Error("Turnstile did not load"));
    document.head.appendChild(s);
  }));
}
