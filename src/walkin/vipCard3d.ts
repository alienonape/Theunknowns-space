/**
 * 3D arcade player / VIP card (approved v2 look).
 * Loads the tier GLB (blank dynamic fields), composes live text (display name, handle,
 * spendable credits, card number) onto CanvasTextures over the baked engraving,
 * lights it with a PMREM room environment so silver / gold / black diamond read right.
 * Tap = flip, drag = turn, slow shine sweep.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

export type VipTier = "guest" | "member" | "alien" | "roller";
export type VipData = { tier: VipTier; name: string; handle: string; credits: number; sub: string; no: string; pass?: string; blank?: boolean };

/** "MINT PASS GRANTED #0001" from the server-assigned pass number (0 / missing = no engraving). */
export const passLine = (n?: number) => (n && n > 0 ? `MINT PASS GRANTED #${String(Math.floor(n)).padStart(4, "0")}` : "");

/** Layout of the live fields in card CSS px (card face = 575 × 318). Measured from the approved ink design. */
const F = {
  player: { x: 186, y: 126, size: 15, w: 600, ls: 1.8, op: 0.88, max: 262 },
  handle: { x: 186, y: 144, size: 13, w: 600, ls: 1.3, op: 0.7, max: 262 },
  label: { x: 186, y: 167, size: 12, w: 400, ls: 1.92, op: 0.75, max: 120 },
  // Mint Pass line on the CREDITS row: bold + a size up, inked like the baked THE UNKNOWNS title (stops before the helix leader)
  pass: { x: 244, y: 167, size: 14, w: 700, ls: 1.5, op: 1, max: 186, stroke: 0.55 },
  credits: { x: 186, y: 211, size: 48, w: 700, ls: 0, op: 1, max: 262 },
  subc: { x: 186, y: 230.2, size: 14, w: 400, ls: 0, op: 0.75, max: 262 },
  no: { x: 116, y: 256.2, size: 15, w: 400, ls: 2.1, op: 1, max: 330 },
  backNo: { x: 287.5, y: 238, size: 14, w: 600, ls: 3.36, op: 0.8, max: 400 },
};
const INK: Record<VipTier, [number, number, number]> = { guest: [0xf2, 0xf2, 0xf6], member: [0x10, 0x20, 0x2a], alien: [0x2a, 0x16, 0x04], roller: [0xee, 0xf6, 0xff] };
const BASE: Record<VipTier, [number, number, number]> = { guest: [0.36, 0.36, 0.4], member: [0.97, 0.955, 0.93], alien: [1.0, 0.6, 0.16], roller: [0.004, 0.004, 0.005] };
const EROUGH: Record<VipTier, number> = { guest: 0.6, member: 0.55, alien: 0.55, roller: 0.65 };
const EMETAL: Record<VipTier, number> = { guest: 0, member: 0.55, alien: 0.55, roller: 0 };
// base colour of the baked "THE UNKNOWNS" title per tier (sampled from each card's front texture); the Mint Pass line
// uses it with the same ORM etch, so silver/gold also go through darkenEtch exactly like the title
const TITLE: Record<VipTier, string> = { guest: "rgb(249,249,252)", member: "rgb(71,74,76)", alien: "rgb(79,58,26)", roller: "rgb(245,252,254)" };
const BACK_OP: Record<VipTier, number> = { guest: 0.6, member: 1, alien: 1, roller: 1 };

const s2l = (c: number) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const l2s = (c: number) => { c = Math.min(1, Math.max(0, c)); return Math.round((c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055) * 255); };
/** Same etch colour as the baked engraving (metal: darkened base + ink, others: ink). */
function etch(t: VipTier): string {
  const ink = INK[t];
  if (t === "member" || t === "alien") {
    const c = ink.map((v, i) => l2s(BASE[t][i] * 0.22 * 0.28 + s2l(v) * 0.72));
    return `rgb(${c[0]},${c[1]},${c[2]})`;
  }
  return `rgb(${ink[0]},${ink[1]},${ink[2]})`;
}

