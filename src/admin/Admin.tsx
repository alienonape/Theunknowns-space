import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { api, short } from "./adminApi";

import { isStaleSession, onPhoneEvents, phoneSign, phoneSignOut, prewarmPhone, readyLink, resetPhone } from "./mmPhone";
import { loadSdk, sdkConnect, sdkSign, sdkSignOut, setSdkLinkHandler } from "./mmSdk";

/* Owner admin. Login = MetaMask only + one signed message with a nonce and expiry that the server verifies.
   Desktop (and MetaMask's own browser): the injected MetaMask provider. Phone browser (Safari / Chrome): the page stays
   where it is and only the requests go to the MetaMask app over WalletConnect (same flow as the arcade, MetaMask only):
   1) tap -> MetaMask opens to approve "Connect" -> back to the browser, 2) tap Sign -> MetaMask opens to sign -> back,
   signed in. The WalletConnect bundle and a pairing are pre-warmed on page load so the tap opens MetaMask instantly.
   No Glyph. Every API call is checked on the server. */

type Eip1193 = { request: (a: { method: string; params?: unknown[] }) => Promise<unknown>; isMetaMask?: boolean; isBraveWallet?: boolean; isRabby?: boolean; providers?: Eip1193[] };

const toHex = (s: string) => "0x" + Array.from(new TextEncoder().encode(s)).map((b) => b.toString(16).padStart(2, "0")).join("");

/* ---- MetaMask detection (no SDK) ---- */
let mm6963: Eip1193 | null = null;
if (typeof window !== "undefined") {
  window.addEventListener("eip6963:announceProvider", (ev: Event) => {
    const d = (ev as CustomEvent<{ info?: { rdns?: string; name?: string }; provider?: Eip1193 }>).detail;
    if (d?.provider && (/^io\.metamask/i.test(d.info?.rdns || "") || /^metamask/i.test(d.info?.name || ""))) mm6963 = d.provider;
  });
  window.dispatchEvent(new Event("eip6963:requestProvider"));
}
const isMM = (p?: Eip1193 | null) => !!p && !!p.isMetaMask && !p.isBraveWallet && !p.isRabby;
export function metaMaskProvider(): Eip1193 | null {
  if (mm6963) return mm6963;
  const eth = (window as unknown as { ethereum?: Eip1193 }).ethereum;
  if (!eth) return null;
  if (Array.isArray(eth.providers)) return eth.providers.find(isMM) || null;
  return isMM(eth) ? eth : null;
}
const isPhone = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
/** Phone browser without an injected MetaMask: use the MetaMask app over WalletConnect. */
/** Opens a wallet deep link (QC can observe it through window.__adminOpen). */
const openLink = (u: string) => { const h = (window as unknown as { __adminOpen?: (u: string) => void }).__adminOpen; if (h) h(u); else location.href = u; };
const usePhoneFlow = () => typeof window !== "undefined" && isPhone() && !metaMaskProvider();
let warmed = false;
const prewarm = () => { if (warmed || !usePhoneFlow()) return; warmed = true; prewarmPhone(); loadSdk().catch(() => {}); };


