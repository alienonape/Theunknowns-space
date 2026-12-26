/**
 * ABDUCTION INK + OFFWORLD shop UI (preview only). Bespoke drawers — the world keeps rendering behind them and the
 * mirror camera frames the live Alien. Equip mechanics = AoA Studio (trait GLBs bound to the body skeleton by bone name);
 * the look is new. Economy is simulated: 50 preview credits in localStorage, no real charges, nothing on-chain or in S3.
 * Chest and Face are two independent tattoo slots: each takes its own logo + finish (mix freely), alone or together.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { ArcadeWorld, ShopFocus, ShopKind } from "./scene";
import { BENCH_STEPS } from "./scene";
import { FINISHES, LOGOS, SLOTS, flashUrl, prefetchTrait, type InkFinish, type InkLogo, type InkPiece, type InkReq, type InkSlot } from "./traitInk";
import { BODIES, FACES, IDLE_BODY, bodyDef, faceDef, type BodyId, type BodyState, type FaceInkId } from "./bodyInk";
import "./shops.css";

// ───────────────────────── economy (preview state) ─────────────────────────
export type AlienId = "3314" | "132" | "66" | "432";
type InkTrait = "clean" | InkLogo;
export const ALIENS: { id: AlienId; ink: InkTrait; label: string }[] = [
  { id: "3314", ink: "clean", label: "Aqua · clean" },
  { id: "132", ink: "xrp", label: "Red · xrp" },
  { id: "66", ink: "btc", label: "Green · btc" },
  { id: "432", ink: "eth", label: "Blue · eth" },
];
/** the Ink trait in each Alien's metadata → the OG slots they claim for free (BTC is the double: chest + under-eye) */
const OG: Record<InkTrait, InkSlot[]> = { clean: [], btc: ["chest", "face"], eth: ["chest"], xrp: ["chest"], ape: ["chest"] };
export const SLOT_CR: Record<InkSlot, number> = { chest: 8, face: 6 };
export const TIER: Record<InkFinish, number> = { og: 0, slime_glow: 5, bio_cyan: 5, plasma_pink: 5, liquid_chrome: 9 };
export const SWAP: Record<InkFinish, number> = { og: 2, slime_glow: 5, bio_cyan: 5, plasma_pink: 5, liquid_chrome: 9 };
type Applied = Partial<Record<InkSlot, InkPiece>>;
export type ShopState = {
  credits: number;
  as: AlienId;
  ink: Record<AlienId, Applied>;
  claimed: Record<AlienId, InkSlot[]>;
  owned: string[];
  wear: Record<string, string | null>;
  wearClaimed: string[];
  /** BODY INK per Alien (full-body bodysuit, independent of chest + face) */
  body?: Partial<Record<AlienId, BodyId | null>>;
  /** FULL FACE / HEAD INK per Alien (independent layer) */
  fullFace?: Partial<Record<AlienId, FaceInkId | null>>;
  log: { what: string; cr: number }[];
};
const KEY = "unk_shop_preview_v3";
const fresh = (): ShopState => ({ credits: 50, as: "3314", ink: { "3314": {}, "132": {}, "66": {}, "432": {} }, claimed: { "3314": [], "132": [], "66": [], "432": [] }, owned: [], wear: {}, wearClaimed: [], body: {}, log: [] });
export function loadShop(): ShopState {
  try { const j = JSON.parse(localStorage.getItem(KEY) || "null"); if (j && typeof j.credits === "number") return { ...fresh(), ...j }; } catch { /* ignore */ }
  return fresh();
}
export function saveShop(s: ShopState) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode */ } }

const logoName = (l: InkLogo) => LOGOS.find((x) => x.id === l)!.name;
const finName = (f: InkFinish) => FINISHES.find((x) => x.id === f)!.name;
const slotName = (s: InkSlot) => SLOTS.find((x) => x.id === s)!.name;
const same = (a?: InkPiece | null, b?: InkPiece | null) => (!a && !b) || (!!a && !!b && a.logo === b.logo && a.finish === b.finish);

// ───────────────────────── avatar sync (what the world shows) ─────────────────────────
/** both slots onto the 3D Alien; over = the slot being tried on right now */
export function syncInk(w: ArcadeWorld | null, applied: Applied, over?: InkReq) {
  if (!w?.ink || w.inkBusy) return Promise.resolve(true);
  const ink = w.ink;
  return Promise.all((["chest", "face"] as InkSlot[]).map((s) => {
    const p = over && over.slot === s ? { logo: over.logo, finish: over.finish } : applied?.[s] || null;
    return same(ink.piece(s), p) ? true : ink.set(s, p);
  })).then((r) => r.every(Boolean));
}
/** the full-body ink onto the 3D Alien (cinematic = loading HUD + lock-on scan, only while the Body Ink tab is open) */
export function syncFullFace(w: ArcadeWorld | null, id: FaceInkId | null, cinematic = false) {
  const b = w?.fullFaceInk; if (!w || !b || w.inkBusy) return Promise.resolve(true);
  if (b.id === id && !cinematic) return Promise.resolve(true);
  return b.set(id, cinematic);
}
export function syncBody(w: ArcadeWorld | null, id: BodyId | null, cinematic = false) {
  const b = w?.bodyInk; if (!w || !b || w.inkBusy) return Promise.resolve(true);
  if (b.id === id && !cinematic) return Promise.resolve(true);
  return b.set(id, cinematic);
}
export async function syncWear(w: ArcadeWorld | null, wear: Record<string, string | null>, over?: { slot: string; file: string | null }) {
  if (!w?.player) return;
  for (const slot of ["head", "chain"]) {
    const f = over && over.slot === slot ? over.file : wear[slot] || null;
    const cur = (w.parts.get(slot)?.userData.file as string | undefined) || null;
    if (cur === f) continue;
    await w.wear(slot, f);
    const part = w.parts.get(slot); if (part) part.userData.file = f;
  }
}