let fontsP: Promise<void> | null = null;
function loadFonts(): Promise<void> {
  if (fontsP) return fontsP;
  const faces = [["400", "BarlowCondensed-Regular"], ["600", "BarlowCondensed-SemiBold"], ["700", "BarlowCondensed-Bold"]].map(([w, f]) => new FontFace("VipBarlow", `url(/cards/${f}.ttf)`, { weight: w }));
  fontsP = Promise.all(faces.map((f) => f.load().then((ff) => { document.fonts.add(ff); }).catch(() => undefined))).then(() => undefined);
  return fontsP;
}

type Field = { x: number; y: number; size: number; w: number; ls: number; op: number; max: number; stroke?: number };
function drawText(ctx: CanvasRenderingContext2D, S: number, f: Field, text: string, align: "left" | "center" = "left") {
  let size = f.size;
  const ls = f.ls;
  const measure = () => {
    ctx.font = `${f.w} ${size * S}px VipBarlow, "Barlow Condensed", sans-serif`;
    let w = 0;
    for (const ch of text) w += ctx.measureText(ch).width + ls * (size / f.size) * S;
    return w;
  };
  let wid = measure();
  while (wid > f.max * S && size > f.size * 0.55) { size -= 0.5; wid = measure(); }
  let x = (align === "center" ? f.x - wid / S / 2 : f.x) * S;
  const y = f.y * S;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  const st = f.stroke;
  if (st) { ctx.lineWidth = st * S * (size / f.size); ctx.lineJoin = "round"; ctx.strokeStyle = ctx.fillStyle; }
  for (const ch of text) {
    ctx.fillText(ch, x, y);
    if (st) ctx.strokeText(ch, x, y); // heavier stroke so the small line reads with the title's solid etched fill
    x += ctx.measureText(ch).width + ls * (size / f.size) * S;
  }
}

type Face = { mat: THREE.MeshPhysicalMaterial; base: CanvasImageSource; orm: CanvasImageSource; trans?: CanvasImageSource; norm?: CanvasImageSource; cNorm?: HTMLCanvasElement; tNorm?: THREE.CanvasTexture; cBase: HTMLCanvasElement; cOrm: HTMLCanvasElement; cTrans?: HTMLCanvasElement; tBase: THREE.CanvasTexture; tOrm: THREE.CanvasTexture; tTrans?: THREE.CanvasTexture };
type Loaded = { root: THREE.Object3D; front: Face; back: Face; size: THREE.Vector3 };

const cache = new Map<VipTier, Promise<THREE.Group>>();
function loadGlb(t: VipTier): Promise<THREE.Group> {
  let p = cache.get(t);
  if (!p) {
    p = new GLTFLoader().loadAsync(`/cards/vip_${t}.glb`).then((g) => g.scene);
    cache.set(t, p);
    p.catch(() => cache.delete(t));
  }
  return p;
}

function imgSize(i: CanvasImageSource): [number, number] {
  const a = i as { width: number; height: number; naturalWidth?: number; naturalHeight?: number };
  return [a.naturalWidth || a.width, a.naturalHeight || a.height];
}
function mkCanvas(src: CanvasImageSource) {
  const c = document.createElement("canvas");
  [c.width, c.height] = imgSize(src);
  return c;
}
function canvasTex(c: HTMLCanvasElement, srgb: boolean, like: THREE.Texture | null) {
  const t = new THREE.CanvasTexture(c);
  t.flipY = false;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 8;
  if (like) { t.wrapS = like.wrapS; t.wrapT = like.wrapT; }
  return t;
}

