import { useEffect, useRef, useState } from "react";
import { paintFlat, passLine, VipCardViewer, type VipTier } from "./vipCard3d";
import { mintPassShareText, passTag, xIntentLink } from "../model";

/** Spendable balance in coins: 1 gold coin = 1 credit = 25¢ (single unit everywhere). */
export function coinCount(credits: number) {
  return Math.max(0, Math.floor(credits));
}

type Props = { tier: VipTier; name: string; handle: string; credits: number; no: string; passNo?: number; passShareId?: string; motion: boolean; sample: boolean; tierName: string; shareTier: VipTier; shareTierName: string };

export const SHARE_URL = "https://theunknowns.space";
export const SHARE_TEXT = "My Unknowns arcade card 👽 @unknownsbyaoa";

/** Card link payload (unsigned, sanitised server-side): /card/<handle>.<base64url json> */
export function vipCardPath(d: { t: VipTier; n: string; h: string; c: number; no: string; p?: number }) {
  const json = JSON.stringify({ t: d.t, n: d.n.slice(0, 28), h: d.h.slice(0, 32), c: Math.min(99999, Math.max(0, Math.floor(d.c))), no: d.no.slice(0, 16), ...(d.p && d.p > 0 ? { p: Math.floor(d.p) } : {}) });
  const bytes = new TextEncoder().encode(json);
  let bin = "";
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  const b64 = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const slug = (d.h.startsWith("@") ? d.h.slice(1) : d.t).replace(/[^A-Za-z0-9_]/g, "").slice(0, 24) || d.t;
  return `/card/${slug}.${b64}`;
}

function saveBlob(blob: Blob, name: string) {
  const u = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = u; a.download = name; a.rel = "noopener";
  document.body.appendChild(a); a.click(); a.remove();
  window.setTimeout(() => URL.revokeObjectURL(u), 30000);
}

