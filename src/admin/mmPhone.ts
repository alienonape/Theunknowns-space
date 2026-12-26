/* Phone sign-in for the owner admin: MetaMask app over WalletConnect, page stays in Safari / Chrome.
   Same pieces as the arcade's MetaMask phone flow (Reown AppKit core bundle, pairWc + metamask://wc?uri=, personal_sign
   over the session, relay restart after the browser was in the background, answer recovered from the WC history).
   Pre-warmed on page load (bundle + a fresh pairing URI), so the tap opens MetaMask with no wait. */
/** metamask://wc?uri=<pairing uri> (same link the arcade builds with wallet-guard's metaMaskWcLink; inlined here so the
 *  admin entry shares no chunk with the public arcade build). */
const metaMaskWcLink = (u: string) => (/^wc:[0-9a-f]{64}@2\?/i.test(u) ? "metamask://wc?uri=" + encodeURIComponent(u) : null);

const WC_BUNDLE = "/vendor/walletconnect/walletconnect.bundle.js";
const WC_PROJECT_ID = "8d346f9560d43fa1958f51dcc9bab5fa"; // same Reown project as theunknowns.space / alienonape.com
const URI_FRESH_MS = 4 * 60 * 1000; // pairing URIs live 5 minutes

type Relayer = { connected?: boolean; restartTransport?: () => Promise<void>; transportOpen?: () => Promise<void>; events?: { once?: (e: string, f: () => void) => void; removeListener?: (e: string, f: () => void) => void } };
type HistoryRec = { request?: unknown; response?: { result?: unknown; error?: unknown } };
type UP = { session?: unknown; client?: { core?: { relayer?: Relayer; history?: { records?: Map<number, HistoryRec> } } } };
type WC = {
  appKit?: { getUniversalProvider?: () => Promise<UP> };
  pairWc: () => Promise<unknown>; wcUri: () => string | null; address: () => string | null;
  personalSign: (hex: string, address: string) => Promise<string>; disconnect: () => Promise<void>;
};

let wc: WC | null = null;
let loading: Promise<WC> | null = null;
let uri: { u: string; at: number } | null = null;
let pairing: Promise<void> | null = null;
let hiddenAt = 0, lastRevive = 0;
/** Addresses are reported only for a connection the person started on this page (never a session restored from storage:
 *  theunknowns.space shares WalletConnect storage with the arcade, and MetaMask rejects requests on a session it no longer
 *  holds with code 1 "Invalid Id"). */
let armed = false;
let curTopic = "";
let watch: ReturnType<typeof setInterval> | null = null;
type Sess = { topic?: string; namespaces?: { eip155?: { accounts?: string[] } } };
const topicOf = (u: UP | null) => String((u?.session as Sess | undefined)?.topic || "");

/** After the tap: report the address once MetaMask approves a NEW session (topic differs from the one at tap time). */
function watchNewSession(tapTopic: string) {
  if (watch) clearInterval(watch);
  const t0 = Date.now();
  watch = setInterval(() => {
    if (Date.now() - t0 > 10 * 60 * 1000) { clearInterval(watch!); watch = null; return; }
    void up().then((u) => {
      const sess = u?.session as Sess | undefined;
      const topic = topicOf(u);
      if (!topic || topic === tapTopic || !armed) return;
      const acct = sess?.namespaces?.eip155?.accounts?.[0] || "";
      const a = acct.split(":")[2] || "";
      if (!/^0x[0-9a-fA-F]{40}$/.test(a)) return;
      clearInterval(watch!); watch = null;
      listeners.address(a);
    });
  }, 250);
}
const listeners = { address: (_a: string) => {}, problem: (_m: string) => {} };

export function onPhoneEvents(h: { address: (a: string) => void; problem: (m: string) => void }) { Object.assign(listeners, h); }

if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") hiddenAt = Date.now(); });

function load(): Promise<WC> {
  if (wc) return Promise.resolve(wc);
  loading ||= import(/* @vite-ignore */ WC_BUNDLE).then((m) => {
    const k = m.initWalletConnect({
      projectId: WC_PROJECT_ID,
      metadata: { name: "Unknowns admin", description: "Owner admin sign-in (one free message, no gas).", url: location.origin, icons: [location.origin + "/favicon.svg"] },
      onAddress: () => {}, // Step 2 comes from watchNewSession (a session approved after the tap), never from restored state
      onDisconnect: () => {},
      onProblem: (msg: string) => listeners.problem(/origin|allow/i.test(msg) ? `WalletConnect is blocked for ${location.hostname}: add https://${location.hostname} to the Reown project's allowed domains.` : msg),
    }) as WC;
    wc = k; lastRevive = Date.now();
    setInterval(() => { void up().then((u) => { curTopic = topicOf(u); }); }, 400);
    return k;
  }).catch((e) => { loading = null; throw e; });
  return loading;
}

async function up(): Promise<UP | null> { try { return (await wc?.appKit?.getUniversalProvider?.()) || null; } catch { return null; } }

/** A session restored from storage (or left from an earlier try) is dropped, so every sign-in uses a session MetaMask
 *  approved moments ago. */
