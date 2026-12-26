import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { ALIEN_PIXELS } from "../art";
import { ARCADE_META } from "../arcadeMeta";
import type { GameId } from "../game/engine.mjs";
import { BE_FIRST, BOARD_TABS, floorBoard, gameBoard, type Me } from "./boards";
import { Wanderers } from "./wanderers";
import { Backyard } from "./backyard";
import { Shops, SHOP } from "./shops";
import { InkJob, ChairJob } from "./inkjob";
import { TraitInk, type InkReq } from "./traitInk";
import { BodyInk, type BodyState } from "./bodyInk";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { AlienBody, AVATAR_URL, Crowd, LEO, angDamp, damp, loadAvatarBase, loadMml, wearPart, BENCH_STEPS } from "./alien";
export { BENCH_STEPS };
import { RemotePlayers, type RemotePose } from "./remotes";
export type ShopKind = "ink" | "fit";
export type ShopFocus = "full" | "chest" | "face" | "arm" | "neck" | "head" | "body";

export type Target =
  | { kind: "cabinet"; id: GameId; label: string }
  | { kind: "desk"; label: string }
  | { kind: "card"; label: string }
  | { kind: "board"; label: string }
  | { kind: "change"; label: string }
  | { kind: "secret"; label: string }
  | { kind: "prizes"; label: string }
  | { kind: "ink"; label: string }
  | { kind: "fit"; label: string };

type Hot = { target: Target; at: THREE.Vector3; r: number };
type Box = { x0: number; x1: number; z0: number; z1: number };
type Coin = { g: THREE.Group; got: boolean; base: number; id: number };

export type WorldOpts = {
  onNear: (t: Target | null) => void;
  onPickup: (found: number, total: number) => void;
  onEntered: () => void;
  onZone: (z: string) => void;
  /** Called at the end of every simulated frame with the final pose (after clamps). */
  onFrame?: () => void;
  me: () => { me: Me; tickets: number };
  motion: () => boolean;
};

const EYE = 1.6;
const PINK = "#ff148c";
const GREEN = "#146e46";
const PALE = "#ffd2e6";
const GOLD = "#ffc356";
const PX = '"Press Start 2P", monospace';

function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, pixel = true) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  draw(g);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  if (pixel) {
    t.magFilter = THREE.NearestFilter;
    t.minFilter = THREE.LinearMipMapLinearFilter;
  }
  t.anisotropy = 4;
  return { t, c, g };
}

function fitText(g: CanvasRenderingContext2D, text: string, max: number, size: number) {
  let s = size;
  g.font = `${s}px ${PX}`;
  while (s > 6 && g.measureText(text).width > max) {
    s -= 1;
    g.font = `${s}px ${PX}`;
  }
  return s;
}

/** A glowing neon word on a transparent plane. */
function neon(text: string, color: string, w: number, h: number, size = 64) {
  const { t } = canvasTex(1024, Math.round((1024 * h) / w), (g) => {
    const H = g.canvas.height;
    const s = fitText(g, text, 940, size);
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = `${s}px ${PX}`;
    for (const [blur, alpha] of [[40, 0.9], [18, 1], [4, 1]] as const) {
      g.shadowColor = color;
      g.shadowBlur = blur;
      g.globalAlpha = alpha;
      g.fillStyle = blur === 4 ? "#fff6fb" : color;
      g.fillText(text, 512, H / 2);
    }
  }, false);
  const m = new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  return new THREE.Mesh(new THREE.PlaneGeometry(w, h), m);
}

function alienSprite() {
  const c = document.createElement("canvas");
  c.width = 10;
  c.height = 10;
  const g = c.getContext("2d")!;
  for (const p of ALIEN_PIXELS) {
    g.fillStyle = p.c;
    g.fillRect(p.x, p.y, 1, 1);
  }
  return c;
}

const CAB_COLORS: Record<string, string> = {};

export class ArcadeWorld {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: THREE.PerspectiveCamera;
  host: HTMLElement;
  opts: WorldOpts;
  pos = new THREE.Vector3(0, EYE, 10.5);
  yaw = 0;
  pitch = 0.12;
  keys = new Set<string>();
  stick = { x: 0, y: 0 };
  running = false;
  paused = false;
  raf = 0;
  last = 0;
  lastFrame = 0;
  time = 0;
  boxes: Box[] = [];
  hots: Hot[] = [];
  near: Target | null = null;
  coins: Coin[] = [];
  doors: THREE.Mesh[] = [];
  screens: { id: GameId; tex: THREE.CanvasTexture; g: CanvasRenderingContext2D; at: THREE.Vector3 }[] = [];
  board!: { tex: THREE.CanvasTexture; g: CanvasRenderingContext2D; tab: number; next: number };
  flicker: THREE.Mesh[] = [];
  pulse: { m: THREE.Mesh; k: number }[] = [];
  /** cabinet attract lights + credit-accepted flash */
  cabLights: { id: GameId; light: THREE.PointLight; at: THREE.Vector3; flash: number }[] = [];
  cabFlash(id: GameId) {
    for (const c of this.cabLights) if (c.id === id) c.flash = 1;
  }
  secretLight!: THREE.PointLight;
  /** Collision slabs that seal the Signal Room lasers until Mint Pass. */
  laserGate: Box[] = [];
  mintPassOk = false;
  setMintPass(ok: boolean) {
    this.mintPassOk = ok;
  }
  intro: { t: number; from: THREE.Vector3; to: THREE.Vector3; yaw0: number; p0: number } | null = null;
  entered = false;
  bob = 0;
  zone = "";
  sprite = alienSprite();
  coinTex: Record<string, THREE.Texture> = {};
  wanderers: Wanderers | null = null;
  backyard: Backyard | null = null;
  shops = new Shops();