function prepFace(mat0: THREE.Material): Face {
  const m0 = mat0 as THREE.MeshPhysicalMaterial;
  const mat = m0.clone();
  const base = m0.map!.image as CanvasImageSource;
  const orm = (m0.roughnessMap || m0.metalnessMap)!.image as CanvasImageSource;
  const trans = m0.transmissionMap ? (m0.transmissionMap.image as CanvasImageSource) : undefined;
  const cBase = mkCanvas(base), cOrm = mkCanvas(orm), cTrans = trans ? mkCanvas(trans) : undefined;
  const tBase = canvasTex(cBase, true, m0.map), tOrm = canvasTex(cOrm, false, m0.roughnessMap), tTrans = cTrans ? canvasTex(cTrans, false, m0.transmissionMap) : undefined;
  mat.map = tBase; mat.roughnessMap = tOrm; mat.metalnessMap = tOrm;
  if (tTrans) mat.transmissionMap = tTrans;
  // normal map as a canvas too, so live engraving (the Mint Pass line) gets the same groove relief as the baked title
  const norm = m0.normalMap ? (m0.normalMap.image as CanvasImageSource) : undefined;
  const cNorm = norm ? mkCanvas(norm) : undefined;
  const tNorm = cNorm ? canvasTex(cNorm, false, m0.normalMap) : undefined;
  if (tNorm) mat.normalMap = tNorm;
  return { mat, base, orm, trans, norm, cNorm, tNorm, cBase, cOrm, cTrans, tBase, tOrm, tTrans };
}

/** Paint the baked face + live text in the three material channels (colour, rough/metal, transmission). */
function paintFace(face: Face, t: VipTier, side: "front" | "back", d: VipData) {
  const S = face.cBase.width / 575;
  const fields: [Field, string, "left" | "center"][] = side === "front"
    ? [[F.player, d.name.toUpperCase(), "left"], [F.handle, d.handle, "left"], [F.label, "CREDITS", "left"], [F.credits, String(d.credits), "left"], [F.subc, d.sub, "left"], [F.no, d.no, "left"]]
    : [[F.backNo, d.no, "center"]];
  if (side === "front" && d.pass) fields.push([F.pass, d.pass, "left"]);
  if (d.blank) fields.length = 0; // server share image overlays its own live text
  const gop = side === "back" ? BACK_OP[t] : 1;
  const passes: [HTMLCanvasElement, CanvasImageSource, string, THREE.CanvasTexture][] = [
    [face.cBase, face.base, etch(t), face.tBase],
    [face.cOrm, face.orm, `rgb(255,${Math.round(EROUGH[t] * 255)},${Math.round(EMETAL[t] * 255)})`, face.tOrm],
  ];
  if (face.cTrans && face.trans && face.tTrans) passes.push([face.cTrans, face.trans, "rgb(64,64,64)", face.tTrans]);
  for (const [c, src, color, tex] of passes) {
    const ctx = c.getContext("2d")!;
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(src, 0, 0, c.width, c.height);
    ctx.fillStyle = color;
    for (const [f, txt, al] of fields) {
      // match the baked engraving's alpha curve (front: a^0.6)
      // silver / gold: live name, handle and credit line etched at full depth + heavier weight so they read on the metal
      const metal = t === "member" || t === "alien";
      const boost = metal && side === "front" && (f === F.player || f === F.handle || f === F.subc);
      const ff = boost ? { ...f, op: 1, w: f === F.player ? 700 : 600 } : f;
      ctx.globalAlpha = side === "front" ? Math.pow(ff.op * gop, 0.6) : ff.op * gop;
      ctx.fillStyle = f === F.pass && c === face.cBase ? TITLE[t] : color;
      drawText(ctx, S, ff, txt, al);
    }
    tex.needsUpdate = true;
  }
  if (face.cNorm && face.norm && face.tNorm) {
    const cn = face.cNorm.getContext("2d", { willReadFrequently: true })!;
    cn.clearRect(0, 0, face.cNorm.width, face.cNorm.height);
    cn.drawImage(face.norm, 0, 0, face.cNorm.width, face.cNorm.height);
    const p = fields.find((x) => x[0] === F.pass);
    if (p) grooveNormals(face.cNorm, face.cNorm.width / 575, F.pass, p[1]);
    face.tNorm.needsUpdate = true;
  }
  if (t === "member" || t === "alien") darkenEtch(face);
}