async function dropRestored(k: WC) {
  if (armed) return;
  let u: UP | null = null;
  for (let i = 0; i < 8; i++) { u = await up(); if (u?.session || k.address()) break; await new Promise((r) => setTimeout(r, 200)); }
  if (!u?.session && !k.address()) return;
  await Promise.race([k.disconnect().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
}

/** Start a pairing and keep its URI ready (no MetaMask opened yet). */
function pair(): Promise<void> {
  if (pairing) return pairing;
  pairing = (async () => {
    const k = await load();
    uri = null;
    await dropRestored(k);
    k.pairWc().catch(() => {});
    const t0 = Date.now();
    while (Date.now() - t0 < 20000) {
      const u = k.wcUri();
      if (u && /^wc:/.test(u)) { uri = { u, at: Date.now() }; return; }
      await new Promise((r) => setTimeout(r, 60));
    }
    throw new Error(`WalletConnect didn't start. If this keeps happening, https://${location.hostname} is not on the Reown project's allowed domains.`);
  })().finally(() => { pairing = null; });
  return pairing;
}

/** Page load on a phone: load the bundle and pre-create a pairing so the tap is instant. Refreshes before the URI expires. */
export function prewarmPhone() {
  const go = () => pair().catch((e) => listeners.problem(String((e as Error)?.message || e)));
  (window as unknown as { requestIdleCallback?: (f: () => void) => void }).requestIdleCallback?.(go) ?? setTimeout(go, 50);
  setInterval(() => { if (document.visibilityState === "visible" && !wc?.address() && (!uri || Date.now() - uri.at > URI_FRESH_MS)) void go(); }, 30000);
}

/** The deep link for the tap, if a fresh pairing is ready (call synchronously in the tap handler). */
export function readyLink(): string | null {
  if (!uri || Date.now() - uri.at > URI_FRESH_MS) return null;
  const l = metaMaskWcLink(uri.u);
  if (l) { armed = true; watchNewSession(curTopic); }
  return l;
}
/** No fresh pairing at tap time: make one and return its link (the page then shows an "Open MetaMask" link). */
export async function freshLink(): Promise<string> {
  await pair();
  const l = readyLink();
  if (!l) throw new Error("WalletConnect could not start a connection. Try again.");
  return l;
}
export const connectedAddress = () => wc?.address() || null;

async function revive() {
  const r = (await up())?.client?.core?.relayer; if (!r) return;
  try {
    if (hiddenAt > lastRevive && r.restartTransport) await Promise.race([r.restartTransport(), new Promise((res) => setTimeout(res, 8000))]);
    else if (!r.connected && r.transportOpen) await Promise.race([r.transportOpen(), new Promise((res) => setTimeout(res, 8000))]);
    lastRevive = Date.now();
  } catch { /* ignore */ }
}

async function fromHistory(hex: string): Promise<string | null> {
  const recs = (await up())?.client?.core?.history?.records; if (!recs) return null;
  for (const rec of recs.values()) {
    let req = ""; try { req = JSON.stringify(rec.request || {}); } catch { /* ignore */ }
    if (!req.includes("personal_sign") || !req.includes(hex)) continue;
    if (typeof rec.response?.result === "string" && /^0x[0-9a-f]{130}$/i.test(rec.response.result)) return rec.response.result;
    if (rec.response?.error) throw Object.assign(new Error(String((rec.response.error as { message?: string })?.message || "rejected")), { code: (rec.response.error as { code?: number })?.code });
  }
  return null;
}

/** Send personal_sign to MetaMask over the session, open MetaMask once the request is on the relay, wait for the answer. */
export async function phoneSign(hex: string, address: string, openApp: (href: string) => void): Promise<string> {
  await revive();
  const relayer = (await up())?.client?.core?.relayer;
  const published = new Promise<void>((res) => { relayer?.events?.once?.("relayer_publish", () => res()); setTimeout(res, 1500); });
  const sig = wc!.personalSign(hex, address);
  sig.catch(() => {});
  await published;
  openApp("metamask://");
  // when the page comes back, the answer may already be in the WC history even if the socket missed it
  const poll = new Promise<string>((res, rej) => {
    const h = () => { if (document.visibilityState === "visible") void revive().then(() => fromHistory(hex)).then((s) => { if (s) { document.removeEventListener("visibilitychange", h); res(s); } }).catch(rej); };
    document.addEventListener("visibilitychange", h);
    void sig.finally(() => document.removeEventListener("visibilitychange", h));
  });
  return await Promise.race([sig, poll, new Promise<string>((_r, rej) => setTimeout(() => rej(new Error("MetaMask didn't answer in time. Tap Sign again.")), 180000))]);
}

export async function phoneSignOut() { armed = false; if (watch) { clearInterval(watch); watch = null; } try { await wc?.disconnect(); } catch { /* ignore */ } }

/** MetaMask said the session is unknown to it (code 1 "Invalid Id" and friends). */
export const isStaleSession = (e: unknown) => {
  const o = (e || {}) as { message?: string; code?: number };
  return /invalid id|no matching key|session topic|missing or invalid|walletconnect is not connected|session.*(deleted|expired)/i.test(String(o.message || e));
};

/** Clean restart after MetaMask refused the session: drop it, pre-create a fresh pairing for the next tap. */
export async function resetPhone() {
  armed = false; uri = null; if (watch) { clearInterval(watch); watch = null; }
  try { await Promise.race([wc?.disconnect(), new Promise((r) => setTimeout(r, 3000))]); } catch { /* ignore */ }
  await pair().catch(() => {});
}