export function VipCard3D({ tier, name, handle, credits, no, passNo = 0, passShareId = "", motion, sample, tierName, shareTier, shareTierName }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const flat = useRef<HTMLCanvasElement>(null);
  const viewer = useRef<VipCardViewer | null>(null);
  const [face, setFace] = useState<"front" | "back">("front");
  const [state, setState] = useState<"loading" | "ready" | "flat">("loading");
  const coins = coinCount(credits);
  const sub = `${coins} GOLD COIN${coins === 1 ? "" : "S"} · 1 COIN = 1 CREDIT = 25¢`;

  useEffect(() => {
    if (!host.current) return;
    let v: VipCardViewer | null = null;
    let lost = false;
    try {
      v = new VipCardViewer(host.current);
    } catch (e) {
      console.warn("vip card: WebGL unavailable, flat card", e);
      setState("flat");
      return;
    }
    v.onFace = setFace;
    v.onReady = (ok) => { if (!lost) setState(ok ? "ready" : "flat"); };
    v.onLost = () => { lost = true; setState("flat"); };
    viewer.current = v;
    (window as unknown as { __vipCard?: VipCardViewer }).__vipCard = v;
    return () => {
      v?.dispose();
      viewer.current = null;
      const w = window as unknown as { __vipCard?: VipCardViewer };
      if (w.__vipCard === v) delete w.__vipCard;
    };
  }, []);

  useEffect(() => {
    const d = { tier, name, handle, credits: Math.max(0, Math.floor(credits)), sub, no, pass: passLine(passNo) };
    if (flat.current) paintFlat(flat.current, d, face).catch(() => undefined);
    if (state !== "flat") viewer.current?.set(d);
  }, [tier, name, handle, credits, sub, no, passNo, state, face]);

  useEffect(() => {
    if (viewer.current) viewer.current.motion = motion;
  }, [motion]);

  // ---- share: per-card link with a server-rendered preview image; always the player's real tier ----
  const cardPath = vipCardPath({ t: shareTier, n: name, h: handle, c: Math.max(0, Math.floor(credits)), no, p: passNo });
  const cardUrl = `${window.location.origin}${cardPath}`;
  const imgUrl = `${window.location.origin}/api/vipcard/${cardPath.split("/").pop()}.png`;
  const [menu, setMenu] = useState<null | { note: string }>(null);
  const fileName = `unknowns-card-${shareTier}.png`;
  const shareText = SHARE_TEXT;
  const onShare = async () => {
    const coarse = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
    if (coarse && typeof navigator.share === "function") {
      try {
        await navigator.share({ title: "The Unknowns arcade card", text: shareText, url: cardUrl });
        return;
      } catch (e) {
        if ((e as Error)?.name === "AbortError") return; // user closed the sheet
      }
    }
    setMenu({ note: "" });
  };
  const postX = () => {
    const u = `https://x.com/intent/post?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(cardUrl)}`;
    window.open(u, "_blank", "noopener,noreferrer");
    setMenu((m) => (m ? { note: "Opened X with your card link. Nothing posts until you hit Post." } : m));
  };
  const download = async () => {
    try {
      const r = await fetch(imgUrl);
      if (!r.ok) throw new Error(String(r.status));
      saveBlob(await r.blob(), fileName);
      setMenu((m) => (m ? { note: "Image saved" } : m));
    } catch {
      setMenu((m) => (m ? { note: "Could not save the image. Try again." } : m));
    }
  };
  const copyLink = async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(cardUrl); ok = true; } catch { /* clipboard blocked */ }
    setMenu((m) => (m ? { note: ok ? "Card link copied" : `Copy this link: ${cardUrl}` } : m));
  };

  return (
    <div className={`vip3d vip3d-${tier}`} data-testid="player-card" data-tier={tier} data-face={face} data-ready={state}>
      <div
        ref={host}
        className="vip3d-stage"
        role="button"
        tabIndex={0}
        aria-label={`${tierName} player card, ${face} side. Tap to flip.`}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (state === "flat") setFace((f) => (f === "front" ? "back" : "front"));
            else viewer.current?.flip();
          }
        }}
        onClick={() => {
          if (state === "flat") setFace((f) => (f === "front" ? "back" : "front"));
        }}
      >
        <canvas ref={flat} className="vip3d-flat" data-testid="card-flat" hidden={state === "ready"} style={state === "ready" ? { display: "none" } : undefined} />
        {state === "loading" ? <span className="vip3d-load">Printing your card…</span> : null}
        {sample ? <span className="vip-sample">SAMPLE LOOK</span> : null}
      </div>
      {/* live values, for screen readers + tests */}
      <span className="sr-only" data-testid="card-tier">{tierName}</span>
      <span className="sr-only" data-testid="card-name">{name}</span>
      <span className="sr-only" data-testid="card-handle">{handle}</span>
      <span className="sr-only" data-testid="card-credits">{Math.max(0, Math.floor(credits))}</span>
      <p className="vip3d-hint">{face === "front" ? "Tap or drag to flip" : "Back · tap to flip"}</p>
      <button type="button" className="btn vip3d-share" data-testid="share-card" data-card-url={cardUrl} onClick={onShare}>
        SHARE CARD
      </button>
      {passNo > 0 && passShareId ? (
        <a
          className="btn vip3d-share vip3d-pass-share"
          href={xIntentLink(mintPassShareText(passNo), `${window.location.origin}/s/${encodeURIComponent(passShareId)}`)}
          target="_blank"
          rel="noreferrer"
          data-testid="share-pass-x"
        >
          Share to X · {passTag(passNo)}
        </a>
      ) : null}
      {menu ? (
        <div className="vip3d-sharemenu" data-testid="share-menu" role="dialog" aria-label="Share your card">
          <img src={imgUrl} alt={`${shareTierName} card share image`} data-testid="share-img" />
          <div className="vip3d-sharebtns">
            <button type="button" className="btn" data-testid="share-x" onClick={postX}>Post on X</button>
            <button type="button" className="btn ghost" data-testid="share-copy" onClick={copyLink}>Copy link</button>
            <button type="button" className="btn ghost" data-testid="share-dl" onClick={download}>Download image</button>
            <button type="button" className="btn ghost tiny" data-testid="share-close" onClick={() => setMenu(null)}>Close</button>
          </div>
          <p className="vip3d-sharenote" data-testid="share-note">{menu.note || "Your card link shows a big preview of your card on X and in chats."}</p>
        </div>
      ) : null}
    </div>
  );
}
