import { useEffect, useRef, useState, useMemo } from "react";
import type { GameId } from "../game/engine.mjs";
import { ARCADE_META, loadBests } from "../arcadeMeta";
import { sfx, setArcadeMuted, hype, startAmbient, stopAmbient, setArcadePresence, updateArcadeSpatial, installGestureUnlock, onAudioUnlock, audioRunning } from "../arcadeAudio";
import { HumanCheck } from "../chrome";
import { PLAY_USD_LABEL, TREASURY, COIN_LABEL, shortAddr } from "../model";
import { MAX_CREDITS_PER_QUOTE, clampCredits, usdLabel } from "../../shared/pay-config.mjs";
import { pretendZero, usePretend } from "../pay";
import { ENABLED_ASSETS, SOON_ASSETS, awardPreviewPass, claimList, releaseQuotes, claimsStatus, mmss, transferLeftoverCredits, useQuote, payWithWallet, resumePendingPayments, walletLedger, type ClaimList, type ClaimsStatus, type PassAward } from "../pay";
import { CREDIT_TRANSFER_WARNING } from "../../shared/pass-config.mjs";
import { useStore, type Connector } from "../store";
import { pretendSignIn } from "../gate";
import { clearXPending, gateConfig, gateMe, getSession, getXPending, loadTurnstile, setSession, setXPending, signOut, xDisconnect, xMoveConfirm, xStart, xStatus, type GateConfig, type GateStatus, type Via } from "../gate";
import { isDappLink } from "../../shared/wallet-guard.mjs";
import { browserLink, DEV, injectedName, inApp, metaMaskPrepped, needsChromeOrSafari, onMetaMaskPrep, pickProvider, preloadGlyph, openWalletInTap, payOpenHref, preloadWc, prewarmMetaMask, resumeWcAfterReload, shouldReopenConnect, startOver, startWalletSignIn, warmWallets, webview, type SignStep } from "../walletFlow";
import { BOARD_TABS, floorBoard, gameBoard, migrateLocalBests, refreshBoards, startBoardWatch, subscribeBoards, fetchPassShare, type Me } from "./boards";
import { ALIEN_CONTRACT, isAddress, type AlienCheck } from "./chain";
import { ArcadeWorld, type Target } from "./scene";
import { InkShop, FitShop, BenchHud, loadShop, saveShop, syncInk, syncBody, syncWear, type ShopState } from "./ShopUI";
const outsideZone = (z: string) => z === "Street" || z === "Abduction Ink" || z === "Offworld";
import { VipCard3D } from "./VipCard3D";
import { creditBus } from "../creditBus";
import { ticketBus, useTickets } from "../ticketBus";
import { buySheet } from "../buySheet";

// Arm the first-gesture audio unlock as soon as this module loads (before the 3D world boots), so the
// very first touch / click anywhere on the landing starts the soundscape.
installGestureUnlock();

type Panel = null | "cabinet" | "desk" | "card" | "board" | "change" | "secret" | "connect" | "x" | "pay" | "help" | "prizes";
type Local = { xHandle: string; xVerified: boolean; credits: number; purchased: number; deposited: number; holderCredits: number; freeCredits?: number; alienVerified: boolean; member: number; check: AlienCheck | null; mintPass: boolean; mintPasses?: number; mintPassNo?: number; appliedTransfers?: string[] };
const LKEY = "unknowns.walkin.v1";
const MASCOT = "/brand/mascot_128.webp";
const MASCOT_LG = "/brand/mascot_256.webp";
const QTY_QUICK = [5, 25, 50, 100] as const;
function loadLocal(): Local {
  const d: Local = { xHandle: "", xVerified: false, credits: 0, purchased: 0, deposited: 0, holderCredits: 0, alienVerified: false, member: 1000 + Math.floor(Math.random() * 2333), check: null, mintPass: false };
  try {
    const l = { ...d, ...(JSON.parse(localStorage.getItem(LKEY) || "{}") as Partial<Local>) };
    // Welcome credits were never approved: take back any old preview deposit once.
    if (l.deposited > 0) return { ...l, credits: Math.max(0, l.credits - l.deposited), deposited: 0 };
    return l;
  } catch {
    return d;
  }
}

function applyLedger(local: Local, incoming: { id: string; credits: number }[], outgoing: { id: string; credits: number }[], mintPasses: number, passNo = 0): Local {
  const seen = new Set(local.appliedTransfers || []);
  let credits = local.credits;
  const applied = [...(local.appliedTransfers || [])];
  for (const t of incoming) {
    if (!seen.has(t.id)) {
      credits += t.credits;
      applied.push(t.id);
      seen.add(t.id);
    }
  }
  for (const t of outgoing) {
    if (!seen.has(t.id)) {
      credits = Math.max(0, credits - t.credits);
      applied.push(t.id);
      seen.add(t.id);
    }
  }
  return { ...local, credits, mintPass: local.mintPass || mintPasses > 0, mintPasses: Math.max(local.mintPasses || 0, mintPasses), mintPassNo: passNo || local.mintPassNo || 0, appliedTransfers: applied };
}

const coarse = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