// ───────────────────────── shared bits ─────────────────────────
function Credits({ n, flash }: { n: number; flash?: number }) {
  return <span className={"sh-cr" + (flash ? " is-flash" : "")} key={flash} data-testid="shop-credits"><i>◈</i>{n}<small>CR</small></span>;
}
function AsChips({ st, set }: { st: ShopState; set: (f: (s: ShopState) => ShopState) => void }) {
  return (
    <div className="sh-as" role="radiogroup" aria-label="Preview as">
      <span className="sh-k">Your Alien</span>
      {ALIENS.map((a) => (
        <button key={a.id} type="button" role="radio" aria-checked={st.as === a.id} className={st.as === a.id ? "on" : ""} onClick={() => set((s) => ({ ...s, as: a.id }))}>
          <b>#{a.id}</b><small>{a.label}</small>
        </button>
      ))}
    </div>
  );
}
function useInset(ref: React.RefObject<HTMLDivElement | null>, cb: (right: number, bottom: number) => void) {
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const upd = () => { const r = el.getBoundingClientRect(); const wide = window.innerWidth >= 760; cb(wide ? r.width : 0, wide ? 0 : r.height); };
    upd(); const ro = new ResizeObserver(upd); ro.observe(el); window.addEventListener("resize", upd);
    return () => { ro.disconnect(); window.removeEventListener("resize", upd); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
/** flash art = the trait's own chest ink texture (baked from the approved GLB) */
function Flash({ logo, finish, small }: { logo: InkLogo; finish: InkFinish; small?: boolean }) {
  return (
    <span className={"ink-art f-" + finish + (small ? " sm" : "")}>
      <img src={flashUrl(logo, finish)} alt="" loading="lazy" decoding="async" draggable={false} />
    </span>
  );
}
// ───────────────────────── ABDUCTION INK ─────────────────────────
type Line = { label: string; cr: number; tag?: string };
function quote(st: ShopState, sel: InkReq) {
  const a = ALIENS.find((x) => x.id === st.as)!;
  const cur = st.ink[st.as][sel.slot];
  const lines: Line[] = [];
  if (same(cur, sel)) return { lines, total: 0, kind: "same" as const };
  const where = slotName(sel.slot);
  let kind: "claim" | "new" | "swap" = "new";
  if (a.ink !== "clean" && OG[a.ink].includes(sel.slot) && !st.claimed[st.as].includes(sel.slot) && sel.logo === a.ink) {
    kind = "claim";
    lines.push({ label: logoName(sel.logo) + " · " + where + " · OG claim", cr: 0, tag: "FREE" });
    if (sel.finish !== "og") lines.push({ label: "Off-world finish · " + finName(sel.finish), cr: TIER[sel.finish] });
  } else if (cur && cur.logo === sel.logo) {
    kind = "swap";
    lines.push({ label: where + " re-ink → " + finName(sel.finish), cr: SWAP[sel.finish] });
  } else {
    lines.push({ label: logoName(sel.logo) + " · " + where, cr: SLOT_CR[sel.slot] });
    lines.push({ label: "Ink · " + finName(sel.finish), cr: TIER[sel.finish], tag: sel.finish === "og" ? "INCL." : undefined });
    if (cur) lines.push({ label: "Covers " + logoName(cur.logo) + " (cover-up)", cr: 0, tag: "FREE" });
  }
  return { lines, total: lines.reduce((n, l) => n + l.cr, 0), kind };
}

export function InkShop({ world, st, set, onClose, rev, away }: { world: ArcadeWorld | null; st: ShopState; set: (f: (s: ShopState) => ShopState) => void; onClose: () => void; rev: number; away?: boolean }) {
  const alien = ALIENS.find((a) => a.id === st.as)!;
  const applied = st.ink[st.as];
  const ogSlots = alien.ink === "clean" ? [] : OG[alien.ink];
  const ogLogo = alien.ink === "clean" ? null : alien.ink;
  const unclaimed = ogSlots.filter((s) => !st.claimed[st.as].includes(s));
  const seedFor = (s: InkSlot): InkPiece => applied[s] || (ogLogo && ogSlots.includes(s) ? { logo: ogLogo, finish: "og" } : { logo: ogLogo || "btc", finish: "og" });
  const [slot, setSlot] = useState<InkSlot>("chest");
  const [logo, setLogo] = useState<InkLogo>(seedFor("chest").logo);
  const [finish, setFinish] = useState<InkFinish>(seedFor("chest").finish);
  const [uv, setUv] = useState(false);
  const [loading, setLoading] = useState(false);
  const [flash, setFlash] = useState(0);
  const [done, setDone] = useState("");
  const [bodyTab, setBodyTab] = useState(false);
  const appliedBody: BodyId | null = st.body?.[st.as] ?? null;
  const [faceTab, setFaceTab] = useState(false);
  const appliedFF: FaceInkId | null = st.fullFace?.[st.as] ?? null;
  const [ffPick, setFfPick] = useState<FaceInkId | "none">(appliedFF || "none");
  const [fk, setFk] = useState<BodyState>(world?.fullFaceInk?.state || IDLE_BODY);
  const [bodyPick, setBodyPick] = useState<BodyId | "none">(appliedBody || "none");
  const [bk, setBk] = useState<BodyState>(world?.bodyInk?.state || IDLE_BODY);
  const [inset, setInset] = useState({ r: 0, b: 0 });
  const ref = useRef<HTMLDivElement | null>(null);
  const focus: ShopFocus = bodyTab ? "body" : faceTab ? "face" : slot;
  const focusRef = useRef<ShopFocus>(focus);
  focusRef.current = focus;
  useInset(ref, (r, b) => { world?.setShopView(focusRef.current, r, b); setInset({ r, b }); });
  useEffect(() => {
    if (!world) return;
    world.onBody = (s) => setBk(s);
    setBk(world.bodyInk?.state || IDLE_BODY);
    world.onFullFace = (s) => setFk(s);
    setFk(world.fullFaceInk?.state || IDLE_BODY);
    return () => { world.onBody = null; world.onFullFace = null; };
  }, [world, rev]);
  useEffect(() => { if (world?.shop) world.setShopView(focus, world.shop.right, world.shop.bottom); }, [world, focus]);
  const pickSlot = (s: InkSlot) => { setBodyTab(false); setFaceTab(false); setSlot(s); const p = seedFor(s); setLogo(p.logo); setFinish(p.finish); };
  // switching Alien re-seeds the selection from what they wear / their metadata
  useEffect(() => { pickSlot("chest"); }, [st.as]); // eslint-disable-line react-hooks/exhaustive-deps
  const sel: InkReq = { slot, logo, finish };
  // live try-on on the 3D Alien: the slot being edited shows the pick, the other slot keeps what is on the skin
  useEffect(() => {
    if (away) return;
    let live = true; setLoading(true);
    void syncInk(world, applied, bodyTab ? undefined : sel).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [world, slot, logo, finish, rev, away, st.as, applied.chest, applied.face, bodyTab]); // eslint-disable-line react-hooks/exhaustive-deps
  // BODY INK live try-on: the Body Ink tab previews the pick with the loading HUD; the other tabs keep what is on the skin
  useEffect(() => {
    if (away || !world) return;
    void syncBody(world, bodyTab ? (bodyPick === "none" ? null : bodyPick) : appliedBody, false);
  }, [world, bodyTab, bodyPick, appliedBody, rev, away, st.as]); // eslint-disable-line react-hooks/exhaustive-deps
  const openBodyTab = () => {
    setBodyPick(appliedBody || "none"); setBodyTab(true);
    // phones: scroll the bodysuit cards into the drawer's visible area
    window.setTimeout(() => { const sc = ref.current?.querySelector(".sh-scroll") as HTMLElement | null, g = ref.current?.querySelector(".bk-grid") as HTMLElement | null; if (sc && g) sc.scrollTo({ top: sc.scrollTop + g.getBoundingClientRect().top - sc.getBoundingClientRect().top - 36, behavior: "smooth" }); }, 120);
  };
  useEffect(() => { setBodyPick(appliedBody || "none"); }, [st.as]); // eslint-disable-line react-hooks/exhaustive-deps
  // warm the other finishes of this logo in the background so swapping inks is instant
  useEffect(() => { const t = window.setTimeout(() => { for (const f of FINISHES) void prefetchTrait(logo, f.id).catch(() => null); }, 1200); return () => window.clearTimeout(t); }, [logo]);
  // FULL FACE live try-on
  useEffect(() => {
    if (away || !world) return;
    void syncFullFace(world, faceTab ? (ffPick === "none" ? null : ffPick) : appliedFF, false);
  }, [world, faceTab, ffPick, appliedFF, rev, away, st.as]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setFfPick(appliedFF || "none"); }, [st.as]); // eslint-disable-line react-hooks/exhaustive-deps
  const openFaceTab = () => { setBodyTab(false); setFfPick(appliedFF || "none"); setFaceTab(true); };
  useEffect(() => { world?.setBlacklight(uv); }, [world, uv]);
  useEffect(() => () => { world?.setBlacklight(false); const s = loadShop(); void syncInk(world, s.ink[s.as]); void syncBody(world, s.body?.[s.as] ?? null); void syncFullFace(world, s.fullFace?.[s.as] ?? null); }, [world]);
  const q = quote(st, sel);
  const short = q.total > st.credits;
  // ── BODY INK (full-body bodysuit): its own slot, receipt and lock-on
  const bpick = bodyPick === "none" ? null : bodyDef(bodyPick);
  const bLoading = bk.phase === "download" || bk.phase === "parse" || bk.phase === "bind";
  const bReady = bodyPick === "none" ? !bLoading : !!world?.bodyInk && world.bodyInk.id === bodyPick && !bLoading;
  const bq = (() => {
    const lines: Line[] = [];
    if (!bpick) return { lines, total: 0, kind: appliedBody ? ("off" as const) : ("same" as const) };
    if (bpick.id === appliedBody) return { lines, total: 0, kind: "same" as const };
    lines.push({ label: bpick.name + " · full body", cr: bpick.cr });
    if (appliedBody) lines.push({ label: "Covers " + bodyDef(appliedBody).name + " (cover-up)", cr: 0, tag: "FREE" });
    return { lines, total: bpick.cr, kind: appliedBody ? ("swap" as const) : ("new" as const) };
  })();
  const [pendBody, setPendBody] = useState<string | null>(null);
  const [pendFF, setPendFF] = useState<string | null>(null);
  const bShort = bq.total > st.credits;
  const payBody = () => {
    if (bq.kind === "same" || bShort || !world) return;
    if (!bReady) { if (bLoading) setPendBody(bodyPick); return; }   // clicked while the piece is still loading: run it as soon as it is ready
    setPendBody(null);
    if (bq.kind === "off") { removeBody(); return; }
    if (!world.getInkedChair(true)) world.bodyInk?.play();
    set((s) => ({ ...s, credits: s.credits - bq.total, body: { ...(s.body || {}), [s.as]: bpick!.id }, log: [{ what: "Inked " + bpick!.name + " · full body", cr: -bq.total }, ...s.log].slice(0, 12) }));
    setFlash(Date.now()); setDone("Fresh ink. −" + bq.total + " CR");
    window.setTimeout(() => setDone(""), 2600);
  };
  const fpick = ffPick === "none" ? null : faceDef(ffPick);
  const fLoading = fk.phase === "download" || fk.phase === "parse" || fk.phase === "bind";
  const fReady = ffPick === "none" ? !fLoading : !!world?.fullFaceInk && world.fullFaceInk.id === ffPick && !fLoading;
  const fq = (() => {
    const lines: Line[] = [];
    if (!fpick) return { lines, total: 0, kind: appliedFF ? ("off" as const) : ("same" as const) };
    if ((fpick.id as string) === appliedFF) return { lines, total: 0, kind: "same" as const };
    lines.push({ label: fpick.name, cr: fpick.cr });
    if (appliedFF) lines.push({ label: "Covers " + faceDef(appliedFF).name + " (cover-up)", cr: 0, tag: "FREE" });
    return { lines, total: fpick.cr, kind: appliedFF ? ("swap" as const) : ("new" as const) };
  })();
  const fShort = fq.total > st.credits;
  const removeFF = () => { set((x) => ({ ...x, fullFace: { ...(x.fullFace || {}), [x.as]: null } })); setFfPick("none"); setDone("Full-face ink lasered off · preview only"); window.setTimeout(() => setDone(""), 2200); };
  const payFF = () => {
    if (fq.kind === "same" || fShort || !world) return;
    if (!fReady) { if (fLoading) setPendFF(ffPick); return; }
    setPendFF(null);
    if (fq.kind === "off") { removeFF(); return; }
    if (!world.getInkedChair(false)) world.fullFaceInk?.play();
    set((s) => ({ ...s, credits: s.credits - fq.total, fullFace: { ...(s.fullFace || {}), [s.as]: ffPick as FaceInkId }, log: [{ what: "Inked " + fpick!.name, cr: -fq.total }, ...s.log].slice(0, 12) }));
    setFlash(Date.now()); setDone("Fresh ink. −" + fq.total + " CR");
    window.setTimeout(() => setDone(""), 2600);
  };
  const ffPct = Math.max(0, Math.min(100, Math.round(fk.pct)));
  const removeBody = () => { set((x) => ({ ...x, body: { ...(x.body || {}), [x.as]: null } })); setBodyPick("none"); setDone("Body ink lasered off · preview only"); window.setTimeout(() => setDone(""), 2200); };
  const retryBody = () => { if (world?.bodyInk && bodyPick !== "none") void world.bodyInk.set(bodyPick, true); };
  const bodyPct = Math.max(0, Math.min(100, Math.round(bk.pct)));
  useEffect(() => {
    if (pendBody && bReady && pendBody === bodyPick) { setPendBody(null); payBody(); }
    else if (pendBody && !bLoading && !bReady && bk.phase === "error") setPendBody(null);
  });
  useEffect(() => {
    if (pendFF && fReady && pendFF === ffPick) { setPendFF(null); payFF(); }
  });
  const pay = () => {
    if (q.kind === "same" || short || !world || world.inkBusy) return;
    void world.getInked([sel]);
    set((s) => ({
      ...s,
      credits: s.credits - q.total,
      ink: { ...s.ink, [s.as]: { ...s.ink[s.as], [slot]: { logo, finish } } },
      claimed: q.kind === "claim" ? { ...s.claimed, [s.as]: [...s.claimed[s.as], slot] } : s.claimed,
      log: [{ what: (q.kind === "claim" ? "Claimed " : "Inked ") + logoName(logo) + " · " + slotName(slot) + " · " + finName(finish), cr: -q.total }, ...s.log].slice(0, 12),
    }));
    setFlash(Date.now());
    setDone(q.total ? "Fresh ink. −" + q.total + " CR" : "Claimed. Your OG ink is on.");
    window.setTimeout(() => setDone(""), 2600);
  };
  /** claim every unclaimed OG slot at once in OG Black (one sitting: chest then face) */
  const claimAll = () => {
    if (!ogLogo || !unclaimed.length || !world || world.inkBusy) return;
    void world.getInked(unclaimed.map((s) => ({ slot: s, logo: ogLogo, finish: "og" as InkFinish })));
    set((s) => {
      const ink = { ...s.ink[s.as] };
      for (const u of unclaimed) ink[u] = { logo: ogLogo, finish: "og" };
      return { ...s, ink: { ...s.ink, [s.as]: ink }, claimed: { ...s.claimed, [s.as]: [...s.claimed[s.as], ...unclaimed] }, log: [{ what: "Claimed OG " + logoName(ogLogo) + " ink", cr: 0 }, ...s.log].slice(0, 12) };
    });
    setLogo(ogLogo); setFinish("og");
    setFlash(Date.now()); setDone("Claimed. Your OG ink is on."); window.setTimeout(() => setDone(""), 2600);
  };
  const remove = (s: InkSlot) => { set((x) => { const ink = { ...x.ink[x.as] }; delete ink[s]; return { ...x, ink: { ...x.ink, [x.as]: ink } }; }); if (s === slot) pickSlot(s === "chest" ? "face" : "chest"); setDone(slotName(s) + " lasered off · preview only"); window.setTimeout(() => setDone(""), 2200); };
  const fx = FINISHES.find((f) => f.id === finish)!;
  const worn = useMemo(() => SLOTS.filter((s) => applied[s.id]), [applied]);
  const glowNow = bodyTab ? !!bpick?.glow : fx.glow;
  return (
    <>
    <aside className={"shop-drawer ink" + (away ? " is-away" : "")} ref={ref} data-testid="shop-ink" onPointerDown={(e) => e.stopPropagation()}>
      <header className="sh-head">
        <div className="sh-brand"><b className="neon-pink">ABDUCTION</b><i className="neon-cyan">INK</i></div>
        <Credits n={st.credits} flash={flash} />
        <button type="button" className="sh-x" aria-label="Close" data-testid="shop-close" onClick={onClose}>✕</button>
      </header>
      <div className="sh-scroll">
        <AsChips st={st} set={set} />
        <section className="sh-og">
          <div>
            <span className="sh-k">Your OG ink · metadata</span>
            {ogLogo ? <strong>{logoName(ogLogo)} · {ogSlots.map((s) => (s === "chest" ? "Chest" : "Face")).join(" + ")}</strong> : <strong>Clean skin · no OG ink on file</strong>}
            <small>{ogLogo ? (unclaimed.length ? "Free to claim in OG Black · wallet signature only" : "Claimed ✓ · re-inks and new pieces are paid") : "Pick a slot and any flash below · from 6 CR"}</small>
          </div>
          {unclaimed.length ? <button type="button" className="sh-claim" data-testid="ink-claim" onClick={claimAll}>CLAIM FREE</button> : ogLogo ? <span className="sh-ok">✓</span> : null}
        </section>

        <h4 className="sh-h">Tattoo slot <em>chest, face and body are separate</em></h4>
        <div className="sh-slots four" role="tablist">
          {SLOTS.map((s) => (
            <button key={s.id} type="button" role="tab" aria-selected={!bodyTab && !faceTab && slot === s.id} className={(!bodyTab && !faceTab && slot === s.id ? "on " : "") + (applied[s.id] ? "has" : "")} onClick={() => pickSlot(s.id)} data-testid={"ink-slot-" + s.id}>
              <b>{s.name}</b><small>{applied[s.id] ? logoName(applied[s.id]!.logo) + " · " + finName(applied[s.id]!.finish) : s.sub + " · " + SLOT_CR[s.id] + " CR"}</small>
            </button>
          ))}
          <button type="button" role="tab" aria-selected={faceTab} className={(faceTab ? "on " : "") + (appliedFF ? "has" : "")} onClick={openFaceTab} data-testid="ink-slot-fullface">
            <b>Full Face</b><small>{appliedFF ? faceDef(appliedFF).name.split(" · ")[0] : "Head + neck · from " + Math.min(...FACES.map((x) => x.cr)) + " CR"}</small>
          </button>
          <button type="button" role="tab" aria-selected={bodyTab} className={(bodyTab ? "on " : "") + (appliedBody ? "has" : "")} onClick={() => { setFaceTab(false); openBodyTab(); }} data-testid="ink-slot-body">
            <b>Body Ink</b><small>{appliedBody ? bodyDef(appliedBody).name.replace(" Bodysuit", "") : "Full body · from " + Math.min(...BODIES.map((x) => x.cr)) + " CR"}</small>
          </button>
        </div>

        {faceTab ? (
          <>
            <h4 className="sh-h">Full face / head ink <em>stacks with the face tat, chest + body</em></h4>
            <div className="bk-grid" role="radiogroup" aria-label="Full face ink">
              {FACES.map((b) => {
                const on = (ffPick as string) === b.id, busy = on && fLoading;
                return (
                  <button key={b.id} type="button" role="radio" aria-checked={on} className={"bk-pick" + (on ? " on" : "") + (busy ? " busy" : "") + ((appliedFF as string) === b.id ? " worn" : "")} style={{ "--bk": b.color } as React.CSSProperties} onClick={() => setFfPick(b.id as FaceInkId)} data-testid={"face-pick-" + b.id}>
                    <span className="bk-thumb"><img src={b.thumb} alt="" loading="lazy" decoding="async" draggable={false} onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = "hidden"; }} /></span>
                    <span className="bk-meta"><b>{b.name}</b><small>{b.sub}</small><small className="bk-sz">{(b.bytes / 1048576).toFixed(1)} MB · {b.cr} CR{(appliedFF as string) === b.id ? " · on your skin" : ""}</small></span>
                    {busy ? <i className="bk-pbar"><u style={{ transform: "scaleX(" + ffPct / 100 + ")" }} /></i> : null}
                  </button>
                );
              })}
              <button type="button" role="radio" aria-checked={ffPick === "none"} className={"bk-pick none" + (ffPick === "none" ? " on" : "")} onClick={() => setFfPick("none")} data-testid="face-pick-none">
                <span className="bk-thumb none">∅</span>
                <span className="bk-meta"><b>Clean face</b><small>Preview without full-face ink</small></span>
              </button>
            </div>
            {fk.phase === "error" ? <p className="bk-err" role="alert">{fk.msg}</p> : null}
          </>
        ) : bodyTab ? (
          <>
            <h4 className="sh-h">Full-body ink <em>stacks over chest + face</em></h4>
            <div className="bk-grid" role="radiogroup" aria-label="Body ink">
              {BODIES.map((b) => {
                const on = bodyPick === b.id, busy = on && bLoading;
                return (
                  <button key={b.id} type="button" role="radio" aria-checked={on} className={"bk-pick" + (on ? " on" : "") + (busy ? " busy" : "") + (appliedBody === b.id ? " worn" : "")} style={{ "--bk": b.color } as React.CSSProperties} onClick={() => setBodyPick(b.id)} data-testid={"body-pick-" + b.id}>
                    <span className="bk-thumb"><img src={b.thumb} alt="" loading="lazy" decoding="async" draggable={false} onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = "hidden"; }} /></span>
                    <span className="bk-meta"><b>{b.name}</b><small>{b.sub}</small><small className="bk-sz">{(b.bytes / 1048576).toFixed(1)} MB · {b.cr} CR{appliedBody === b.id ? " · on your skin" : ""}</small></span>
                    {busy ? <i className="bk-pbar"><u style={{ transform: "scaleX(" + bodyPct / 100 + ")" }} /></i> : null}
                  </button>
                );
              })}
              <button type="button" role="radio" aria-checked={bodyPick === "none"} className={"bk-pick none" + (bodyPick === "none" ? " on" : "")} onClick={() => setBodyPick("none")} data-testid="body-pick-none">
                <span className="bk-thumb none">∅</span>
                <span className="bk-meta"><b>Clean skin</b><small>Preview without body ink</small></span>
              </button>
            </div>
            {bk.phase === "error" ? <p className="bk-err" role="alert">{bk.msg} <button type="button" onClick={retryBody} data-testid="body-retry">Retry</button></p> : null}
          </>
        ) : null}

        {!bodyTab ? (<>

        <h4 className="sh-h">{slot === "chest" ? "Chest" : "Face"} flash <em>approved traits</em></h4>
        <div className="sh-flash">
          {LOGOS.map((d) => (
            <button key={d.id} type="button" className={"sh-card" + (logo === d.id ? " on" : "")} onClick={() => setLogo(d.id)} data-testid={"ink-logo-" + d.id}>
              <span className="sh-art"><Flash logo={d.id} finish={logo === d.id ? finish : "og"} /></span>
              <b>{d.name}</b><small>{d.sub}</small>
            </button>
          ))}
        </div>

        <h4 className="sh-h">Ink finish <em>out of this world</em></h4>
        <div className="sh-finish">
          {FINISHES.map((f) => (
            <button key={f.id} type="button" className={"f-" + f.id + (finish === f.id ? " on" : "")} onClick={() => setFinish(f.id)} data-testid={"ink-finish-" + f.id}>
              <span className="dot" style={{ background: f.id === "liquid_chrome" ? undefined : f.color, color: f.color }} />
              <b>{f.name}</b><small>{f.note}</small><em>{TIER[f.id] ? "+" + TIER[f.id] : "incl."}</em>
            </button>
          ))}
        </div>

        </>) : null}

        <h4 className="sh-h">Inspect <em>{glowNow ? "kill the lights — it glows" : "see it in the dark"}</em></h4>
        <div className="sh-light" role="radiogroup" aria-label="Lighting">
          <button type="button" role="radio" aria-checked={!uv} className={!uv ? "on" : ""} onClick={() => setUv(false)} data-testid="ink-light-parlor"><b>☀ Parlor light</b></button>
          <button type="button" role="radio" aria-checked={uv} className={"uv" + (uv ? " on" : "")} onClick={() => setUv(true)} data-testid="ink-light-uv"><b>◐ Blacklight · UV</b></button>
        </div>

        {worn.length || appliedBody || appliedFF ? (
          <>
            <h4 className="sh-h">On your skin</h4>
            <ul className="sh-worn">
              {appliedBody ? (
                <li data-testid="worn-body"><span className="ink-art sm bk-mini" style={{ "--bk": bodyDef(appliedBody).color } as React.CSSProperties}>◈</span><b>Body</b><small>{bodyDef(appliedBody).name}</small><button type="button" onClick={removeBody} data-testid="ink-remove-body">laser off</button></li>
              ) : null}
              {appliedFF ? (
                <li data-testid="worn-fullface"><span className="ink-art sm bk-mini" style={{ "--bk": faceDef(appliedFF).color } as React.CSSProperties}>◈</span><b>Full Face</b><small>{faceDef(appliedFF).name}</small><button type="button" onClick={removeFF} data-testid="ink-remove-fullface">laser off</button></li>
              ) : null}
              {worn.map((s) => (
                <li key={s.id}><Flash logo={applied[s.id]!.logo} finish={applied[s.id]!.finish} small /><b>{s.id === "chest" ? "Chest" : "Face"}</b><small>{logoName(applied[s.id]!.logo)} · {finName(applied[s.id]!.finish)}</small><button type="button" onClick={() => remove(s.id)} data-testid={"ink-remove-" + s.id}>laser off</button></li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
      {faceTab ? (
      <footer className="sh-receipt" data-testid="ink-receipt">
        {fq.kind === "same" ? <p className="sh-same">{fpick ? fpick.name + " is on your skin" : "Clean face"} · pick a full-face piece to try it on</p> : fq.kind === "off" ? <p className="sh-same">Remove your full-face ink · free, preview only</p> : (
          <ul>{fq.lines.map((l, i) => <li key={i}><span>{l.label}</span><b className={l.tag ? "tag" : ""}>{l.tag || l.cr + " CR"}</b></li>)}</ul>
        )}
        <div className="sh-total">
          <span>Total <small>balance after {Math.max(0, st.credits - fq.total)} CR</small></span>
          <b>{fq.total} CR</b>
        </div>
        <button type="button" className={"sh-pay bk-pay" + (fLoading ? " is-loading" : "")} disabled={fq.kind === "same" || fShort || (!fReady && !fLoading) || !!pendFF} onClick={payFF} data-testid="fullface-pay">
          <span className="bk-pay-fill" style={{ transform: "scaleX(" + (fLoading ? ffPct / 100 : 0) + ")" }} />
          <span className="bk-pay-t">{fq.kind === "same" ? (fpick ? "ON YOUR SKIN" : "PICK A FULL FACE") : fLoading ? "INKING FULL FACE… " + ffPct + "%" : fk.phase === "error" ? "LOAD FAILED" : fShort ? "NOT ENOUGH CREDITS" : fq.kind === "off" ? "LASER OFF FULL FACE" : "INK FULL FACE · " + fq.total + " CR"}</span>
        </button>
        <p className="sh-fine">{done || "Preview credits only · no real charges · stacks with the face tat, chest + body ink"}</p>
      </footer>
      ) : bodyTab ? (
      <footer className="sh-receipt" data-testid="ink-receipt">
        {bq.kind === "same" ? <p className="sh-same">{bpick ? bpick.name + " is on your skin" : "Clean skin"} · pick a bodysuit to try it on</p> : bq.kind === "off" ? <p className="sh-same">Remove your body ink · free, preview only</p> : (
          <ul>{bq.lines.map((l, i) => <li key={i}><span>{l.label}</span><b className={l.tag ? "tag" : ""}>{l.tag || l.cr + " CR"}</b></li>)}</ul>
        )}
        <div className="sh-total">
          <span>Total <small>balance after {Math.max(0, st.credits - bq.total)} CR</small></span>
          <b>{bq.total} CR</b>
        </div>
        <button type="button" className={"sh-pay bk-pay" + (bLoading ? " is-loading" : "")} disabled={bq.kind === "same" || bShort || (!bReady && !bLoading) || !!pendBody} onClick={payBody} data-testid="body-pay">
          <span className="bk-pay-fill" style={{ transform: "scaleX(" + (bLoading ? bodyPct / 100 : 0) + ")" }} />
          <span className="bk-pay-t">{bq.kind === "same" ? (bpick ? "ON YOUR SKIN" : "PICK A BODYSUIT") : bLoading ? "INKING FULL BODY… " + bodyPct + "%" : bk.phase === "error" ? "LOAD FAILED" : bShort ? "NOT ENOUGH CREDITS" : bq.kind === "off" ? "LASER OFF BODY INK" : "INK FULL BODY · " + bq.total + " CR"}</span>
        </button>
        <p className="sh-fine" data-testid="body-fine">{done || (bLoading ? bk.msg + " · " + (bk.loaded / 1048576).toFixed(1) + " / " + (bk.total / 1048576).toFixed(1) + " MB" : "Preview credits only · no real charges · stacks with chest + face ink")}</p>
      </footer>
      ) : (
      <footer className="sh-receipt" data-testid="ink-receipt">
        {q.kind === "same" ? <p className="sh-same">{slotName(slot)} is on your skin · try another flash, finish or slot</p> : (
          <ul>{q.lines.map((l, i) => <li key={i}><span>{l.label}</span><b className={l.tag ? "tag" : ""}>{l.tag || l.cr + " CR"}</b></li>)}</ul>
        )}
        <div className="sh-total">
          <span>Total <small>balance after {Math.max(0, st.credits - q.total)} CR</small></span>
          <b>{q.total} CR</b>
        </div>
        <button type="button" className={"sh-pay" + (q.total === 0 && q.kind === "claim" ? " free" : "")} disabled={q.kind === "same" || short || loading} onClick={pay} data-testid="ink-pay">
          {q.kind === "same" ? "ON YOUR SKIN" : loading ? "LOADING INK…" : short ? "NOT ENOUGH CREDITS" : (q.total === 0 ? "CLAIM & INK " : "INK ") + (slot === "chest" ? "CHEST" : "FACE") + (q.total ? " · " + q.total + " CR" : "")}
        </button>
        <p className="sh-fine">{done || (loading ? "Mixing the ink on your Alien…" : "Preview credits only · no real charges · live try-on on your Alien")}</p>
      </footer>
      )}
    </aside>
    <BodyHud bk={bk} inset={inset} away={!!away} retry={retryBody} />
    </>
  );
}

/** unmistakable waiting state while a 10–14 MB body ink streams in and locks onto the 89-bone armature */
function BodyHud({ bk, inset, away, retry }: { bk: BodyState; inset: { r: number; b: number }; away: boolean; retry: () => void }) {
  const def = bk.id ? bodyDef(bk.id as BodyId) : null;
  const shown = bk.cinematic && !away && def && (bk.phase === "download" || bk.phase === "parse" || bk.phase === "bind" || bk.phase === "lock" || bk.phase === "done" || bk.phase === "error");
  if (!shown || !def) return null;
  const locked = bk.phase === "done", locking = bk.phase === "lock", err = bk.phase === "error";
  const pct = Math.max(0, Math.min(100, Math.round(bk.pct)));
  const title = err ? "INK FAILED" : locked ? "BODY INK LOCKED" : locking ? "LOCKING ON…" : bk.phase === "download" ? "INKING FULL BODY…" : bk.phase === "parse" ? "DECODING INK…" : "BINDING TO ALIEN…";
  const step = bk.phase === "download" ? 1 : bk.phase === "parse" ? 2 : bk.phase === "bind" ? 3 : locked ? 5 : 4;
  return (
    <div className={"bk-hud" + (locked ? " is-lock" : "") + (err ? " is-err" : "")} style={{ right: inset.r, bottom: inset.b, "--bk": def.color } as React.CSSProperties} data-testid="body-hud" data-phase={bk.phase} role="status" aria-live="polite">
      <i className="bk-vig" /><i className="bk-sweep" />
      <div className="bk-panel">
        <span className="bk-eyebrow">ABDUCTION INK · {def.name}</span>
        <div className="bk-row"><b data-testid="body-hud-title">{title}</b><em data-testid="body-hud-pct">{locked || locking ? 100 : pct}%</em></div>
        <div className="bk-bar"><i style={{ transform: "scaleX(" + (locked || locking ? 1 : pct / 100) + ")" }} /></div>
        <ol className="bk-steps" aria-hidden="true">{["Stream", "Decode", "Bind 89 bones", "Lock"].map((t, i) => <li key={t} className={i + 1 < step ? "ok" : i + 1 === step ? "now" : ""}>{t}</li>)}</ol>
        <small>{err ? bk.msg : locking ? "Scanning the ink onto every bone" : locked ? "Scan complete · it moves with every bone" : bk.msg + " · " + (bk.loaded / 1048576).toFixed(1) + " / " + (bk.total / 1048576).toFixed(1) + " MB"}</small>
        {err ? <button type="button" className="bk-retry" onClick={retry}>Retry</button> : null}
      </div>
    </div>
  );
}

// ───────────────────────── OFFWORLD ─────────────────────────
type Cat = "head" | "chain" | "outer" | "future";
type Item = { id: string; cat: Cat; name: string; file: string | null; cr: number; col: string; claim?: AlienId; note?: string; locked?: boolean };
const CATALOG: Item[] = [
  { id: "bandana_blue", cat: "head", name: "Blue Bandana", file: "blue bandana.glb", cr: 10, col: "#2f6bff" },
  { id: "bandana_red", cat: "head", name: "Red Bandana", file: "red bandana.glb", cr: 10, col: "#e23434" },
  { id: "bandana_orange", cat: "head", name: "Orange Bandana", file: "orange bandana.glb", cr: 10, col: "#ff8a1f" },
  { id: "bandana_pink", cat: "head", name: "Pink Bandana", file: "pink bandana.glb", cr: 10, col: "#ff4fb0" },
  { id: "buckle_hat", cat: "head", name: "Buckle Hat", file: "buckle hat.glb", cr: 15, col: "#2a2a2e" },
  { id: "chain_rose", cat: "chain", name: "Rose Gold Chain", file: "Rose gold.glb", cr: 20, col: "#f2a58e", claim: "3314" },
  { id: "chain_white", cat: "chain", name: "White Gold Chain", file: "white gold.glb", cr: 25, col: "#e8edf2" },
  { id: "chain_go", cat: "chain", name: "GO Chain", file: "GOchain.glb", cr: 30, col: "#5dffc6" },
  { id: "chain_gold", cat: "chain", name: "Gold Chain", file: "Gold.glb", cr: 35, col: "#f4c35a" },
  { id: "chain_black", cat: "chain", name: "Black Diamond", file: "Black diamond.glb", cr: 45, col: "#1b1d26" },
  { id: "pimp_brown", cat: "outer", name: "Pimp Coat · Brown Fur", file: null, cr: 0, col: "#6b4325", claim: "3314", note: "Reserved · 3D model in production" },
  { id: "drop2", cat: "future", name: "Drop 002 · Helmets", file: null, cr: 0, col: "#333", locked: true, note: "Locked" },
  { id: "drop3", cat: "future", name: "Drop 003 · Flight Jackets", file: null, cr: 0, col: "#333", locked: true, note: "Locked" },
];
const CATS: { id: Cat; name: string }[] = [{ id: "head", name: "Headwear" }, { id: "chain", name: "Chains" }, { id: "outer", name: "Outerwear" }, { id: "future", name: "Future drops" }];
function ItemIcon({ it }: { it: Item }) {
  if (it.cat === "chain") return (
    <svg viewBox="0 0 64 64" aria-hidden="true"><defs><linearGradient id={"g" + it.id} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#fff" /><stop offset=".45" stopColor={it.col} /><stop offset="1" stopColor="#222" /></linearGradient></defs>
      <path d="M12 14 C14 40 24 50 32 50 C40 50 50 40 52 14" fill="none" stroke={"url(#g" + it.id + ")"} strokeWidth="5" strokeDasharray="5 2.5" strokeLinecap="round" /><path d="M32 50 l-6 6 6 6 6-6z" fill={"url(#g" + it.id + ")"} /></svg>);
  if (it.cat === "head") return it.id === "buckle_hat" ? (
    <svg viewBox="0 0 64 64" aria-hidden="true"><path d="M14 40 C14 22 22 16 32 16 C42 16 50 22 50 40z" fill={it.col} stroke="#555" /><rect x="8" y="38" width="48" height="6" rx="3" fill="#18181c" stroke="#555" /><rect x="27" y="31" width="10" height="8" fill="none" stroke="#d8c27a" strokeWidth="2" /></svg>
  ) : (
    <svg viewBox="0 0 64 64" aria-hidden="true"><path d="M8 26 C20 16 44 16 56 26 L50 32 C40 26 24 26 14 32z" fill={it.col} /><path d="M50 32 L58 46 L48 40z" fill={it.col} opacity=".8" /><g fill="#fff" opacity=".7"><circle cx="22" cy="24" r="1.6" /><circle cx="32" cy="22" r="1.6" /><circle cx="42" cy="24" r="1.6" /></g></svg>);
  if (it.cat === "outer") return <svg viewBox="0 0 64 64" aria-hidden="true"><path d="M20 10 L32 18 L44 10 L56 22 L50 56 L14 56 L8 22z" fill={it.col} /><path d="M20 10 C18 22 22 30 32 34 C42 30 46 22 44 10" fill="#a07850" opacity=".7" /></svg>;
  return <svg viewBox="0 0 64 64" aria-hidden="true"><rect x="16" y="28" width="32" height="24" rx="4" fill="none" stroke="#5dffc6" strokeWidth="3" /><path d="M22 28 v-6 a10 10 0 0 1 20 0 v6" fill="none" stroke="#5dffc6" strokeWidth="3" /></svg>;
}
const slotOf = (c: Cat) => (c === "head" ? "head" : "chain");

export function FitShop({ world, st, set, onClose, rev }: { world: ArcadeWorld | null; st: ShopState; set: (f: (s: ShopState) => ShopState) => void; onClose: () => void; rev: number }) {
  const [cat, setCat] = useState<Cat>("chain");
  const [pick, setPick] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(0);
  const [done, setDone] = useState("");
  const ref = useRef<HTMLDivElement | null>(null);
  const it = CATALOG.find((x) => x.id === pick) || null;
  const focus: ShopFocus = it?.cat === "head" ? "head" : it?.cat === "chain" ? "chest" : "full";
  const focusRef = useRef<ShopFocus>(focus); focusRef.current = focus;
  useInset(ref, (r, b) => world?.setShopView(focusRef.current, r, b));
  useEffect(() => { if (world?.shop) world.setShopView(focus, world.shop.right, world.shop.bottom); }, [world, focus]);
  // live try-on: the picked wearable goes on the Alien (Studio bindToBody); closing restores what you own + wear
  useEffect(() => {
    let live = true;
    const over = it && it.file ? { slot: slotOf(it.cat), file: it.file } : undefined;
    setBusy(!!over);
    void syncWear(world, st.wear, over).then(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [world, pick, st.wear, rev]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { void syncWear(world, loadShop().wear); }, [world]);
  const owned = (x: Item) => st.owned.includes(x.id);
  const worn = (x: Item) => !!x.file && st.wear[slotOf(x.cat)] === x.file;
  const claimable = (x: Item) => x.claim === st.as && !st.wearClaimed.includes(x.id);
  const act = () => {
    if (!it || it.locked) return;
    const slot = slotOf(it.cat);
    if (it.cat === "outer") {
      if (claimable(it)) { set((s) => ({ ...s, wearClaimed: [...s.wearClaimed, it.id], log: [{ what: "Reserved " + it.name, cr: 0 }, ...s.log].slice(0, 12) })); setDone("Reserved free · ships when the 3D model lands"); setFlash(Date.now()); }
      return;
    }
    if (worn(it)) { set((s) => ({ ...s, wear: { ...s.wear, [slot]: null } })); setDone("Taken off"); return; }
    if (owned(it)) { set((s) => ({ ...s, wear: { ...s.wear, [slot]: it.file } })); setDone("Wearing " + it.name); return; }
    if (claimable(it)) { set((s) => ({ ...s, owned: [...s.owned, it.id], wearClaimed: [...s.wearClaimed, it.id], wear: { ...s.wear, [slot]: it.file }, log: [{ what: "Claimed " + it.name, cr: 0 }, ...s.log].slice(0, 12) })); setFlash(Date.now()); setDone("Claimed free · it's in your closet"); return; }
    if (st.credits < it.cr) return;
    set((s) => ({ ...s, credits: s.credits - it.cr, owned: [...s.owned, it.id], wear: { ...s.wear, [slot]: it.file }, log: [{ what: "Bought " + it.name, cr: -it.cr }, ...s.log].slice(0, 12) }));
    setFlash(Date.now()); setDone("Bought · −" + it.cr + " CR");
    window.setTimeout(() => setDone(""), 2600);
  };
  const label = !it ? "PICK A PIECE TO TRY ON" : it.locked ? "LOCKED" : it.cat === "outer" ? (st.wearClaimed.includes(it.id) ? "RESERVED ✓" : claimable(it) ? "CLAIM FREE · RESERVE" : "COMING SOON") : worn(it) ? "TAKE OFF" : owned(it) ? "WEAR" : claimable(it) ? "CLAIM FREE & WEAR" : st.credits < it.cr ? "NOT ENOUGH CREDITS" : "BUY & WEAR · " + it.cr + " CR";
  const disabled = !it || !!it.locked || (it.cat === "outer" && !claimable(it)) || (!owned(it) && !claimable(it) && it.cat !== "outer" && st.credits < it.cr);
  const list = CATALOG.filter((x) => x.cat === cat);
  return (
    <aside className="shop-drawer fit" ref={ref} data-testid="shop-fit" onPointerDown={(e) => e.stopPropagation()}>
      <header className="sh-head">
        <div className="sh-brand ow"><b className="neon-mint">OFFWORLD</b><i>DROP 001</i></div>
        <Credits n={st.credits} flash={flash} />
        <button type="button" className="sh-x" aria-label="Close" data-testid="shop-close" onClick={onClose}>✕</button>
      </header>
      <div className="sh-scroll">
        <AsChips st={st} set={set} />
        <nav className="ow-tabs">{CATS.map((c) => <button key={c.id} type="button" className={cat === c.id ? "on" : ""} onClick={() => setCat(c.id)} data-testid={"fit-cat-" + c.id}>{c.name}</button>)}</nav>
        <div className="ow-grid">
          {list.map((x) => (
            <button key={x.id} type="button" className={"ow-card" + (pick === x.id ? " on" : "") + (x.locked ? " locked" : "")} onClick={() => setPick(pick === x.id ? null : x.id)} data-testid={"fit-item-" + x.id}>
              <span className="ow-ico"><ItemIcon it={x} /></span>
              <b>{x.name}</b>
              <small>{x.note || (worn(x) ? "Wearing" : owned(x) ? "In closet" : claimable(x) ? "Free claim · your metadata" : x.cr + " CR")}</small>
              {worn(x) ? <em className="t-on">ON</em> : claimable(x) ? <em className="t-free">FREE</em> : owned(x) ? <em>OWNED</em> : null}
            </button>
          ))}
        </div>
        <p className="ow-note">Wearables are the real AoA trait models, fitted to your Alien's skeleton live. Your Alien's own chain / headwear stay on until you wear a new piece.</p>
      </div>
      <footer className="ow-bar">
        <div className="ow-sel">
          <span className="sh-k">{busy ? "Fitting…" : it ? "Try-on" : "Fitting room"}</span>
          <strong>{it ? it.name : "Nothing picked"}</strong>
        </div>
        <button type="button" className="sh-pay mint" disabled={disabled || busy} onClick={act} data-testid="fit-act">{busy ? "FITTING…" : label}</button>
        <p className="sh-fine">{done || "Preview credits only · no real charges"}</p>
      </footer>
    </aside>
  );
}

// ───────────────────────── bench HUD ─────────────────────────
export function BenchHud({ world }: { world: ArcadeWorld | null }) {
  const [open, setOpen] = useState(() => new URLSearchParams(location.search).has("bench"));
  const [s, setS] = useState({ fps: 0, ms: 0, calls: 0, tris: 0, players: 1, n: 0, av: "loading" });
  useEffect(() => {
    const iv = window.setInterval(() => { const w = world; if (!w) return; setS({ ...w.stats, n: w.benchWant, av: w.avatar }); }, 500);
    return () => window.clearInterval(iv);
  }, [world]);
  const step = (d: number) => {
    if (!world) return;
    const i = BENCH_STEPS.findIndex((x) => x >= world.benchWant);
    const cur = world.benchWant === 0 ? -1 : i < 0 ? BENCH_STEPS.length - 1 : i;
    const ni = Math.max(-1, Math.min(BENCH_STEPS.length - 1, cur + d));
    world.setBench(ni < 0 ? 0 : BENCH_STEPS[ni]);
  };
  const tone = s.fps >= 50 ? "ok" : s.fps >= 30 ? "warn" : "bad";
  const tris = useMemo(() => (s.tris > 1e6 ? (s.tris / 1e6).toFixed(2) + "M" : Math.round(s.tris / 1000) + "k"), [s.tris]);
  return (
    <div className={"bench" + (open ? " open" : "")} data-testid="bench-hud" onPointerDown={(e) => e.stopPropagation()}>
      <button type="button" className={"bench-pill " + tone} onClick={() => setOpen(!open)} data-testid="bench-toggle"><i />{s.fps || "–"} FPS · {s.players}P</button>
      {open ? (
        <div className="bench-body">
          <dl>
            <div><dt>Frame</dt><dd>{s.ms} ms</dd></div>
            <div><dt>Draw calls</dt><dd>{s.calls}</dd></div>
            <div><dt>Triangles</dt><dd>{tris}</dd></div>
            <div><dt>Players</dt><dd data-testid="bench-players">{s.players}</dd></div>
          </dl>
          <div className="bench-row">
            <button type="button" onClick={() => step(-1)} aria-label="Fewer players">−</button>
            <span>{s.n} bots</span>
            <button type="button" onClick={() => step(1)} aria-label="More players">+</button>
          </div>
          <small>{s.av === "ready" ? "Same Alien rig + Armory loco for every bot" : s.av === "loading" ? "Avatar loading…" : "First-person fallback"}</small>
        </div>
      ) : null}
    </div>
  );
}

export type { ShopKind };