/** Write engraved-groove normals for one live text field (walls tilt inward, like the baked title's normal map). */
function grooveNormals(c: HTMLCanvasElement, S: number, f: Field, text: string) {
  const x0 = Math.max(0, Math.floor((f.x - 4) * S)), y0 = Math.max(0, Math.floor((f.y - f.size - 4) * S));
  const w = Math.min(c.width - x0, Math.ceil((f.max + 10) * S)), h = Math.min(c.height - y0, Math.ceil((f.size + 10) * S));
  const mc = document.createElement("canvas");
  mc.width = w; mc.height = h;
  const mx = mc.getContext("2d", { willReadFrequently: true })!;
  mx.translate(-x0, -y0);
  mx.fillStyle = "#fff";
  drawText(mx, S, f, text, "left");
  const a = mx.getImageData(0, 0, w, h).data;
  const m = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) m[i] = a[i * 4 + 3] / 255;
  // [1 2 1] blur both ways: ~3 px walls, like the baked title
  const t1 = new Float32Array(w * h), mb = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x; t1[i] = (m[i - 1] + 2 * m[i] + m[i + 1]) / 4; }
  for (let y = 1; y < h - 1; y++) for (let x = 0; x < w; x++) { const i = y * w + x; mb[i] = (t1[i - w] + 2 * t1[i] + t1[i + w]) / 4; }
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  const img = ctx.getImageData(x0, y0, w, h);
  const o = img.data;
  const K = 2.5;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const gx = (mb[i + 1] - mb[i - 1]) / 2, gy = (mb[i + w] - mb[i - w]) / 2;
    if (Math.abs(gx) + Math.abs(gy) < 0.01) continue;
    let nx = Math.max(-0.9, Math.min(0.9, K * gx)), ny = Math.max(-0.9, Math.min(0.9, -K * gy));
    const l = Math.hypot(nx, ny);
    if (l > 0.9) { nx *= 0.9 / l; ny *= 0.9 / l; }
    const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
    o[i * 4] = Math.round(127.5 + nx * 127.5); o[i * 4 + 1] = Math.round(127.5 + ny * 127.5); o[i * 4 + 2] = Math.round(127.5 + nz * 127.5);
  }
  ctx.putImageData(img, x0, y0);
}

/** Real-time env lighting makes half-metal engraving read bright; push the etched areas toward dark satin so
 *  they read like the approved Cycles renders (polished field stays mirror metal). */
function darkenEtch(face: Face) {
  const w = face.cOrm.width, h = face.cOrm.height;
  const co = face.cOrm.getContext("2d")!, cb = face.cBase.getContext("2d")!;
  const io = co.getImageData(0, 0, w, h), ib = cb.getImageData(0, 0, w, h);
  const o = io.data, bb = ib.data;
  for (let i = 0; i < o.length; i += 4) {
    const m = o[i + 2];
    if (m >= 250) continue;
    const k = Math.min(1, (255 - m) / (255 - 140)); // 0 field … 1 full etch
    // metal fades with the etch; roughness only rises in the core so AA rims stay polished (no halo)
    o[i + 2] = Math.round(255 * (1 - k) * (1 - k));
    o[i + 1] = Math.round(255 * (0.08 + 0.4 * k * k * k));
    // darken only the dark ink (text, lines, codes); keep lighter engraved art (the Unknown) golden / silver
    const luma = 0.3 * bb[i] + 0.59 * bb[i + 1] + 0.11 * bb[i + 2];
    const dk = 1 - 0.6 * k * Math.min(1, Math.max(0, (150 - luma) / 60));
    bb[i] = Math.round(bb[i] * dk); bb[i + 1] = Math.round(bb[i + 1] * dk); bb[i + 2] = Math.round(bb[i + 2] * dk);
  }
  co.putImageData(io, 0, 0);
  cb.putImageData(ib, 0, 0);
  face.tOrm.needsUpdate = true;
  face.tBase.needsUpdate = true;
}