export function WalkIn({ hidden }: { hidden: boolean }) {
  const store = useStore();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<ArcadeWorld | null>(null);
  const [near, setNear] = useState<Target | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  // walk-in shops (preview): ABDUCTION INK (tattoos) + OFFWORLD (wearables), simulated credits
  const [shop, setShop] = useState<"ink" | "fit" | null>(null);
  const shopRef = useRef<"ink" | "fit" | null>(null);
  shopRef.current = shop;
  const [shopSt, setShopSt] = useState<ShopState>(loadShop);
  useEffect(() => saveShop(shopSt), [shopSt]);
  const [worldS, setWorldS] = useState<ArcadeWorld | null>(null);
  const [avReady, setAvReady] = useState(false);
  const [alienRev, setAlienRev] = useState(0);
  const [swapping, setSwapping] = useState(false);
  const [inkHud, setInkHud] = useState<{ label: string; busy: boolean }>({ label: "", busy: false });
  const [cab, setCab] = useState<GameId>("stack");
  const [entered, setEntered] = useState(false);
  const [intro, setIntro] = useState(true);
  const [found, setFound] = useState({ n: 0, of: 8 });
  const [zone, setZone] = useState("Street");
  const [toast, setToast] = useState("");
  const [local, setLocal] = useState<Local>(loadLocal);
  // one coin balance shared with a running cabinet (instant Continue spends / quick buys land back on the card)
  useEffect(() => creditBus.set(local.credits, "walkin"), [local.credits]);
  const tix = useTickets();
  useEffect(() => creditBus.on((n, from) => { if (from !== "walkin") setLocal((l) => (l.credits === n ? l : { ...l, credits: n })); }), []);
  const [touch] = useState(coarse);
  const [stick, setStick] = useState<{ bx: number; by: number; x: number; y: number } | null>(null);
  const [payFor, setPayFor] = useState<{ what: "play" | "tokens"; n: number; back?: "cabinet" } | null>(null);
  const [boughtNoX, setBoughtNoX] = useState(false);
  /** Close whatever sheet is open, instantly. Closing the checkout also releases its locked quote. */
  const closePanel = () => {
    releaseQuotes("credits");
    setPanel(null);
  };
  useEffect(() => {
    const w = window as unknown as { __setPanel?: typeof setPanel; __openInsertCoin?: (connector?: Connector) => void };
    w.__setPanel = setPanel;
    w.__openInsertCoin = (connector: Connector = "WalletConnect") => {
      if (!store.profile.connected) store.connect(true, 3, connector); // test hook: keep a signed-in wallet as is
      if (!store.humanOk) store.verifyHuman();
      setPayFor({ what: "play", n: 1 });
      setPanel("pay");
    };
    return () => {
      delete w.__setPanel;
      delete w.__openInsertCoin;
    };
  }, [store]);
  const [passNotice, setPassNotice] = useState<{ message: string; credits: number } | null>(null);
  const [connectNext, setConnectNext] = useState<Panel>(null);
  const [insert, setInsert] = useState<{ kind: "slot" | "tray" | "free"; n: number; key: number } | null>(null);
  const insertBusy = useRef(false);
  // ---- play gate: the server owns the session, X binding, eligibility and the credit balance
  const [gcfg, setGcfg] = useState<GateConfig | null>(null);
  const [gate, setGate] = useState<GateStatus | null>(null);
  const gateAt = useRef(0);
  // owner gift credits: one "You received N gift credits 👽" toast per gift id (remembered on this device once shown)
  const [giftNote, setGiftNote] = useState<{ text: string; key: string; ids: string[] } | null>(null);
  const noteGifts = (st: GateStatus) => {
    const gifts = Array.isArray(st.gifts) ? st.gifts : [];
    if (!gifts.length || !st.wallet) return;
    const key = `unk_gifts_seen:${String(st.wallet).toLowerCase()}`;
    let seen: string[] = [];
    try { seen = JSON.parse(localStorage.getItem(key) || "[]"); } catch { seen = []; }
    if (!Array.isArray(seen)) seen = [];
    const fresh = gifts.filter((g) => g && g.id && !seen.includes(g.id));
    const n = fresh.reduce((t, g) => t + (Number(g.credits) || 0), 0);
    if (!fresh.length || n <= 0) return;
    setGiftNote({ text: `You received ${n} gift credit${n === 1 ? "" : "s"} 👽`, key, ids: fresh.map((g) => g.id) });
  };
  const applyGate = (st: GateStatus, connector?: Connector) => {
    gateAt.current = Date.now();
    noteGifts(st);
    setGate(st);
    store.setProfile({ connected: true, holder: !!st.history?.holder, aliens: st.history?.aliens || 0, connector: connector || store.profile.connector || "Glyph", address: st.wallet, source: "owner" });
    if (!store.humanOk) store.verifyHuman();
    ticketBus.set(Number(st.ticketsTowardPass) || 0);
    setLocal((l) => ({ ...l, credits: Math.max(0, Number(st.credits) || 0), xVerified: st.x?.status === "verified", xHandle: st.x?.status === "verified" ? st.x.username || "" : "", alienVerified: !!st.history?.holder, mintPass: l.mintPass || (st.mintPasses || 0) > 0, mintPassNo: Number(st.mintPassNo) || l.mintPassNo || 0 }));
  };
  const refreshGate = async () => {
    if (!getSession()) return null;
    const { status, data } = await gateMe().catch(() => ({ status: 0, data: null as unknown as GateStatus }));
    if (status === 200) {
      applyGate(data);
      return data;
    }
    if (status === 401) {
      setSession("");
      setGate(null);
      store.disconnect();
    }
    return null;
  };
  // PREVIEW ONLY: "Pretend player" buttons (any gate) fire this; the server makes a test player + session
  useEffect(() => {
    const go = async () => {
      const { status, data } = await pretendSignIn().catch(() => ({ status: 0, data: null as unknown as GateStatus & { session: string; error?: string } }));
      if (status !== 200 || !data?.session) { say(data?.error || "Pretend player isn't available here.", 4000); return; }
      setSession(data.session);
      applyGate(data, "Glyph");
      sfx.coin(1);
      say(`Pretend player @${data.x?.username || "pretend"} · preview test coins only`, 5000);
      setPanel((pn) => (pn === "connect" || pn === "x" || pn === "desk" ? (connectNext || null) : pn));
    };
    const h = () => void go();
    window.addEventListener("unk:pretend-player", h);
    return () => window.removeEventListener("unk:pretend-player", h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectNext]);
  // a coin payment sent before the page closed: finish crediting it once the wallet is signed in
  const resumedFor = useRef("");
  useEffect(() => {
    const w = gate?.wallet ? String(gate.wallet).toLowerCase() : "";
    if (!w || resumedFor.current === w) return;
    resumedFor.current = w;
    resumePendingPayments(w).then((n) => { if (n > 0) void refreshGate(); }).catch(() => {});
    void migrateLocalBests().then((ok) => { if (ok) void refreshBoards(true); }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gate?.wallet]);
  useEffect(() => {
    gateConfig().then(({ status, data }) => status === 200 && setGcfg(data)).catch(() => {});
    const q = new URLSearchParams(location.search);
    const xr = q.get("x");
    if (xr === "move-confirm") {
      const offer = { state: q.get("xs") || getXPending()?.state || "", username: q.get("u") || "", otherWallet: q.get("ow") || "", message: "You can move your X to this wallet once. Tickets and credits stay on the old wallet." };
      window.setTimeout(() => setMoveOffer(offer), 120);
      window.setTimeout(() => setPanel("x"), 120);
      q.delete("x");
      q.delete("u");
      q.delete("ow");
      q.delete("xs");
      history.replaceState(null, "", `${location.pathname}${q.toString() ? `?${q}` : ""}${location.hash}`);
    } else if (xr) {
      const why: Record<string, string> = { "x-too-new": "X account is too new", "x-few-followers": "X account needs more followers", "x-default-avatar": "set a profile picture on X", "x-has-other-wallet": q.get("ow") ? `This X is already linked to wallet ${q.get("ow")}. Disconnect X there first to move it (you can only move it once).` : "This X is already linked to another wallet. Disconnect X there first to move it (you can only move it once).", "x-moved-already": "This X already moved to a new wallet once. It can't move again.", "wallet-has-other-x": "this wallet is already tied to another X", denied: "X sign-in was cancelled", expired: "X sign-in timed out", replay: "that X sign-in link was already used" };
      const reasons = String(q.get("reason") || "").split(",").map((r) => why[r] || r).filter(Boolean);
      const xtext = xr === "ok" ? `X connected as @${q.get("u") || ""}` : (reasons[0] && /already linked|already moved|Disconnect X/i.test(reasons[0]) ? reasons[0] : `X not connected: ${reasons.join(", ") || "try again"}`);
      window.setTimeout(() => showXResult(xr === "ok", xtext), 120);
      if (!q.get("xs") || getXPending()?.state === q.get("xs")) clearXPending();
      q.delete("x");
      q.delete("reason");
      q.delete("u");
      q.delete("xs");
      q.delete("ow");
      history.replaceState(null, "", `${location.pathname}${q.toString() ? `?${q}` : ""}${location.hash}`);
    }
    void refreshGate();
    // signed out: warm the human check + wallet SDKs on idle so the wallet tap answers right away
    if (!getSession()) {
      const warm = () => { loadTurnstile().catch(() => {}); warmWallets(); };
      const ric = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
      if (ric) ric(warm, { timeout: 2500 }); else window.setTimeout(warm, 1200);
    }
    if (shouldReopenConnect()) window.setTimeout(() => setPanel("connect"), 400);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // status refresh on panel changes at most every 10 s (purchases, claims and runs refresh it themselves)
    if ((panel === "cabinet" || panel === "desk" || panel === "change" || panel === "card" || panel === null) && Date.now() - gateAt.current > 10_000) void refreshGate();
  }, [panel]); // eslint-disable-line react-hooks/exhaustive-deps
  // X sign-in started in this tab: the X app may finish it in its own browser, so poll the server for the result
  // (every 2 s while visible, and right away when the user comes back to this tab).
  const [xWait, setXWait] = useState(() => !!getXPending());
  /** Result of the last X sign-in, shown on the X sheet (visible even before walking in). */
  const [xNote, setXNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [moveOffer, setMoveOffer] = useState<{ state: string; username: string; otherWallet: string; message: string } | null>(null);
  const showXResult = (ok: boolean, text: string) => {
    setXNote({ ok, text });
    setMoveOffer(null);
    setPanel("x");
  };
  useEffect(() => {
    const w = window as unknown as { __setXNote?: typeof setXNote; __setMoveOffer?: typeof setMoveOffer };
    w.__setXNote = setXNote;
    w.__setMoveOffer = setMoveOffer;
    return () => {
      delete w.__setXNote;
      delete w.__setMoveOffer;
    };
  }, []);
  useEffect(() => {
    if (!xWait) return;
    let stop = false;
    let busy = false;
    const xwhy: Record<string, string> = { "x-too-new": "X account is too new", "x-few-followers": "X account needs more followers", "x-default-avatar": "set a profile picture on X", "x-has-other-wallet": "This X is already linked to another wallet. Disconnect X there first to move it (you can only move it once).", "x-moved-already": "This X already moved to a new wallet once. It can't move again.", "wallet-has-other-x": "this wallet is already linked to another X", denied: "X sign-in was cancelled", session: "your wallet signed out", token: "X did not accept the sign-in", profile: "X did not return your profile", network: "could not reach X" };
    const poll = async () => {
      const pend = getXPending();
      if (!pend || !getSession()) {
        setXWait(false);
        return;
      }
      if (busy || stop || document.visibilityState === "hidden") return;
      busy = true;
      const { status, data } = await xStatus(pend.state).catch(() => ({ status: 0, data: null as never }));
      busy = false;
      if (stop || status !== 200 || !data) {
        if (status === 401 || status === 403) { clearXPending(); setXWait(false); }
        return;
      }
      if (data.state === "pending") return;
      if (data.state === "move-confirm") {
        setXWait(false);
        setMoveOffer({
          state: pend.state,
          username: data.username || "",
          otherWallet: data.otherWalletShort || data.otherWallet || "",
          message: data.message || "You can move your X to this wallet once. Tickets and credits stay on the old wallet.",
        });
        setPanel("x");
        return;
      }
      clearXPending();
      setXWait(false);
      if (data.state === "ok") {
        if ((data as Partial<GateStatus>).wallet && (data as Partial<GateStatus>).x) applyGate(data as unknown as GateStatus);
        else await refreshGate();
        sfx.coin(1);
        say(`X connected as @${data.username || ""}`, 6000);
        showXResult(true, `X connected as @${data.username || ""}`);
      } else if (data.state === "fail") {
        const msg = data.message || "";
        if (msg) showXResult(false, msg);
        else {
          const reasons = String(data.reason || "").split(",").map((r) => xwhy[r] || r).filter(Boolean);
          showXResult(false, `X not connected: ${reasons.join(", ") || "try again"}`);
        }
      }
    };
    void poll();
    const id = window.setInterval(() => void poll(), 2000); // + right away when the tab comes back (wake)
    const wake = () => void poll();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    window.addEventListener("pageshow", wake);
    return () => {
      stop = true;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
      window.removeEventListener("pageshow", wake);
    };
  }, [xWait]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Disconnect wallet: revoke the session on the server, drop it here, disconnect the wallet app. */
  const doSignOut = async () => {
    await signOut().catch(() => undefined);
    setGate(null);
    setXWait(false);
    store.disconnect();
    setLocal((l) => ({ ...l, credits: 0, xVerified: false, xHandle: "", alienVerified: false, check: null }));
  };
  /** Disconnect X: frees this X on the server so it can be linked again, or moved to another wallet once. */
  const doXDisconnect = async () => {
    const { status, data } = await xDisconnect().catch(() => ({ status: 0, data: { error: "Could not reach the server." } as never as GateStatus & { error?: string } }));
    if (status === 200) {
      clearXPending();
      setXWait(false);
      applyGate(data);
      say("X disconnected from this wallet", 4200);
      return true;
    }
    if (status === 401) await doSignOut();
    say((data as { error?: string })?.error || "Could not disconnect X. Try again.", 4200);
    return false;
  };
  const gateOn = gcfg?.gate !== "off";
  // Landing soundscape: built on mount, unlocked by the FIRST gesture anywhere (browsers block autoplay).
  const [audioOn, setAudioOn] = useState(audioRunning);
  useEffect(() => {
    installGestureUnlock();
    setAudioOn(audioRunning());
    return onAudioUnlock(setAudioOn);
  }, []);

  const stateRef = useRef({ store, local, panel });
  stateRef.current = { store, local, panel };

  useEffect(() => localStorage.setItem(LKEY, JSON.stringify(local)), [local]);

  // Keep the Signal Room laser gate in sync with the offline Mint Pass record
  useEffect(() => {
    worldRef.current?.setMintPass(!!local.mintPass);
  }, [local.mintPass]);

  const handlePassAward = (body: PassAward, creditsNow: number) => {
    if (body.awarded || body.mintPasses > 0) {
      setLocal((l) => ({ ...l, mintPass: true, mintPasses: Math.max(l.mintPasses || 0, body.mintPasses || 0), mintPassNo: Number(body.passNo) || l.mintPassNo || 0 }));
      worldRef.current?.setMintPass(true);
    }
    if (body.justMaxed && body.message) setPassNotice({ message: body.message, credits: Math.max(0, creditsNow) });
    return body;
  };

  useEffect(() => {
    const addr = store.profile.connected ? store.profile.address : "";
    if (!isAddress(addr)) return;
    let live = true;
    walletLedger(addr)
      .then(({ status, data }) => {
        if (!live || status !== 200) return;
        // with the play gate on, credits come only from the server ledger (refreshGate); transfers are already in it
        setLocal((l) => (gateOn ? applyLedger(l, [], [], data.mintPasses || 0, data.passNo || 0) : applyLedger(l, data.incoming || [], data.outgoing || [], data.mintPasses || 0, data.passNo || 0)));
        if ((data.mintPasses || 0) > 0) worldRef.current?.setMintPass(true);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [store.profile.connected, store.profile.address]);

  useEffect(() => {
    const award = async () => {
      const addr = store.profile.address;
      if (!isAddress(addr)) return { status: 400, data: { error: "Connect a wallet first.", awarded: false, alreadyMaxed: false, justMaxed: false, mintPasses: 0 } };
      const { status, data } = await awardPreviewPass(addr);
      if (status === 200) handlePassAward(data, stateRef.current.local.credits);
      return { status, data };
    };
    (window as unknown as { __unknownsPreviewPasses?: unknown }).__unknownsPreviewPasses = {
      award: award,
      notice: () => passNotice,
    };
    return () => {
      delete (window as unknown as { __unknownsPreviewPasses?: unknown }).__unknownsPreviewPasses;
    };
  }, [store.profile.address, passNotice]);

  useEffect(() => {
    setArcadeMuted(!store.sound);
    // when sound comes back on in the shell (street or floor), keep the soundscape alive
    if (store.sound && !hidden && (entered || !intro)) {
      setArcadePresence(entered && !outsideZone(zone) ? "inside" : "outside");
      startAmbient();
    }
  }, [store.sound, entered, hidden, intro, zone]);

  const me: Me = store.profile.connected
    ? { name: local.xVerified && local.xHandle ? local.xHandle : shortAddr(store.profile.address), wallet: shortAddr(store.profile.address), x: local.xVerified, alien: local.alienVerified && store.profile.holder }
    : null;

  useEffect(() => {
    if (!entered) return;
    void refreshBoards(true);
    return startBoardWatch();
  }, [entered]);

  // one timer for the toast line across renders, so an older toast's timer can't cut a newer toast short
  const toastTimer = useRef(0);
  const say = (m: string, ms = 2600) => {
    setToast(m);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), ms);
  };
  useEffect(() => {
    if (!giftNote || hidden || intro || panel || passNotice) return;
    // shown on the floor (not behind the doorway or a sheet); only then remembered as seen
    const t = window.setTimeout(() => {
      say(giftNote.text, 6500);
      try {
        const seen = JSON.parse(localStorage.getItem(giftNote.key) || "[]");
        localStorage.setItem(giftNote.key, JSON.stringify([...(Array.isArray(seen) ? seen : []), ...giftNote.ids].slice(-50)));
      } catch { /* private mode: may show again next visit */ }
      setGiftNote(null);
    }, 900);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [giftNote, hidden, intro, panel, passNotice]);

  // world lifecycle
  useEffect(() => {
    const host = hostRef.current!;
    let w: ArcadeWorld | null = null;
    let cancelled = false;
    const boot = async () => {
      try {
        await Promise.all([document.fonts.load('16px "Press Start 2P"'), document.fonts.load('16px "Silkscreen"')]);
      } catch {
        /* fonts optional */
      }
      if (cancelled) return;
      w = new ArcadeWorld(host, {
        onNear: (t) => setNear(t),
        onPickup: (n, of) => {
          setFound({ n, of });
          sfx.coin(n);
          say(n === of ? "All tokens found. FOR AMUSEMENT ONLY." : `Hidden token ${n}/${of}`);
        },
        onEntered: () => {
          setEntered(true);
          say(coarse() ? "Left thumb walks (push to the rim to run) · drag right to look · tap to use" : "WASD walk · Shift run · drag to look · E / tap to use", 5200);
        },
        onZone: (z) => {
          setZone(z);
          if (z === "Signal Room") say(local.mintPass ? "Signal Room · Mint Pass cleared" : "Signal Room");
        },
        onFrame: () => {
          const world = worldRef.current;
          if (!world) return;
          const by = world.backyard;
          updateArcadeSpatial(world.pos.x, world.pos.z, world.pos.y, world.yaw, by ? {
            ufos: by.ufos.map((u) => ({ x: u.g.position.x, y: u.g.position.y, z: u.g.position.z, state: u.state })),
            cows: by.cows.map((c) => ({ x: c.g.position.x, y: c.g.position.y, z: c.g.position.z, visible: c.g.visible && c.state !== "gone", state: c.state })),
          } : undefined);
        },
        me: () => {
          const s = stateRef.current;
          const p = s.store.profile;
          return {
            me: p.connected ? { name: s.local.xVerified && s.local.xHandle ? s.local.xHandle : shortAddr(p.address), wallet: shortAddr(p.address), x: s.local.xVerified, alien: s.local.alienVerified && p.holder } : null,
            tickets: s.store.ticketsToday,
          };
        },
        motion: () => stateRef.current.store.motion,
      });
      worldRef.current = w;
      (window as unknown as { __world?: ArcadeWorld }).__world = w;
      setWorldS(w);
      w.start();
    };
    void boot();
    const ro = new ResizeObserver(() => worldRef.current?.resize());
    ro.observe(host);
    return () => {
      cancelled = true;
      ro.disconnect();
      w?.dispose();
      worldRef.current = null;
    };
  }, []);

  // pause the world while a game or a panel is open
  useEffect(() => {
    worldRef.current?.setPaused(hidden);
    if (!hidden) worldRef.current?.refreshBoard();
  }, [hidden]);
  useEffect(() => {
    const w = worldRef.current;
    if (w) {
      w.keys.clear();
      w.stick = { x: 0, y: 0 };
    }
  }, [panel]);

  /** Signed in with a wallet but no X yet: buying is fine, playing needs X too. */
  const needX = gateOn && !!gate && gate.x?.status === "missing";

  /** Activate whatever you're facing. Cabinets: tap/click starts play when possible. */
  const use = (t: Target | null = near) => {
    if (!t) return;
    sfx.unlock();
    sfx.tick();
    if (t.kind === "cabinet") {
      const id = t.id;
      setCab(id);
      const st = stateRef.current;
      const credits = st.local.credits;
      const connected = st.store.profile.connected;
      // Fast path: connected + credit on card → insert + start (tap-to-play). Human check auto-armed in preview.
      if (connected && credits > 0 && (!gateOn || gate?.canPlay)) {
        if (!st.store.humanOk) st.store.verifyHuman();
        setLocal((l) => ({ ...l, credits: Math.max(0, l.credits - 1) }));
        startRun("paid", undefined, id);
        return;
      }
      // No credit / not connected → open the cabinet sheet (connect or insert-coin flow)
      setPanel("cabinet");
      return;
    }
    if (t.kind === "ink" || t.kind === "fit") {
      openShop(t.kind);
      return;
    }
    if (t.kind === "secret") {
      // Signal Room / red lasers — Mint Pass required (offline preview record on the wallet card)
      setPanel("secret");
      if (!stateRef.current.local.mintPass) {
        say("LOCKED · Mint Pass required for the Signal Room", 4200);
      }
      return;
    }
    setPanel(t.kind);
  };

  // keyboard
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (hidden) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      const k = e.key.toLowerCase();
      if (stateRef.current.panel) {
        if (k === "escape") closePanel();
        return;
      }
      if (shopRef.current) {
        if (k === "escape") closeShop();
        return;
      }
      if (intro && (k === "enter" || k === " ")) {
        e.preventDefault();
        walkIn();
        return;
      }
      if (["arrowup", "arrowdown", "arrowleft", "arrowright", " "].includes(k)) e.preventDefault();
      if (k === "e" || k === "enter" || k === " ") {
        use(worldRef.current?.near || null);
        return;
      }
      worldRef.current?.keys.add(k);
    };
    const up = (e: KeyboardEvent) => worldRef.current?.keys.delete(e.key.toLowerCase());
    const blur = () => worldRef.current?.keys.clear();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hidden, intro, near]);

  const openShop = (k: "ink" | "fit") => {
    setShop(k);
    worldRef.current?.enterShop(k);
  };
  const closeShop = () => {
    setShop(null);
    worldRef.current?.leaveShop();
  };
  useEffect(() => {
    const w = window as unknown as { __openShop?: (k: "ink" | "fit" | null) => void };
    w.__openShop = (k) => (k ? openShop(k) : closeShop());
    return () => { delete w.__openShop; };
  });
  // avatar ready → put the saved preview ink + wearables on; re-sync when the shop closes or the Alien changes
  useEffect(() => {
    if (!worldS || avReady) return;
    const iv = window.setInterval(() => { if (worldS.avatar === "ready") { setAvReady(true); window.clearInterval(iv); } else if (worldS.avatar === "failed" || worldS.avatar === "off") window.clearInterval(iv); }, 300);
    return () => window.clearInterval(iv);
  }, [worldS, avReady]);
  useEffect(() => {
    if (worldS) { worldS.onAlien = () => setAlienRev((n) => n + 1); worldS.onInk = (label, busy) => setInkHud({ label, busy }); }
  }, [worldS]);
  // the shop's "Your Alien" choice loads that real, complete Alien (MML body + eyes + chain + headwear)
  useEffect(() => {
    if (!avReady || !worldS) return;
    if (worldS.alienId === Number(shopSt.as)) return;
    setSwapping(true);
    void worldS.setAlien(Number(shopSt.as)).finally(() => setSwapping(false));
  }, [avReady, worldS, shopSt.as]);
  useEffect(() => {
    if (!avReady || shop) return;
    syncInk(worldS, shopSt.ink[shopSt.as]);
    void syncBody(worldS, shopSt.body?.[shopSt.as] ?? null);
    void syncWear(worldS, shopSt.wear);
  }, [avReady, shop, shopSt, worldS, alienRev, inkHud.busy]);

  const walkIn = () => {
    sfx.unlock();
    sfx.revive();
    setIntro(false);
    worldRef.current?.enter();
    // Start the soundscape NOW while still on the street: muffled door-bleed that
    // gets louder as the walk-in reaches the doors; updateArcadeSpatial switches to
    // the full floor mix when the listener crosses the door plane.
    if (store.sound) {
      setArcadePresence("outside");
      startAmbient();
    }
  };

  // pointer: drag to look, left-thumb joystick on touch; short tap (not drag) activates near target (cabinet = play)
  // Desktop WASD + mouse-look unchanged — keys still drive scene.ts movement; E/Enter/Space still call use().
  const drag = useRef<{ id: number; x: number; y: number; stick: boolean; sx: number; sy: number; t0: number; moved: boolean } | null>(null);
  const onDown = (e: React.PointerEvent) => {
    if (intro || panel) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const isStick = !shopRef.current && e.pointerType !== "mouse" && e.clientX - r.left < r.width * 0.45 && e.clientY - r.top > r.height * 0.35;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    if (isStick) {
      if (drag.current?.stick) return;
      drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t0: performance.now(), moved: false, stick: true };
      setStick({ bx: e.clientX - r.left, by: e.clientY - r.top, x: 0, y: 0 });
    } else if (!drag.current) drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t0: performance.now(), moved: false, stick: false };
    else look.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };
  const look = useRef<{ id: number; x: number; y: number } | null>(null);
  const onMove = (e: React.PointerEvent) => {
    const w = worldRef.current;
    if (!w) return;
    const d = drag.current;
    if (d && d.id === e.pointerId) {
      if (d.stick) {
        const dx = e.clientX - d.x;
        const dy = e.clientY - d.y;
        const m = Math.hypot(dx, dy);
        const R = 52;
        const k = m > R ? R / m : 1;
        w.stick = { x: (dx * k) / R, y: (dy * k) / R };
        setStick((s) => (s ? { ...s, x: dx * k, y: dy * k } : s));
        if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 10) d.moved = true;
      } else {
        const dx = e.clientX - d.x;
        const dy = e.clientY - d.y;
        if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 8) d.moved = true;
        // only look-drag after it becomes a real drag — keeps short taps from flicking the camera
        if (d.moved) {
          w.look(dx, dy);
          d.x = e.clientX;
          d.y = e.clientY;
        }
      }
    } else if (look.current && look.current.id === e.pointerId) {
      w.look(e.clientX - look.current.x, e.clientY - look.current.y);
      look.current.x = e.clientX;
      look.current.y = e.clientY;
    }
  };
  const onUp = (e: React.PointerEvent) => {
    if (drag.current?.id === e.pointerId) {
      const d = drag.current;
      const tap = !d.stick && !d.moved && performance.now() - d.t0 < 450;
      if (d.stick) {
        setStick(null);
        if (worldRef.current) worldRef.current.stick = { x: 0, y: 0 };
      }
      drag.current = look.current ? { ...look.current, stick: false, sx: look.current.x, sy: look.current.y, t0: performance.now(), moved: true } : null;
      look.current = null;
      // Short tap on the cabinet / hotspot (not a look-drag) → same as the prompt button
      if (tap && !panel && !intro && !shopRef.current) {
        const t = worldRef.current?.near || near;
        if (t) use(t);
      }
    } else if (look.current?.id === e.pointerId) look.current = null;
  };

  const p = store.profile;
  const aliensVerified = local.alienVerified && p.connected && p.holder;

  const openConnect = (after: Panel = null) => {
    setConnectNext(after);
    setPanel("connect");
  };

  const startRun = (kind: "free" | "paid", tokenId?: number, gameId?: GameId) => {
    if (insertBusy.current) return;
    insertBusy.current = true;
    const playId = gameId || cab;
    if (gameId) setCab(gameId);
    setPanel(null);
    // coin-insert moment: locked token art drops into the slot, cabinet flashes, then the run starts
    setInsert({ kind: kind === "paid" ? "slot" : "free", n: 1, key: Date.now() });
    if (kind === "paid") hype.coinInsert();
    else hype.jackpot();
    worldRef.current?.cabFlash(playId);
    const ms = store.motion ? 1650 : 700;
    // preview-only screenshot hook: hold the fx frame instead of starting the run
    if ((window as unknown as { __fxHold?: boolean }).__fxHold) return;
    window.setTimeout(() => {
      hype.gameStart();
      store.setGame(playId);
      store.beginRun(kind, tokenId);
      setInsert(null);
      insertBusy.current = false;
    }, ms);
  };

  // Arcade soundscape: muffled interior bleed on the street/intro doorway,
  // full floor chiptune + per-cabinet leak beds inside. No rumble/wind/hum.
  // Arcade.tsx swaps in per-game music while YOU play (hidden=true).
  useEffect(() => {
    if (hidden) {
      setArcadePresence("off");
      stopAmbient(); // yield to in-game track — do not touch gameBed
      return;
    }
    if (!store.sound) {
      setArcadeMuted(true);
      return;
    }
    // Intro doorway OR Street zone → muffled door-bleed; Main/Back/Signal → inside
    const outside = intro || !entered || outsideZone(zone);
    setArcadePresence(outside ? "outside" : "inside");
    startAmbient();
    return () => {
      // Zone/intro tweaks only change presence; full stop happens when hidden or on unmount.
    };
  }, [entered, hidden, store.sound, intro, zone]);

  // Hard stop the floor soundscape when WalkIn unmounts (preview nav away)
  useEffect(() => () => stopAmbient(), []);


  // Prime muffled outside bleed on first gesture while still on the doorway/intro
  // (AudioContext requires a user gesture; keeps street from feeling silent.)
  const outsidePrimed = useRef(false);
  const primeOutside = () => {
    if (outsidePrimed.current || entered || hidden) return;
    outsidePrimed.current = true;
    sfx.unlock();
    if (store.sound) {
      setArcadePresence("outside");
      startAmbient();
    }
  };

  // walk up to a cabinet → attract jingle
  const lastNear = useRef<string>("");
  useEffect(() => {
    const k = near && near.kind === "cabinet" ? near.id : "";
    if (k && k !== lastNear.current) hype.attract(k.length + k.charCodeAt(0));
    lastNear.current = k;
  }, [near]);

  // back from a game → "run it back" nudge
  const wasHidden = useRef(hidden);
  useEffect(() => {
    if (wasHidden.current && !hidden && entered) {
      window.setTimeout(() => {
        hype.remind();
        say(local.credits > 0 ? `Run it back? ${local.credits} credit${local.credits === 1 ? "" : "s"} left · 25¢ a play` : "Run it back? Change machine: 1 coin = 1 credit = 25¢", 4200);
      }, 900);
    }
    wasHidden.current = hidden;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hidden]);

  // idle on the floor → gentle reminder (not a popup; uses the toast line), every ~45s at most
  const idle = useRef(0);
  useEffect(() => {
    const iv = window.setInterval(() => {
      const st = stateRef.current;
      if (!entered || hidden || st.panel) {
        idle.current = 0;
        return;
      }
      idle.current += 1;
      if (idle.current === 28) {
        hype.remind();
        const c = st.local.credits;
        say(c > 0 ? `${c} credit${c === 1 ? "" : "s"} on your card · any cabinet · 25¢ a play` : "Insert coin · 25¢ a play · change machine by the door", 4200);
      }
      if (idle.current > 45) idle.current = 0;
    }, 1000);
    return () => window.clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entered, hidden]);

  return (
    <div className={`walkin${hidden ? " is-hidden" : ""}${shop ? " shop-open" : ""}`} data-testid="walkin" data-zone={zone} data-entered={entered ? "yes" : "no"}>
      <div className="walk-host" ref={hostRef} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} />

      {intro ? (
        <div className="walk-intro" data-testid="walk-intro" onPointerDown={primeOutside}>
          {store.sound && !audioOn ? (
            <span className="sound-chip" data-testid="sound-chip" aria-live="polite">
              ♪ tap anywhere for sound
            </span>
          ) : null}
          <p className="intro-dek">Walk in. Find the cabinets. Insert a token. Five games, one leaderboard, hidden tokens in the corners.</p>
          <button type="button" className="btn walk-enter" data-testid="walk-enter" onClick={walkIn}>
            <img className="btn-coin" src="/coins/coin_gold.gif" alt="" />
            {touch ? "Tap to walk in" : "Press Enter to walk in"}
          </button>
          <button type="button" className="link-btn" onClick={() => { setIntro(false); worldRef.current?.skipIntro(); setArcadePresence("inside"); startAmbient(); }}>
            Skip the doorway
          </button>
        </div>
      ) : null}

      {!intro ? (
        <>
          <header className="walk-hud">
            <button type="button" className={`mini-card tier-${tierOf(p.connected, aliensVerified, local.purchased)}`} data-testid="hud-card" onClick={() => setPanel(p.connected ? "card" : "desk")}>
              <img className="hud-mascot" src={MASCOT} alt="" />
              <span>
                <strong>{p.connected ? me?.name : "Guest"}</strong>
                <small>
                  {p.connected ? (
                    <>
                      {aliensVerified ? <i className="chip-a">ALIEN ✓</i> : <i className="chip-o">{p.holder ? "verify alien" : "no alien"}</i>}
                      {local.xVerified ? <i className="chip-x">X ✓</i> : null}
                      <i className="chip-c">{local.credits} CR</i>
                      <i className="chip-t" data-testid="hud-tickets">🎟️ {tix}/5</i>
                    </>
                  ) : (
                    "Get a player card at the desk"
                  )}
                </small>
              </span>
            </button>
            <span className="zone">{zone}</span>
            <div className="hud-right">
              <span
                className="found credit-gold"
                data-testid="hud-credits"
                title={`Your coins · ${COIN_LABEL} · tap for the change machine`}
                onClick={() => setPanel("change")}
                role="button"
              >
                <img src="/coins/coin_gold.gif" alt="" /> {local.credits}
                <small>CR</small>
              </span>
              <span
                className="found-egg"
                data-testid="hud-found"
                title="Hidden floor tokens found · FOR AMUSEMENT ONLY · not credits"
              >
                ✧ {found.n}/{found.of}
              </span>
              <button type="button" className="arc-btn" aria-label="Leaderboard" onClick={() => setPanel("board")}>
                ★
              </button>
              <button type="button" className={`arc-btn${store.sound ? "" : " off"}`} aria-label="Sound" onClick={store.toggleSound}>
                {store.sound ? "♪" : "×"}
              </button>
              <button type="button" className="arc-btn" aria-label="Help" onClick={() => setPanel("help")}>
                ?
              </button>
            </div>
          </header>
          {near && !panel ? (
            <div className={`walk-prompt${near.kind === "cabinet" ? " is-cab" : ""}`} data-testid="walk-prompt">
              <button
                type="button"
                data-testid="walk-prompt-btn"
                onPointerDown={(e) => {
                  // keep the walk-host from treating this as a look-drag; button is the hit target
                  e.stopPropagation();
                }}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  use();
                }}
              >
                {touch ? null : <b aria-hidden="true">E</b>}
                <span className="prompt-copy">
                  <strong>
                    {near.kind === "secret" && !local.mintPass
                      ? "Signal Room · LOCKED"
                      : near.label}
                  </strong>
                  {near.kind === "cabinet" ? (
                    <em className="attract-tag">{touch ? "Tap to play · 1 credit · 25¢" : "INSERT COIN · 25¢"}</em>
                  ) : near.kind === "secret" && !local.mintPass ? (
                    <em className="attract-tag">Mint Pass required</em>
                  ) : touch ? (
                    <em>Tap</em>
                  ) : null}
                </span>
              </button>
            </div>
          ) : null}
          {toast && !panel && !passNotice ? <p className="walk-toast">{toast}</p> : null}
          {passNotice ? (
            <PassCapSheet
              message={passNotice.message}
              credits={passNotice.credits}
              wallet={p.connected ? p.address : ""}
              onDone={(moved, dest) => {
                if (moved && dest) {
                  setLocal((l) => ({
                    ...l,
                    credits: Math.max(0, l.credits - passNotice.credits),
                    appliedTransfers: [...(l.appliedTransfers || []), dest],
                  }));
                  say("Credits moved to the destination wallet.", 4200);
                }
                setPassNotice(null);
              }}
            />
          ) : null}
          {stick ? (
            <div className="stick" style={{ left: stick.bx - 60, top: stick.by - 60 }}>
              <i style={{ transform: `translate(${stick.x}px, ${stick.y}px)` }} />
            </div>
          ) : touch && entered && !panel ? (
            <div className="stick ghost">
              <i />
            </div>
          ) : null}
          
          {insert ? <CoinFx {...insert} key={insert.key} /> : null}
          {shop === "ink" ? <InkShop world={worldS} st={shopSt} set={setShopSt} onClose={closeShop} rev={alienRev} away={inkHud.busy} /> : null}
          {shop === "ink" && inkHud.busy ? (
            <div className="ink-hud" data-testid="ink-hud" onPointerDown={(e) => e.stopPropagation()}>
              {inkHud.label ? <b key={inkHud.label} className="ink-beat">{inkHud.label}</b> : null}
              <button type="button" className="ink-skip" data-testid="ink-skip" onClick={() => worldS?.skipInk()}>Skip</button>
            </div>
          ) : null}
          {shop === "fit" ? <FitShop world={worldS} st={shopSt} set={setShopSt} onClose={closeShop} rev={alienRev} /> : null}
          {entered && !shop ? <BenchHud world={worldS} /> : null}
          {swapping ? <p className="walk-toast" data-testid="alien-loading">Scanning Alien #{shopSt.as}…</p> : null}
        </>
      ) : null}

      {panel ? (
        <div className="walk-sheet-back" onClick={closePanel}>
          <div className={`walk-sheet ${panel}`} role="dialog" aria-modal="true" data-testid={`panel-${panel}`} onClick={(e) => e.stopPropagation()}>
            <button type="button" className="sheet-x" aria-label="Close" data-testid="sheet-x" onClick={(e) => { e.stopPropagation(); closePanel(); }}>
              ✕
            </button>
            {panel === "cabinet" ? (
              <CabinetPanel
                onConnectX={() => setPanel("x")}
                id={cab}
                gate={gate}
                gateOn={gateOn}
                onDesk={() => setPanel("desk")}
                connected={p.connected}
                credits={local.credits}
                holder={p.holder}
                verified={aliensVerified}
                onConnect={() => openConnect("cabinet")}
                onVerify={() => setPanel("desk")}
                onToken={() => {
                  setLocal((l) => ({ ...l, credits: Math.max(0, l.credits - 1) }));
                  startRun("paid");
                }}
                onPay={() => {
                  // can't start a run yet (e.g. no X): still let the wallet buy coins onto its card
                  setPayFor({ what: gate?.canPlay || !gateOn ? "play" : "tokens", n: 1 });
                  setPanel("pay");
                }}
                onBuyMore={() => {
                  // coin pack picker (5/25/50/100), then straight back to this start sheet with the new count
                  setPayFor({ what: "tokens", n: 5, back: "cabinet" });
                  setPanel("pay");
                }}
              />
            ) : null}
            {panel === "pay" && payFor ? (
              <PaySheet
                connector={p.connector}
                wallet={p.address}
                n={payFor.n}
                what={payFor.what}
                needX={needX}
                onConnectX={() => setPanel("x")}
                onCancel={() => (payFor.back === "cabinet" ? setPanel("cabinet") : closePanel())}
                onConfirm={(got) => {
                  if (payFor.back === "cabinet") {
                    setLocal((l) => ({ ...l, credits: l.credits + got, purchased: l.purchased + got }));
                    if (got > 0) { sfx.coin(Math.min(got, 5)); say(`+${got} coins added`, 2600); }
                    setPayFor(null);
                    setPanel("cabinet");
                    return;
                  }
                  if (payFor.what === "play") {
                    // a play bought at the slot: any extra credits (never more than quoted) land on the card
                    if (got > 1) setLocal((l) => ({ ...l, credits: l.credits + got - 1, purchased: l.purchased + got }));
                    else setLocal((l) => ({ ...l, purchased: l.purchased + got }));
                    if (got >= 1) startRun("paid");
                    else setPanel("cabinet");
                  } else {
                    setLocal((l) => ({ ...l, credits: l.credits + got, purchased: l.purchased + got }));
                    hype.dispense(got);
                    if (needX && got > 0) {
                      setBoughtNoX(true);
                      say("Coins added. Connect X to play.", 4200);
                    }
                    setInsert({ kind: "tray", n: got, key: Date.now() });
                    // tokens clatter into the tray over the floor, then the machine reopens
                    setPanel(null);
                    if (!(window as unknown as { __fxHold?: boolean }).__fxHold)
                      window.setTimeout(() => {
                        setInsert(null);
                        setPanel("change");
                      }, store.motion ? 1400 + Math.min(payFor.n, 8) * 110 : 700);
                  }
                }}
              />
            ) : null}
            {panel === "connect" ? (
              <ConnectSheet
                cfg={gcfg}
                onDone={(st, connector) => {
                  applyGate(st, connector);
                  sfx.coin(1);
                  setPanel(st.canPlay ? connectNext || "desk" : "desk");
                }}
              />
            ) : null}
            {panel === "desk" ? (
              <DeskPanel
                local={local}
                setLocal={setLocal}
                gate={gate}
                cfg={gcfg}
                onSignOut={() => void doSignOut()}
                onConnect={() => openConnect("desk")}
                onX={() => setPanel("x")}
                onCard={() => setPanel("card")}
              />
            ) : null}
            {panel === "x" ? (
              <XSheet gate={gate} cfg={gcfg} note={xNote} moveOffer={moveOffer} onCancel={() => { setXNote(null); setMoveOffer(null); setPanel("desk"); }} onStarted={() => { setXNote(null); setMoveOffer(null); setXWait(true); }} onMoved={async (data) => { clearXPending(); setMoveOffer(null); setXWait(false); applyGate(data); sfx.coin(1); say(`X connected as @${data.username || ""}`, 6000); showXResult(true, `X connected as @${data.username || ""}`); }} />
            ) : null}
            {panel === "card" ? <PlayerCard local={local} found={found} onDesk={() => setPanel("desk")} onSignOut={doSignOut} onXDisconnect={doXDisconnect} /> : null}
            {panel === "board" ? <BoardPanel me={me} tickets={store.ticketsToday} /> : null}
            {panel === "change" ? (
              <ChangePanel
                connected={p.connected}
                needX={needX}
                boughtNoX={boughtNoX}
                onConnectX={() => setPanel("x")}
                onConnect={() => openConnect("change")}
                onBuy={(n) => {
                  setPayFor({ what: "tokens", n });
                  setPanel("pay");
                }}
              />
            ) : null}
            {panel === "secret" ? (
              <SecretPanel
                found={found}
                mintPass={local.mintPass}
                connected={p.connected}
              />
            ) : null}
            {panel === "prizes" ? <PrizePanel onBoard={() => setPanel("board")} /> : null}
            {panel === "help" ? <HelpPanel touch={touch} /> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ coin fx */

/** Coin-insert / dispense moment using the locked token art (animated in place, files untouched). */
function CoinFx({ kind, n }: { kind: "slot" | "tray" | "free"; n: number }) {
  if (kind === "tray") {
    const k = Math.min(n, 8);
    return (
      <div className="coin-fx tray" data-testid="coin-fx-tray" aria-live="polite">
        <div className="tray-coins">
          {Array.from({ length: k }, (_, i) => (
            <img key={i} src="/coins/coin_gold.gif" alt="" style={{ ["--i" as string]: i, ["--x" as string]: `${(i - (k - 1) / 2) * 34}px` }} />
          ))}
        </div>
        <div className="tray-lip" />
        <p className="fx-word">+{n} CREDIT{n === 1 ? "" : "S"}</p>
      </div>
    );
  }
  return (
    <div className={`coin-fx slot${kind === "free" ? " free" : ""}`} data-testid="coin-fx-slot" aria-live="polite">
      <div className="fx-flash" />
      <div className="slot-plate">
        <span className="slot-led">{kind === "free" ? "FREE PLAY" : "25¢ · 1 CREDIT"}</span>
        <div className="slot-mouth" />
        <span className="slot-led small">INSERT COIN</span>
      </div>
      {kind === "slot" ? (
        <div className="coin-drop">
          <img src="/coins/coin_gold.gif" alt="" />
        </div>
      ) : null}
      <p className="fx-word">{kind === "free" ? "ALIEN FREE PLAY" : "CREDIT ACCEPTED"}</p>
      <p className="fx-sub">GAME ON</p>
      <div className="fx-sparks">
        {Array.from({ length: 12 }, (_, i) => (
          <i key={i} style={{ ["--a" as string]: `${i * 30}deg` }} />
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ panels */

function CabinetPanel(props: {
  onConnectX: () => void;
  id: GameId;
  gate: GateStatus | null;
  gateOn: boolean;
  onDesk: () => void;
  connected: boolean;
  credits: number;
  holder: boolean;
  verified: boolean;
  onConnect: () => void;
  onVerify: () => void;
  onToken: () => void;
  onPay: () => void;
  onBuyMore?: () => void;
}) {
  const store = useStore();
  const m = ARCADE_META[props.id];
  const best = loadBests()[props.id] || 0;
  const blocked = props.gateOn && props.connected && (!props.gate || !props.gate.canPlay);
  const ok = store.humanOk && !blocked;
  return (
    <div className="cab-panel" style={{ ["--accent" as string]: m.color }}>
      <div className="marq">
        <span>{m.name}</span>
      </div>
      <p className="cab-tag">{m.tag}</p>
      <p className="cab-how">{coarse() ? m.touch : m.keys}</p>
      <p className="cab-best">Your best {best} · server re-sims every run</p>
      {!props.connected ? (
        <>
          <p className="warn">Connect a wallet to play. Your score and tickets go on your player card.</p>
          <button type="button" className="btn" data-testid="cab-connect" onClick={props.onConnect}>
            Connect wallet
          </button>
          <PretendPlayerButton />
        </>
      ) : (
        <>
          {props.gateOn ? (
            blocked ? (
              <div className="gate-block" data-testid="cab-blocked">
                {(props.gate?.blockers || [{ code: "session", message: "Sign in at the player desk." }]).map((b) => (
                  <p key={b.code} className="warn">
                    {b.message}
                  </p>
                ))}
                {props.gate?.x?.status === "missing" ? (
                  <button type="button" className="btn tiny" data-testid="cab-connect-x" onClick={props.onConnectX}>
                    Connect X to play
                  </button>
                ) : null}
                <button type="button" className="btn tiny" onClick={props.onDesk}>
                  Player desk →
                </button>
                <PretendPlayerButton />
              </div>
            ) : null
          ) : (
            <HumanCheck ok={ok} onVerify={store.verifyHuman} />
          )}
          <div className="coin-slot-row">
            {props.credits > 0 ? (
              <button type="button" className="btn" data-testid="cab-token" disabled={!ok} onClick={props.onToken}>
                <img className="btn-coin" src="/coins/coin_gold.gif" alt="" /> Use 1 credit · 25¢ ({props.credits} left)
              </button>
            ) : null}
            <button type="button" className={`btn${props.credits > 0 ? " ghost" : ""}`} data-testid="cab-pay" disabled={props.gateOn ? !props.gate : !ok} onClick={props.onPay}>
              {blocked ? <>Buy coins · {PLAY_USD_LABEL} each</> : <>Insert coin · {PLAY_USD_LABEL} / play</>}
            </button>
          </div>
          {props.onBuyMore && !blocked ? (
            <button type="button" className="btn ghost cab-buymore" data-testid="cab-buymore" disabled={props.gateOn ? !props.gate : false} onClick={props.onBuyMore}>
              <img className="btn-coin" src="/coins/coin_gold.gif" alt="" /> Buy more
            </button>
          ) : null}
          {props.holder && !props.verified ? (
            <button type="button" className="link-btn" onClick={props.onVerify}>
              Holding an Alien? Holder credits are at the player desk →
            </button>
          ) : null}
          <p className="cab-prizes" data-testid="cab-prizes">
            <b>PRIZES</b> $333 · $222 · $111 USD + Mint Pass
            <small>Top 3 by most tickets across all games (Floor). Paid after the mint sells out</small>
          </p>
          <p className="warn pay-warn">Your wallet sends the exact amount. Mint Passes go to the wallet that pays. Cash prizes are paid after the mint sells out.</p>
          <p className="dim">Paid Continue keeps the same run and score. No caps. Server re-sims every run.</p>
        </>
      )}
    </div>
  );
}

/** Wallet-only session: friendly heads-up that runs need X too. Never blocks buying. */
function NeedXNotice({ onConnectX, testid, done }: { onConnectX: () => void; testid: string; done?: boolean }) {
  return (
    <div className="need-x" data-testid={testid} role="status">
      <span className="need-x-logo" aria-hidden="true">𝕏</span>
      <p>
        {done ? <strong>Coins added. </strong> : null}
        <strong>Connect X to play.</strong> You can buy coins now, but runs need X + wallet connected.
      </p>
      <button type="button" className="btn tiny" data-testid={`${testid}-btn`} onClick={onConnectX}>
        Connect X
      </button>
      <PretendPlayerButton />
    </div>
  );
}

/** PREVIEW ONLY: one tap = a test player (fake wallet + fake X, marked test). Hidden unless the server allows pretend play. */
function PretendPlayerButton() {
  const on = usePretend();
  const [busy, setBusy] = useState(false);
  if (!on) return null;
  return (
    <div className="pretend-player" data-testid="pretend-player-box">
      <button
        type="button"
        className="btn pretend-player-btn"
        data-testid="pretend-player"
        disabled={busy}
        onClick={() => { setBusy(true); window.dispatchEvent(new Event("unk:pretend-player")); window.setTimeout(() => setBusy(false), 2500); }}
      >
        {busy ? "Making a test player…" : "🧪 Pretend player · no wallet, no X"}
      </button>
      <small>PREVIEW ONLY · test player with pretend coins. Never on the live board or prizes.</small>
    </div>
  );
}

function PaySheet({ connector, wallet, n, what, needX = false, onConnectX, onCancel, onConfirm }: { connector: Connector; wallet: string; n: number; what: "play" | "tokens"; needX?: boolean; onConnectX?: () => void; onCancel: () => void; onConfirm: (credits: number) => void }) {
  const [busy, setBusy] = useState(false);
  const [credits, setCredits] = useState(() => clampCredits(n));
  const [asset, setAsset] = useState(ENABLED_ASSETS[0]?.id || "ape-apechain");
  const [payErr, setPayErr] = useState("");
  const { quote, token, err, left, consume } = useQuote(credits, wallet, asset, "credits");
  const payLock = useRef(false);
  const usd = usdLabel(credits);
  const title = what === "play" ? "Insert coin" : `Buy ${credits} credit${credits > 1 ? "s" : ""} (${usd})`;
  const a = ENABLED_ASSETS.find((x) => x.id === asset) || ENABLED_ASSETS[0];
  const ready = !!quote && !!token && left > 0 && !busy;
  const [payNote, setPayNote] = useState("");
  const [txLink, setTxLink] = useState("");
  const pretend = usePretend();
  const confirm = async () => {
    if (!quote || !token || payLock.current) return; // double tap: one wallet request, one tx
    payLock.current = true;
    if (!pretend) openWalletInTap("pay"); // inside the tap: phones block app links opened later; the request follows
    setBusy(true);
    setPayErr("");
    setTxLink("");
    setPayNote("Opening your wallet…");
    const r = await payWithWallet(quote, token, wallet, setPayNote).catch((e) => ({ status: 0, data: { error: (e as Error)?.message || "Payment failed.", notSent: true } as { error?: string; credits?: number; notSent?: boolean } }));
    const data = r.data as { error?: string; credits?: number; notSent?: boolean };
    if ("explorer" in r && r.explorer) setTxLink(String(r.explorer));
    payLock.current = false;
    setPayNote("");
    if (!data.notSent && r.status !== 202) consume(); // the quote was spent or refused: the next confirm uses a fresh one
    if (r.status !== 200) {
      setBusy(false);
      setPayErr(data.error || "Payment could not be verified.");
      return;
    }
    window.setTimeout(() => onConfirm(Number(data.credits) || 0), 400);
  };
  const [otherChain, setOtherChain] = useState(false);
  const amountShort = quote ? `${fmtAmount(quote.amountDisplay)} ${quote.symbol}` : "";
  return (
    <div className="pay pay-v2">
      <div className="pay-body">
        <div className={`wallet-head ${connector === "Glyph" ? "glyph" : "wc"}`}>
          <i className={`mark ${connector === "Glyph" ? "glyph" : "wc"}`} />
          <span>
            <strong>{connector}</strong>
            <small>EVM checkout</small>
          </span>
        </div>
        <h2>{title}</h2>
        {pretend ? <p className="pretend-tag" data-testid="pay-pretend">PREVIEW · pretend purchase · no money moves</p> : null}
        {needX && onConnectX ? <NeedXNotice onConnectX={onConnectX} testid="pay-need-x" /> : null}
        {what === "play" ? (
          <p className="pay-price" data-testid="pay-usd">
            <b>{PLAY_USD_LABEL} / play</b>
          </p>
        ) : null}
        <CreditPicker value={credits} onChange={setCredits} quote={quote} compact />
        <p className="pay-line" data-testid="pay-amount" title={quote ? `${quote.amountDisplay} ${quote.symbol} exactly` : undefined}>
          {credits} credit{credits === 1 ? "" : "s"} · {usd}{quote ? ` · ${amountShort}` : err ? "" : " · getting price…"}
        </p>
        <p className="pay-chain-now" data-testid="pay-chain-now">
          Paying with <b>{a ? `${a.symbol} on ${a.chain}` : "—"}</b>
          <button type="button" className="link-btn" data-testid="pay-other-chain" aria-expanded={otherChain} onClick={() => setOtherChain((v) => !v)}>
            {otherChain ? "Hide chains" : "Pay with another chain"}
          </button>
        </p>
        {otherChain ? (
          <div className="seg pay-chains" role="tablist" aria-label="Pay with">
            {ENABLED_ASSETS.map((x) => (
              <button key={x.id} type="button" className={asset === x.id ? "on" : ""} data-testid={`pay-asset-${x.id}`} onClick={() => setAsset(x.id)}>
                {x.label}
              </button>
            ))}
            {SOON_ASSETS.map((x) => (
              <button key={x.id} type="button" disabled title="Coming soon" data-testid={`pay-asset-${x.id}`}>
                {x.label} <small>soon</small>
              </button>
            ))}
          </div>
        ) : null}
        <p className="pay-small" data-testid="pay-meta">
          <span data-testid="pay-rate" title={quote ? `Rate from ${quote.sources.join(" + ")}` : undefined}>{quote ? `1 ${quote.symbol} = $${quote.priceUsd.toFixed(quote.priceUsd < 1 ? 5 : 2)}` : "Rate —"}</span>
          {" · "}
          <span data-testid="pay-lock">{quote ? (left > 0 ? `locked ${mmss(left)}` : "refreshing…") : "—"}</span>
        </p>
        <p className="pay-small" title={quote?.treasury || TREASURY} data-testid="pay-to">
          To treasury {shortAddr(quote?.treasury || TREASURY)} · {a ? `${a.chain} ${a.chainId}` : "—"}
        </p>
        {err ? <p className="warn" data-testid="pay-error">{err}</p> : null}
        {payErr ? <p className="warn" data-testid="pay-verify-error">{payErr}</p> : null}
        <p className="warn pay-warn" data-testid="pay-multiples-warn">Your wallet sends the exact amount to the treasury. Approve it before the timer runs out.</p>
        <p className="warn pay-warn" data-testid="pay-prize-warn">Mint Passes go to the wallet that pays. Cash prizes are paid after the mint sells out.</p>
        <p className="dim pay-small">Coins are added as soon as the network confirms the transfer. Gas is paid by your wallet.</p>
        {payNote ? <p className="dim" data-testid="pay-note">{payNote}</p> : null}
        {busy && !pretend && DEV.android && payOpenHref() ? (
          <button type="button" className="btn wc-open" data-testid="pay-open-wallet" onClick={() => { const h = payOpenHref(); if (h) location.href = h; }}>Open wallet app</button>
        ) : null}
        {txLink ? <p className="dim" data-testid="pay-tx"><a href={txLink} target="_blank" rel="noreferrer">View transaction</a></p> : null}
      </div>
      <div className="pay-foot">
        <button type="button" className="btn pay-go" data-testid="pay-confirm" disabled={!ready} onClick={() => void confirm()}>
          {busy ? "Confirming…" : quote ? (pretend ? `Pretend buy ${credits} coin${credits === 1 ? "" : "s"}` : `Pay ${quote.amountDisplay} ${quote.symbol}`) : "Getting price…"}
        </button>
        <button type="button" className="link-btn pay-cancel" data-testid="pay-cancel" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Display-only rounding for the price line (the wallet always sends the exact quoted amount). */
function fmtAmount(raw: string): string {
  const v = Number(raw);
  if (!Number.isFinite(v)) return raw;
  if (v >= 1) return v.toFixed(2);
  return String(Number(v.toPrecision(4)));
}

buySheet.C = PaySheet;

function HolderCredits({ wallet, onClaim }: { wallet: string; onClaim: (n: number, list: string, balance?: number) => void }) {
  const [st, setSt] = useState<ClaimsStatus | null>(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  useEffect(() => {
    let live = true;
    claimsStatus(wallet)
      .then((s) => live && setSt(s))
      .catch(() => live && setSt({ wallet, signatureRequired: false, available: 0, lists: [{ list: "alien-holders", label: "Holder credits", kind: "holders", ready: false, enabled: true, available: 0, onList: 0, message: "Holder credits: snapshot coming soon", items: [] }] }));
    return () => {
      live = false;
    };
  }, [wallet]);
  const claim = async (l: ClaimList) => {
    setBusy(l.list);
    const { status, data } = await claimList(wallet, l.list, !!st?.signatureRequired).catch((e) => ({ status: 0, data: { error: /reject|denied/i.test(String(e?.message)) ? "Signature rejected." : "Could not reach the server.", credits: 0, granted: [], already: [], capped: [] } }));
    setBusy("");
    if (status !== 200) return setMsg(data.error || "Claim failed.");
    if (data.credits > 0) {
      onClaim(data.credits, l.list, (data as { ledgerBalance?: number }).ledgerBalance);
      sfx.coin(Math.min(8, data.credits));
    }
    setMsg(data.credits ? `+${data.credits} credit${data.credits === 1 ? "" : "s"} on your card (${l.label})` : data.capped.length ? `${l.label}: ${data.capped[0].reason}` : `${l.label}: already claimed for this wallet`);
    setSt(await claimsStatus(wallet).catch(() => st));
  };
  const holder = st?.lists.find((l) => l.kind === "holders");
  return (
    <div className="holder-credits" data-testid="holder-credits">
      <b>FREE CREDITS</b>
      {!st ? <p className="dim">Checking…</p> : null}
      {st?.lists.map((l) =>
        l.kind === "holders" && !l.ready ? (
          <p key={l.list} data-testid="holder-soon">{l.message}</p>
        ) : (
          <div key={l.list} className="claim-row" data-testid={`claim-${l.list}`}>
            <span data-testid={l.kind === "holders" ? "holder-msg" : undefined}>
              {l.kind === "holders" ? l.message : l.available ? `${l.label}: ${l.available}` : l.message}
            </span>
            {l.available ? (
              <button type="button" className="btn tiny" data-testid={l.kind === "holders" ? "holder-claim" : `claim-btn-${l.list}`} disabled={!!busy} onClick={() => void claim(l)}>
                {busy === l.list ? "Claiming…" : `Claim ${l.available}`}
              </button>
            ) : null}
          </div>
        ),
      )}
      {holder?.ready ? <p className="dim">Holder snapshot block {holder.block?.toLocaleString("en-US")} · {holder.holders?.toLocaleString("en-US")} wallets · 1 credit per Alien the wallet held then, once per wallet.{holder.items.some((i) => i.via === "delegate") ? ` Includes delegate.xyz vault ${holder.items.filter((i) => i.via === "delegate").map((i) => shortAddr(i.address)).join(", ")}.` : ""}</p> : null}
      <p className="dim">Free credits are claimed here with a wallet signature, never airdropped on-chain. They play and earn tickets like paid credits.</p>
      {msg ? <p className="dim">{msg}</p> : null}
    </div>
  );
}


function TurnstileBox({ siteKey, onToken, resetRef }: { siteKey: string; onToken: (t: string) => void; resetRef?: React.MutableRefObject<(() => void) | null> }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!siteKey || !ref.current) return;
    let id = "";
    let gone = false;
    loadTurnstile()
      .then((ts) => {
        if (gone || !ref.current) return;
        id = ts.render(ref.current, { sitekey: siteKey, theme: "dark", "refresh-expired": "auto", callback: (t: string) => { setErr(""); onToken(t); }, "expired-callback": () => onToken(""), "timeout-callback": () => onToken(""), "error-callback": () => { onToken(""); setErr("Human check could not load. Retrying…"); } });
        // a token is single-use: after each server check the widget is reset so the next try gets a fresh one
        if (resetRef) resetRef.current = () => { onToken(""); try { ts.reset(id); } catch { /* widget gone */ } };
      })
      .catch(() => setErr("Human check could not load. Check your connection."));
    return () => {
      gone = true;
      const w = window as unknown as { turnstile?: { remove: (i: string) => void } };
      if (id) w.turnstile?.remove(id);
      if (resetRef) resetRef.current = null;
    };
  }, [siteKey]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!siteKey) return <p className="warn">Human check is not configured on this site.</p>;
  return (
    <div className="turnstile" data-testid="turnstile">
      <div ref={ref} />
      {err ? <p className="warn">{err}</p> : null}
    </div>
  );
}

/** Waiting/progress copy in the wallet connect popup: cycling ., .., ... (CSS). Static … when reduced-motion. */
function WaitCopy({ children }: { children: string }) {
  const t = String(children ?? "");
  const m = /(?:…|\.{3})(\s*)$/.exec(t);
  if (!m) return <>{t}</>;
  return (
    <>
      {t.slice(0, t.length - m[0].length)}
      <span className="wait-dots" aria-hidden="true" />
      <span className="sr-only">{m[0]}</span>
    </>
  );
}

function ConnectSheet({ cfg, onDone }: { cfg: GateConfig | null; onDone: (st: GateStatus, c: Connector) => void }) {
  const [token, setTokenState] = useState("");
  // a wallet tap never waits on a greyed-out button: it is taken right away and goes on once the human check passes
  const tokenRef = useRef("");
  const tokenWait = useRef<((t: string) => void)[]>([]);
  const setToken = (t: string) => {
    tokenRef.current = t;
    if (t) { try { performance.mark("unk:human-ok"); } catch { /* ignore */ } }
    setTokenState(t);
    if (t) { const w = tokenWait.current; tokenWait.current = []; w.forEach((f) => f(t)); }
  };
  const waitToken = () => (tokenRef.current ? Promise.resolve(tokenRef.current) : new Promise<string>((res, rej) => {
    tokenWait.current.push(res);
    window.setTimeout(() => {
      const e = Object.assign(new Error("The human check did not finish. Complete it above, then tap Connect again."), { mrApi: true });
      rej(e);
    }, 60000);
  }));
  const resetHuman = useRef<(() => void) | null>(null);
  const renewHuman = () => {
    tokenRef.current = "";
    resetHuman.current?.();
    return waitToken();
  };
  const [pending] = useState<Via | "">("");
  const [busy, setBusy] = useState<Via | "">("");
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [step, setStep] = useState<SignStep | null>(null);
  const [copied, setCopied] = useState(false);
  const wv = useMemo(() => webview(), []);
  const inj = useMemo(() => pickProvider(), []);
  const injLabel = useMemo(() => injectedName(), []);
  const openBrowser = useMemo(() => browserLink(), []);
  const inWalletApp = useMemo(() => inApp(), []);
  // Android: the MetaMask button waits until its Connect request is on the relay (at most ~10 s), so the tap never opens
  // MetaMask with nothing to approve. iOS and desktop: always ready.
  const [mmReady, setMmReady] = useState(() => metaMaskPrepped());
  useEffect(() => { setMmReady(metaMaskPrepped()); return onMetaMaskPrep(setMmReady); }, []);
  useEffect(() => {
    warmWallets();
    if (!wv) preloadGlyph().catch(() => {});
    if (DEV.mobile && !inj && !inWalletApp) { preloadWc(); prewarmMetaMask(); }
    if (token) {
      resumeWcAfterReload(token, { renewHuman, onStep: setStep, onMessage: (m, e) => { setMsg(m); if (e) setErr(m); }, onBusy: (v) => setBusy(v === "metamask" ? "browser" : v) })
        .then((st) => { if (st) onDone(st, "WalletConnect"); })
        .catch(() => {});
    }
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps
  const handlers = {
    renewHuman,
    onStep: setStep,
    onMessage: (m: string, e?: boolean) => { setMsg(m); if (e && m) setErr(m); else if (!e) setErr(""); },
    onBusy: (v: Via | "metamask" | "") => setBusy(v === "metamask" ? "browser" : v),
  };
  const lastVia = useRef<Via | null>(null);
  const needHuman = () => {
    setErr("");
    setMsg("Finish the human check above first, then tap Connect. Opening the wallet before that can drop the request.");
    try { document.querySelector("[data-testid=turnstile]")?.scrollIntoView({ block: "nearest", behavior: "smooth" }); } catch { /* ignore */ }
  };
  const finish = async (via: Via) => {
    if (busy || pending) return;
    if (!tokenRef.current) { needHuman(); return; }
    lastVia.current = via;
    setErr("");
    setMsg("");
    try {
      // human check must be done before we open the wallet: a hidden Chrome tab often never finishes Turnstile,
      // and the MetaMask deep link would already have been spent
      const st = await startWalletSignIn(via, tokenRef.current, handlers);
      onDone(st, via === "glyph" ? "Glyph" : "WalletConnect");
    } catch (e) {
      if ((e as { code?: string })?.code === "UNK_CANCELLED") return; // Start over / Disconnect: not an error
      const m = (e as { message?: string })?.message || String(e);
      if (!m) return;
      setErr(m);
    }
  };
  const copyLink = async () => {
    const url = location.origin + "/";
    let ok = false;
    try { await navigator.clipboard.writeText(url); ok = true; } catch {
      try { const ta = document.createElement("textarea"); ta.value = url; document.body.appendChild(ta); ta.select(); ok = document.execCommand("copy"); ta.remove(); } catch { /* ignore */ }
    }
    setCopied(ok);
  };
  const mmTitle = inj ? injLabel : "MetaMask";
  const mmSub = inj ? "detected in this browser" : DEV.mobile ? "opens the MetaMask app" : "MetaMask, Rabby, Coinbase…";
  const humanOk = !!token;
  const waitingHuman = !humanOk && !busy && !pending;
  return (
    <div className={`connect${step ? " wc-on" : ""}`}>
      <div className="brand-row">
        <img className="hud-mascot" src={MASCOT} alt="Unknowns mascot" />
        <span>
          <small>The Unknowns Arcade</small>
          <strong>Connect wallet</strong>
        </span>
      </div>
      <PretendPlayerButton />
      <p className="dim">1. Prove you are human (the wallet buttons unlock when that check is done). 2. Pick a wallet and sign one free message (no transaction). The wallet will switch to ApeChain (33139) if it isn't already there.</p>
      <TurnstileBox siteKey={cfg?.turnstileSiteKey || ""} onToken={setToken} resetRef={resetHuman} />
      {cfg?.turnstileTest ? <p className="dim" data-testid="turnstile-test">Preview uses Cloudflare test keys: the check always passes here.</p> : null}
      {wv ? (
        <div className="inapp" data-testid="connect-inapp" role="note">
          <p>
            You're in {wv === "this app" ? "an in-app browser" : `${wv}'s in-app browser`}. Glyph needs Chrome or Safari
            {inWalletApp && inj ? `, or tap ${injLabel} above to sign in here` : ""}. To link X, open this page in Chrome or Safari and use WalletConnect to your wallet app.
          </p>
          <div className="inapp-btns">
            <button type="button" className="btn tiny" onClick={() => void copyLink()}>{copied ? "Link copied" : "Copy link"}</button>
            {openBrowser ? (
              <a className="btn tiny" href={openBrowser}>{DEV.ios ? "Open in Safari" : "Open in Chrome"}</a>
            ) : null}
          </div>
        </div>
      ) : (
        <p className="dim">Use Chrome or Safari with WalletConnect to your wallet app (not a wallet's in-app browser) so you can link X in this same browser.</p>
      )}
      <button type="button" className={`connector on${wv ? " dimmed" : ""}`} data-testid="connect-glyph" disabled={!humanOk || !!busy || !!pending} onClick={() => { if (!tokenRef.current) { needHuman(); return; } void finish("glyph"); }}>
        <i className="mark glyph" />
        <span>
          <strong>{busy === "glyph" || pending === "glyph" ? <WaitCopy>Waiting for Glyph…</WaitCopy> : waitingHuman ? <WaitCopy>Checking you're human…</WaitCopy> : "Glyph"}</strong>
          <small>{waitingHuman ? "Wait for the check above" : wv ? needsChromeOrSafari : "ApeChain / EVM · recommended"}</small>
        </span>
      </button>
      <button type="button" className="connector" data-testid="connect-browser" disabled={!humanOk || !!busy || !!pending || !mmReady} onClick={() => { if (busy || pending || !tokenRef.current || !mmReady) { if (!tokenRef.current) needHuman(); return; } openWalletInTap("connect"); void finish("browser"); }}>
        <i className="mark mm" />
        <span>
          <strong>{busy === "browser" || pending === "browser" ? <WaitCopy>{`Waiting for ${mmTitle}…`}</WaitCopy> : waitingHuman ? <WaitCopy>Checking you're human…</WaitCopy> : !mmReady ? <WaitCopy>{`Preparing ${mmTitle}…`}</WaitCopy> : mmTitle}</strong>
          <small>{waitingHuman ? "Wait for the check above" : !mmReady ? "One moment" : mmSub}</small>
        </span>
      </button>
      <button type="button" className="connector" data-testid="connect-wc" disabled={!humanOk || !!busy || !!pending || !!inWalletApp} onClick={() => { if (!tokenRef.current) { needHuman(); return; } void finish("walletconnect"); }}>
        <i className="mark wc" />
        <span>
          <strong>{busy === "walletconnect" || pending === "walletconnect" ? <WaitCopy>Waiting for WalletConnect…</WaitCopy> : waitingHuman ? <WaitCopy>Checking you're human…</WaitCopy> : "WalletConnect"}</strong>
          <small>{waitingHuman ? "Wait for the check above" : inWalletApp ? "needs Chrome or Safari" : "Any EVM wallet · mobile or desktop"}</small>
        </span>
      </button>
      {step ? (
        <div className="wc-steps" data-testid="connect-step">
          <p className="wc-stepn">Step {step.n} of 2</p>
          <strong>{step.title}</strong>
          {step.msg ? <p className="dim"><WaitCopy>{step.msg}</WaitCopy></p> : null}
          {step.glyph ? (
            <button type="button" className="btn wc-open" disabled={!step.action || step.waiting} onClick={() => step.action?.()}>
              {step.waiting ? <WaitCopy>Waiting for Glyph…</WaitCopy> : step.actionLabel || "Open Glyph"}
            </button>
          ) : step.href || step.ready || step.n === 2 ? (
            <button
              type="button"
              className="btn wc-open"
              disabled={!step.ready || !step.href}
              data-wc-href={step.href || undefined}
              onClick={() => { if (step.action) { step.action(); return; } if (step.href && !isDappLink(step.href)) location.href = step.href; }}
            >
              {step.ready && step.href ? (step.actionLabel || `Open ${step.wallet}`) : <WaitCopy>Sending the request…</WaitCopy>}
            </button>
          ) : (
            <button type="button" className="btn wc-open" disabled>{step.n === 1 ? <WaitCopy>Preparing…</WaitCopy> : <WaitCopy>Sending the request…</WaitCopy>}</button>
          )}
        </div>
      ) : null}
      {busy || step ? (
        <button type="button" className="link-btn" data-testid="connect-start-over" onClick={() => void startOver()}>
          Start over
        </button>
      ) : null}
      {err ? <p className="warn" data-testid="connect-error">{err}</p> : null}
      {err && lastVia.current && !busy && !step ? (
        <button type="button" className="btn" data-testid="connect-retry" onClick={() => { const v = lastVia.current; if (v) void finish(v); }}>
          Try again
        </button>
      ) : null}
      {msg && !err && !(step && step.msg === msg) ? <p className="dim" data-testid="connect-msg"><WaitCopy>{msg}</WaitCopy></p> : null}
      <p className="dim">Signing is free. The server checks the signature, a one-time code, and your ApeChain wallet history.</p>
    </div>
  );
}

function DeskPanel({ local, setLocal, gate, cfg, onSignOut, onConnect, onX, onCard }: { local: Local; setLocal: React.Dispatch<React.SetStateAction<Local>>; gate: GateStatus | null; cfg: GateConfig | null; onSignOut: () => void; onConnect: () => void; onX: () => void; onCard: () => void }) {
  const store = useStore();
  const p = store.profile;
  const signedIn = p.connected && !!gate;
  const holder = !!gate?.history?.holder;
  const x = gate?.x;
  const blockers = gate?.blockers || [];

  return (
    <div className="desk">
      <p className="kicker">Player desk</p>
      <h2>Get your player card</h2>
      <ol className="desk-steps">
        <li className={signedIn ? "done" : ""}>
          <span className="n">1</span>
          <div>
            <strong>Wallet</strong>
            {signedIn ? (
              <p data-testid="desk-wallet">
                {shortAddr(p.address)} · {p.connector} · signed in
              </p>
            ) : (
              <p>Glyph or WalletConnect. One free signature, no transaction.</p>
            )}
            <div className="row">
              <button type="button" className={`btn tiny${signedIn ? " ghost" : ""}`} data-testid="desk-connect" onClick={onConnect}>
                {signedIn ? "Switch wallet" : "Connect wallet"}
              </button>
              {signedIn ? (
                <button type="button" className="btn tiny ghost" onClick={onSignOut}>
                  Sign out
                </button>
              ) : null}
            </div>
          </div>
        </li>
        <li className={x?.status === "verified" ? "done" : ""}>
          <span className="n">2</span>
          <div>
            <strong>X account</strong>
            {x?.status === "verified" ? (
              <p data-testid="desk-x-verified">
                <span className="xbadge">X ✓</span> @{x.username} · tied to this wallet
              </p>
            ) : x?.status === "bypass" ? (
              <p className="warn" data-testid="desk-x-bypass">X sign-in is not set up on this preview yet. Preview bypass: you can play, but your X is not verified.</p>
            ) : (
              <p className="dim">Required to play. One X per wallet, one wallet per X.</p>
            )}
            {signedIn && x?.status !== "verified" ? (
              <div className="row">
                <button type="button" className="btn tiny" data-testid="desk-x" onClick={onX}>
                  Sign in with X
                </button>
              </div>
            ) : null}
          </div>
        </li>
        <li className={signedIn && holder ? "done" : ""}>
          <span className="n">3</span>
          <div>
            <strong>Alien holder</strong>
            <p className="dim">Alien on Ape · ApeChain 33139 · {shortAddr(ALIEN_CONTRACT)}. Read by the server from ApeChain for the signed-in wallet.</p>
            {signedIn ? (
              holder ? (
                <div className="verified-box" data-testid="alien-verified">
                  <b>✓ ALIEN HOLDER</b> {gate?.history.aliens} Alien{gate?.history.aliens === 1 ? "" : "s"}
                </div>
              ) : (
                <p className="dim">This wallet holds no Aliens. Plays are {PLAY_USD_LABEL} each.</p>
              )
            ) : null}
            {signedIn ? <HolderCredits wallet={p.address} onClaim={(n, list, balance) => setLocal((l) => ({ ...l, credits: typeof balance === "number" ? balance : l.credits + n, holderCredits: l.holderCredits + (list === "alien-holders" ? n : 0), freeCredits: (l.freeCredits || 0) + (list === "alien-holders" ? 0 : n) }))} /> : null}
          </div>
        </li>
        <li className={signedIn && gate?.canPlay ? "done" : ""}>
          <span className="n">4</span>
          <div>
            <strong>Ready to play</strong>
            {!signedIn ? (
              <p className="dim">Sign in first.</p>
            ) : gate?.canPlay ? (
              <p data-testid="desk-can-play">You can play. Credits on your card: {local.credits}.</p>
            ) : (
              <ul className="blockers" data-testid="desk-blockers">
                {blockers.map((b) => (
                  <li key={b.code} className="warn">
                    {b.message}
                  </li>
                ))}
              </ul>
            )}
            {cfg?.gate === "off" ? <p className="dim">Gate is off on this build.</p> : null}
          </div>
        </li>
      </ol>
      <button type="button" className="btn" data-testid="desk-card" disabled={!signedIn} onClick={onCard}>
        Print my player card
      </button>
    </div>
  );
}

function XSheet({ gate, cfg, note, moveOffer, onCancel, onStarted, onMoved }: { gate: GateStatus | null; cfg: GateConfig | null; note?: { ok: boolean; text: string } | null; moveOffer?: { state: string; username: string; otherWallet: string; message: string } | null; onCancel: () => void; onStarted: () => void; onMoved?: (data: GateStatus & { username?: string }) => void | Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const confirmMove = async () => {
    if (!moveOffer?.state) return;
    setBusy(true);
    setErr("");
    const { status, data } = await xMoveConfirm(moveOffer.state).catch(() => ({ status: 0, data: { error: "Could not reach the server." } as { error?: string } }));
    setBusy(false);
    if (status === 200 && (data as { ok?: boolean }).ok) {
      await onMoved?.(data as GateStatus & { username?: string });
      return;
    }
    setErr((data as { error?: string }).error || "Could not move X. Try again.");
  };
  const start = async () => {
    setBusy(true);
    setErr("");
    const { status, data } = await xStart().catch(() => ({ status: 0, data: { error: "Could not reach the server.", url: "" } as { error?: string; url: string; state?: string; expiresAt?: number } }));
    if (status === 200 && data.url) {
      // Same-tab redirect on every device (no popup / window.opener). If the X app takes over on a phone and finishes in
      // its own browser, this tab polls the server for the result and updates when you come back.
      if (data.state) {
        setXPending(data.state, data.expiresAt || 0);
        onStarted();
      }
      location.assign(data.url);
      window.setTimeout(() => setBusy(false), 4000);
      return;
    }
    setBusy(false);
    setErr(data.error || "X sign-in failed.");
  };
  const x = gate?.x;
  return (
    <div className="xauth">
      <div className="x-head">
        <span className="x-logo">𝕏</span>
        <span>
          <strong>Sign in with X</strong>
          <small>Required to play · one X per wallet</small>
        </span>
      </div>
      {moveOffer ? (
        <div className="x-move" data-testid="x-move-offer">
          <p className="warn" data-testid="x-move-message" role="status">{moveOffer.message}</p>
          {moveOffer.username ? <p className="dim">@{moveOffer.username}{moveOffer.otherWallet ? ` was on ${moveOffer.otherWallet}` : ""}.</p> : null}
          <button type="button" className="btn" data-testid="x-move-confirm" disabled={busy} onClick={() => void confirmMove()}>
            {busy ? "Moving…" : "Move X once"}
          </button>
        </div>
      ) : note ? (
        <p className={note.ok ? "ok" : "warn"} data-testid="x-note" role="status">
          {note.text}
        </p>
      ) : null}
      <ul className="perm">
        <li>Reads your handle, picture, follower count and account age</li>
        <li>Never posts. No password is shared with the arcade</li>
        <li>One X account per wallet, one wallet per X account. You can move your X to a new wallet once.</li>
      </ul>
      {moveOffer ? null : x?.status === "verified" ? (
        <p data-testid="x-verified">Connected as @{x.username}. This X is now tied to this wallet.</p>
      ) : !cfg?.xConfigured ? (
        <p className="warn" data-testid="x-unconfigured">
          X sign-in is not set up on this preview yet (no X app keys). {cfg?.xBypass ? "Preview bypass is on, so you can still play. Your X is NOT verified." : "Play stays locked until it is."}
        </p>
      ) : (
        <button type="button" className="btn" data-testid="x-approve" disabled={busy} onClick={() => void start()}>
          {busy ? "Opening X…" : "Continue with X"}
        </button>
      )}
      {err ? <p className="warn">{err}</p> : null}
      <button type="button" className="btn ghost" onClick={onCancel}>
        Back
      </button>
    </div>
  );
}

type Tier = "guest" | "member" | "alien" | "roller";
const TIERS: { id: Tier; name: string; rule: string }[] = [
  { id: "guest", name: "GUEST", rule: "No wallet yet" },
  { id: "member", name: "MEMBER", rule: "Wallet connected · credits on card" },
  { id: "alien", name: "ALIEN", rule: "Verified Alien on Ape holder" },
  { id: "roller", name: "HIGH ROLLER", rule: "Heavy play · 8+ coins bought" },
];
/** Presentation-only tiers. No extra perks beyond the existing economy. */
export function tierOf(connected: boolean, aliensVerified: boolean, purchased: number): Tier {
  if (!connected) return "guest";
  if (purchased >= 8) return "roller";
  if (aliensVerified) return "alien";
  return "member";
}

export function PlayerCard({ local, found, onDesk, onSignOut, onXDisconnect }: { local: Local; found: { n: number; of: number }; onDesk: () => void; onSignOut?: () => Promise<void> | void; onXDisconnect?: () => Promise<boolean> | void }) {
  const tix = useTickets();
  const store = useStore();
  const [discBusy, setDiscBusy] = useState<"" | "wallet" | "x">("");
  const pretend = usePretend();
  const [zeroBusy, setZeroBusy] = useState(false);
  const [zeroNote, setZeroNote] = useState("");
  const p = store.profile;
  const bests = loadBests();
  const verified = local.alienVerified && p.connected && p.holder;
  const mine = tierOf(p.connected, !!verified, local.purchased);
  const [look, setLook] = useState<Tier>(mine);
  const T = TIERS.find((x) => x.id === look)!;
  const sample = look !== mine;
  const xh = local.xHandle.replace(/^@/, "");
  // display name + handle engraved under the tier (live)
  const cardName = local.xVerified && xh ? xh.replace(/[_\-.]+/g, " ") : p.connected ? `PLAYER ${String(local.member).padStart(4, "0")}` : "GUEST";
  const cardHandle = local.xVerified && xh ? `@${xh}` : p.connected ? shortAddr(p.address) : "connect a wallet at the desk";
  const cardNo = `${String(local.member).padStart(4, "0")} 3333 ${p.connected ? p.address.slice(2, 6).toUpperCase() : "0000"}`;
  const [passShareId, setPassShareId] = useState("");
  useEffect(() => {
    let n = true;
    setPassShareId("");
    if (!p.connected || !(local.mintPassNo || 0)) return;
    void fetchPassShare().then((row) => {
      if (!n || !row) return;
      setPassShareId(row.passShareId);
    });
    return () => { n = false; };
  }, [p.connected, local.mintPassNo]);
  return (
    <div className="card-wrap">
      <img className="pc-mascot" src={MASCOT_LG} alt="Unknowns mascot" />
      <VipCard3D
        tier={look}
        name={cardName}
        handle={cardHandle}
        credits={local.credits}
        no={cardNo}
        passNo={p.connected ? local.mintPassNo || 0 : 0}
        passShareId={p.connected ? passShareId : ""}
        motion={store.motion}
        sample={sample}
        tierName={T.name}
        shareTier={mine}
        shareTierName={TIERS.find((x) => x.id === mine)!.name}
      />
      <p className="vip3d-meta" data-testid="card-meta">
        {p.connected ? `${shortAddr(p.address)} · ${p.connector}` : "NO WALLET"}
        {verified ? ` · ALIEN ✓ ${store.alienIds.length}` : ""}
        {local.xVerified ? " · X ✓" : ""} · Bought {local.purchased} · Holder credits {local.holderCredits} · Collab/grant credits {local.freeCredits || 0} · {COIN_LABEL} = 1 play
      </p>

      <div className="vip-tiers" role="tablist" aria-label="Card tiers">
        {TIERS.map((x) => (
          <button key={x.id} type="button" role="tab" aria-selected={look === x.id} className={`vip-tab t-${x.id}${look === x.id ? " on" : ""}`} data-testid={`tier-${x.id}`} onClick={() => setLook(x.id)}>
            {x.name}
            {x.id === mine ? <small>YOU</small> : null}
          </button>
        ))}
      </div>
      <p className="dim vip-rule">
        {T.name}: {T.rule}. Your tier: <b>{TIERS.find((x) => x.id === mine)!.name}</b>. Tiers change the card look only{look === "alien" ? " — holder credits (1 per Alien your wallet held at the snapshot) are claimed once at the desk" : ""}.
      </p>

      <div className="vip-back">
        <div className="pc-stats">
          <div><small>Tickets</small><b data-testid="card-tickets">🎟️ {tix}/5</b></div>
          <div><small>Holder credits</small><b title="1 per Alien this wallet held at the snapshot · claimed once per wallet">{local.holderCredits}</b></div>
          <div><small>Floor eggs</small><b title="FOR AMUSEMENT ONLY">{found.n}/{found.of}</b></div>
        </div>
        <div className="pc-bests">
          {(["stack", "pilot", "orbit", "beam", "flip"] as GameId[]).map((id) => (
            <span key={id} style={{ color: ARCADE_META[id].color }}>
              {ARCADE_META[id].name.split(" ").pop()} <b>{bests[id] || 0}</b>
            </span>
          ))}
        </div>
      </div>
      {!p.connected || !local.xVerified || !verified ? (
        <button type="button" className="btn ghost" onClick={onDesk}>
          Finish at the player desk
        </button>
      ) : null}
      {p.connected ? (
        <div className="row pc-disconnect" data-testid="card-disconnect">
          {local.xVerified && onXDisconnect ? (
            <button
              type="button"
              className="btn ghost"
              data-testid="card-x-disconnect"
              disabled={!!discBusy}
              onClick={async () => {
                setDiscBusy("x");
                await onXDisconnect();
                setDiscBusy("");
              }}
            >
              {discBusy === "x" ? "Disconnecting X…" : "Disconnect X"}
            </button>
          ) : null}
          {onSignOut ? (
            <button
              type="button"
              className="btn ghost"
              data-testid="card-wallet-disconnect"
              disabled={!!discBusy}
              onClick={async () => {
                setDiscBusy("wallet");
                await onSignOut();
                setDiscBusy("");
              }}
            >
              {discBusy === "wallet" ? "Disconnecting…" : "Disconnect wallet"}
            </button>
          ) : null}
        </div>
      ) : null}
      {pretend && p.connected ? (
        <div className="pc-preview-box" data-testid="card-preview-box">
          <p className="kicker">PREVIEW ONLY</p>
          <p className="dim">Pretend coins on this preview. Nothing here exists on the live site.</p>
          <button
            type="button"
            className="btn ghost"
            data-testid="card-preview-zero"
            disabled={zeroBusy}
            onClick={async () => {
              setZeroBusy(true);
              const r = await pretendZero(p.address).catch(() => ({ status: 0, data: { credits: local.credits } as { credits: number; error?: string } }));
              setZeroBusy(false);
              if (r.status === 200) { creditBus.set(Number(r.data.credits) || 0, "preview"); setZeroNote("Coins set to 0."); }
              else setZeroNote(r.data?.error || "Could not reset coins.");
            }}
          >
            {zeroBusy ? "Setting…" : "Set coins to 0"}
          </button>
          {zeroNote ? <p className="dim" data-testid="card-preview-note">{zeroNote}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

export const TEST_PRIZES = [
  { rank: "1st", usd: 333, color: "#3cff8a" },
  { rank: "2nd", usd: 222, color: "#ff5ad1" },
  { rank: "3rd", usd: 111, color: "#4ad8ff" },
];

function PrizePanel({ onBoard }: { onBoard: () => void }) {
  return (
    <div className="prizes" data-testid="prize-panel">
      <p className="kicker">Prize case</p>
      <h2>Cash prizes</h2>
      <p className="prize-test">TOP 3 BY MOST TICKETS · FLOOR BOARD</p>
      <div className="prize-row">
        {TEST_PRIZES.map((p) => (
          <div key={p.rank} className="prize-bill" style={{ ["--c" as string]: p.color }} data-testid={`prize-${p.usd}`}>
            <small>{p.rank.toUpperCase()}</small>
            <b>${p.usd}</b>
            <span>USD · cash</span>
            <i>TEST</i>
          </div>
        ))}
      </div>
      <p className="prize-mint">+ Mint Pass</p>
      <p className="dim">Cash prizes of $333, $222 and $111 go to the top 3 players by most tickets earned across all games (the Floor board). Paid after the mint sells out. Ticket totals are held for review only until then — a place on the Floor board is not a payout yet. Per-game score boards have no cash prize.</p>
      <p className="warn pay-warn">Mint Passes go to the paying EVM wallet. Cash prizes are paid after the mint sells out, to that same wallet. Pay in 25¢ multiples only — no refunds or change if you overpay.</p>
      <button type="button" className="btn ghost" onClick={onBoard}>
        See the floor board
      </button>
    </div>
  );
}

function BoardPanel({ me, tickets }: { me: Me; tickets: number }) {
  const [tab, setTab] = useState(0);
  const [tick, setTick] = useState(0);
  const [loading, setLoading] = useState(true);
  const T = BOARD_TABS[tab];
  useEffect(() => {
    let n = true;
    setLoading(true);
    const unsub = subscribeBoards(() => {
      if (!n) return;
      setTick((x) => x + 1);
      setLoading(false);
    });
    void refreshBoards(true).finally(() => {
      if (!n) return;
      setTick((x) => x + 1);
      setLoading(false);
    });
    const stop = startBoardWatch();
    return () => { n = false; unsub(); stop(); };
  }, []);
  const rows = T.id === "floor" ? floorBoard(me, tickets) : gameBoard(T.id, me);
  void tick;
  return (
    <div className="lb">
      <p className="kicker">High scores</p>
      <p className="lb-prizes" data-testid="board-prizes">
        <b>PRIZES</b> 1st $333 · 2nd $222 · 3rd $111 USD + Mint Pass
        <small>Top 3 by most tickets across all games (Floor). Paid after the mint sells out</small>
      </p>
      <div className="seg lb-tabs" role="tablist">
        {BOARD_TABS.map((t, i) => (
          <button key={t.id} type="button" className={i === tab ? "on" : ""} style={{ ["--accent" as string]: t.color }} onClick={() => setTab(i)}>
            {t.name}
          </button>
        ))}
      </div>
      <ol className="lb-rows" data-testid="lb-rows">
        {!rows.length ? (
          <li className="lb-empty" data-testid="lb-empty">
            <span className="nm">{loading ? "Loading the board…" : "Be the first on the board. Play a cabinet."}</span>
          </li>
        ) : null}
        {rows.map((r) => (
          <li key={r.rank + r.name} className={r.you ? "you" : ""}>
            <span className="rk">{String(r.rank).padStart(2, "0")}</span>
            <img className="lb-ava" src={MASCOT} alt="" />
            <span className="nm">
              {r.name}
              {r.x ? <i className="xbadge">X ✓</i> : null}
              {r.alien ? <i className="abadge">ALIEN</i> : null}
            </span>
            <b style={{ color: T.color }}>{r.score.toLocaleString("en-US")}</b>
          </li>
        ))}
      </ol>
      <p className="dim">Scores come from server-verified runs. One shared board for every player. Your row is highlighted when you are signed in.</p>
    </div>
  );
}


function CreditPicker({ value, onChange, quote, compact = false }: { value: number; onChange: (n: number) => void; quote?: { amountDisplay: string; symbol: string } | null; compact?: boolean }) {
  const [custom, setCustom] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(value));
  const commit = (raw: string) => {
    const n = clampCredits(raw);
    onChange(n);
    setDraft(String(n));
    setEditing(false);
  };
  const usd = usdLabel(value);
  return (
    <div className={`qty${compact ? " compact" : ""}`} data-testid="qty-picker">
      {compact ? (
        <div className="qty-quick five" role="group" aria-label="Quick amounts">
          {QTY_QUICK.map((n) => (
            <button key={n} type="button" className={`btn ghost${value === n && !custom ? " on" : ""}`} data-testid={`qty-${n}`} onClick={() => { setCustom(false); onChange(n); }}>
              {n}
            </button>
          ))}
          <button type="button" className={`btn ghost${custom ? " on" : ""}`} data-testid="qty-custom" aria-expanded={custom} onClick={() => setCustom((v) => !v)}>
            Custom
          </button>
        </div>
      ) : null}
      {!compact || custom ? (
      <div className="qty-step">
        <button type="button" className="btn ghost qty-btn" data-testid="qty-minus" disabled={value <= 1} aria-label="Fewer credits" onClick={() => onChange(clampCredits(value - 1))}>−</button>
        {editing ? (
          <input
            className="qty-input"
            data-testid="qty-input"
            inputMode="numeric"
            pattern="[0-9]*"
            value={draft}
            aria-label="Credits"
            onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, "").slice(0, 3))}
            onBlur={() => commit(draft)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(draft); } }}
            autoFocus
          />
        ) : (
          <button type="button" className="qty-num" data-testid="qty-input" aria-label="Credits, tap to type" onClick={() => { setDraft(String(value)); setEditing(true); }}>
            {value}
          </button>
        )}
        <button type="button" className="btn ghost qty-btn" data-testid="qty-plus" disabled={value >= MAX_CREDITS_PER_QUOTE} aria-label="More credits" onClick={() => onChange(clampCredits(value + 1))}>+</button>
      </div>
      ) : null}
      {compact ? null : (
      <div className="qty-quick" role="group" aria-label="Quick amounts">
        {QTY_QUICK.map((n) => (
          <button key={n} type="button" className={`btn ghost${value === n ? " on" : ""}`} data-testid={`qty-${n}`} onClick={() => onChange(n)}>
            {n}
          </button>
        ))}
      </div>
      )}
      {compact ? null : (
      <p className="qty-total" data-testid="qty-total">
        {usd}{quote ? ` · ${quote.amountDisplay} ${quote.symbol}` : ""}
      </p>
      )}
    </div>
  );
}

function ChangePanel({ connected, needX, boughtNoX, onConnectX, onConnect, onBuy }: { connected: boolean; needX: boolean; boughtNoX: boolean; onConnectX: () => void; onConnect: () => void; onBuy: (n: number) => void }) {
  const [n, setN] = useState(1);
  return (
    <div className="change">
      <p className="kicker">Change machine</p>
      {needX ? <NeedXNotice onConnectX={onConnectX} testid="change-need-x" done={boughtNoX} /> : null}
      <div className="coin-pair">
        <img src="/coins/coin_gold.gif" alt="Gold Unknowns coin flipping" />
      </div>
      <h2>{COIN_LABEL}</h2>
      <p className="warn pay-warn" data-testid="pay-multiples-warn">Send the exact amount before the timer runs out. Overpayments aren't refunded.</p>
      <p className="warn pay-warn" data-testid="pay-prize-warn">Mint Passes go to the wallet that pays. Cash prizes are paid after the mint sells out.</p>
      <CreditPicker value={n} onChange={setN} />
      {connected ? (
        <button type="button" className="btn" data-testid="buy-credits" onClick={() => onBuy(n)}>
          Buy {n} credit{n === 1 ? "" : "s"} · {usdLabel(n)}
        </button>
      ) : (
        <button type="button" className="btn" data-testid="change-connect" onClick={onConnect}>
          Connect wallet to buy {n} credit{n === 1 ? "" : "s"} · {usdLabel(n)}
        </button>
      )}
    </div>
  );
}

function PassCapSheet({
  message,
  credits,
  wallet,
  onDone,
}: {
  message: string;
  credits: number;
  wallet: string;
  onDone: (moved: boolean, transferId?: string) => void;
}) {
  const [to, setTo] = useState("");
  const [to2, setTo2] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const leftover = credits > 0 && isAddress(wallet);
  const canSign = typeof window !== "undefined" && !!(window as unknown as { ethereum?: unknown }).ethereum;
  const submit = async () => {
    if (lock.current) return;
    const a = to.trim();
    const b = to2.trim();
    if (!isAddress(a)) return setErr("Enter a valid 0x address.");
    if (a.toLowerCase() !== b.toLowerCase()) return setErr("The two addresses do not match.");
    if (a.toLowerCase() === wallet.toLowerCase()) return setErr("You cannot transfer credits to the same wallet.");
    lock.current = true;
    setBusy(true);
    setErr("");
    try {
      const st = await walletLedger(wallet);
      const required = !!st.data.signatureRequired || canSign;
      const { status, data } = await transferLeftoverCredits(wallet, a, credits, required);
      if (status !== 200 || !data.transfer) {
        setErr(data.error || "Transfer failed.");
        lock.current = false;
        setBusy(false);
        return;
      }
      onDone(true, data.transfer.id);
    } catch (e) {
      setErr(/reject|denied/i.test(String((e as Error)?.message)) ? "Signature rejected." : "Could not reach the server.");
      lock.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="pass-cap" data-testid="pass-cap-sheet">
      <div className="pass-cap-card">
        <p className="kicker">Mint Pass</p>
        <h2 data-testid="pass-cap-message">{message}</h2>
        {leftover ? (
          <>
            <p className="dim">
              You still have {credits} credit{credits === 1 ? "" : "s"} on this wallet. Transfer them to another wallet now?
            </p>
            <label className="pass-cap-label">
              Destination address
              <input data-testid="pass-cap-to" value={to} onChange={(e) => setTo(e.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" />
            </label>
            <label className="pass-cap-label">
              Type it again to confirm
              <input data-testid="pass-cap-to2" value={to2} onChange={(e) => setTo2(e.target.value)} placeholder="0x…" spellCheck={false} autoComplete="off" />
            </label>
            <p className="warn pay-warn" data-testid="pass-cap-warning">{CREDIT_TRANSFER_WARNING}</p>
            {err ? <p className="warn" data-testid="pass-cap-error">{err}</p> : null}
            <button type="button" className="btn" data-testid="pass-cap-sign" disabled={busy} onClick={() => void submit()}>
              {busy ? "Transferring…" : canSign ? "Sign and transfer" : "Confirm transfer"}
            </button>
            <button type="button" className="btn ghost" data-testid="pass-cap-keep" disabled={busy} onClick={() => onDone(false)}>
              Keep credits on this wallet
            </button>
          </>
        ) : (
          <button type="button" className="btn" data-testid="pass-cap-ok" onClick={() => onDone(false)}>
            Keep playing
          </button>
        )}
      </div>
    </div>
  );
}

function SecretPanel({
  found,
  mintPass,
  connected,
}: {
  found: { n: number; of: number };
  mintPass: boolean;
  connected: boolean;
}) {
  if (!mintPass) {
    return (
      <div className="secret" data-testid="secret-locked">
        <p className="kicker">Signal Room</p>
        <h2>LOCKED</h2>
        <p className="warn">Red laser bars seal this room. A Mint Pass is required to enter.</p>
        <p className="dim">Win a Mint Pass on the floor to open it.</p>
        {connected ? null : <p className="dim">Connect a wallet at the player desk first.</p>}
        <p className="dim">Hidden tokens found: {found.n}/{found.of}.</p>
      </div>
    );
  }
  return (
    <div className="secret" data-testid="secret-open">
      <p className="kicker">Signal Room</p>
      <h2>Cabinet #6 is still unknown</h2>
      <p className="dim">Mint Pass cleared the lasers. Nothing plays here yet. Something will. Hidden tokens found: {found.n}/{found.of}.</p>
    </div>
  );
}

function HelpPanel({ touch }: { touch: boolean }) {
  return (
    <div className="help">
      <p className="kicker">How to move</p>
      {touch ? (
        <ul>
          <li>Left thumb: hold and drag to walk</li>
          <li>Right side: drag to look around</li>
          <li>Walk up to a cabinet and tap it (or the Play button) to insert a credit</li>
        </ul>
      ) : (
        <ul>
          <li>W A S D or ↑ ↓ to walk · Shift to run</li>
          <li>Drag the mouse to look · ← → or Q to turn</li>
          <li>E, Enter or Space to use what you face</li>
        </ul>
      )}
      <p className="dim">The player desk is left of the door. The token machine and card kiosk are on the right. High scores are on the back wall. Eight tokens are hidden around the place. One gold coin = 1 credit = 25¢ = 1 play. Pay in APE or another EVM token at the live rate — no refunds if you overpay. EVM checkout only.</p>
    </div>
  );
}