  constructor(host: HTMLElement, opts: WorldOpts) {
    this.host = host;
    this.opts = opts;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance", preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(this.renderer.domElement);
    this.renderer.domElement.className = "walk-canvas";
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.05, 120);
    this.scene.background = new THREE.Color("#05040a");
    this.scene.fog = new THREE.Fog("#07050d", 16, 58);
    const loader = new THREE.TextureLoader();
    for (const k of ["gold", "gold_back"]) {
      const t = loader.load(`/coins/coin_${k}.png`);
      t.colorSpace = THREE.SRGBColorSpace;
      this.coinTex[k] = t;
    }
    this.build();
    this.resize();
    this.hookPose();
    const q = new URLSearchParams(location.search);
    this.fp = q.get("fp") === "1";
    const bn = parseInt(q.get("bench") || "", 10);
    if (bn > 0) this.benchWant = Math.min(64, bn);
    if (!this.fp) void this.initAvatar();
  }

  /* ------------------------------------------------- third-person Alien (Armory loco) */
  fp = false;
  player: AlienBody | null = null;
  proto: AlienBody | null = null;
  ink: TraitInk | null = null;
  /** BODY INK: the full-body bodysuit slot (independent of chest + face) */
  bodyInk: BodyInk | null = null;
  /** FULL FACE / HEAD ink layer (independent of the single face tat, chest and body) */
  fullFaceInk: BodyInk | null = null;
  onBody: ((s: BodyState) => void) | null = null;
  onFullFace: ((s: BodyState) => void) | null = null;
  /** shop showcase: slow turntable around the Alien while Body Ink loads / locks, pauses while the user orbits */
  showIdle = 99;
  crowd: Crowd | null = null;
  remotes: RemotePlayers | null = null;
  remoteWant: RemotePose[] = [];

  /** Multiplayer: latest poses of the other real players in this instance. */
  setRemotePlayers(peers: RemotePose[]) {
    this.remoteWant = peers;
    if (!this.proto) return;
    if (!this.remotes) this.remotes = new RemotePlayers(this.scene, this.proto);
    this.remotes.sync(peers, (x, z) => this.ground(x, z));
  }
  benchWant = 0;
  avatar: "loading" | "ready" | "failed" | "off" = "loading";
  vel = new THREE.Vector3();
  camCur = 0;
  camShopYaw = 0;
  camShopPitch = -0.05;
  shop: { kind: ShopKind; focus: ShopFocus; right: number; bottom: number } | null = null;
  auto: { x: number; z: number; face: number } | null = null;
  parts = new Map<string, THREE.Object3D>();
  stats = { fps: 0, ms: 0, calls: 0, tris: 0, players: 1 };
  private fpsAcc = { n: 0, t: 0, ms: 0 };
  get tp() { return !this.fp && this.avatar === "ready" && !!this.player; }

  /** ABDUCTION INK getting-inked sequence (null when idle) */
  inkJob: InkJob | null = null;
  chairJob: ChairJob | null = null;
  noClip = false;
  onInk: ((label: string, busy: boolean) => void) | null = null;
  inkLoading = false;
  get inkBusy() { return !!this.inkJob || !!this.chairJob || this.inkLoading; }
  /** load the approved trait GLB hidden, then run the getting-inked ritual over its chest / face pieces */
  /** full-face (sit) or full-body (chair reclines into a bed) sitting; the trait is already previewed on the Alien */
  getInkedChair(bed: boolean) {
    if (!this.shop || this.shop.kind !== "ink" || !this.player || this.inkBusy) return false;
    const trait = bed ? this.bodyInk : this.fullFaceInk;
    this.chairJob = new ChairJob(this, bed, trait);
    return true;
  }

  async getInked(reqs: InkReq[]) {
    if (!this.shop || this.shop.kind !== "ink" || !this.player || !this.ink || this.inkBusy || !reqs.length) return false;
    this.inkLoading = true; this.onInk?.("MIXING INK", true);
    const ink = this.ink;
    try {
      const oks = await Promise.all(reqs.map((r) => ink.set(r.slot, { logo: r.logo, finish: r.finish }, true)));
      if (oks.some((x) => !x) || this.ink !== ink || !this.shop) { for (const r of reqs) ink.reveal(r.slot, 2); return false; }
      this.inkJob = new InkJob(this, reqs.map((r) => ({ slot: r.slot, finish: r.finish })));
      this.onInk?.("", true); return true;
    } finally { this.inkLoading = false; if (!this.inkJob) this.onInk?.("", false); }
  }

  /* ------------------------------------------------- ABDUCTION INK blacklight + bloom (shop only) */
  uvOn = false;
  uvK = 0;
  private uvLights: THREE.PointLight[] = [];
  private litCache: THREE.Light[] | null = null;
  private fx: { comp: EffectComposer; bloom: UnrealBloomPass; w: number; h: number; pr: number } | null = null;
  private fxFail = false;
  setBlacklight(on: boolean) { this.uvOn = on; }
  /** draw the frame: inside ABDUCTION INK a light bloom makes emissive inks pop; blacklight dims every light to a UV tube */
  draw(dt = 1 / 60) {
    const inShop = this.shop?.kind === "ink";
    const want = this.uvOn && inShop ? 1 : 0;
    this.uvK += (want - this.uvK) * Math.min(1, dt * 5); if (Math.abs(this.uvK - want) < 0.003) this.uvK = want;
    const k = this.uvK;
    this.ink?.setUV(k);
    this.bodyInk?.setUV(k);
    let saved: number[] | null = null;
    if (k > 0) {
      if (!this.uvLights.length) {
        for (const [c, i] of [["#7a3dff", 1], ["#5a2cff", 0.6]] as const) { const l = new THREE.PointLight(c, 0, 5, 1.2); l.userData.uvI = i; this.scene.add(l); this.uvLights.push(l); }
        this.litCache = null;
      }
      if (!this.litCache) { const L: THREE.Light[] = []; this.scene.traverse((o) => { const l = o as THREE.Light; if (l.isLight && !this.uvLights.includes(l as THREE.PointLight)) L.push(l); }); this.litCache = L; }
      const ch = this.shops.chair;
      this.uvLights[0].position.set(ch.x + 0.5, 2.4, ch.z + 1.3); this.uvLights[1].position.set(ch.x - 0.9, 1.4, ch.z + 2.2);
      for (const l of this.uvLights) l.intensity = 16 * k * (l.userData.uvI as number);
      saved = this.litCache.map((l) => l.intensity);
      for (const l of this.litCache) l.intensity *= 1 - 0.94 * k;
    } else for (const l of this.uvLights) l.intensity = 0;
    let done = false;
    if (inShop && !this.fxFail) {
      try {
        const size = this.renderer.getSize(new THREE.Vector2()), pr = Math.min(1.5, window.devicePixelRatio || 1);
        if (!this.fx) {
          const comp = new EffectComposer(this.renderer);
          comp.addPass(new RenderPass(this.scene, this.camera));
          const bloom = new UnrealBloomPass(new THREE.Vector2(size.x, size.y), 0.5, 0.45, 0.85);
          comp.addPass(bloom); comp.addPass(new OutputPass());
          this.fx = { comp, bloom, w: 0, h: 0, pr: 0 };
        }
        const F = this.fx;
        if (F.w !== size.x || F.h !== size.y || F.pr !== pr) { F.comp.setPixelRatio(pr); F.comp.setSize(size.x, size.y); F.w = size.x; F.h = size.y; F.pr = pr; }
        F.bloom.strength = 0.38 + 0.22 * k; F.bloom.threshold = 0.9; F.bloom.radius = 0.32;
        F.comp.render(dt); done = true;
      } catch (e) { console.warn("[walkin] bloom off", e); this.fxFail = true; }
    }
    if (!done) this.renderer.render(this.scene, this.camera);
    if (saved && this.litCache) this.litCache.forEach((l, i) => { l.intensity = saved![i]; });
  }
  skipInk() { if (this.inkJob) { this.inkJob.skip(); this.endInkJob(); } if (this.chairJob) { this.chairJob.skip(); this.endChairJob(); } }
  private endChairJob() { if (this.chairJob?.done) { this.chairJob = null; this.onInk?.("", false); } }
  private endInkJob() { if (this.inkJob?.done) { this.inkJob = null; this.onInk?.("", false); } }

  alienId = 0;
  swapping = false;
  alienSeq = 0;
  onAlien: (() => void) | null = null;
  /** the Alien's real MML slots → wardrobe slots (OFFWORLD slots replace the native part while worn) */
  origParts = new Map<string, THREE.Object3D>();
  async initAvatar() { await this.setAlien(3314, true); }
  /**
   * Load a COMPLETE existing Alien exactly as Otherside / the Armory assemble it: its real MML → body GLB + eyes + chain + headwear
   * parts, each part re-bound onto the body skeleton (bindToBody). Read-only GETs from the public bucket; nothing is written.
   */
  async setAlien(id: number, first = false) {
    if (this.alienId === id && this.player) return;
    const seq = ++this.alienSeq;
    this.swapping = true;
    try {
      const mml = await loadMml(id);
      let base: THREE.Group;
      try { base = await loadAvatarBase(mml.body); } catch { if (id !== 3314) throw new Error("body"); base = await loadAvatarBase(AVATAR_URL); }
      const player = new AlienBody(base, true);
      if (!(await player.rig())) throw new Error("rig");
      const origs = new Map<string, THREE.Object3D>();
      for (const p of mml.parts) {
        const slot = p.cls === "chains" ? "chain" : p.cls === "headwear" ? "head" : p.cls === "eyes" ? "eyes" : "";
        if (!slot) continue;
        const part = await wearPart(player, p.file);
        if (part) origs.set(slot, part);
      }
      if (seq !== this.alienSeq) return;
      // crowd prototype: a clean complete Alien (body + eyes + chain), cloned before any ink / wardrobe is added
      if (!this.proto) { this.proto = new AlienBody(player.scene, false, player); }
      const old = this.player;
      if (old) { this.scene.remove(old.root); this.parts.clear(); }
      player.root.position.set(this.pos.x, this.ground(this.pos.x, this.pos.z), this.pos.z);
      player.L.face = old ? old.L.face : Math.PI + this.yaw;   // face away from the camera
      this.scene.add(player.root);
      this.player = player;
      this.origParts = origs;
      this.ink?.clear(); this.ink = new TraitInk(player, this.renderer);
      this.bodyInk?.clear(); this.bodyInk = new BodyInk(player, this.renderer, this.camera, this.scene);
      this.bodyInk.onState = (s) => this.onBody?.(s);
      this.fullFaceInk?.clear(); this.fullFaceInk = new BodyInk(player, this.renderer, this.camera, this.scene);
      this.fullFaceInk.onState = (st) => this.onFullFace?.(st);
      this.alienId = id;
      this.avatar = "ready";
      if (this.benchWant && !this.crowd) this.setBench(this.benchWant);
      if (this.remoteWant.length || this.remotes) this.setRemotePlayers(this.remoteWant);
      this.onAlien?.();
    } catch (e) {
      console.warn("[walkin] avatar unavailable", id, e);
      if (!this.player) this.avatar = "failed";
    } finally {
      if (seq === this.alienSeq) this.swapping = false;
    }
    void first;
  }

  /** ?bench=N: N extra animated Aliens (shared GPU copy) on the street + live perf stats */
  setBench(n: number) {
    this.benchWant = Math.max(0, Math.min(64, Math.round(n)));
    if (!this.proto) return;
    if (!this.crowd) this.crowd = new Crowd(this.scene, this.proto);
    this.crowd.area = { x0: -33, x1: 33, z0: 3.8, z1: 12.4 };
    this.crowd.setCount(this.benchWant);
    this.stats.players = 1 + this.benchWant;
  }

  /** wear / remove an AoA part GLB on the player (Studio bindToBody); slot = wardrobe slot */
  async wear(slot: string, file: string | null) {
    const old = this.parts.get(slot);
    if (old) { old.parent?.remove(old); this.parts.delete(slot); }
    const native = this.origParts.get(slot);
    if (native) native.visible = !file;       // a bought piece replaces the Alien's own chain / headwear while worn
    if (!file || !this.player) return true;
    const body = this.player;
    const part = await wearPart(body, file);
    if (!part) return false;
    if (body !== this.player) { part.parent?.remove(part); return false; }
    const cur = this.parts.get(slot);
    if (cur) cur.parent?.remove(cur);
    this.parts.set(slot, part);
    return true;
  }

  /** open a shop: walk the Alien onto the scanner pad, face the door, mirror camera frames it */
  enterShop(kind: ShopKind, focus: ShopFocus = "full", right = 0, bottom = 0) {
    const at = this.shops.spots[kind];
    if (!this.shop) { this.camShopYaw = 0; this.camShopPitch = -0.05; }
    this.shop = { kind, focus, right, bottom };
    this.shops.setShopOpen(true);
    this.keys.clear(); this.stick.x = this.stick.y = 0;
    if (this.tp) this.auto = { x: at.x, z: at.z + 0.02, face: 0 };
    else { this.pos.x = at.x; this.pos.z = at.z + 1.6; this.yaw = 0; }
  }
  setShopView(focus: ShopFocus, right: number, bottom: number) { if (this.shop) Object.assign(this.shop, { focus, right, bottom }); }
  leaveShop() {
    if (!this.shop) return;
    this.skipInk();
    this.shop = null; this.auto = null;
    this.shops.setShopOpen(false);
    this.camera.clearViewOffset();
    this.yaw = Math.PI; this.pitch = 0.05;   // camera behind the Alien, looking out to the street
    if (this.player) this.player.L.face = 0;
  }
  orbit(dx: number, dy: number) {
    this.showIdle = 0;
    this.camShopYaw -= dx * 0.006;
    this.camShopPitch = Math.max(-0.5, Math.min(0.35, this.camShopPitch - dy * 0.004));
  }
  /** floor height under a point (sidewalk is a 0.1 m kerb) */
  ground(x: number, z: number) { return z > 0.32 && z < 6 && Math.abs(x) < 36 ? 0.1 : 0; }

  /** Fire onFrame when pose is written directly (teleports, intro, step). */
  hookPose() {
    const vec = this.pos;
    let x = vec.x;
    let y = vec.y;
    let z = vec.z;
    const poke = () => this.opts.onFrame?.();
    Object.defineProperty(vec, "x", { get: () => x, set: (v: number) => { x = v; poke(); }, enumerable: true, configurable: true });
    Object.defineProperty(vec, "y", { get: () => y, set: (v: number) => { y = v; poke(); }, enumerable: true, configurable: true });
    Object.defineProperty(vec, "z", { get: () => z, set: (v: number) => { z = v; poke(); }, enumerable: true, configurable: true });
  }

  /* ------------------------------------------------------------ world */
  build() {
    const S = this.scene;
    S.add(new THREE.AmbientLight("#6a5a8a", 0.55));
    S.add(new THREE.HemisphereLight("#7a4a9a", "#0a0a14", 0.5));

    this.buildStreet();
    this.buildRoom();
    this.buildCabinets();
    this.buildBoard();
    this.buildDesk();
    this.buildKiosk();
    this.buildChange();
    this.buildPrizes();
    this.buildSecret();
    this.buildCoins();
    this.shops.build(S, (x0, x1, z0, z1) => this.addBox(x0, x1, z0, z1));
    for (const h of this.shops.hots) this.hots.push(h);
    this.buildWanderers();
    this.backyard = new Backyard(this.scene);
    this.backyard.build();
  }

  /** Floor presence — left empty until character art was approved. */
  buildWanderers() {
    this.wanderers = new Wanderers(this.scene);
    void this.wanderers.load();
  }

  /** bumps whenever the static obstacles change, so the Unknowns' nav grid is rebuilt */
  boxVer = 0;
  /**
   * Two mystery buildings beside the arcade (Nov 11 2026): covered facade, scaffolding, barriers, cones and a lit
   * "UNDER CONSTRUCTION / OPENING SOON" sign. Low-poly, shared materials, instanced poles and cones, no lights, no audio.
   * Collision covers the building, scaffold and barrier line so the player and the Unknowns can't walk through.
   */
  buildConstructionSites(S: THREE.Scene) {
    const tarpTex = canvasTex(256, 256, (g) => {
      g.fillStyle = "#1b2430";
      g.fillRect(0, 0, 256, 256);
      g.strokeStyle = "rgba(160,190,220,0.10)";
      g.lineWidth = 1;
      for (let i = 0; i < 256; i += 8) {
        g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 256); g.stroke();
        g.beginPath(); g.moveTo(0, i); g.lineTo(256, i); g.stroke();
      }
      g.fillStyle = "rgba(255,255,255,0.05)";
      for (let k = 0; k < 6; k += 1) g.fillRect(0, k * 44 + 10, 256, 3);
    }).t;
    tarpTex.wrapS = tarpTex.wrapT = THREE.RepeatWrapping;
    tarpTex.repeat.set(2, 2);
    const tarp = new THREE.MeshLambertMaterial({ map: tarpTex, emissive: new THREE.Color("#0b1220"), emissiveIntensity: 0.6 });
    const shell = new THREE.MeshLambertMaterial({ color: "#14101c" });
    const steel = new THREE.MeshLambertMaterial({ color: "#8a8f9a", emissive: new THREE.Color("#1a1a22") });
    const plank = new THREE.MeshLambertMaterial({ color: "#5a4632" });
    const stripeTex = canvasTex(128, 32, (g) => {
      for (let x = -32; x < 160; x += 32) {
        g.fillStyle = "#ff8a1a";
        g.beginPath(); g.moveTo(x, 32); g.lineTo(x + 16, 0); g.lineTo(x + 32, 0); g.lineTo(x + 16, 32); g.fill();
        g.fillStyle = "#f6f2f8";
        g.beginPath(); g.moveTo(x + 16, 32); g.lineTo(x + 32, 0); g.lineTo(x + 48, 0); g.lineTo(x + 32, 32); g.fill();
      }
    }).t;
    const stripe = new THREE.MeshLambertMaterial({ map: stripeTex, emissive: new THREE.Color("#ffffff"), emissiveMap: stripeTex, emissiveIntensity: 0.35 });
    const coneMat = new THREE.MeshLambertMaterial({ color: "#ff6a00", emissive: new THREE.Color("#3a1200") });
    const lampMat = new THREE.MeshBasicMaterial({ color: "#ffb02e", transparent: true });
    const poleGeo = new THREE.BoxGeometry(0.08, 1, 0.08);
    const coneGeo = new THREE.ConeGeometry(0.22, 0.6, 8);
    const W0 = 14.1, W1 = 23.4; // building x range (mirrored on the left): right up against the arcade walls (x ±14)
    const width = W1 - W0, mid = (W0 + W1) / 2;
    const poles: THREE.Matrix4[] = [];
    const cones: THREE.Matrix4[] = [];
    const m4 = (x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, rz = 0) => {
      const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), rz), new THREE.Vector3(sx, sy, sz));
      return m;
    };
    for (const side of [-1, 1]) {
      const cx = side * mid;
      // building block + covered facade
      const body = new THREE.Mesh(new THREE.BoxGeometry(width, 8.2, 6), shell);
      body.position.set(cx, 4.1, -2.8);
      const cover = new THREE.Mesh(new THREE.BoxGeometry(width - 0.2, 7.6, 0.08), tarp);
      cover.position.set(cx, 3.9, 0.25);
      // scaffold decks (planks) at 2 levels
      for (const y of [2.6, 5.2]) {
        const deck = new THREE.Mesh(new THREE.BoxGeometry(width - 0.3, 0.08, 0.9), plank);
        deck.position.set(cx, y, 0.85);
        S.add(deck);
      }
      S.add(body, cover);
      // scaffold uprights, rails and braces (instanced below)
      for (let x = W0 + 0.2; x <= W1 - 0.1; x += (width - 0.3) / 4) {
        const px = side * x;
        for (const z of [0.42, 1.28]) poles.push(m4(px, 3.9, z, 1, 7.8, 1));
      }
      for (const y of [1.3, 2.6, 3.9, 5.2, 6.5, 7.7]) poles.push(m4(cx, y, 1.28, 1, width - 0.3, 1, Math.PI / 2));
      for (let i = 0; i < 4; i += 1) {
        const x = side * (W0 + 0.2 + ((i + 0.5) * (width - 0.3)) / 4);
        poles.push(m4(x, 1.95, 1.3, 1, 2.9, 1, (i % 2 ? 1 : -1) * 0.78));
        poles.push(m4(x, 4.55, 1.3, 1, 2.9, 1, (i % 2 ? -1 : 1) * 0.78));
      }
      // barrier line on the sidewalk + cones
      for (let i = 0; i < 4; i += 1) {
        const bx = side * (W0 + 1.1 + i * ((width - 2.2) / 3));
        const b = new THREE.Mesh(new THREE.BoxGeometry((width - 2.2) / 3 - 0.2, 0.32, 0.08), stripe);
        b.position.set(bx, 0.85, 3.0);
        S.add(b);
        for (const lx of [-1, 1]) poles.push(m4(bx + lx * ((width - 2.2) / 6 - 0.15), 0.5, 3.0, 1, 1, 1));
        cones.push(m4(bx + side * 0.6, 0.3, 3.45));
      }
      cones.push(m4(side * (W0 + 0.1), 0.3, 3.45), m4(side * (W1 - 0.2), 0.3, 3.45));
      // amber work lamps on the barrier ends (emissive only, no lights)
      for (const lx of [W0 + 0.4, W1 - 0.4]) {
        const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.1, 6, 4), lampMat);
        lamp.position.set(side * lx, 1.12, 3.0);
        S.add(lamp);
        this.flicker.push(lamp);
      }
      // lit sign: no hint of what's coming
      const panel = new THREE.Mesh(new THREE.BoxGeometry(width - 1.4, 2.0, 0.12), new THREE.MeshLambertMaterial({ color: "#0d0a14" }));
      panel.position.set(cx, 6.4, 1.45);
      const s1 = neon("UNDER CONSTRUCTION", GOLD, width - 1.8, 0.85, 80);
      s1.position.set(cx, 6.8, 1.53);
      const s2 = neon("OPENING SOON", side < 0 ? PINK : "#7dffc3", width - 3, 0.75, 80);
      s2.position.set(cx, 5.95, 1.53);
      S.add(panel, s1, s2);
      this.flicker.push(s2);
      // collision: building + scaffold + barrier line (player and Unknowns)
      const xa = side * 14, xb = side * 24;
      this.addBox(xa, xb, -6, 3.25);
    }
    const poleMesh = new THREE.InstancedMesh(poleGeo, steel, poles.length);
    poles.forEach((m, i) => poleMesh.setMatrixAt(i, m));
    const coneMesh = new THREE.InstancedMesh(coneGeo, coneMat, cones.length);
    cones.forEach((m, i) => coneMesh.setMatrixAt(i, m));
    S.add(poleMesh, coneMesh);
  }

  addBox(x0: number, x1: number, z0: number, z1: number) {
    this.boxVer += 1;
    this.boxes.push({ x0: Math.min(x0, x1), x1: Math.max(x0, x1), z0: Math.min(z0, z1), z1: Math.max(z0, z1) });
  }

  /** street ends past the shops: bollards + barrier (visible edge, so the bound is never an invisible wall) and lamp posts */
  buildStreetEnds(S: THREE.Scene) {
    const poleM = new THREE.MeshLambertMaterial({ color: "#2a2633" });
    const bulbM = new THREE.MeshBasicMaterial({ color: "#ffe9b8" });
    const pool = canvasTex(128, 128, (g) => { const gr = g.createRadialGradient(64, 64, 2, 64, 64, 64); gr.addColorStop(0, "rgba(255,217,160,.55)"); gr.addColorStop(1, "rgba(255,217,160,0)"); g.fillStyle = gr; g.fillRect(0, 0, 128, 128); }, false).t;
    for (const x of [-21, 21, -31, 31]) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 5), poleM); pole.position.set(x, 2.5, 6.4);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.25), bulbM); bulb.position.set(x, 5, 6.4);
      const pl = new THREE.Mesh(new THREE.PlaneGeometry(7, 7), new THREE.MeshBasicMaterial({ map: pool, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
      pl.rotation.x = -Math.PI / 2; pl.position.set(x, 0.11, 6.4); S.add(pole, bulb, pl);
    }
    const stripe = canvasTex(256, 32, (g) => { for (let i = 0; i < 16; i++) { g.fillStyle = i % 2 ? "#f2f2f2" : "#e2362f"; g.beginPath(); g.moveTo(i * 16, 32); g.lineTo(i * 16 + 16, 0); g.lineTo(i * 16 + 32, 0); g.lineTo(i * 16 + 16, 32); g.fill(); } }, false).t;
    for (const side of [-1, 1]) {
      const x = side * 35.0;
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.28, 13), new THREE.MeshLambertMaterial({ map: stripe, emissive: new THREE.Color("#3a1010") }));
      bar.position.set(x, 0.95, 6.7); S.add(bar);
      for (let z = 0.8; z <= 12.8; z += 1.5) { const b = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 1, 10), poleM); b.position.set(x, 0.5, z); S.add(b); const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.06, 10), new THREE.MeshBasicMaterial({ color: "#ffb347" })); cap.position.set(x, 1.02, z); S.add(cap); }
    }
  }

  buildStreet() {
    const S = this.scene;
    // night sky stars
    const n = 500;
    const pts = new Float32Array(n * 3);
    for (let i = 0; i < n; i += 1) {
      const a = Math.random() * Math.PI * 2;
      const e = Math.random() * 0.9 + 0.08;
      pts.set([Math.cos(a) * 80 * Math.cos(e), 80 * Math.sin(e), 30 + Math.sin(a) * 80 * Math.cos(e)], i * 3);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute("position", new THREE.BufferAttribute(pts, 3));
    S.add(new THREE.Points(sg, new THREE.PointsMaterial({ color: "#f6f2f8", size: 0.35, fog: false })));
    // asphalt + sidewalk
    const asphalt = canvasTex(256, 256, (g) => {
      g.fillStyle = "#0c0b12";
      g.fillRect(0, 0, 256, 256);
      for (let i = 0; i < 900; i += 1) {
        g.fillStyle = `rgba(${120 + Math.random() * 60},${110},${140},${Math.random() * 0.18})`;
        g.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
      }
    }).t;
    asphalt.wrapS = asphalt.wrapT = THREE.RepeatWrapping;
    asphalt.repeat.set(16, 8);
    const street = new THREE.Mesh(new THREE.PlaneGeometry(80, 40), new THREE.MeshLambertMaterial({ map: asphalt }));
    street.rotation.x = -Math.PI / 2;
    street.position.set(0, -0.02, 20);
    S.add(street);
    const walk = new THREE.Mesh(new THREE.BoxGeometry(72, 0.12, 6), new THREE.MeshLambertMaterial({ color: "#26232f" }));
    walk.position.set(0, 0.04, 3);
    S.add(walk);
    // lane dashes
    for (let x = -30; x < 30; x += 4) {
      const d = new THREE.Mesh(new THREE.PlaneGeometry(2, 0.15), new THREE.MeshBasicMaterial({ color: "#6f6a78" }));
      d.rotation.x = -Math.PI / 2;
      d.position.set(x, 0, 12);
      S.add(d);
    }
    // facade
    const facade = canvasTex(512, 256, (g) => {
      g.fillStyle = "#15111f";
      g.fillRect(0, 0, 512, 256);
      g.fillStyle = "#1d1729";
      for (let y = 0; y < 256; y += 16) for (let x = (y / 16) % 2 ? 0 : 16; x < 512; x += 32) g.fillRect(x, y, 30, 14);
    }).t;
    facade.wrapS = facade.wrapT = THREE.RepeatWrapping;
    facade.repeat.set(3, 2);
    const fm = new THREE.MeshLambertMaterial({ map: facade, emissive: new THREE.Color("#ffffff"), emissiveMap: facade, emissiveIntensity: 0.55 });
    const wl = new THREE.Mesh(new THREE.BoxGeometry(12.6, 7, 0.4), fm);
    wl.position.set(-7.7, 3.5, 0.2);
    const wr = wl.clone();
    wr.position.x = 7.7;
    const top = new THREE.Mesh(new THREE.BoxGeometry(3, 3.6, 0.4), fm);
    top.position.set(0, 5.2, 0.2);
    S.add(wl, wr, top);
    this.addBox(-14, -1.4, -0.1, 0.45);
    this.addBox(1.4, 14, -0.1, 0.45);
    // street bounds (widened Nov 11 2026 for the two construction sites beside the arcade)
    // widened again Dec 12 2026 (preview) so the street runs past both coming-soon sites into ABDUCTION INK / OFFWORLD
    this.addBox(-35.4, 35.4, 13, 13.4);
    this.addBox(-35.4, -SHOP.x1 - 0.3, -0.1, 13.4);
    this.addBox(SHOP.x1 + 0.3, 35.4, -0.1, 13.4);
    this.buildStreetEnds(S);
    this.buildConstructionSites(S);
    // door frame neon
    const frame = new THREE.MeshBasicMaterial({ color: PINK });
    for (const [x, y, w, h] of [[-1.45, 1.5, 0.08, 3], [1.45, 1.5, 0.08, 3], [0, 3.02, 2.98, 0.08]]) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.1), frame);
      b.position.set(x, y, 0.45);
      S.add(b);
    }
    // glass doors
    const glass = new THREE.MeshPhysicalMaterial({ color: "#a8ffe0", transparent: true, opacity: 0.18, roughness: 0.05, metalness: 0.1 });
    for (const s of [-1, 1]) {
      const d = new THREE.Mesh(new THREE.BoxGeometry(1.4, 2.95, 0.05), glass);
      d.position.set(s * 0.7, 1.48, 0.2);
      d.userData.side = s;
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.6, 0.08), new THREE.MeshBasicMaterial({ color: GOLD }));
      bar.position.set(-s * 0.55, 0, 0.05);
      d.add(bar);
      this.doors.push(d);
      S.add(d);
    }
    // signs
    const sign1 = neon("THE UNKNOWNS", PINK, 9, 1.4, 90);
    sign1.position.set(0, 5.6, 0.45);
    const sign2 = neon("ARCADE", "#7dffc3", 5, 1.1, 90);
    sign2.position.set(0, 4.35, 0.45);
    const open = neon("OPEN", "#ff3a3a", 1.4, 0.5, 90);
    open.position.set(-2.15, 2.55, 0.45);
    const fp = neon("FOR AMUSEMENT ONLY", GOLD, 3.4, 0.38, 60);
    fp.position.set(0, 3.32, 0.45);
    S.add(sign1, sign2, open, fp);
    this.flicker.push(open, sign2);
    // plaques sit inward of the old window positions so they stay on-screen on Fold (folded + unfolded)
    for (const x of [-3.2, 3.2]) {
      const win = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 0.7), new THREE.MeshBasicMaterial({ color: x < 0 ? "#3a0d2a" : "#0d3a26", transparent: true, opacity: 0.9 }));
      win.position.set(x, 3.55, 0.42);
      S.add(win);
      const t = neon(x < 0 ? "6 CABINETS" : "CREDIT 25¢", x < 0 ? PINK : "#7dffc3", 2.6, 0.42, 60);
      t.position.set(x, 3.55, 0.44);
      S.add(t);
    }
    // street lamps
    for (const x of [-10, 10]) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 5), new THREE.MeshLambertMaterial({ color: "#2a2633" }));
      pole.position.set(x, 2.5, 6);
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.25), new THREE.MeshBasicMaterial({ color: "#ffe9b8" }));
      bulb.position.set(x, 5, 6);
      const l = new THREE.PointLight("#ffd9a0", 6, 12, 1.6);
      l.position.set(x, 4.8, 6);
      S.add(pole, bulb, l);
    }
    for (const [x, c] of [[-6.5, PINK], [6.5, "#7dffc3"]] as const) {
      const wash = new THREE.PointLight(c, 8, 9, 1.4);
      wash.position.set(x, 4.5, 3.2);
      S.add(wash);
    }
    // neon outline along the roof line
    const roof = new THREE.Mesh(new THREE.BoxGeometry(28, 0.08, 0.08), new THREE.MeshBasicMaterial({ color: PINK }));
    roof.position.set(0, 6.95, 0.45);
    const base = new THREE.Mesh(new THREE.BoxGeometry(28, 0.06, 0.06), new THREE.MeshBasicMaterial({ color: "#7dffc3" }));
    base.position.set(0, 3.4, 0.45);
    S.add(roof, base);
    const entry = new THREE.PointLight(PINK, 10, 10, 1.4);
    entry.position.set(0, 3.5, 2.5);
    S.add(entry);
    // welcome mat
    const mat = canvasTex(256, 128, (g) => {
      g.fillStyle = "#2a0a1c";
      g.fillRect(0, 0, 256, 128);
      g.strokeStyle = PINK;
      g.lineWidth = 6;
      g.strokeRect(6, 6, 244, 116);
      g.fillStyle = PALE;
      g.textAlign = "center";
      g.font = `18px ${PX}`;
      g.fillText("INSERT", 128, 56);
      g.fillText("YOURSELF", 128, 86);
    }).t;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.2), new THREE.MeshLambertMaterial({ map: mat }));
    m.rotation.x = -Math.PI / 2;
    m.position.set(0, 0.115, 1.6);
    S.add(m);
  }

  buildRoom() {
    const S = this.scene;
    // carpet
    const carpet = canvasTex(256, 256, (g) => {
      g.fillStyle = "#0b0716";
      g.fillRect(0, 0, 256, 256);
      const cols = [PINK, "#7dffc3", GOLD, "#4ad8ff", "#c9b6ff"];
      let seed = 7;
      const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      for (let i = 0; i < 70; i += 1) {
        g.strokeStyle = cols[i % cols.length];
        g.lineWidth = 3;
        const x = r() * 256;
        const y = r() * 256;
        const k = i % 4;
        g.beginPath();
        if (k === 0) {
          g.moveTo(x, y);
          g.quadraticCurveTo(x + 10, y - 14, x + 20, y);
          g.quadraticCurveTo(x + 30, y + 14, x + 40, y);
        } else if (k === 1) g.arc(x, y, 6 + r() * 6, 0, Math.PI * 2);
        else if (k === 2) {
          g.moveTo(x, y - 7);
          g.lineTo(x + 7, y + 6);
          g.lineTo(x - 7, y + 6);
          g.closePath();
        } else {
          g.moveTo(x - 6, y);
          g.lineTo(x + 6, y);
          g.moveTo(x, y - 6);
          g.lineTo(x, y + 6);
        }
        g.stroke();
      }
    }, false).t;
    carpet.wrapS = carpet.wrapT = THREE.RepeatWrapping;
    carpet.repeat.set(7, 9);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(18.6, 22), new THREE.MeshLambertMaterial({ map: carpet }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, 0, -11);
    S.add(floor);
    // ceiling
    const ceil = new THREE.Mesh(new THREE.PlaneGeometry(18.6, 22), new THREE.MeshLambertMaterial({ color: "#0a0812" }));
    ceil.rotation.x = Math.PI / 2;
    ceil.position.set(0, 4.4, -11);
    S.add(ceil);
    for (let z = -3; z > -21; z -= 4.5) {
      for (const x of [-5, 0, 5]) {
        const p = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.25), new THREE.MeshBasicMaterial({ color: "#c9b6ff" }));
        p.rotation.x = Math.PI / 2;
        p.position.set(x, 4.38, z);
        S.add(p);
      }
    }
    // walls
    const wt = canvasTex(256, 256, (g) => {
      g.fillStyle = "#120d1d";
      g.fillRect(0, 0, 256, 256);
      g.strokeStyle = "rgba(255,20,140,0.10)";
      g.lineWidth = 2;
      for (let i = -256; i < 256; i += 32) {
        g.beginPath();
        g.moveTo(i, 256);
        g.lineTo(i + 256, 0);
        g.stroke();
      }
    }).t;
    wt.wrapS = wt.wrapT = THREE.RepeatWrapping;
    wt.repeat.set(6, 1.5);
    const wm = new THREE.MeshLambertMaterial({ map: wt });
    const wall = (w: number, x: number, z: number, ry: number) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, 4.4), wm);
      m.position.set(x, 2.2, z);
      m.rotation.y = ry;
      S.add(m);
    };
    wall(22, -9.3, -11, Math.PI / 2);
    wall(22, 9.3, -11, -Math.PI / 2);
    // back wall with two windows out back (x -9.0..-5.8 and 2.3..5.4, sill 0.9, head 3.6)
    const seg = (x0: number, x1: number, y0: number, y1: number) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, y1 - y0), wm);
      m.position.set((x0 + x1) / 2, (y0 + y1) / 2, -22);
      S.add(m);
    };
    seg(-9.3, -9.0, 0, 4.4);
    seg(-5.8, 2.3, 0, 4.4);
    seg(5.4, 5.8, 0, 4.4);
    for (const [x0, x1] of [[-9.0, -5.8], [2.3, 5.4]] as const) {
      seg(x0, x1, 0, 0.9);
      seg(x0, x1, 3.6, 4.4);
      const glass = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, 2.7), new THREE.MeshBasicMaterial({ color: "#6fd8ff", transparent: true, opacity: 0.06, depthWrite: false }));
      glass.position.set((x0 + x1) / 2, 2.25, -22.02);
      S.add(glass);
      const fm = new THREE.MeshBasicMaterial({ color: "#7dffc3" });
      for (const [w, h, x, y] of [[x1 - x0 + 0.1, 0.06, (x0 + x1) / 2, 0.9], [x1 - x0 + 0.1, 0.06, (x0 + x1) / 2, 3.6], [0.06, 2.7, x0, 2.25], [0.06, 2.7, x1, 2.25], [0.04, 2.7, (x0 + x1) / 2, 2.25]] as const) {
        const f = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.06), fm);
        f.position.set(x, y, -21.98);
        S.add(f);
      }
    }
    wall(1, 8.8, -22, 0);
    wall(7.9, -5.35, -0.02, Math.PI);
    wall(7.9, 5.35, -0.02, Math.PI);
    this.addBox(-9.6, -9.25, -22.4, 0);
    this.addBox(9.25, 9.6, -22.4, 0);
    this.addBox(-9.6, 5.8, -22.4, -22.0);
    this.addBox(8.3, 9.6, -22.4, -22.0);
    // neon wall strips
    const strip = (color: string, y: number) => {
      const m = new THREE.MeshBasicMaterial({ color });
      for (const x of [-9.25, 9.25]) {
        const b = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.05, 22), m);
        b.position.set(x, y, -11);
        S.add(b);
      }
      const b = new THREE.Mesh(new THREE.BoxGeometry(15, 0.05, 0.04), m);
      b.position.set(-1.8, y, -21.97);
      S.add(b);
    };
    strip(PINK, 3.7);
    strip("#7dffc3", 0.12);
    // big wall signs
    const l1 = neon("INSERT COIN", PINK, 6, 0.8, 80);
    l1.position.set(-9.22, 3.1, -9);
    l1.rotation.y = Math.PI / 2;
    const r1 = neon("SIGNAL ZONE", "#7dffc3", 6, 0.8, 80);
    r1.position.set(9.22, 3.1, -9);
    r1.rotation.y = -Math.PI / 2;
    S.add(l1, r1);
    this.flicker.push(r1);
    // interior lights
    for (const [x, z, c, i] of [[0, -4, "#ff63b5", 8], [0, -12, "#9a7dff", 10], [0, -19, "#ff148c", 8]] as const) {
      const l = new THREE.PointLight(c, i, 14, 1.3);
      l.position.set(x, 3.6, z);
      S.add(l);
    }
    // floor guide arrows (glow) into the room
    for (let z = -1.5; z > -5.5; z -= 1.3) {
      const a = neon("▼", PINK, 0.6, 0.6, 200);
      a.rotation.x = -Math.PI / 2;
      a.rotation.z = Math.PI;
      a.position.set(0, 0.02, z);
      S.add(a);
      this.pulse.push({ m: a, k: z });
    }
  }

  /** Cabinet slots: collision, hotspot, attract light + live screen are set up now; the approved
   *  GLB body (public/cabinets/aoa_cabinets_v3.glb) is attached when it loads. Procedural body is the
   *  fallback only if the GLB fails. */
  cabSlots: { id: string; G: THREE.Group; scr: ReturnType<typeof canvasTex>; box: Box | null; decor: boolean }[] = [];
  /** "loading" → "glb" (approved cabinets) or "procedural" (GLB failed → old boxes) */
  cabState: "loading" | "glb" | "procedural" = "loading";
  cabReady: Promise<void> = Promise.resolve();

  buildCabinets() {
    const layout: { id: GameId; x: number; z: number; ry: number }[] = [
      { id: "stack", x: -8.35, z: -7.2, ry: Math.PI / 2 },
      { id: "pilot", x: -8.35, z: -11.2, ry: Math.PI / 2 },
      { id: "orbit", x: 8.35, z: -7.2, ry: -Math.PI / 2 },
      { id: "beam", x: 8.35, z: -11.2, ry: -Math.PI / 2 },
      { id: "flip", x: 0, z: -15.2, ry: 0 },
    ];
    for (const L of layout) this.cabinet(L.id, L.x, L.z, L.ry);
    // The Unknowns house cabinet: decor (not a game) on the left wall, continuing the 4 m row.
    // Back floor, clear of the aisle, the coin at (-8.6,-13.5) and the leaderboard sightline.
    this.cabinet("unknowns" as GameId, -8.35, -15.2, Math.PI / 2, true);
    // featured platform under Gravity Flip
    const plat = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.7, 0.14, 40), new THREE.MeshLambertMaterial({ color: "#1a1430" }));
    plat.position.set(0, 0.07, -15.4);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.65, 0.035, 8, 64), new THREE.MeshBasicMaterial({ color: "#4ad8ff" }));
    ring.rotation.x = Math.PI / 2;
    ring.position.set(0, 0.15, -15.4);
    this.scene.add(plat, ring);
    const feat = neon("NEW!", GOLD, 1.4, 0.5, 90);
    feat.position.set(0, 3.25, -15.5);
    this.scene.add(feat);
    this.flicker.push(feat);
    this.cabReady = this.loadCabinetGlb();
  }

  cabinet(id: GameId, x: number, z: number, ry: number, decor = false) {
    const G = new THREE.Group();
    G.name = `slot_${id}`;
    // live attract screen (160x128 logical, same as the baked still in the GLB)
    const scr = canvasTex(160, 128, (g) => {
      g.fillStyle = "#050c0c";
      g.fillRect(0, 0, 160, 128);
    });
    if (!decor) {
      const meta = ARCADE_META[id];
      CAB_COLORS[id] = meta.color;
      const glow = new THREE.PointLight(meta.color, 3.2, 3.5, 1.5);
      glow.position.set(0, 1.6, 0.8);
      G.add(glow);
      this.cabLights.push({ id, light: glow, at: new THREE.Vector3(x, 1.4, z), flash: 0 });
    }
    G.position.set(x, 0, z);
    G.rotation.y = ry;
    this.scene.add(G);
    // collision + hotspot (footprint of the approved case at 2.15 m: ~0.86 wide x 1.10 deep)
    const fx = Math.sin(ry);
    const fz = Math.cos(ry);
    const hw = Math.abs(fz) > 0.5 ? 0.6 : 0.5;
    const hd = Math.abs(fz) > 0.5 ? 0.5 : 0.6;
    this.addBox(x - hw, x + hw, z - hd, z + hd);
    const box = this.boxes[this.boxes.length - 1];
    const at = new THREE.Vector3(x + fx * 0.5, 1.4, z + fz * 0.5);
    if (!decor) this.hots.push({ target: { kind: "cabinet", id, label: `Play ${ARCADE_META[id].name}` }, at, r: 2.0 });
    this.screens.push({ id, tex: scr.t, g: scr.g, at });
    this.cabSlots.push({ id, G, scr, box, decor });
  }

  async loadCabinetGlb() {
    try {
      const gltf = await new GLTFLoader().loadAsync("/cabinets/aoa_cabinets_v3.glb");
      const mats = new Map<string, THREE.Material>();
      const conv = (m: THREE.Material): THREE.Material => {
        if (m.name === "live_screen") return m;
        const hit = mats.get(m.uuid);
        if (hit) return hit;
        const o = m as THREE.MeshStandardMaterial;
        const glowy = /Neon|Marquee|Screen|DoorLabel|DoorPrice|CoinSlot/.test(o.name);
        let out: THREE.Material;
        if (glowy) {
          const map = o.emissiveMap || o.map;
          out = new THREE.MeshBasicMaterial({ name: o.name, map, color: map ? 0xffffff : o.emissive.clone(), side: o.side });
        } else {
          out = new THREE.MeshLambertMaterial({ name: o.name, map: o.map, color: o.color.clone(), emissive: o.emissive.clone(), emissiveMap: o.emissiveMap, side: o.side });
        }
        for (const t of [o.map, o.emissiveMap]) if (t) t.anisotropy = 4;
        mats.set(m.uuid, out);
        o.dispose();
        return out;
      };
      for (const slot of this.cabSlots) {
        const node = gltf.scene.getObjectByName(`cab_${slot.id}`);
        if (!node) throw new Error(`missing cab_${slot.id}`);
        node.removeFromParent();
        node.position.set(0, 0, 0);
        node.updateMatrixWorld(true);
        // live screens: remap UVs in the cabinet's own (Blender-authored) frame, before any placement
        const screenMeshes: THREE.Mesh[] = [];
        node.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (mesh.isMesh && /_AOA_Screen$/.test((mesh.material as THREE.Material).name || "")) screenMeshes.push(mesh);
        });
        for (const sm of screenMeshes) this.liveScreen(sm, slot.scr.t);
        const bb = new THREE.Box3().setFromObject(node);
        const h = bb.max.y - bb.min.y;
        // glTF: Y up, case faces +X. Center the footprint, stand it on the floor, face +Z, scale to 2.15.
        node.position.set(-(bb.min.x + bb.max.x) / 2, -bb.min.y, -(bb.min.z + bb.max.z) / 2);
        const inner = new THREE.Group();
        inner.name = `cab_${slot.id}`;
        inner.rotation.y = -Math.PI / 2;
        inner.scale.setScalar(2.15 / h);
        inner.add(node);
        node.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.material = Array.isArray(mesh.material) ? mesh.material.map(conv) : conv(mesh.material);
          mesh.matrixAutoUpdate = false;
          mesh.updateMatrix();
        });
        slot.G.add(inner);
        inner.updateMatrixWorld(true);
        inner.traverse((o) => {
          o.matrixAutoUpdate = false;
        });
      }
      this.cabState = "glb";
    } catch (e) {
      console.warn("cabinet GLB failed, using procedural cabinets", e);
      for (const slot of this.cabSlots) {
        if (slot.decor) {
          if (slot.box) { this.boxes = this.boxes.filter((b) => b !== slot.box); this.boxVer += 1; }
          continue;
        }
        this.proceduralCabinet(slot.id as GameId, slot.G, slot.scr.t);
      }
      this.cabState = "procedural";
    }
  }

  /** Re-map the GLB screen to a planar UV over the screen opening so the live 160x128 attract canvas
   *  lands exactly where the baked still was (HOLE from cabinet_ref/v2/paint.py, Blender Y/Z). */
  liveScreen(mesh: THREE.Mesh, tex: THREE.CanvasTexture) {
    try {
      const [y0, y1, z0, z1] = [-2.23 + 0.05, 1.37 - 0.05, 8.26 + 0.05, 11.385 - 0.05];
      const geo = mesh.geometry.clone();
      const pos = geo.getAttribute("position");
      const m = mesh.matrixWorld; // cabinet root is at the origin with no parent here
      const uv = new Float32Array(pos.count * 2);
      const v = new THREE.Vector3();
      for (let i = 0; i < pos.count; i += 1) {
        v.fromBufferAttribute(pos, i).applyMatrix4(m);
        // glTF (x, y, z) = Blender (x, z, -y)
        uv[i * 2] = (-v.z - y0) / (y1 - y0);
        uv[i * 2 + 1] = (v.y - z0) / (z1 - z0);
      }
      geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      mesh.geometry = geo;
      mesh.material = new THREE.MeshBasicMaterial({ name: "live_screen", map: tex });
    } catch {
      /* keep the baked still */
    }
  }

  /** Old procedural body — fallback only when the GLB can't load. */
  proceduralCabinet(id: GameId, G: THREE.Group, scrTex: THREE.CanvasTexture) {
    const meta = ARCADE_META[id];
    const body = new THREE.MeshLambertMaterial({ color: "#121019" });
    const trim = new THREE.MeshBasicMaterial({ color: meta.color });
    const side = canvasTex(128, 256, (g) => {
      g.fillStyle = "#0e0b16";
      g.fillRect(0, 0, 128, 256);
      g.fillStyle = meta.color;
      for (let i = 0; i < 5; i += 1) g.fillRect(0, 60 + i * 22, 128, 10 - i * 1.5);
      g.fillStyle = PINK;
      g.fillRect(0, 196, 128, 6);
      g.save();
      g.translate(64, 128);
      g.rotate(-Math.PI / 2);
      g.textAlign = "center";
      g.fillStyle = "#fff";
      fitText(g, meta.name.toUpperCase(), 220, 16);
      g.fillText(meta.name.toUpperCase(), 0, -34);
      g.restore();
      g.drawImage(this.sprite, 34, 206, 60, 60);
    }).t;
    const sideM = new THREE.MeshLambertMaterial({ map: side, emissive: new THREE.Color(meta.color), emissiveIntensity: 0.06 });
    for (const s of [-1, 1]) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.06, 2.15, 0.9), [sideM, sideM, body, body, trim, body]);
      p.position.set(s * 0.52, 1.075, 0);
      G.add(p);
    }
    const lower = new THREE.Mesh(new THREE.BoxGeometry(0.98, 0.95, 0.8), body);
    lower.position.set(0, 0.475, 0.02);
    const panel = new THREE.Mesh(new THREE.BoxGeometry(0.98, 0.07, 0.42), new THREE.MeshLambertMaterial({ color: "#1b1626" }));
    panel.position.set(0, 1.0, 0.28);
    panel.rotation.x = 0.3;
    const upper = new THREE.Mesh(new THREE.BoxGeometry(0.98, 0.85, 0.55), body);
    upper.position.set(0, 1.46, -0.12);
    G.add(lower, panel, upper);
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.64), new THREE.MeshBasicMaterial({ map: scrTex }));
    screen.position.set(0, 1.48, 0.158);
    screen.rotation.x = -0.08;
    G.add(screen);
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.7, 0.02), trim);
    bezel.position.set(0, 1.48, 0.135);
    bezel.rotation.x = -0.08;
    G.add(bezel);
    const mq = canvasTex(256, 64, (g) => {
      g.fillStyle = "#1a0612";
      g.fillRect(0, 0, 256, 64);
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillStyle = meta.color;
      fitText(g, meta.name.toUpperCase(), 236, 20);
      g.fillText(meta.name.toUpperCase(), 128, 34);
    }).t;
    const marquee = new THREE.Mesh(new THREE.BoxGeometry(0.98, 0.3, 0.5), [body, body, body, body, new THREE.MeshBasicMaterial({ map: mq }), body]);
    marquee.position.set(0, 2.05, -0.05);
    G.add(marquee);
  }

  drawScreen(sc: { id: GameId; tex: THREE.CanvasTexture; g: CanvasRenderingContext2D }, t: number) {
    const g = sc.g;
    const id = sc.id;
    g.imageSmoothingEnabled = false;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = "#050c0c";
    g.fillRect(0, 0, 160, 128);
    if ((id as string) === "unknowns") {
      this.drawHouseScreen(g, t);
      sc.tex.needsUpdate = true;
      return;
    }
    const meta = ARCADE_META[id];
    g.setTransform(1, 0, 0, 1, 0, 4);
    g.fillStyle = "#07060c";
    g.fillRect(0, 0, 160, 120);
    for (let i = 0; i < 30; i += 1) {
      g.fillStyle = i % 5 ? "#3a3550" : PINK;
      g.fillRect((i * 53 + (id === "pilot" ? -t * 30 : 0)) % 160 < 0 ? ((i * 53 - t * 30) % 160) + 160 : (i * 53 + (id === "pilot" ? -t * 30 : 0)) % 160, (i * 29 + (id === "pilot" ? 0 : t * 12)) % 120, 1, 1);
    }
    const A = (cx: number, cy: number, s: number) => g.drawImage(this.sprite, Math.round(cx - s / 2), Math.round(cy - s / 2), s, s);
    if (id === "stack") {
      for (let i = 0; i < 6; i += 1) {
        g.fillStyle = i % 2 ? GREEN : "#1f9d64";
        g.fillRect(50 - i * 2 + (i % 2) * 4, 104 - i * 9, 60 - i * 2, 8);
      }
      const sx = 40 + Math.sin(t * 2.4) * 34;
      g.fillStyle = PINK;
      g.fillRect(sx, 42, 50, 8);
      A(sx + 25, 34, 12);
    } else if (id === "pilot") {
      for (let k = 0; k < 3; k += 1) {
        const gx = ((k * 60 - t * 40) % 180 + 180) % 180 - 10;
        const cy = 60 + Math.sin(k * 2 + 1) * 22;
        g.fillStyle = "#3b2a6b";
        g.fillRect(gx, 0, 12, cy - 20);
        g.fillRect(gx, cy + 20, 12, 120);
        g.fillStyle = "#c9b6ff";
        g.fillRect(gx, cy - 22, 12, 2);
        g.fillRect(gx, cy + 20, 12, 2);
      }
      A(36, 60 + Math.sin(t * 3) * 18, 12);
    } else if (id === "orbit") {
      const pl = [[50, 80, 16], [110, 40, 12]];
      for (const [px, py, r] of pl) {
        g.fillStyle = "#2b6b52";
        g.beginPath();
        g.arc(px, py, r, 0, Math.PI * 2);
        g.fill();
      }
      const a = t * 2.2;
      A(50 + Math.cos(a) * 24, 80 + Math.sin(a) * 24, 11);
    } else if (id === "beam") {
      g.fillStyle = "#3b2a6b";
      g.fillRect(64, 18, 32, 7);
      const on = Math.floor(t * 1.5) % 2 === 0;
      if (on) {
        g.fillStyle = "rgba(125,255,195,0.3)";
        g.beginPath();
        g.moveTo(76, 25);
        g.lineTo(84, 25);
        g.lineTo(96, 100);
        g.lineTo(64, 100);
        g.fill();
      }
      for (let i = 0; i < 6; i += 1) {
        const bx = ((i * 34 + t * 25) % 200) - 20;
        g.globalAlpha = i === 2 ? 1 : 0.55;
        A(bx, 100, i === 2 ? 13 : 10);
        g.globalAlpha = 1;
      }
    } else {
      g.fillStyle = "#1f1840";
      g.fillRect(0, 18, 160, 4);
      g.fillRect(0, 98, 160, 4);
      g.fillStyle = PINK;
      for (let k = 0; k < 4; k += 1) {
        const sx = ((k * 50 - t * 45) % 200 + 200) % 200 - 20;
        const top = k % 2 === 0;
        g.beginPath();
        g.moveTo(sx, top ? 22 : 98);
        g.lineTo(sx + 5, top ? 34 : 86);
        g.lineTo(sx + 10, top ? 22 : 98);
        g.fill();
      }
      const up = Math.floor(t * 1.2) % 2 === 0;
      A(36, up ? 30 : 90, 12);
    }
    g.textAlign = "center";
    g.font = `8px ${PX}`;
    g.fillStyle = meta.color;
    g.fillText(meta.name.toUpperCase(), 80, 12);
    const fl = this.cabLights.find((c) => c.id === id)?.flash || 0;
    if (fl > 0.05) {
      g.fillStyle = Math.floor(t * 10) % 2 ? GOLD : "#fff";
      g.fillText("CREDIT ACCEPTED", 80, 116);
    } else if (Math.floor(t * 2) % 2 === 0) {
      g.fillStyle = "#fff";
      g.fillText(Math.floor(t / 2) % 2 ? "25\u00a2 = 1 PLAY" : "INSERT COIN", 80, 116);
    }
    // scanlines
    g.fillStyle = "rgba(0,0,0,0.22)";
    for (let y = 0; y < 120; y += 2) g.fillRect(0, y, 160, 1);
    g.setTransform(1, 0, 0, 1, 0, 0);
    // 1px dark rim so the clamped edge never smears colour onto the bezel
    g.strokeStyle = "#050c0c";
    g.lineWidth = 2;
    g.strokeRect(0, 0, 160, 128);
    sc.tex.needsUpdate = true;
  }

  /** The Unknowns house cabinet attract loop (decor, not a game). */
  drawHouseScreen(g: CanvasRenderingContext2D, t: number) {
    const TEAL = "#00b3a6";
    for (let i = 0; i < 36; i += 1) {
      g.fillStyle = i % 6 ? "#3a3550" : PINK;
      g.fillRect((i * 53) % 160, ((i * 29 + t * 10) % 100) + 18, 1, 1);
    }
    const A = (cx: number, cy: number, s: number) => g.drawImage(this.sprite, Math.round(cx - s / 2), Math.round(cy - s / 2), s, s);
    A(80, 58 + Math.round(Math.sin(t * 2.2) * 5), 34);
    for (let k = 0; k < 3; k += 1) {
      const a = t * 1.3 + (k * Math.PI * 2) / 3;
      g.globalAlpha = 0.7;
      A(80 + Math.cos(a) * 52, 58 + Math.sin(a) * 18, 10);
      g.globalAlpha = 1;
    }
    g.textAlign = "center";
    g.font = `8px ${PX}`;
    g.fillStyle = TEAL;
    g.fillText("THE UNKNOWNS", 80, 14);
    const pitch = Math.floor(t / 2.5) % 2 === 0;
    g.fillStyle = "#fff";
    g.fillText(pitch ? "PLAY TO WIN" : "3,333 UNKNOWNS", 80, 104);
    g.fillStyle = GOLD;
    g.fillText(pitch ? "MINT PASSES" : "ARCADE", 80, 118);
    g.fillStyle = "rgba(0,0,0,0.22)";
    for (let y = 0; y < 128; y += 2) g.fillRect(0, y, 160, 1);
    g.strokeStyle = "#050c0c";
    g.lineWidth = 2;
    g.strokeRect(0, 0, 160, 128);
  }

  buildBoard() {
    const S = this.scene;
    const frame = new THREE.Mesh(new THREE.BoxGeometry(7.4, 3.3, 0.15), new THREE.MeshLambertMaterial({ color: "#0d0a14" }));
    frame.position.set(-1.8, 2.3, -21.9);
    S.add(frame);
    const b = canvasTex(1024, 448, () => undefined);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(7.1, 3.1), new THREE.MeshBasicMaterial({ map: b.t }));
    m.position.set(-1.8, 2.3, -21.81);
    S.add(m);
    const title = neon("HIGH SCORES", GOLD, 5, 0.7, 90);
    title.position.set(-1.8, 4.2, -21.8);
    S.add(title);
    const l = new THREE.PointLight(GOLD, 5, 8, 1.4);
    l.position.set(-1.8, 2.5, -19.5);
    S.add(l);
    this.board = { tex: b.t, g: b.g, tab: 0, next: 0 };
    this.hots.push({ target: { kind: "board", label: "Open the leaderboard" }, at: new THREE.Vector3(-1.8, 1.6, -21.6), r: 4.2 });
    this.drawBoard();
  }

  drawBoard() {
    const B = this.board;
    const g = B.g;
    const tab = BOARD_TABS[B.tab % BOARD_TABS.length];
    const { me, tickets } = this.opts.me();
    const rows = (tab.id === "floor" ? floorBoard(me, tickets) : gameBoard(tab.id, me)).slice(0, 7);
    g.fillStyle = "#07060c";
    g.fillRect(0, 0, 1024, 448);
    g.textBaseline = "middle";
    // tabs
    BOARD_TABS.forEach((t, i) => {
      const w = 1024 / BOARD_TABS.length;
      g.fillStyle = i === B.tab % BOARD_TABS.length ? t.color : "#1a1626";
      g.fillRect(i * w + 4, 6, w - 8, 40);
      g.fillStyle = i === B.tab % BOARD_TABS.length ? "#07060c" : "#8d8796";
      g.textAlign = "center";
      fitText(g, t.name.toUpperCase(), w - 20, 14);
      g.fillText(t.name.toUpperCase(), i * w + w / 2, 27);
    });
    rows.forEach((r, i) => {
      const y = 76 + i * 50;
      g.fillStyle = r.you ? "rgba(255,20,140,0.25)" : i % 2 ? "#0e0b16" : "#120e1c";
      g.fillRect(16, y - 22, 992, 44);
      g.textAlign = "left";
      g.font = `22px ${PX}`;
      g.fillStyle = i === 0 ? GOLD : i === 1 ? "#f8f5e9" : i === 2 ? "#e39b5b" : "#c9c3d4";
      g.fillText(String(r.rank).padStart(2, "0"), 30, y);
      g.fillStyle = r.you ? PINK : "#f6f2f8";
      g.fillText(r.name.slice(0, 16), 110, y);
      let bx = 560;
      if (r.x) {
        g.fillStyle = "#1d9bf0";
        g.fillRect(bx, y - 13, 54, 26);
        g.fillStyle = "#fff";
        g.font = `14px ${PX}`;
        g.fillText("X ✓", bx + 6, y + 1);
        bx += 64;
      }
      if (r.alien) {
        g.fillStyle = GREEN;
        g.fillRect(bx, y - 13, 96, 26);
        g.fillStyle = "#7dffc3";
        g.font = `14px ${PX}`;
        g.fillText("ALIEN", bx + 10, y + 1);
      }
      g.textAlign = "right";
      g.font = `22px ${PX}`;
      g.fillStyle = tab.color;
      g.fillText(`${r.score.toLocaleString("en-US")}`, 990, y);
    });
    g.textAlign = "center";
    if (!rows.length) {
      g.font = `30px ${PX}`;
      g.fillStyle = tab.color;
      g.fillText(BE_FIRST, 512, 200);
      g.font = `16px ${PX}`;
      g.fillStyle = "#c9c3d4";
      g.fillText("NO SCORES YET · PLAY A CABINET", 512, 252);
    }
    g.font = `12px ${PX}`;
    g.fillStyle = "#8d8796";
    g.fillText(tab.unit.toUpperCase(), 512, 432);
    B.tex.needsUpdate = true;
  }

  buildDesk() {
    const S = this.scene;
    const G = new THREE.Group();
    const top = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.08, 3.2), new THREE.MeshLambertMaterial({ color: "#2a2338" }));
    top.position.set(0, 1.08, 0);
    const front = canvasTex(512, 128, (g) => {
      g.fillStyle = "#0f0b18";
      g.fillRect(0, 0, 512, 128);
      g.fillStyle = PINK;
      g.fillRect(0, 0, 512, 6);
      g.fillStyle = GREEN;
      g.fillRect(0, 122, 512, 6);
      g.textAlign = "center";
      g.font = `18px ${PX}`;
      g.fillStyle = PALE;
      g.fillText("WALLET · ALIEN · X", 256, 54);
      g.font = `12px ${PX}`;
      g.fillStyle = "#7dffc3";
      g.fillText("GLYPH + WALLETCONNECT", 256, 88);
    }).t;
    const fm = new THREE.MeshLambertMaterial({ map: front, emissive: new THREE.Color("#ffffff"), emissiveMap: front, emissiveIntensity: 0.5 });
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.8, 1.04, 3.0), [fm, fm, new THREE.MeshLambertMaterial({ color: "#16121f" }), new THREE.MeshLambertMaterial({ color: "#16121f" }), new THREE.MeshLambertMaterial({ color: "#16121f" }), new THREE.MeshLambertMaterial({ color: "#16121f" })]);
    base.position.set(0, 0.52, 0);
    // terminal on desk
    const term = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.45, 0.6), new THREE.MeshLambertMaterial({ color: "#111" }));
    term.position.set(-0.15, 1.36, 0.5);
    const tscr = canvasTex(128, 96, (g) => {
      g.fillStyle = "#061a10";
      g.fillRect(0, 0, 128, 96);
      g.fillStyle = "#7dffc3";
      g.font = `9px ${PX}`;
      g.fillText("> CONNECT", 8, 26);
      g.fillText("> VERIFY", 8, 48);
      g.fillText("> GET CARD", 8, 70);
    }).t;
    const ts = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 0.4), new THREE.MeshBasicMaterial({ map: tscr }));
    ts.position.set(-0.095, 1.36, 0.5);
    ts.rotation.y = Math.PI / 2;
    // coin bowl
    const coin = new THREE.Mesh(new THREE.CircleGeometry(0.12, 24), new THREE.MeshBasicMaterial({ map: this.coinTex.gold, transparent: true }));
    coin.rotation.x = -Math.PI / 2;
    coin.position.set(0, 1.125, -0.6);
    G.add(top, base, term, ts, coin);
    G.position.set(-7.6, 0, -3.2);
    S.add(G);
    this.addBox(-8.1, -7.1, -4.85, -1.55);
    const sign = neon("PLAYER DESK", "#7dffc3", 3.4, 0.6, 80);
    sign.position.set(-9.2, 2.9, -3.2);
    sign.rotation.y = Math.PI / 2;
    S.add(sign);
    const l = new THREE.PointLight("#7dffc3", 5, 6, 1.4);
    l.position.set(-6.5, 2.6, -3.2);
    S.add(l);
    this.hots.push({ target: { kind: "desk", label: "Player desk · wallet, Alien, X" }, at: new THREE.Vector3(-7.0, 1.2, -3.2), r: 2.4 });
  }

  buildKiosk() {
    const S = this.scene;
    const G = new THREE.Group();
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.5, 0.4), new THREE.MeshLambertMaterial({ color: "#16121f" }));
    post.position.y = 0.75;
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.9, 0.12), new THREE.MeshLambertMaterial({ color: "#16121f" }));
    head.position.set(0, 1.85, 0.05);
    const card = canvasTex(256, 330, (g) => {
      g.fillStyle = "#0b1a12";
      g.fillRect(0, 0, 256, 330);
      g.fillStyle = PINK;
      g.fillRect(0, 0, 256, 10);
      g.textAlign = "center";
      g.font = `16px ${PX}`;
      g.fillStyle = PALE;
      g.fillText("PLAYER", 128, 50);
      g.fillText("CARD", 128, 76);
      g.fillStyle = GREEN;
      g.fillRect(28, 100, 200, 126);
      g.strokeStyle = GOLD;
      g.lineWidth = 4;
      g.strokeRect(28, 100, 200, 126);
      g.fillStyle = GOLD;
      g.font = `11px ${PX}`;
      g.fillText("MEMBER", 128, 250);
      g.fillStyle = "#7dffc3";
      g.fillText("TAP TO PRINT", 128, 300);
    }).t;
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.8), new THREE.MeshBasicMaterial({ map: card }));
    scr.position.set(0, 1.85, 0.115);
    const coin = new THREE.Mesh(new THREE.CircleGeometry(0.1, 24), new THREE.MeshBasicMaterial({ map: this.coinTex.gold, transparent: true }));
    coin.position.set(0, 1.83, 0.12);
    G.add(post, head, scr, coin);
    G.position.set(7.9, 0, -2.6);
    G.rotation.y = -Math.PI / 2;
    S.add(G);
    this.addBox(7.6, 8.25, -2.95, -2.25);
    const l = new THREE.PointLight(GOLD, 3, 4, 1.4);
    l.position.set(7.0, 2.2, -2.6);
    S.add(l);
    this.hots.push({ target: { kind: "card", label: "Player card kiosk" }, at: new THREE.Vector3(7.6, 1.4, -2.6), r: 2.2 });
  }

  /** Wall prize case (global Floor ticket prizes $333 / $222 / $111 + Mint Pass). Display only. */
  buildPrizes() {
    const S = this.scene;
    const G = new THREE.Group();
    const back = canvasTex(1024, 600, (g) => {
      g.fillStyle = "#0d0a14";
      g.fillRect(0, 0, 1024, 600);
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.font = `30px ${PX}`;
      g.fillStyle = GOLD;
      g.fillText("PRIZE CASE", 512, 48);
      g.font = `16px ${PX}`;
      g.fillStyle = PINK;
      g.fillText("TOP 3 BY MOST TICKETS  ·  ALL GAMES", 512, 92);
      const bills = [
        { amt: "$333", rank: "1ST", c: "#3cff8a", d: "#0f3d24" },
        { amt: "$222", rank: "2ND", c: "#ff5ad1", d: "#3d0f2c" },
        { amt: "$111", rank: "3RD", c: "#4ad8ff", d: "#0f2c3d" },
      ];
      bills.forEach((b, i) => {
        const x = 40 + i * 322;
        const y = 130;
        g.fillStyle = b.d;
        g.fillRect(x, y, 300, 300);
        g.strokeStyle = b.c;
        g.lineWidth = 6;
        g.strokeRect(x + 3, y + 3, 294, 294);
        g.setLineDash([6, 6]);
        g.lineWidth = 2;
        g.strokeRect(x + 18, y + 18, 264, 264);
        g.setLineDash([]);
        g.fillStyle = b.c;
        g.font = `22px ${PX}`;
        g.fillText(b.rank, x + 150, y + 52);
        g.shadowColor = b.c;
        g.shadowBlur = 18;
        g.font = `64px ${PX}`;
        g.fillText(b.amt, x + 150, y + 150);
        g.shadowBlur = 0;
        g.font = `18px ${PX}`;
        g.fillStyle = "#fff";
        g.fillText("USD · CASH", x + 150, y + 220);
        g.fillStyle = b.c;
        g.font = `12px ${PX}`;
        g.fillText("TEST", x + 150, y + 262);
      });
      g.fillStyle = "#c9b6ff";
      g.font = `20px ${PX}`;
      g.fillText("+ MINT PASS  ·  TOP OF THE FLOOR BOARD", 512, 490);
      g.fillStyle = "#a9a2b6";
      g.font = `14px ${PX}`;
      g.fillText("FLOOR BOARD  ·  PAID AFTER THE MINT SELLS OUT", 512, 545);
    }).t;
    const panel = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 1.52), new THREE.MeshBasicMaterial({ map: back }));
    panel.position.set(0, 1.85, 0.02);
    const frame = new THREE.Mesh(new THREE.BoxGeometry(2.8, 1.72, 0.3), new THREE.MeshLambertMaterial({ color: "#1b1626" }));
    frame.position.set(0, 1.85, -0.14);
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(2.7, 1.62), new THREE.MeshBasicMaterial({ color: "#bfefff", transparent: true, opacity: 0.08, depthWrite: false }));
    glass.position.set(0, 1.85, 0.16);
    const trimM = new THREE.MeshBasicMaterial({ color: GOLD });
    for (const [w, h, x, y] of [[2.84, 0.05, 0, 2.72], [2.84, 0.05, 0, 0.98], [0.05, 1.76, -1.42, 1.85], [0.05, 1.76, 1.42, 1.85]] as const) {
      const t = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.34), trimM);
      t.position.set(x, y, 0);
      G.add(t);
    }
    const sign = neon("PRIZES", GOLD, 2.4, 0.5, 90);
    sign.position.set(0, 3.15, 0.05);
    G.add(frame, panel, glass, sign);
    G.position.set(9.18, 0, -16.6);
    G.rotation.y = -Math.PI / 2;
    S.add(G);
    this.flicker.push(sign);
    const l = new THREE.PointLight(GOLD, 2.6, 4, 1.4);
    l.position.set(8.2, 2.2, -16.6);
    S.add(l);
    this.addBox(8.85, 9.6, -18.0, -15.2);
    this.hots.push({ target: { kind: "prizes", label: "Prize case · top 3 by tickets, paid after the mint sells out" }, at: new THREE.Vector3(8.6, 1.4, -16.6), r: 2.4 });
  }

  buildChange() {
    const S = this.scene;
    const G = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.9, 0.7), new THREE.MeshLambertMaterial({ color: "#2a2233" }));
    body.position.y = 0.95;
    const face = canvasTex(256, 512, (g) => {
      g.fillStyle = "#1a1424";
      g.fillRect(0, 0, 256, 512);
      g.fillStyle = GOLD;
      g.fillRect(0, 0, 256, 70);
      g.fillStyle = "#1a1424";
      g.textAlign = "center";
      g.font = `22px ${PX}`;
      g.fillText("TOKENS", 128, 46);
      g.fillStyle = "#f8f5e9";
      g.font = `11px ${PX}`;
      g.fillText("1 COIN = 1 CREDIT", 128, 300);
      g.fillText("= 25¢", 128, 330);
      g.fillStyle = GOLD;
      g.font = `10px ${PX}`;
      g.fillText("APE OR ANY EVM", 128, 360);
      g.fillText("$0.25 / PLAY", 128, 385);
      g.fillStyle = "#000";
      g.fillRect(70, 410, 116, 60);
      g.fillStyle = "#ff3a3a";
      g.fillRect(118, 380, 20, 6);
    }).t;
    const fm = new THREE.Mesh(new THREE.PlaneGeometry(0.86, 1.86), new THREE.MeshLambertMaterial({ map: face, emissive: new THREE.Color("#fff"), emissiveMap: face, emissiveIntensity: 0.35 }));
    fm.position.set(0, 0.95, 0.352);
    const c1 = new THREE.Mesh(new THREE.CircleGeometry(0.2, 32), new THREE.MeshBasicMaterial({ map: this.coinTex.gold, transparent: true }));
    c1.position.set(0, 1.35, 0.36);
    G.add(body, fm, c1);
    G.position.set(8.85, 0, -4.6);
    G.rotation.y = -Math.PI / 2;
    S.add(G);
    this.addBox(8.45, 9.3, -5.05, -4.15);
    this.hots.push({ target: { kind: "change", label: "Change machine · 1 coin = 1 credit = 25¢" }, at: new THREE.Vector3(8.4, 1.2, -4.6), r: 2.0 });
  }

  buildSecret() {
    const S = this.scene;
    // bead curtain over the gap in the back wall (x 5.8..8.3)
    const beadM = new THREE.MeshBasicMaterial({ color: PINK, transparent: true, opacity: 0.55 });
    for (let x = 5.9; x < 8.25; x += 0.12) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(0.025, 2.6, 0.025), beadM);
      b.position.set(x, 1.6, -22.1);
      b.userData.x = x;
      S.add(b);
      this.pulse.push({ m: b, k: -1000 - x });
    }
    const top = new THREE.Mesh(new THREE.BoxGeometry(2.5, 1.5, 0.3), new THREE.MeshLambertMaterial({ color: "#120d1d" }));
    top.position.set(7.05, 3.65, -22.15);
    S.add(top);
    // Soft collision wall across the laser doorway — enforced only when mintPassOk is false
    this.laserGate.push({ x0: 5.7, x1: 9.0, z0: -22.35, z1: -21.85 });
    this.hots.push({ target: { kind: "secret", label: "Signal Room · Mint Pass" }, at: new THREE.Vector3(7.05, 1.4, -21.4), r: 2.2 });
    const q = neon("???", "#c9b6ff", 1.4, 0.5, 90);
    q.position.set(7.05, 3.35, -21.98);
    S.add(q);
    this.flicker.push(q);
    // small room behind
    const fl = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 4.4), new THREE.MeshLambertMaterial({ color: "#100a1c" }));
    fl.rotation.x = -Math.PI / 2;
    fl.position.set(7.4, 0.001, -24.3);
    S.add(fl);
    const wm = new THREE.MeshLambertMaterial({ color: "#0d0816", side: THREE.DoubleSide });
    for (const [w, x, z, ry] of [[4.4, 5.6, -24.3, Math.PI / 2], [4.4, 9.2, -24.3, -Math.PI / 2], [3.6, 7.4, -26.5, 0]] as const) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, 4.4), wm);
      m.position.set(x, 2.2, z);
      m.rotation.y = ry;
      S.add(m);
    }
    this.addBox(5.3, 5.8, -26.8, -22);
    this.addBox(9.2, 9.6, -26.8, -22);
    this.addBox(5.3, 9.6, -26.9, -26.5);
    // mystery cabinet with static
    const G = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.95, 2.0, 0.8), new THREE.MeshLambertMaterial({ color: "#0b0b0b" }));
    body.position.y = 1.0;
    const st = canvasTex(64, 48, () => undefined);
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.52), new THREE.MeshBasicMaterial({ map: st.t }));
    scr.position.set(0, 1.45, 0.41);
    G.add(body, scr);
    G.position.set(7.4, 0, -25.9);
    S.add(G);
    this.addBox(6.9, 7.9, -26.4, -25.45);
    this.screens.push({ id: "secret" as GameId, tex: st.t, g: st.g, at: new THREE.Vector3(7.4, 1.4, -25.4) });
    this.secretLight = new THREE.PointLight("#c9b6ff", 6, 6, 1.4);
    this.secretLight.position.set(7.4, 3, -24);
    S.add(this.secretLight);
    const ufo = neon("SIGNAL ROOM", "#c9b6ff", 3, 0.5, 80);
    ufo.position.set(7.4, 3.2, -26.45);
    S.add(ufo);
    this.hots.push({ target: { kind: "secret", label: "Signal cabinet" }, at: new THREE.Vector3(7.4, 1.4, -25.3), r: 1.9 });
  }

  buildCoins() {
    const spots: [number, number][] = [
      [-3.6, 7.5], [-8.6, -13.5], [8.6, -13.6], [0, -17.6], [-8.5, -21.2], [7.4, -23.4], [8.6, -0.9], [3.3, -20.8],
    ];
    spots.forEach(([x, z], i) => {
      const g = new THREE.Group();
      const kind = "gold";
      // 3D extruded token — locked face/back art as textures on a short cylinder (not a flat billboard)
      const R = 0.22;
      const T = 0.046;
      const faceMat = new THREE.MeshBasicMaterial({ map: this.coinTex[kind], transparent: true });
      const backMat = new THREE.MeshBasicMaterial({ map: this.coinTex[`${kind}_back`], transparent: true });
      const rimColor = kind === "gold" ? "#c9922e" : "#b8b4a8";
      const rimMat = new THREE.MeshLambertMaterial({ color: rimColor, emissive: new THREE.Color(rimColor), emissiveIntensity: 0.18 });
      // CylinderGeometry: top / bottom / sides — map face to top, back to bottom
      const body = new THREE.Mesh(new THREE.CylinderGeometry(R, R, T, 48, 1, false), [rimMat, faceMat, backMat]);
      // stand the disc upright-ish so the face reads while spinning (slight tip)
      body.rotation.x = Math.PI / 2;
      const halo = new THREE.Mesh(
        new THREE.PlaneGeometry(0.95, 0.95),
        new THREE.MeshBasicMaterial({ map: this.haloTex(kind === "gold" ? GOLD : "#f8f5e9"), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      halo.userData.halo = true;
      g.add(halo, body);
      g.position.set(x, 0.7, z);
      this.scene.add(g);
      this.coins.push({ g, got: false, base: 0.7, id: i });
    });
  }

  _halo: Record<string, THREE.Texture> = {};
  haloTex(color: string) {
    if (this._halo[color]) return this._halo[color];
    const { t } = canvasTex(64, 64, (g) => {
      const r = g.createRadialGradient(32, 32, 2, 32, 32, 32);
      r.addColorStop(0, color);
      r.addColorStop(1, "rgba(0,0,0,0)");
      g.globalAlpha = 0.6;
      g.fillStyle = r;
      g.fillRect(0, 0, 64, 64);
    }, false);
    this._halo[color] = t;
    return t;
  }

  /* ------------------------------------------------------------ loop */
  resize() {
    const r = this.host.getBoundingClientRect();
    const w = Math.max(1, r.width);
    const h = Math.max(1, r.height);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    const a = w / h;
    this.camera.fov = a < 0.5 ? 86 : a < 0.7 ? 80 : 70;
    if (!this.entered && !this.intro) this.pos.z = a < 0.7 ? 12.6 : 10.5;
    this.camera.updateProjectionMatrix();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    const tick = (now: number) => {
      if (!this.running) return;
      this.raf = requestAnimationFrame(tick);
      const dt = Math.min(0.05, (now - this.last) / 1000);
      this.last = now;
      if (this.paused) return;
      this.step(dt);
      this.draw(dt);
      this.sampleStats(Math.max(1, (now - this.lastFrame) || 16.7));
      this.lastFrame = now;
    };
    this.raf = requestAnimationFrame(tick);
  }

  setPaused(p: boolean) {
    this.paused = p;
    // Hide the WebGL canvas while a cabinet game is up — prevents a black full-screen
    // composite over the Arcade UI on some GPUs/browsers (visibility alone is not enough).
    this.renderer.domElement.style.visibility = p ? "hidden" : "visible";
    this.renderer.domElement.style.pointerEvents = p ? "none" : "auto";
    if (!p) {
      this.keys.clear();
      this.last = performance.now();
      this.draw();
    }
  }

  dispose() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  enter() {
    if (this.entered || this.intro) return;
    this.intro = { t: 0, from: this.pos.clone(), to: new THREE.Vector3(0, EYE, -3.4), yaw0: this.yaw, p0: this.pitch };
    if (this.tp) this.auto = { x: 0, z: -3.4, face: Math.PI };
  }

  skipIntro() {
    this.pos.set(0, EYE, -3.4);
    this.yaw = 0;
    this.pitch = 0;
    this.intro = null;
    this.entered = true;
    this.opts.onEntered();
  }

  look(dx: number, dy: number) {
    if (this.shop) { this.orbit(dx, dy); return; }
    if (this.intro) return;
    this.yaw -= dx * 0.0042;
    this.pitch = Math.max(-0.7, Math.min(0.6, this.pitch - dy * 0.0035));
  }

  /** Face a point and stand just in front of it (used when returning from a cabinet). */
  standAt(t: Target) {
    const h = this.hots.find((x) => x.target.kind === t.kind && (t.kind !== "cabinet" || (x.target as { id: string }).id === (t as { id: string }).id));
    if (!h) return;
    void h;
  }

  collide(x: number, z: number) {
    if (this.noClip) return false;
    const R = 0.32;
    const walls = this.mintPassOk ? this.boxes : this.boxes.concat(this.laserGate);
    for (const b of walls) {
      const cx = Math.max(b.x0, Math.min(x, b.x1));
      const cz = Math.max(b.z0, Math.min(z, b.z1));
      if ((x - cx) ** 2 + (z - cz) ** 2 < R * R) return true;
    }
    return false;
  }

  step(dt: number) {
    this.time += dt;
    const t = this.time;
    const motion = this.opts.motion();
    // intro walk-in
    if (this.tp) {
      this.stepTP(dt);
    } else if (this.intro) {
      const I = this.intro;
      I.t += dt / 3.4;
      const k = Math.min(1, I.t);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      this.pos.lerpVectors(I.from, I.to, e);
      this.pitch = I.p0 * (1 - e);
      this.yaw = I.yaw0 * (1 - e);
      if (motion) this.pos.y = EYE + Math.sin(k * 26) * 0.03;
      if (k >= 1) {
        this.intro = null;
        this.entered = true;
        this.opts.onEntered();
      }
    } else {
      // movement (first-person fallback: ?fp=1 or avatar still loading)
      let f = 0;
      if (this.shop) { this.stick.x = this.stick.y = 0; this.keys.clear(); }
      let s = 0;
      const K = this.keys;
      if (K.has("w") || K.has("arrowup")) f += 1;
      if (K.has("s") || K.has("arrowdown")) f -= 1;
      if (K.has("a")) s -= 1;
      if (K.has("d")) s += 1;
      if (K.has("arrowleft") || K.has("q")) this.yaw += dt * 2.2;
      if (K.has("arrowright") || K.has("e!")) this.yaw -= dt * 2.2;
      f += -this.stick.y;
      s += this.stick.x;
      const len = Math.hypot(f, s);
      if (len > 1) {
        f /= len;
        s /= len;
      }
      const speed = (K.has("shift") ? 5.2 : 3.4) * dt;
      const fx = -Math.sin(this.yaw);
      const fz = -Math.cos(this.yaw);
      const rx = Math.cos(this.yaw);
      const rz = -Math.sin(this.yaw);
      const dx = (fx * f + rx * s) * speed;
      const dz = (fz * f + rz * s) * speed;
      const W = this.wanderers;
      if (dx && !this.collide(this.pos.x + dx, this.pos.z) && !W?.blocksPlayer(this.pos.x + dx, this.pos.z, this.pos.x, this.pos.z)) this.pos.x += dx;
      if (dz && !this.collide(this.pos.x, this.pos.z + dz) && !W?.blocksPlayer(this.pos.x, this.pos.z + dz, this.pos.x, this.pos.z)) this.pos.z += dz;
      const moving = Math.hypot(dx, dz) > 0.0005;
      if (moving) this.bob += dt * 9;
      this.pos.y = EYE + (motion && moving ? Math.sin(this.bob) * 0.035 : 0);
    }
    if (this.tp) this.placeCamera(dt);
    else {
      this.camera.position.copy(this.pos);
      this.camera.rotation.set(this.pitch, this.yaw, 0, "YXZ");
    }
    if (this.player) {
      this.ink?.tick(t);
      this.bodyInk?.update(dt, t);
      this.fullFaceInk?.update(dt, t);
    }
    if (this.crowd) this.crowd.update(dt, t, (x, z) => this.ground(x, z));
    if (this.remotes) this.remotes.update(dt, t, (x, z) => this.ground(x, z));
    this.shops.update(t, motion);

    // doors slide open when near
    const dn = Math.abs(this.pos.z) < 4.2 && Math.abs(this.pos.x) < 4 ? 1 : 0;
    for (const d of this.doors) {
      const target = d.userData.side * (0.7 + dn * 1.35);
      d.position.x += (target - d.position.x) * Math.min(1, dt * 5);
    }
    // neon flicker + pulses
    for (const [i, m] of this.flicker.entries()) {
      const on = !motion || Math.sin(t * 13 + i * 7) > -0.92 || Math.sin(t * 2.3 + i) > 0.2;
      (m.material as THREE.MeshBasicMaterial).opacity = on ? 1 : 0.25;
    }
    for (const p of this.pulse) {
      const mat = p.m.material as THREE.MeshBasicMaterial;
      if (p.k <= -1000) {
        p.m.rotation.z = motion ? Math.sin(t * 1.7 + p.k) * 0.03 : 0;
        continue;
      }
      mat.transparent = true;
      mat.opacity = 0.45 + 0.55 * Math.max(0, Math.sin(t * 3 + p.k));
    }
    this.secretLight.intensity = 4 + Math.sin(t * 2.2) * 3;
    // cabinet attract: nearby cabinets breathe, the one you're facing chases; credit flash spikes
    for (const [i, c] of this.cabLights.entries()) {
      c.flash = Math.max(0, c.flash - dt * 0.7);
      const d = c.at.distanceTo(this.pos);
      const isNear = this.near?.kind === "cabinet" && this.near.id === c.id;
      let k = 3.2;
      if (motion) {
        if (isNear) k = 4.2 + 2.2 * Math.max(0, Math.sin(t * 6));
        else if (d < 7) k = 3.2 + 1.2 * Math.sin(t * 2 + i * 1.3);
      }
      c.light.intensity = k + c.flash * 9 * (motion ? 0.6 + 0.4 * Math.sin(t * 24) : 1);
    }
    // coins
    let found = 0;
    for (const c of this.coins) {
      if (c.got) {
        found += 1;
        continue;
      }
      c.g.position.y = c.base + Math.sin(t * 2 + c.id) * 0.08;
      // tumble the 3D token (yaw + slight pitch) so the extruded rim reads in motion
      c.g.rotation.y = t * 2.2 + c.id;
      c.g.rotation.x = Math.sin(t * 1.4 + c.id) * 0.35;
      const halo = c.g.children[0];
      // keep the glow billboard facing the camera
      halo.rotation.set(-c.g.rotation.x, -c.g.rotation.y + this.yaw, 0);
      if (Math.hypot(this.pos.x - c.g.position.x, this.pos.z - c.g.position.z) < 0.75) {
        c.got = true;
        c.g.visible = false;
        found += 1;
        this.opts.onPickup(this.coins.filter((x) => x.got).length, this.coins.length);
      }
    }
    void found;
    // attract screens ~12 fps when nearby
    if (Math.floor(t * 12) !== Math.floor((t - dt) * 12)) {
      for (const sc of this.screens) {
        if (sc.at.distanceTo(this.pos) > 16) continue;
        if ((sc.id as string) === "secret") {
          const g = sc.g;
          const img = g.createImageData(64, 48);
          for (let i = 0; i < img.data.length; i += 4) {
            const v = Math.random() * 200;
            img.data[i] = v * 0.8;
            img.data[i + 1] = v * 0.7;
            img.data[i + 2] = v;
            img.data[i + 3] = 255;
          }
          g.putImageData(img, 0, 0);
          if (Math.floor(t) % 3 === 0) {
            g.fillStyle = "#c9b6ff";
            g.font = `6px ${PX}`;
            g.textAlign = "center";
            g.fillText("SOON", 32, 27);
          }
          sc.tex.needsUpdate = true;
        } else this.drawScreen(sc, t);
      }
    }
    // board cycles
    if (t > this.board.next) {
      this.board.next = t + 4;
      this.board.tab = (this.board.tab + 1) % BOARD_TABS.length;
      this.drawBoard();
    }
    // nearest hotspot in view
    let best: Hot | null = null;
    let bestD = 99;
    if (this.entered) {
      const fx = -Math.sin(this.yaw);
      const fz = -Math.cos(this.yaw);
      for (const h of this.hots) {
        const dx = h.at.x - this.pos.x;
        const dz = h.at.z - this.pos.z;
        const d = Math.hypot(dx, dz);
        if (d > h.r) continue;
        const dot = (dx * fx + dz * fz) / (d || 1);
        if (dot < 0.45 && d > 0.9) continue;
        if (d < bestD) {
          bestD = d;
          best = h;
        }
      }
    }
    const nt = best ? best.target : null;
    if (nt !== this.near) {
      this.near = nt;
      this.opts.onNear(nt);
    }
    // floor presence: Unknowns only — hover in place, never walk
    this.wanderers?.update(dt, t, this.pos, (x, z) => this.collide(x, z), motion, this.boxVer * 2 + (this.mintPassOk ? 1 : 0));
    this.backyard?.update(dt, t, motion);
    // zone label
    // Mint Pass gate: never report Signal Room / stay past lasers without a pass
    if (!this.mintPassOk && this.pos.z < -21.9) {
      this.pos.z = -21.7;
    }
    const z = Math.abs(this.pos.x) > SHOP.x0 && this.pos.z < SHOP.zf ? (this.pos.x < 0 ? "Abduction Ink" : "Offworld") : this.pos.z > 0.3 ? "Street" : this.pos.z < -22.1 ? "Signal Room" : this.pos.z < -13.5 ? "Back floor" : "Main floor";
    if (z !== this.zone) {
      this.zone = z;
      this.opts.onZone(z);
    }
    this.opts.onFrame?.();
  }

  /** Armory LEO locomotion (120 Hz substeps, accel / friction / turn grip), camera-relative, + auto-walk for intro / shop pads */
  stepTP(dt: number) {
    const Pl = this.player!;
    if (this.inkJob) { this.inkJob.update(dt); this.endInkJob(); }
    if (this.chairJob) { this.chairJob.update(dt); this.endChairJob(); }
    const K = this.keys;
    if (this.intro && !this.auto) this.auto = { x: this.intro.to.x, z: this.intro.to.z, face: Math.PI };
    let wx = 0, wz = 0, speed = 0;
    const A = this.auto;
    if (this.intro) {
      const k = Math.min(1, (this.intro.t += dt / 2.5));
      this.pitch = this.intro.p0 * (1 - k);
      this.yaw = angDamp(this.yaw, 0, 3, dt) * (k < 1 ? 1 : 1);
    }
    if (A) {
      const dx = A.x - this.pos.x, dz = A.z - this.pos.z, d = Math.hypot(dx, dz);
      if (d > 0.05) { wx = dx / d; wz = dz / d; speed = Math.min(this.intro ? LEO.run * 0.82 : LEO.jog, Math.sqrt(2 * 9 * d)); }
      else {
        Pl.L.face = angDamp(Pl.L.face, A.face, 7, dt);
        if (this.intro && Math.hypot(this.vel.x, this.vel.z) < 0.05) {
          this.intro = null; this.auto = null; this.yaw = 0; this.pitch = 0;
          this.entered = true;
          this.opts.onEntered();
        }
      }
    } else if (!this.shop) {
      let f = 0, s = 0;
      if (K.has("w") || K.has("arrowup")) f += 1;
      if (K.has("s") || K.has("arrowdown")) f -= 1;
      if (K.has("a")) s -= 1;
      if (K.has("d")) s += 1;
      if (K.has("arrowleft") || K.has("q")) this.yaw += dt * 2.2;
      if (K.has("arrowright") || K.has("e!")) this.yaw -= dt * 2.2;
      const keyLen = Math.hypot(f, s);
      const sm = Math.min(1, Math.hypot(this.stick.x, this.stick.y));
      if (keyLen > 0) { f /= keyLen; s /= keyLen; speed = K.has("shift") ? LEO.run : LEO.jog; }
      else if (sm > LEO.stickDead) {
        f = -this.stick.y / sm; s = this.stick.x / sm;
        speed = sm >= LEO.rim ? LEO.run : sm >= LEO.stickFull ? LEO.jog : LEO.walk * 0.6 + (LEO.jog - LEO.walk * 0.6) * ((sm - LEO.stickDead) / (LEO.stickFull - LEO.stickDead));
      }
      if (speed) {
        const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw), rx = Math.cos(this.yaw), rz = -Math.sin(this.yaw);
        wx = fx * f + rx * s; wz = fz * f + rz * s;
      }
    }
    const n = Math.max(1, Math.ceil(dt * LEO.hz)), h = dt / n, W = this.wanderers, v = this.vel;
    const tvx = wx * speed, tvz = wz * speed;
    for (let i = 0; i < n; i++) {
      if (speed) {
        const sp = Math.hypot(v.x, v.z);
        if (sp > 0.05) { const na = angDamp(Math.atan2(v.x, v.z), Math.atan2(wx, wz), LEO.turnGrip, h); v.x = Math.sin(na) * sp; v.z = Math.cos(na) * sp; }
      }
      const dvx = tvx - v.x, dvz = tvz - v.z, dl = Math.hypot(dvx, dvz), rate = (speed ? LEO.accel : LEO.friction) * h;
      if (dl > rate) { v.x += (dvx / dl) * rate; v.z += (dvz / dl) * rate; } else { v.x = tvx; v.z = tvz; }
      const mx = v.x * h, mz = v.z * h, px = this.pos.x, pz = this.pos.z;
      if (mx) { if (!this.collide(px + mx, pz) && !W?.blocksPlayer(px + mx, pz, px, pz)) this.pos.x = px + mx; else v.x = 0; }
      if (mz) { const nx = this.pos.x; if (!this.collide(nx, pz + mz) && !W?.blocksPlayer(nx, pz + mz, nx, pz)) this.pos.z = pz + mz; else v.z = 0; }
    }
    if (this.pos.y !== EYE) this.pos.y = EYE;
    const R = Pl.root.position;
    R.x = this.pos.x; R.z = this.pos.z; R.y = damp(R.y, this.ground(this.pos.x, this.pos.z), 18, dt);
    Pl.vel.copy(v);
    Pl.drive(dt);
    Pl.pose(this.time);
  }

  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private camShopOn = false;
  collideR(x: number, z: number, r: number) {
    const walls = this.mintPassOk ? this.boxes : this.boxes.concat(this.laserGate);
    for (const b of walls) {
      const cx = Math.max(b.x0, Math.min(x, b.x1)), cz = Math.max(b.z0, Math.min(z, b.z1));
      if ((x - cx) ** 2 + (z - cz) ** 2 < r * r) return true;
    }
    return false;
  }
  /** Armory third-person camera (dist 3.4, shoulder 0.32, pitch -0.18): collides in instantly, eases back out; shop = mirror orbit */
  placeCamera(dt: number) {
    const Pl = this.player!, h = Pl.height, R = Pl.root.position, cam = this.camera;
    if (this.shop) {
      const F: Record<ShopFocus, [number, number, number]> = { full: [0.56, 2.9, 0], head: [0.93, 0.78, 0], chest: [0.73, 1.2, 0.12], face: [0.85, 0.78, 0.22], arm: [0.74, 1.15, 0.85], neck: [0.84, 0.85, 0.75], body: [0.5, 3.05, 0] };
      if (this.chairJob?.camWant) {
        const cw = this.chairJob.camWant;
        this.camera.position.lerp(cw.pos, 1 - Math.exp(-dt * 3.2)); this.camera.lookAt(cw.look);
        this.camPos.copy(cam.position); this.camLook.copy(cw.look); this.camShopOn = true;
        cam.clearViewOffset(); Pl.root.visible = true;
        return;   // don't fall through to the shop orbit (it swung the camera behind the back-wall frames: black frames)
      } else if (this.inkJob?.camWant) {
        const cw = this.inkJob.camWant;
        if (!this.camShopOn) { this.camPos.copy(cam.position); this.camLook.copy(cw.look); this.camShopOn = true; }
        const k2 = 1 - Math.exp(-7 * dt);
        this.camPos.lerp(cw.pos, k2); this.camLook.lerp(cw.look, k2);
        cam.position.copy(this.camPos); cam.lookAt(this.camLook); cam.clearViewOffset(); Pl.root.visible = true;
        return;
      }
      const [fy, dist0, off] = F[this.shop.focus];
      const bodyView = this.shop.focus === "body";
      let dist = dist0;
      if (bodyView) {
        // cinematic: slow turntable while the body ink loads / locks (pauses ~3.5 s after the user orbits), dolly punch at lock-on
        const bi = this.bodyInk, calm = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
        this.showIdle += dt;
        if (!calm && bi && (bi.busy || bi.cur || bi.state.phase === "done") && this.showIdle > 3.5) this.camShopYaw += dt * (bi.busy ? 0.62 : 0.36);
        // keep the whole body inside the part of the screen the drawer leaves free (tall phones: the drawer eats ~58 % of the height)
        const H = Math.max(200, this.host.getBoundingClientRect().height), hv = Math.max(140, H - (this.shop.bottom || 0));
        const fit = (h * 1.32) / (2 * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) * (H / hv);
        dist = Math.max(dist0, fit) * (1 - 0.08 * (bi ? bi.kick * bi.kick : 0) + (bi?.busy ? 0.025 * Math.sin(performance.now() * 0.004) : 0));
      }
      const a = this.camShopYaw + off, e = -this.camShopPitch + (this.shop.focus === "full" || bodyView ? 0.08 : 0);
      const look = new THREE.Vector3(R.x, R.y + h * fy, R.z);
      const want = look.clone().add(new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)).multiplyScalar(dist));
      if (!this.camShopOn) { this.camPos.copy(cam.position); this.camLook.copy(look).setY(look.y); this.camShopOn = true; }
      const k = 1 - Math.exp(-6 * dt);
      this.camPos.lerp(want, k); this.camLook.lerp(look, k);
      cam.position.copy(this.camPos); cam.lookAt(this.camLook);
      const r = this.host.getBoundingClientRect();
      if (this.shop.right || this.shop.bottom) cam.setViewOffset(r.width, r.height, this.shop.right / 2, this.shop.bottom / 2, r.width, r.height);
      else cam.clearViewOffset();
      Pl.root.visible = true;
      return;
    }
    if (this.camShopOn) { this.camShopOn = false; cam.clearViewOffset(); this.camCur = Math.min(this.camCur, 1.2); }
    const pc = this.pitch * 0.85 + LEO.camPitch, yaw = this.yaw;
    const fx = -Math.sin(yaw) * Math.cos(pc), fy = Math.sin(pc), fz = -Math.cos(yaw) * Math.cos(pc), rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const px = R.x, py = R.y + h * 0.86, pz = R.z, D = LEO.camDist, S = LEO.camShoulder;
    let allow = D;
    for (let t = 0.25; t <= D + 1e-6; t += 0.1) {
      const x = px - fx * t + rx * S * (t / D), z = pz - fz * t + rz * S * (t / D);
      if (this.collideR(x, z, LEO.camClear)) { allow = Math.max(0.2, t - 0.12); break; }
    }
    this.camCur = allow < this.camCur ? allow : Math.min(allow, this.camCur + LEO.camBack * dt);
    const c = this.camCur;
    cam.position.set(px - fx * c + rx * S * (c / D), Math.max(R.y + 0.25, py - fy * c), pz - fz * c + rz * S * (c / D));
    cam.rotation.set(pc, yaw, 0, "YXZ");
    Pl.root.visible = c > 0.45;
  }

  /** perf counters for the bench HUD (read after render) */
  sampleStats(frameMs: number) {
    const A = this.fpsAcc, info = this.renderer.info.render;
    A.n += 1; A.t += frameMs; A.ms += frameMs;
    this.stats.calls = info.calls; this.stats.tris = info.triangles;
    if (A.t >= 500) { this.stats.fps = Math.round((A.n * 1000) / A.t); this.stats.ms = +(A.ms / A.n).toFixed(1); A.n = 0; A.t = 0; A.ms = 0; }
  }

  /** Advance one frame and draw immediately (used by screenshot tooling). */
  renderNow() {
    this.step(1 / 60);
    this.draw();
  }

  refreshBoard() {
    this.drawBoard();
  }
}