async function buildCard(t: VipTier): Promise<Loaded> {
  const src = await loadGlb(t);
  const root = src.clone(true);
  let front: Face | null = null, back: Face | null = null;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const next = mats.map((m) => {
      if (m.name.endsWith("_front")) return (front = prepFace(m)).mat;
      if (m.name.endsWith("_back")) return (back = prepFace(m)).mat;
      const e = (m as THREE.MeshPhysicalMaterial).clone();
      if (t === "roller") { e.iridescence = 0.9; e.iridescenceIOR = 1.8; e.envMapIntensity = 2.2; }
      return e;
    });
    mesh.material = Array.isArray(mesh.material) ? next : next[0];
  });
  if (!front || !back) throw new Error("vip card: faces missing");
  const ff = front as Face, bf = back as Face;
  for (const f of [ff, bf]) {
    f.mat.normalScale.multiplyScalar(0.6);
    f.mat.envMapIntensity = t === "member" || t === "alien" ? 1.25 : t === "roller" ? 1.8 : 1.1;
    if (t === "roller") { f.mat.clearcoat = 1; f.mat.clearcoatRoughness = 0.02; f.mat.iridescence = 0.25; f.mat.iridescenceIOR = 1.6; }
  }
  // stand the card up (glTF front faces +Y) so the front faces the camera (+Z)
  const box = new THREE.Box3().setFromObject(root);
  const c = box.getCenter(new THREE.Vector3());
  root.position.sub(c);
  const holder = new THREE.Group();
  holder.add(root);
  holder.rotation.x = Math.PI / 2;
  const size = box.getSize(new THREE.Vector3());
  return { root: holder, front: ff, back: bf, size: new THREE.Vector3(size.x, size.z, size.y) };
}