function walletError(e: unknown): string {
  const o = (e || {}) as { message?: string; code?: number };
  const m = o.message || String(e);
  if (o.code === 4001 || /reject|denied|cancel/i.test(m)) return "You cancelled the request in MetaMask. Tap Sign in with MetaMask to try again.";
  if (o.code === -32002 || /already pending/i.test(m)) return "MetaMask already has a request waiting. Open MetaMask and approve or reject it.";
  if (o.code === 4100) return "MetaMask is locked or this site isn't connected. Unlock MetaMask and try again.";
  if (isStaleSession(e)) return "MetaMask lost the connection. Tap Sign in with MetaMask to reconnect, then Sign.";
  if (/timeout|timed out|didn't answer/i.test(m)) return "MetaMask didn't answer. Tap Sign in with MetaMask to try again.";
  if (/network|fetch|socket|relay/i.test(m)) return "Couldn't reach MetaMask. Check your connection and try again.";
  return m.length > 140 || /^[A-Z_]+$|\{|\[/.test(m) ? "Sign-in didn't finish. Tap Sign in with MetaMask to try again." : m;
}

type NonceRes = { status: number; data: { message: string; nonceToken: string } & { error?: string } };
const getNonce = (wallet: string) => api<{ message: string; nonceToken: string }>("nonce", { body: { wallet } }) as Promise<NonceRes>;
const MM_ICON = <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="#04130d" d="M21.3 2 13 8.1l1.5-3.6L21.3 2ZM2.7 2l8.2 6.2-1.4-3.7L2.7 2Zm15.6 14.3-2.2 3.4 4.7 1.3 1.4-4.6-3.9-.1Zm-16.5.1 1.3 4.6 4.7-1.3-2.2-3.4-3.8.1Zm5.7-5.8-1.3 2 4.7.2-.2-5-3.2 2.8Zm8.9 0-3.3-2.9-.1 5.1 4.7-.2-1.3-2Z"/></svg>;

export function Admin() {
  // "cookie" once the server confirmed the HttpOnly admin session (the token itself is never visible to this page)
  const [session, setSession] = useState<string>("");
  const [checked, setChecked] = useState(false);
  const [me, setMe] = useState<{ actor: string; expiresAt: number | null; store: string } | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [phase, setPhase] = useState<"" | "connecting" | "connected" | "signing">("");
  const [link, setLink] = useState("");
  const [phoneAddr, setPhoneAddr] = useState("");
  const via = useRef<"" | "wc" | "sdk">(""); // set by the tap; nothing restored from storage counts as connected
  const staleTries = useRef(0);

  const signOut = useCallback(() => {
    void api("logout", { body: {} });
    setSession("");
    setMe(null);
    void phoneSignOut(); void sdkSignOut();
  }, []);

  const loadMe = useCallback(async () => {
    const { status, data } = await api<{ actor: string; expiresAt: number | null; store: string }>("me");
    if (status === 200) { setMe(data); setSession("cookie"); }
    else { setMe(null); setSession(""); prewarm(); }
    setChecked(true);
    return status;
  }, []);
  useEffect(() => { void loadMe(); }, [loadMe]);
  // session expiry: the server ends it; re-check when the tab comes back
  useEffect(() => {
    const h = () => { if (document.visibilityState === "visible" && session) void loadMe().then((st) => { if (st !== 200) setErr("Session ended. Sign in again."); }); };
    document.addEventListener("visibilitychange", h);
    return () => document.removeEventListener("visibilitychange", h);
  }, [session, loadMe]);

  /** nonce -> one personal_sign -> login (same for extension and phone). */
  const finish = useCallback(async (address: string, sign: (hex: string, a: string) => Promise<string>, nonce?: Promise<NonceRes>) => {
    const n = await (nonce || getNonce(address));
    if (n.status === 429) throw new Error("Too many sign-in tries. Wait a few minutes and try again.");
    if (n.status !== 200) throw new Error(n.data.error || "Could not start sign-in. Try again.");
    const signature = await sign(toHex(n.data.message), address);
    setBusy("Checking the signature…");
    const l = await api<{ ok: boolean; wallet: string }>("login", { body: { nonceToken: n.data.nonceToken, signature } });
    if (l.status !== 200) {
      if (l.status === 403) throw new Error(`${short(address)} is not the admin wallet. Switch to the admin account in MetaMask and sign in again.`);
      if (l.status === 429) throw new Error("Too many sign-in tries. Wait a few minutes and try again.");
      throw new Error(l.data.error || "Sign-in failed. Try again.");
    }
    await loadMe();
  }, [loadMe]);

  // ---- phone browser: MetaMask app over WalletConnect ----
  const noncePre = useRef<{ a: string; at: number; p: Promise<NonceRes> } | null>(null);
  const gotAddress = useCallback((a: string) => {
    const lc = a.toLowerCase();
    setPhoneAddr(lc); setPhase("connected"); setBusy(""); setErr("");
    noncePre.current = { a: lc, at: Date.now(), p: getNonce(lc) };
  }, []);
  useEffect(() => {
    // WalletConnect pre-warm problems are not shown at page load; the tap falls back to the MetaMask SDK instead
    onPhoneEvents({ address: (a) => { if (via.current === "wc") gotAddress(a); }, problem: (m) => console.warn("[admin] WalletConnect", m) });
    setSdkLinkHandler((href) => { setLink(href); openLink(href); });
  }, [gotAddress]);

  const phoneConnect = useCallback(() => {
    setErr(""); setLink("");
    const ready = readyLink();
    if (ready) { via.current = "wc"; setLink(ready); setPhase("connecting"); setBusy("Opening MetaMask…"); openLink(ready); return; } // instant, inside the tap
    // no WalletConnect pairing ready (relay slow or refusing): MetaMask SDK, which uses MetaMask's own relay
    via.current = "sdk"; setPhase("connecting"); setBusy("Opening MetaMask…");
    let opened = false;
    setSdkLinkHandler((href) => { opened = true; setLink(href); setBusy("Approve “Connect” in MetaMask, then come back to this page."); openLink(href); });
    const slow = setTimeout(() => { if (!opened) { setPhase(""); setBusy(""); setErr("Couldn't reach MetaMask's connection service. Check your connection and tap Sign in with MetaMask again."); } }, 12000);
    sdkConnect().then((a) => { clearTimeout(slow); gotAddress(a); }).catch((e) => { clearTimeout(slow); setPhase(""); setBusy(""); setErr(walletError(e)); });
  }, [gotAddress]);

  const phoneSignIn = useCallback(async () => {
    const a = phoneAddr;
    if (!a) { setPhase(""); return; }
    setErr(""); setLink(""); setPhase("signing"); setBusy("Sending the sign request to MetaMask…");
    const pre = noncePre.current && noncePre.current.a === a && Date.now() - noncePre.current.at < 4 * 60 * 1000 ? noncePre.current.p : undefined;
    noncePre.current = null;
    try {
      const sign = via.current === "sdk"
        ? (hex: string, addr: string) => { setSdkLinkHandler((href) => { setLink(href); setBusy("Sign the free message in MetaMask (no gas), then come back here."); openLink(href); }); return sdkSign(hex, addr); }
        : (hex: string, addr: string) => phoneSign(hex, addr, (href) => { setLink(href); setBusy("Sign the free message in MetaMask (no gas), then come back here."); openLink(href); });
      await finish(a, sign, pre);
      staleTries.current = 0;
    } catch (e) {
      if (isStaleSession(e)) {
        staleTries.current++;
        if (staleTries.current === 1 && via.current === "wc") {
          // MetaMask was still loading its sessions (cold start): same session, a new request (new id + new nonce) works
          setErr("MetaMask wasn't ready for that request. Tap Sign in MetaMask again.");
          setPhase("connected");
        } else {
          // MetaMask doesn't know this session: start over with a fresh connection (one tap) instead of dead-ending
          staleTries.current = 0;
          setPhase(""); setPhoneAddr(""); via.current = "";
          setErr("MetaMask lost the connection. Tap Sign in with MetaMask to reconnect, then Sign.");
          void sdkSignOut(); void resetPhone();
        }
      } else {
        setErr(walletError(e)); setPhase("connected");
      }
    } finally { setBusy(""); }
  }, [phoneAddr, finish]);

  // ---- desktop extension / MetaMask's own browser ----
  const login = useCallback(async () => {
    setErr("");
    const p = metaMaskProvider();
    if (!p) {
      if (isPhone()) return phoneConnect();
      setErr("MetaMask not found. Install or enable the MetaMask extension, then reload this page.");
      return;
    }
    setBusy("Approve the connection in MetaMask…");
    try {
      const accts = (await p.request({ method: "eth_requestAccounts" })) as string[];
      const address = String(accts?.[0] || "").toLowerCase();
      if (!address) throw new Error("MetaMask didn't share an account. Unlock MetaMask and try again.");
      setBusy("Sign the free message in MetaMask (no gas)…");
      await finish(address, async (hex, a) => (await p.request({ method: "personal_sign", params: [hex, a] })) as string);
    } catch (e) {
      setErr(walletError(e));
    } finally {
      setBusy("");
    }
  }, [finish, phoneConnect]);

  if (!checked) return <main className="adm"><p className="dim">Loading…</p></main>;
  if (!session || !me)
    return (
      <main className="adm">
        <header className="adm-head">
          <h1>Unknowns Arcade · owner admin</h1>
          <span className="tag">admin</span>
        </header>
        <section className="card login" data-testid="admin-login">
          <h2>Sign in</h2>
          {phase === "connected" || phase === "signing" ? (
            <>
              <p className="dim" data-testid="phone-step2">Step 2 of 2 · Connected {short(phoneAddr)}. Tap Sign, sign the free message in MetaMask (no gas), then come back here.</p>
              <div className="login-btns">
                <button type="button" className="btn primary mm" disabled={phase === "signing"} onClick={() => void phoneSignIn()} data-testid="login-sign">
                  {MM_ICON} {phase === "signing" ? "Waiting for MetaMask…" : "Sign in MetaMask"}
                </button>
              </div>
              {phase === "signing" ? <p><a className="btn" href={link || "metamask://"} data-testid="open-mm">Open MetaMask</a></p> : null}
            </>
          ) : (
            <>
              <p className="dim">{usePhoneFlow() ? "Step 1 of 2 · Tap to open MetaMask and approve Connect, then come back to this page." : "Sign in with the admin wallet in MetaMask: approve the connection, then sign one free message (no gas, no transaction)."}</p>
              <div className="login-btns">
                <button type="button" className="btn primary mm" disabled={!!busy && phase !== "connecting"} onClick={() => void login()} data-testid="login-metamask">
                  {MM_ICON} {phase === "connecting" ? "Open MetaMask again" : busy ? "Waiting for MetaMask…" : "Sign in with MetaMask"}
                </button>
              </div>
              {phase === "connecting" ? <p className="dim" data-testid="phone-step1">Approve “Connect” in MetaMask, then come back to this page.</p> : null}
              {phase === "connecting" && link ? <p><a className="btn" href={link} data-testid="open-mm-link">Open MetaMask</a></p> : null}
            </>
          )}
          {busy ? <p className="dim" data-testid="admin-busy">{busy}</p> : null}
          {err ? <p className="err" data-testid="admin-error">{err}</p> : null}
        </section>
      </main>
    );


  return (
    <main className="adm">
      <header className="adm-head">
        <h1>Unknowns Arcade · owner admin</h1>
        <span className="tag">admin</span>
        <span className="who" data-testid="admin-actor">{short(me.actor)}</span>
        <button type="button" className="btn tiny" onClick={signOut}>Sign out</button>
      </header>
      {me.store === "memory" ? <p className="warn">Store: per-instance memory (local only). Changes may not persist.</p> : null}
      <Suspense fallback={<p className="dim">Loading dashboard…</p>}><Dashboard session={session} /></Suspense>
    </main>
  );
}

const Dashboard = lazy(() => import("./Dashboard"));