export class VipCardViewer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(28, 1.6, 0.01, 10);
  private pivot = new THREE.Group();
  private card: Loaded | null = null;
  private tier: VipTier | null = null;
  private data: VipData | null = null;
  private raf = 0;
  private yaw = 0; private yawV = 0; private target = 0; private pitch = 0;
  private drag: { x: number; y: number; yaw: number; moved: boolean; t: number } | null = null;
  private t0 = performance.now();
  private last = performance.now();
  private shine: THREE.DirectionalLight;
  private ro: ResizeObserver;
  private dead = false;
  private loadSeq = 0;
  onFace?: (f: "front" | "back") => void;
  onReady?: (ok: boolean) => void;
  onLost?: () => void;
  motion = true;

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance", preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.setClearColor(0x000000, 0);
    const el = this.renderer.domElement;
    el.className = "vip3d-gl";
    host.appendChild(el);
    const pm = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    pm.dispose();
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.25));
    const key = new THREE.DirectionalLight(0xffffff, 0.7);
    key.position.set(0.6, 0.8, 1.2);
    this.scene.add(key);
    this.shine = new THREE.DirectionalLight(0xfff6e8, 1.6);
    this.shine.position.set(-1, 0.4, 1);
    this.scene.add(this.shine);
    this.scene.add(this.pivot);
    this.camera.position.set(0, 0, 0.3);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(host);
    this.resize();
    requestAnimationFrame(() => this.resize());
    window.setTimeout(() => this.resize(), 80);
    window.setTimeout(() => this.resize(), 240);
    el.addEventListener("webglcontextlost", (e) => { e.preventDefault(); this.onLost?.(); this.onReady?.(false); });
    el.addEventListener("pointerdown", this.down);
    window.addEventListener("pointermove", this.move);
    window.addEventListener("pointerup", this.up);
    window.addEventListener("pointercancel", this.up);
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); this.flip(); } });
    this.loop();
  }

  private resize() {
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.fit();
    this.camera.updateProjectionMatrix();
  }
  private fit() {
    const sz = this.card?.size || new THREE.Vector3(0.0856, 0.0473, 0.002);
    const pad = 1.16;
    const vf = THREE.MathUtils.degToRad(this.camera.fov);
    const dh = (sz.y * pad) / 2 / Math.tan(vf / 2);
    const dw = (sz.x * pad) / 2 / Math.tan(vf / 2) / this.camera.aspect;
    this.camera.position.set(0, 0, Math.max(dh, dw) + sz.z);
    this.camera.lookAt(0, 0, 0);
  }

  async set(d: VipData) {
    this.data = d;
    if (d.tier !== this.tier || !this.card) {
      this.tier = d.tier;
      const seq = ++this.loadSeq;
      try {
        const [card] = await Promise.all([buildCard(d.tier), loadFonts()]);
        if (this.dead || seq !== this.loadSeq) return;
        if (this.card) { this.pivot.remove(this.card.root); this.disposeCard(this.card); }
        this.card = card;
        this.pivot.add(card.root);
        this.fit();
        this.camera.updateProjectionMatrix();
        paintFace(card.front, d.tier, "front", this.data!);
        paintFace(card.back, d.tier, "back", this.data!);
        this.onReady?.(true);
      } catch (e) {
        console.warn("vip card load failed", e);
        this.onReady?.(false);
      }
      return;
    }
    paintFace(this.card.front, d.tier, "front", d);
    paintFace(this.card.back, d.tier, "back", d);
  }

  get face(): "front" | "back" { return Math.round(this.target / Math.PI) % 2 === 0 ? "front" : "back"; }
  flip() { this.target += Math.PI; this.onFace?.(this.face); }
  showFace(f: "front" | "back", instant = false) {
    if (this.face !== f) this.target += Math.PI;
    if (instant) { this.yaw = this.target; this.yawV = 0; }
    this.onFace?.(this.face);
  }

  private down = (e: PointerEvent) => { this.drag = { x: e.clientX, y: e.clientY, yaw: this.yaw, moved: false, t: performance.now() }; };
  private move = (e: PointerEvent) => {
    const d = this.drag; if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moved && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) d.moved = true;
    if (!d.moved) return;
    const w = Math.max(200, this.host.clientWidth);
    this.yaw = d.yaw + (dx / w) * Math.PI * 1.4;
    this.yawV = 0;
  };
  private up = (e: PointerEvent) => {
    const d = this.drag; if (!d) return;
    this.drag = null;
    if (!d.moved) { if (performance.now() - d.t < 600 && e.type === "pointerup") this.flip(); return; }
    this.target = Math.round(this.yaw / Math.PI) * Math.PI;
    this.onFace?.(this.face);
  };

  private loop = () => {
    if (this.dead) return;
    this.raf = requestAnimationFrame(this.loop);
    if (document.hidden) return;
    const t = (performance.now() - this.t0) / 1000;
    const now = performance.now();
    const dtAll = Math.min(0.25, (now - this.last) / 1000);
    this.last = now;
    if (!this.drag) {
      // critically-damped spring to the target face (sub-stepped, frame-rate independent)
      const k = 60, c = 2 * Math.sqrt(k);
      const n = Math.max(1, Math.ceil(dtAll / (1 / 120)));
      const dt = dtAll / n;
      for (let i = 0; i < n; i++) {
        this.yawV += (-(this.yaw - this.target) * k - this.yawV * c) * dt;
        this.yaw += this.yawV * dt;
      }
    }
    const sway = this.motion && !this.drag ? Math.sin(t * 0.6) * 0.09 : 0;
    this.pitch = this.motion && !this.drag ? Math.sin(t * 0.43) * 0.05 : 0;
    this.pivot.rotation.set(this.pitch, this.yaw + sway, 0);
    // slow shine: a key light + env sweep across the face
    const ph = this.motion ? t * 0.35 : 0.6;
    this.shine.position.set(Math.cos(ph) * 1.4, 0.35 + Math.sin(ph * 0.7) * 0.4, 0.9);
    this.scene.environmentRotation.set(0, Math.sin(ph * 0.5) * 0.9, 0);
    this.renderer.render(this.scene, this.camera);
  };
  renderNow() { this.renderer.render(this.scene, this.camera); }

  /** Render one pose of a card into an RGBA canvas using this renderer (drawing buffer only; CSS size untouched). */
  private shot(card: Loaded, w: number, h: number, yaw: number, pitch: number, roll: number, light: [number, number, number], envY: number, fov = 26, pad = 1.22) {
    const r = this.renderer;
    const prevPR = r.getPixelRatio();
    const prev = r.getSize(new THREE.Vector2());
    const cam = new THREE.PerspectiveCamera(fov, w / h, 0.01, 50);
    const sz = card.size;
    const vf = THREE.MathUtils.degToRad(cam.fov);
    cam.position.set(0, 0, Math.max((sz.y * pad) / 2 / Math.tan(vf / 2), (sz.x * pad) / 2 / Math.tan(vf / 2) / cam.aspect) + sz.z);
    cam.lookAt(0, 0, 0);
    const keep = this.pivot.children.slice();
    keep.forEach((c) => this.pivot.remove(c));
    const rotWas = this.pivot.rotation.clone();
    const lightWas = this.shine.position.clone();
    const envWas = this.scene.environmentRotation.clone();
    this.pivot.add(card.root);
    this.pivot.rotation.set(pitch, yaw, roll);
    this.shine.position.set(...light);
    this.scene.environmentRotation.set(0, envY, 0);
    r.setPixelRatio(1);
    r.setSize(w, h, false);
    r.render(this.scene, cam);
    const out = document.createElement("canvas");
    out.width = w; out.height = h;
    out.getContext("2d")!.drawImage(r.domElement, 0, 0);
    this.pivot.remove(card.root);
    keep.forEach((c) => this.pivot.add(c));
    this.pivot.rotation.copy(rotWas);
    this.shine.position.copy(lightWas);
    this.scene.environmentRotation.copy(envWas);
    r.setPixelRatio(prevPR);
    r.setSize(prev.x, prev.y, false);
    r.render(this.scene, this.camera);
    return out;
  }

  /** Front-on render of a tier with blank live fields (used to bake the server-side share-image card art). */
  async bake(t: VipTier, side: "front" | "back", w = 1400, h = 800): Promise<string> {
    const [card] = await Promise.all([buildCard(t), loadFonts()]);
    const d: VipData = { tier: t, name: "", handle: "", credits: 0, sub: "", no: "", blank: true };
    paintFace(card.front, t, "front", d);
    paintFace(card.back, t, "back", d);
    try {
      const c = this.shot(card, w, h, side === "front" ? 0 : Math.PI, 0, 0, [-0.7, 0.9, 1.0], 0.5, 6, 1.04);
      return c.toDataURL("image/png");
    } finally {
      this.disposeCard(card);
    }
  }

  private disposeCard(c: Loaded) {
    for (const f of [c.front, c.back]) { f.mat.dispose(); f.tBase.dispose(); f.tOrm.dispose(); f.tTrans?.dispose(); f.tNorm?.dispose(); }
  }
  dispose() {
    this.dead = true;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    window.removeEventListener("pointermove", this.move);
    window.removeEventListener("pointerup", this.up);
    window.removeEventListener("pointercancel", this.up);
    if (this.card) this.disposeCard(this.card);
    this.scene.environment?.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
}

/** 2D fallback (no WebGL): composes the same live front/back onto a plain canvas. */
export async function paintFlat(canvas: HTMLCanvasElement, d: VipData, side: "front" | "back") {
  const [card] = await Promise.all([buildCard(d.tier), loadFonts()]);
  const face = side === "front" ? card.front : card.back;
  paintFace(face, d.tier, side, d);
  canvas.width = face.cBase.width; canvas.height = face.cBase.height;
  canvas.getContext("2d")!.drawImage(face.cBase, 0, 0);
}
