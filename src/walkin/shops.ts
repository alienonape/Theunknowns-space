/**
 * Two walk-in boutiques on the arcade block (preview, Dec 12 2026), placed OUTSIDE the two "UNDER CONSTRUCTION /
 * OPENING SOON" buildings (those stay untouched):
 *   left  (x -24.4 .. -34.4, pink)  ABDUCTION INK — tattoo parlor: flash wall with the 4 Ink tattoos, tattoo chair, ink scanner
 *   right (x  24.4 ..  34.4, mint)  OFFWORLD      — streetwear boutique: lit racks, floating pedestals, fitting mirror scanner
 * Low cost: shared materials, canvas textures, one point light per shop, everything else emissive.
 * Collision is perimeter walls with a real 2.4 m door gap (no invisible wall in the doorway) + the big interior props.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";

export const SHOP = { x0: 24.4, x1: 34.4, z0: -7.4, zf: 0.3, door0: 25.8, door1: 28.2 };
type AddBox = (x0: number, x1: number, z0: number, z1: number) => void;
type HotT = { target: { kind: "ink" | "fit"; label: string }; at: THREE.Vector3; r: number };

function tex(w: number, h: number, draw: (g: CanvasRenderingContext2D, w: number, h: number) => void, rep?: [number, number]) {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  draw(c.getContext("2d")!, w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  if (rep) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rep[0], rep[1]); }
  return t;
}
const SANS = '"Arial Black", "Helvetica Neue", Helvetica, Arial, Roboto, sans-serif';
/** neon tube lettering: wide soft glow, saturated tube, hot white core */
function neonWord(text: string, color: string, w: number, h: number, opts: { font?: string; weight?: string; track?: number; outline?: boolean } = {}) {
  const W = 1024, H = Math.max(64, Math.round((W * h) / w));
  const t = tex(W, H, (g) => {
    const font = opts.font || SANS, weight = opts.weight || "900";
    let s = H * 0.72; g.font = weight + " " + s + "px " + font;
    const track = opts.track || 0;
    const width = (str: string) => g.measureText(str).width + track * s * (str.length - 1);
    while (width(text) > W * 0.9 && s > 8) { s -= 2; g.font = weight + " " + s + "px " + font; }
    g.textBaseline = "middle"; g.lineJoin = "round";
    const draw = (fn: (ch: string, x: number) => void) => { let x = (W - width(text)) / 2; for (const ch of text) { fn(ch, x); x += g.measureText(ch).width + track * s; } };
    const passes: [number, number, string, number][] = opts.outline
      ? [[s * 0.5, 0.55, color, s * 0.09], [s * 0.18, 1, color, s * 0.075], [0, 1, "#ffffff", s * 0.03]]
      : [[s * 0.55, 0.6, color, 0], [s * 0.2, 1, color, 0], [0, 1, "#fff8fd", 0]];
    for (const [blur, a, col, lw] of passes) {
      g.shadowColor = color; g.shadowBlur = blur; g.globalAlpha = a;
      if (opts.outline) { g.strokeStyle = col; g.lineWidth = lw; draw((ch, x) => g.strokeText(ch, x, H / 2)); }
      else { g.fillStyle = col; draw((ch, x) => g.fillText(ch, x, H / 2)); }
    }
  });
  const m = new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false });
  return new THREE.Mesh(new THREE.PlaneGeometry(w, h), m);
}
const tube = (len: number, color: string, r = 0.025) => new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 6), new THREE.MeshBasicMaterial({ color, toneMapped: false }));
const box = (w: number, h: number, d: number, m: THREE.Material) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);


// ───────────── procedural American-traditional flash (canvas): cream sheets, heavy black line, red / yellow / green / blue fills
const FR = "#c8201e", FY = "#e7b33a", FG = "#2f7a4a", FB = "#2a5d9f", FK = "#16110f";
function rnd(seed: number) { let x = seed * 9301 + 49297; return () => { x = (x * 9301 + 49297) % 233280; return x / 233280; }; }
function flashIcon(g: CanvasRenderingContext2D, kind: number) {
  g.lineWidth = 0.075; g.strokeStyle = FK; g.lineJoin = "round"; g.lineCap = "round";
  const fs = (c: string) => { g.fillStyle = c; g.fill(); g.stroke(); };
  switch (kind % 9) {
    case 0: { // heart + banner
      g.beginPath(); g.moveTo(0, 0.8); g.bezierCurveTo(-1.2, 0, -0.9, -0.9, 0, -0.35); g.bezierCurveTo(0.9, -0.9, 1.2, 0, 0, 0.8); fs(FR);
      g.beginPath(); g.moveTo(-0.95, 0.15); g.lineTo(0.95, 0.05); g.lineTo(0.95, 0.4); g.lineTo(-0.95, 0.5); g.closePath(); fs(FY);
      g.fillStyle = FK; g.font = "900 0.3px Georgia"; g.textAlign = "center"; g.fillText("MOM", 0, 0.37); break; }
    case 1: { // dagger
      g.beginPath(); g.moveTo(0, -1.1); g.lineTo(0.18, 0.1); g.lineTo(-0.18, 0.1); g.closePath(); fs("#d9d6cf");
      g.beginPath(); g.moveTo(-0.55, 0.1); g.lineTo(0.55, 0.1); g.lineTo(0.45, 0.28); g.lineTo(-0.45, 0.28); g.closePath(); fs(FY);
      g.beginPath(); g.rect(-0.1, 0.28, 0.2, 0.55); fs(FR); g.beginPath(); g.arc(0, 0.95, 0.14, 0, 7); fs(FY); break; }
    case 2: { // anchor
      g.beginPath(); g.arc(0, -0.78, 0.16, 0, 7); g.stroke(); g.beginPath(); g.moveTo(0, -0.62); g.lineTo(0, 0.78); g.moveTo(-0.38, -0.38); g.lineTo(0.38, -0.38); g.stroke();
      g.beginPath(); g.arc(0, 0.2, 0.78, 0.15 * Math.PI, 0.85 * Math.PI); g.lineWidth = 0.13; g.stroke(); g.lineWidth = 0.075;
      g.beginPath(); g.moveTo(-0.62, 0.78); g.lineTo(-0.78, 0.5); g.lineTo(-0.4, 0.55); g.closePath(); fs(FB); g.beginPath(); g.moveTo(0.62, 0.78); g.lineTo(0.78, 0.5); g.lineTo(0.4, 0.55); g.closePath(); fs(FB); break; }
    case 3: { // rose
      for (const [x, y, r, c] of [[0, 0, 0.62, FR], [0, 0, 0.42, "#e5453f"], [0, 0, 0.22, FR]] as [number, number, number, string][]) { g.beginPath(); g.arc(x, y, r, 0, 7); fs(c); }
      g.beginPath(); g.arc(0.06, 0, 0.1, 0.5, 4.8); g.stroke();
      for (const sx of [-1, 1]) { g.beginPath(); g.ellipse(sx * 0.62, 0.62, 0.42, 0.16, sx * 0.7, 0, 7); fs(FG); } break; }
    case 4: { // skull
      g.beginPath(); g.arc(0, -0.2, 0.72, Math.PI, 0); g.lineTo(0.5, 0.5); g.lineTo(-0.5, 0.5); g.closePath(); fs("#efe6d0");
      for (const sx of [-1, 1]) { g.beginPath(); g.arc(sx * 0.28, -0.12, 0.17, 0, 7); g.fillStyle = FK; g.fill(); }
      g.beginPath(); g.moveTo(0, 0.12); g.lineTo(-0.07, 0.3); g.lineTo(0.07, 0.3); g.closePath(); g.fillStyle = FK; g.fill();
      for (let i = -2; i <= 2; i++) { g.beginPath(); g.moveTo(i * 0.18, 0.5); g.lineTo(i * 0.18, 0.78); g.stroke(); } break; }
    case 5: { // nautical star
      g.beginPath(); for (let i = 0; i < 16; i++) { const r = i % 2 ? 0.32 : (i % 4 === 0 ? 1.0 : 0.7), a2 = (i / 16) * Math.PI * 2 - Math.PI / 2; g.lineTo(Math.cos(a2) * r, Math.sin(a2) * r); } g.closePath(); fs(FB);
      g.beginPath(); g.arc(0, 0, 0.14, 0, 7); fs(FY); break; }
    case 6: { // lightning bolt + ring
      g.beginPath(); g.arc(0, 0, 0.85, 0, 7); g.lineWidth = 0.1; g.stroke(); g.lineWidth = 0.075;
      g.beginPath(); g.moveTo(0.15, -0.8); g.lineTo(-0.4, 0.1); g.lineTo(-0.02, 0.1); g.lineTo(-0.2, 0.8); g.lineTo(0.42, -0.15); g.lineTo(0.04, -0.15); g.closePath(); fs(FY); break; }
    case 7: { // grey alien head
      g.beginPath(); g.moveTo(0, -0.95); g.bezierCurveTo(0.8, -0.9, 0.78, 0.2, 0.1, 0.9); g.lineTo(-0.1, 0.9); g.bezierCurveTo(-0.78, 0.2, -0.8, -0.9, 0, -0.95); fs("#9fb0a5");
      for (const sx of [-1, 1]) { g.beginPath(); g.ellipse(sx * 0.32, -0.12, 0.26, 0.13, sx * 0.4, 0, 7); g.fillStyle = FK; g.fill(); } break; }
    default: { // flying saucer + beam
      g.beginPath(); g.ellipse(0, -0.1, 0.9, 0.28, 0, 0, 7); fs("#b9c1c8"); g.beginPath(); g.arc(0, -0.28, 0.4, Math.PI, 0); fs(FG);
      g.beginPath(); g.moveTo(-0.45, 0.1); g.lineTo(-0.85, 0.95); g.lineTo(0.85, 0.95); g.lineTo(0.45, 0.1); g.closePath(); g.fillStyle = "rgba(231,179,58,.55)"; g.fill(); break; }
  }
}
/** one wall: wainscot (dark wood planks + rail) below, charcoal brick above packed with framed flash sheets */
function shopWall(wm: number, hm: number, seed: number, px = 300, packed = true, skipRects: [number, number, number, number][] = []) {
  const W = Math.round(wm * px), H = Math.round(hm * px), R = rnd(seed);
  return tex(W, H, (g) => {
    g.fillStyle = "#1b1517"; g.fillRect(0, 0, W, H);
    // brick
    const bh = px * 0.075, bw = px * 0.23;
    for (let y = 0; y < H; y += bh) for (let x = ((y / bh) % 2 ? -bw / 2 : 0); x < W; x += bw) { const l = 20 + R() * 12; g.fillStyle = "rgb(" + (l + 12) + "," + l + "," + (l + 2) + ")"; g.fillRect(x + 1, y + 1, bw - 2, bh - 2); }
    // wainscot: dark wood planks, brass-ish rail
    const wy = H - Math.round(0.74 * px); // lowered chair rail (was 1.05 m) so it sits below the lowest frames
    for (let x = 0; x < W; x += px * 0.16) { const l = 34 + R() * 14; g.fillStyle = "rgb(" + (l + 14) + "," + l + "," + (l - 10) + ")"; g.fillRect(x, wy, px * 0.16 - 2, H - wy); }
    g.fillStyle = "#0e0a09"; g.fillRect(0, wy - 6, W, 14); g.fillStyle = "#a07a3a"; g.fillRect(0, wy - 10, W, 4);
    if (!packed) return;
    // packed framed flash, salon-style: varied sizes, tight gaps, from the rail up to the ceiling
    const top = 0.14 * px, bottom = wy - 0.2 * px;
    let x = 0.18 * px, id = 0;
    while (x < W - 0.5 * px) {
      const cw = (0.46 + R() * 0.42) * px; let y = top + R() * 0.1 * px;
      while (y < bottom - 0.4 * px) {
        const ch = cw * (1.05 + R() * 0.45);
        if (y + ch > bottom) break;
        if (!skipRects.some(([sx0, sy0, sx1, sy1]) => x < sx1 * px && x + cw > sx0 * px && y < sy1 * px && y + ch > sy0 * px)) {
          g.fillStyle = "#0b0807"; g.fillRect(x - 5, y - 5, cw + 10, ch + 10);
          g.fillStyle = R() < 0.3 ? "#d8c9a3" : R() < 0.5 ? "#e9dcbd" : "#f1e6cb"; g.fillRect(x, y, cw, ch);
          g.fillStyle = "rgba(120,80,30,.12)"; g.fillRect(x, y, cw, ch * (0.15 + R() * 0.3));
          g.save(); g.translate(x + cw / 2, y + ch / 2); const k = cw * 0.4; g.scale(k, k); flashIcon(g, Math.floor(R() * 9) + id++); g.restore();
          g.fillStyle = "rgba(0,0,0,.35)"; g.fillRect(x, y, cw, 3);
        }
        y += ch + 0.1 * px;
      }
      x += cw + 0.1 * px;
    }
  }, [1, 1]);
}

export class Shops {
  group = new THREE.Group();
  spin: { o: THREE.Object3D; k: number; bob?: number; y0?: number }[] = [];
  glow: { m: THREE.MeshBasicMaterial | THREE.MeshStandardMaterial; k: number; base: number }[] = [];
  flick: THREE.Mesh[] = [];
  /** scanner halo / light beam / ceiling cap: hidden while a shop mirror camera is open so the Alien is unobstructed */
  setShopOpen(open: boolean) { void open; }
  chair = { x: 0, z: 0 };
  /** chair parts that flatten into a bed for full-body ink: backrest group, leg rest + its post */
  chairRig: { back: THREE.Group; leg: THREE.Mesh; legPost: THREE.Mesh } | null = null;
  /** 0 = upright tattoo chair, 1 = flat bed */
  setChairFlat(k: number) {
    const r = this.chairRig; if (!r) return;
    r.back.rotation.x = -0.36 - k * (Math.PI / 2 - 0.36);
    r.leg.rotation.x = -0.2 + k * 0.2; r.leg.position.y = 0.4 + k * 0.06; r.leg.position.z = 0.66 + k * 0.03;
  }
  lamp: THREE.PointLight | null = null;
  lampBase = 6;
  hots: HotT[] = [];
  /** world-space spots the shop camera frames the avatar at */
  spots = { ink: new THREE.Vector3(), fit: new THREE.Vector3() };

  private ab: AddBox = () => {};
  build(S: THREE.Scene, addBox: AddBox) {
    this.ab = addBox;
    S.add(this.group);
    this.shell(-1, addBox);
    this.shell(1, addBox);
    this.abductionInk();
    this.offworld();
  }

  /** architecture shared by both: floor, walls, ceiling, storefront frame, glass, door gap, collision */
  private shell(side: -1 | 1, addBox: AddBox) {
    const G = this.group, X = (a: number) => side * a, { x0, x1, z0, zf, door0, door1 } = SHOP;
    const cx = X((x0 + x1) / 2), w = x1 - x0, d = zf - z0;
    const pink = side < 0, accent = pink ? "#ff2f9a" : "#5dffc6";
    const wallM = new THREE.MeshLambertMaterial({ color: pink ? "#1a0c1a" : "#0c1514", emissive: new THREE.Color(pink ? "#12040e" : "#030d0a") });
    const outerM = new THREE.MeshLambertMaterial({ map: tex(256, 256, (g) => { g.fillStyle = "#121018"; g.fillRect(0, 0, 256, 256); g.fillStyle = "#1a1722"; for (let y = 0; y < 256; y += 32) g.fillRect(0, y, 256, 2); for (let x = 0; x < 256; x += 64) g.fillRect(x, 0, 2, 256); }, [3, 3]), emissive: new THREE.Color("#0a0812") });
    // floor
    const floorT = pink
      ? tex(512, 512, (g) => { g.fillStyle = "#140a14"; g.fillRect(0, 0, 512, 512); for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { if ((x + y) % 2) { g.fillStyle = "#24101f"; g.fillRect(x * 64, y * 64, 64, 64); } } g.strokeStyle = "rgba(255,47,154,.18)"; g.lineWidth = 2; for (let i = 0; i <= 512; i += 64) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i, 512); g.stroke(); g.beginPath(); g.moveTo(0, i); g.lineTo(512, i); g.stroke(); } }, [2, 1.5])
      : tex(512, 512, (g) => { const gr = g.createLinearGradient(0, 0, 512, 512); gr.addColorStop(0, "#1b1f20"); gr.addColorStop(1, "#141718"); g.fillStyle = gr; g.fillRect(0, 0, 512, 512); for (let i = 0; i < 2600; i++) { g.fillStyle = "rgba(255,255,255," + Math.random() * 0.04 + ")"; g.fillRect(Math.random() * 512, Math.random() * 512, 2, 2); } g.fillStyle = "rgba(93,255,198,.10)"; for (let x = 0; x < 512; x += 128) g.fillRect(x, 0, 2, 512); }, [2, 1.5]);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshLambertMaterial({ map: floorT }));
    floor.rotation.x = -Math.PI / 2; floor.position.set(cx, 0.013, (z0 + zf) / 2); G.add(floor);
    // ceiling + light strips
    const ceil = new THREE.Mesh(new THREE.PlaneGeometry(w, d), new THREE.MeshBasicMaterial({ color: "#07060b" }));
    ceil.rotation.x = Math.PI / 2; ceil.position.set(cx, 3.6, (z0 + zf) / 2); G.add(ceil);
    for (const zz of [-1.6, -4.0, -6.2]) { const s = box(w - 1.2, 0.04, 0.12, new THREE.MeshBasicMaterial({ color: pink ? "#ffd1ea" : "#d9fff1", toneMapped: false })); s.position.set(cx, 3.56, zz); G.add(s); }
    // walls (inner face), back, sides
    const back = box(w, 3.6, 0.2, wallM); back.position.set(cx, 1.8, z0 - 0.1); G.add(back);
    for (const xx of [x0, x1]) { const s = box(0.3, 3.6, d, wallM); s.position.set(X(xx + (xx === x0 ? -0.15 : 0.15)), 1.8, (z0 + zf) / 2); G.add(s); }
    // exterior block above / around the storefront
    const upper = box(w + 0.6, 3.6, d + 0.3, outerM); upper.position.set(cx, 3.6 + 1.8, (z0 + zf) / 2 - 0.15); G.add(upper);
    const parapet = box(w + 0.8, 0.25, 0.5, new THREE.MeshLambertMaterial({ color: "#09080d" })); parapet.position.set(cx, 7.25, zf + 0.05); G.add(parapet);
    // storefront: pilasters, transom beam, door frame, glass
    const frameM = new THREE.MeshStandardMaterial({ color: "#0b0b10", metalness: 0.6, roughness: 0.35 });
    const beam = box(w + 0.4, 0.5, 0.35, frameM); beam.position.set(cx, 3.35, zf + 0.12); G.add(beam);
    for (const xx of [x0 - 0.15, door0, door1, x1 + 0.15]) { const p = box(0.24, 3.6, 0.36, frameM); p.position.set(X(xx), 1.8, zf + 0.12); G.add(p); }
    const kick = box(x1 - door1, 0.42, 0.3, frameM); kick.position.set(X((door1 + x1) / 2), 0.21, zf + 0.1); G.add(kick);
    const kick2 = box(door0 - x0, 0.42, 0.3, frameM); kick2.position.set(X((x0 + door0) / 2), 0.21, zf + 0.1); G.add(kick2);
    const glassM = new THREE.MeshPhysicalMaterial({ color: pink ? "#ffc4e4" : "#c4fff0", transparent: true, opacity: 0.12, roughness: 0.04, metalness: 0.2, depthWrite: false });
    const gl1 = box(x1 - door1 - 0.1, 2.7, 0.03, glassM); gl1.position.set(X((door1 + x1) / 2), 1.77, zf + 0.12); G.add(gl1);
    const gl2 = box(door0 - x0 - 0.2, 2.7, 0.03, glassM); gl2.position.set(X((x0 + door0) / 2), 1.77, zf + 0.12); G.add(gl2);
    // neon door frame + threshold strip
    for (const [x, y, ww, hh] of [[door0, 1.55, 0.05, 3.1], [door1, 1.55, 0.05, 3.1]] as const) { const n = box(ww, hh, 0.05, new THREE.MeshBasicMaterial({ color: accent, toneMapped: false })); n.position.set(X(x) - side * 0.14 * (x === door0 ? -1 : 1), y, zf + 0.32); G.add(n); }
    const top = box(door1 - door0 - 0.24, 0.05, 0.05, new THREE.MeshBasicMaterial({ color: accent, toneMapped: false })); top.position.set(X((door0 + door1) / 2), 3.08, zf + 0.32); G.add(top);
    const sill = new THREE.Mesh(new THREE.PlaneGeometry(door1 - door0 - 0.3, 0.06), new THREE.MeshBasicMaterial({ color: accent, toneMapped: false }));
    sill.rotation.x = -Math.PI / 2; sill.position.set(X((door0 + door1) / 2), 0.125, zf + 0.12); G.add(sill);
    // welcome mat
    const mat = new THREE.Mesh(new THREE.PlaneGeometry(2.0, 1.1), new THREE.MeshLambertMaterial({ map: tex(256, 140, (g) => { g.fillStyle = "#0d0b12"; g.fillRect(0, 0, 256, 140); g.strokeStyle = accent; g.lineWidth = 5; g.strokeRect(8, 8, 240, 124); g.fillStyle = accent; g.font = "900 26px " + SANS; g.textAlign = "center"; g.fillText(pink ? "COME GET INKED" : "DRESS FOR EXIT", 128, 82); }) }));
    mat.rotation.x = -Math.PI / 2; mat.position.set(X((door0 + door1) / 2), 0.115, zf + 1.1); G.add(mat);
    // interior + storefront light (the only real light per shop)
    const l = new THREE.PointLight(accent, 9, 11, 1.3); l.position.set(cx, 3.0, -3.0); G.add(l);
    // collision: front wall split by the door gap, sides, back
    addBox(X(x0 - 0.3), X(door0 + 0.12), -0.05, zf + 0.35);
    addBox(X(door1 - 0.12), X(x1 + 0.3), -0.05, zf + 0.35);
    addBox(X(x0 - 0.3), X(x0), z0 - 0.2, zf + 0.35);
    addBox(X(x1), X(x1 + 0.3), z0 - 0.2, zf + 0.35);
    addBox(X(x0 - 0.3), X(x1 + 0.3), z0 - 0.4, z0);
  }

  private abductionInk() {
    const G = this.group, X = (a: number) => -a, PINK = "#ff2f9a", { x0, x1, zf, z0 } = SHOP, cx = X((x0 + x1) / 2);
    const wallPlane = (w: number, h: number, t: THREE.Texture) => new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: t, toneMapped: false, color: "#cfc6c6" }));
    // ── signage outside (layered neon) — unchanged brand: ABDUCTION over INK, blade sign, window lettering
    const backer = box(8.2, 1.9, 0.12, new THREE.MeshLambertMaterial({ color: "#0a0610" })); backer.position.set(cx, 4.55, zf + 0.33); G.add(backer);
    const s1 = neonWord("ABDUCTION", PINK, 7.6, 1.15, { track: 0.06 }); s1.position.set(cx, 4.82, zf + 0.42);
    const s2 = neonWord("— INK —", "#7af7ff", 4.4, 0.62, { outline: true, track: 0.18 }); s2.position.set(cx, 4.02, zf + 0.42);
    G.add(s1, s2); this.flick.push(s2);
    for (const y of [3.62, 5.48]) { const t = tube(8.0, PINK, 0.018); t.rotation.z = Math.PI / 2; t.position.set(cx, y, zf + 0.4); G.add(t); }
    const blade = box(0.12, 1.6, 0.9, new THREE.MeshLambertMaterial({ color: "#0a0610" })); blade.position.set(X(x0 + 0.05), 4.4, zf + 0.9); G.add(blade);
    const bladeT = neonWord("INK", PINK, 0.8, 1.4, { outline: true }); bladeT.rotation.y = Math.PI / 2; bladeT.position.set(X(x0 + 0.05) + 0.07, 4.4, zf + 0.9); G.add(bladeT);
    const bladeT2 = bladeT.clone(); bladeT2.rotation.y = -Math.PI / 2; bladeT2.position.x -= 0.14; G.add(bladeT2);
    // window neon: classic red "TATTOOS" + blue "OPEN" (faces the street; reads mirrored from inside, as real window neon does)
    const tat = neonWord("TATTOOS", "#ff3b30", 3.0, 0.75, { track: 0.08 }); tat.position.set(X(31.2), 2.45, zf + 0.06); G.add(tat); this.flick.push(tat);
    const opn = neonWord("OPEN", "#37b6ff", 1.3, 0.42, { outline: true }); opn.position.set(X(31.2), 1.85, zf + 0.06); G.add(opn);
    const wl = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 0.5), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false, map: tex(1024, 150, (g) => { g.fillStyle = "rgba(255,255,255,.85)"; g.font = "700 40px " + SANS; g.textAlign = "center"; g.fillText("CUSTOM · FLASH · COVER-UPS · WALK-INS", 512, 60); g.font = "600 28px " + SANS; g.fillStyle = "rgba(255,160,215,.9)"; g.fillText("OG INK CLAIMS · OFF-WORLD FINISHES", 512, 112); }) }));
    wl.position.set(X(31.2), 0.95, zf + 0.06); wl.scale.setScalar(0.9); G.add(wl);

    // ── interior walls: wainscot + brick with packed framed flash (one textured plane per wall)
    const midX = (X(x0) + X(x1)) / 2, wallW = x1 - x0, hgt = 3.5, dz = zf - z0;
    const back = wallPlane(wallW, hgt, shopWall(wallW, hgt, 11, 300, false)); back.position.set(midX, hgt / 2, z0 + 0.02); G.add(back);
    const outer = wallPlane(dz, hgt, shopWall(dz, hgt, 23, 300, false)); outer.rotation.y = Math.PI / 2; outer.position.set(X(x1) + 0.02, hgt / 2, (z0 + zf) / 2); G.add(outer);
    const inner = wallPlane(dz, hgt, shopWall(dz, hgt, 37, 300, false)); inner.rotation.y = -Math.PI / 2; inner.position.set(X(x0) - 0.02, hgt / 2, (z0 + zf) / 2); G.add(inner);
    // the 4 approved showcase portraits: framed + backlit, hung over the flash on the street-side (inner) wall
    const posters: [string, string][] = [["showcase_01_eth_cyan", "#29f3ff"], ["showcase_02_xrp_plasma", "#ff2fb4"], ["showcase_03_btc_uvgreen", "#8dff2b"], ["showcase_04_chrome", "#dfe7f2"]];
    const loader = new THREE.TextureLoader();
    posters.forEach(([file, col], i) => {
      const z = -1.45 - i * 1.42, wx = X(x0) - 0.05;
      const halo = new THREE.Mesh(new THREE.PlaneGeometry(1.34, 1.62), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
      const frame = box(0.05, 1.46, 1.2, new THREE.MeshStandardMaterial({ color: "#0b0a0f", metalness: 0.7, roughness: 0.3 }));
      const edgeN = box(0.02, 1.5, 1.24, new THREE.MeshBasicMaterial({ color: col, toneMapped: false }));
      const t = loader.load("/showcase/" + file + ".webp"); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
      const art = new THREE.Mesh(new THREE.PlaneGeometry(1.06, 1.325), new THREE.MeshBasicMaterial({ map: t, toneMapped: false }));
      halo.rotation.y = art.rotation.y = -Math.PI / 2;
      halo.position.set(wx - 0.005, 2.05, z); edgeN.position.set(wx - 0.015, 2.05, z); frame.position.set(wx - 0.04, 2.05, z); art.position.set(wx - 0.07, 2.05, z);
      G.add(halo, edgeN, frame, art);
      this.glow.push({ m: halo.material as THREE.MeshBasicMaterial, k: i * 1.7, base: 0.22 });
    });
    // ── back wall: 24 ABDUCTION INK framed flash posters (1024x1280 webp, paper ratio 4:5 kept), 2 rows x 12, salon-hung under the neon
    // ── ABDUCTION INK framed BY-layout posters on all three walls: one consistent 4:5 size, even spacing, clear of the showcases, shelves, lamp and desk
    const PW = 0.66, PH = 0.825, frameM = new THREE.MeshStandardMaterial({ color: "#0b0a0f", metalness: 0.7, roughness: 0.3 });
    const yTop = 2.47, yBot = 1.46; // row centres shared by every wall
    const hang = (name: string, wall: "back" | "outer" | "inner", u: number, y: number) => {
      const t = loader.load("/tattoos/wall/ab_" + name + ".webp"); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
      const art = new THREE.Mesh(new THREE.PlaneGeometry(PW, PH), new THREE.MeshBasicMaterial({ map: t, toneMapped: false }));
      if (wall === "back") {
        const frame = box(PW + 0.06, PH + 0.06, 0.04, frameM); frame.position.set(u, y, z0 + 0.06);
        art.position.set(u, y, z0 + 0.085); G.add(frame, art);
      } else {
        const outerW = wall === "outer", wx = outerW ? X(x1) : X(x0), sg = outerW ? 1 : -1;
        const frame = box(0.04, PH + 0.06, PW + 0.06, frameM); frame.position.set(wx + sg * 0.01, y, u);
        art.rotation.y = sg * Math.PI / 2; art.position.set(wx + sg * 0.035, y, u); G.add(frame, art);
      }
    };
    const spread = (a: number, b: number, n: number) => Array.from({ length: n }, (_, i) => a + (b - a) * (i + 0.5) / n);
    // back wall: 2 rows x 7, koi centred on the top row
    const BACK = [["samurai_back", "scifi_back_wings", "bw2_back_armor", "koi_seigaiha", "celestial_crescent_collar", "scifi_chest_plate", "btc_ink_mark"],
                  ["eth_ink_mark", "celestial_bands_set", "bw2_chest_chevron", "scifi_back_shield", "celestial_eye_diamond", "bw2_shoulder_crown", "scifi_pectoral_core"]];
    const bx = spread(X(x1), X(x0), 7);
    BACK.forEach((row, ri) => row.forEach((n, ci) => hang(n, "back", bx[ci], ri ? yBot : yTop)));
    // outer wall (bottle-shelf side): 2 rows x 3 in the clear stretch between the back corner and the shelves
    // outer wall (bottle-shelf side): one row of 6, evenly spaced, hung high above the shelves and the lamp
    const OUTER = ["celestial_rune_set", "xrp_ink_mark", "ape_ink_mark", "scifi_back_spine", "bw2_hex_monolith", "celestial_knee_hex_eye"];
    const oz = spread(z0, zf, 6);
    OUTER.forEach((n, ci) => hang(n, "outer", oz[ci], 2.95));
    // street-side wall: 2 stacked posters at each end of the 4 showcase portraits
    hang("scifi_hex_belt", "inner", (-7.4 + -6.31) / 2, yTop);
    hang("bw2_back_chevron", "inner", (-7.4 + -6.31) / 2, yBot);
    hang("bw2_diamond_monolith", "inner", (-0.85 + 0.3) / 2, yTop);
    hang("celestial_knee_hex_eye_b", "inner", (-0.85 + 0.3) / 2, yBot);
    // red neon "TATTOOS" over the back flash wall
    const sign = neonWord("TATTOOS", "#ff3b30", 3.2, 0.8, { track: 0.1 }); sign.position.set(midX, 3.2, z0 + 0.1); sign.scale.setScalar(0.75); G.add(sign);

    // ── real-shop floor: worn black & white checker (swaps the plain tile from shell())
    const chk = tex(512, 512, (g) => { g.fillStyle = "#101010"; g.fillRect(0, 0, 512, 512); g.fillStyle = "#d9d3c4"; g.fillRect(0, 0, 256, 256); g.fillRect(256, 256, 256, 256); const R = rnd(5); for (let i = 0; i < 1800; i++) { g.fillStyle = "rgba(0,0,0," + R() * 0.12 + ")"; g.fillRect(R() * 512, R() * 512, 3 + R() * 24, 1 + R() * 2); } g.strokeStyle = "rgba(0,0,0,.5)"; g.lineWidth = 3; g.strokeRect(0, 0, 512, 512); }, [wallW / 1.0, dz / 1.0]);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(wallW, dz), new THREE.MeshLambertMaterial({ map: chk, color: "#b8b0b4" }));
    floor.rotation.x = -Math.PI / 2; floor.position.set(midX, 0.016, (z0 + zf) / 2); G.add(floor);

    // ── hydraulic leather tattoo chair (faces the street, backrest reclined), chrome base, armrests
    const leather = new THREE.MeshStandardMaterial({ color: "#1a0c0c", roughness: 0.34, metalness: 0.12 });
    const chrome = new THREE.MeshStandardMaterial({ color: "#d0d3dc", roughness: 0.16, metalness: 1 });
    const chair = new THREE.Group();
    const bs = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.42, 0.06, 28), chrome); bs.position.y = 0.03;
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.09, 0.4, 14), chrome); post.position.y = 0.26;
    const seat = box(0.66, 0.12, 0.62, leather); seat.position.set(0, 0.46, 0);
    const backR = new THREE.Group(); const bk = box(0.66, 0.9, 0.12, leather); bk.position.y = 0.45; const hd = box(0.4, 0.22, 0.12, leather); hd.position.set(0, 1.0, 0.0); backR.add(bk, hd); backR.position.set(0, 0.5, -0.33); backR.rotation.x = -0.36;
    const leg = box(0.6, 0.09, 0.56, leather); leg.position.set(0, 0.4, 0.66); leg.rotation.x = -0.2; const legPost = box(0.07, 0.3, 0.07, chrome); legPost.position.set(0, 0.24, 0.42); chair.add(legPost);
    for (const sd of [-1, 1]) { const arm = box(0.09, 0.07, 0.56, leather); arm.position.set(sd * 0.42, 0.72, -0.02); const ap = box(0.05, 0.3, 0.05, chrome); ap.position.set(sd * 0.42, 0.56, -0.12); const pp = tube(0.62, "#8a2a2a", 0.008); pp.rotation.x = Math.PI / 2; pp.position.set(sd * 0.33, 0.52, 0); chair.add(arm, ap, pp); }
    chair.add(bs, post, seat, backR, leg);
    const CH = { x: X(31.7), z: -4.5 };
    chair.position.set(CH.x, 0.016, CH.z); G.add(chair);
    this.chair = { x: CH.x, z: CH.z - 0.06 };
    this.chairRig = { back: backR, leg, legPost };
    this.ab(CH.x - 0.5, CH.x + 0.5, CH.z - 0.5, CH.z + 0.2);
    // mayo tray: stainless rolling tray with ink caps, machine on a rest, wrapped tubes
    const tray = new THREE.Group();
    const tt = box(0.62, 0.025, 0.4, chrome); tt.position.y = 0.92; const tp = tube(0.9, "#aeb3bb", 0.012); tp.position.y = 0.46; const tb = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.26, 0.04, 16), chrome); tb.position.y = 0.02;
    tray.add(tt, tp, tb);
    ["#141018", "#e5453f", "#2a5d9f", "#e7b33a", "#2f7a4a", "#29f3ff"].forEach((c, i) => { const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.018, 0.03, 10), new THREE.MeshStandardMaterial({ color: c, emissive: new THREE.Color(c), emissiveIntensity: c === "#29f3ff" ? 1.2 : 0.2, roughness: 0.3 })); cup.position.set(-0.22 + i * 0.085, 0.95, 0.11); tray.add(cup); });
    const mach = box(0.16, 0.05, 0.05, new THREE.MeshStandardMaterial({ color: "#2a2a2e", metalness: 0.7, roughness: 0.3 })); mach.position.set(0.1, 0.955, -0.08); mach.rotation.y = 0.3; tray.add(mach);
    tray.position.set(X(33.1), 0.016, -4.0); tray.rotation.y = 0.2; G.add(tray);
    this.ab(X(33.4), X(32.8), -4.25, -3.75);
    // warm overhead task lamp (articulated arm) — the one practical light over the chair
    const lamp = new THREE.Group();
    const lb2 = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, 0.05, 18), chrome); lb2.position.y = 0.025;
    const l1 = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 2.0, 8), chrome); l1.position.y = 1.0;
    const l2 = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 1.1, 8), chrome); l2.rotation.z = Math.PI / 2 - 0.12; l2.position.set(-0.52, 2.02, 0);
    const shade = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.24, 20, 1, true), new THREE.MeshStandardMaterial({ color: "#121214", metalness: 0.6, roughness: 0.4, side: THREE.DoubleSide })); shade.position.set(-1.05, 1.98, 0);
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 8), new THREE.MeshBasicMaterial({ color: "#fff1d6", toneMapped: false })); bulb.position.set(-1.05, 1.9, 0);
    lamp.add(lb2, l1, l2, shade, bulb); lamp.position.set(X(30.6), 0.016, -4.4); G.add(lamp);
    const warm = new THREE.PointLight("#ffd6a0", 6, 6.5, 1.4); warm.position.set(CH.x + 0.0, 2.0, CH.z + 0.1); G.add(warm); this.lamp = warm; this.lampBase = 6;
    // ── ink bottle rack on the outer wall (lit shelves, all five finishes) + wall-mounted bottles
    for (const sy of [1.5, 1.85, 2.2]) {
      const shelf = box(2.6, 0.045, 0.22, new THREE.MeshStandardMaterial({ color: "#2a1d14", roughness: 0.6 })); shelf.position.set(X(x1) + 0.13 * -1 * -1 - 0.0, sy, -2.2); shelf.rotation.y = Math.PI / 2; shelf.position.x = X(x1 - 0.15); G.add(shelf);
      const lit = box(0.015, 0.015, 2.5, new THREE.MeshBasicMaterial({ color: "#ffd6a0", toneMapped: false })); lit.position.set(X(x1 - 0.04), sy - 0.03, -2.2); G.add(lit);
      for (let i = 0; i < 10; i++) {
        const c = ["#141018", "#29f3ff", "#ff2fb4", "#8dff2b", "#dfe7f2", "#e5453f", "#2a5d9f", "#e7b33a"][(i + Math.round(sy * 7)) % 8];
        const glowy = c !== "#141018" && c !== "#dfe7f2";
        const m = c === "#dfe7f2" ? new THREE.MeshStandardMaterial({ color: c, metalness: 1, roughness: 0.15 }) : new THREE.MeshStandardMaterial({ color: c, emissive: new THREE.Color(glowy ? c : "#000"), emissiveIntensity: glowy ? 0.9 : 0, roughness: 0.3, transparent: true, opacity: 0.95 });
        const bt = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.04, 0.14, 12), m); bt.position.set(X(x1 - 0.15), sy + 0.095, -3.35 + i * 0.25); G.add(bt);
        const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.03, 8), new THREE.MeshStandardMaterial({ color: "#111" })); cap.position.set(X(x1 - 0.15), sy + 0.18, -3.35 + i * 0.25); G.add(cap);
      }
    }
    // ── glass display counter / booking desk with flash binders + register
    const cw = new THREE.MeshStandardMaterial({ color: "#2b1b12", roughness: 0.55, metalness: 0.1 });
    const counter = box(2.3, 1.0, 0.72, cw); counter.position.set(X(26.9), 0.5, -5.2); G.add(counter);
    const glassC = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.6, 0.02), new THREE.MeshPhysicalMaterial({ color: "#bfe8ff", transparent: true, opacity: 0.18, roughness: 0.05, depthWrite: false })); glassC.position.set(X(26.9), 0.62, -4.83); G.add(glassC);
    const cTop = box(2.4, 0.06, 0.82, new THREE.MeshStandardMaterial({ color: "#d8d2c4", roughness: 0.25, metalness: 0.2 })); cTop.position.set(X(26.9), 1.03, -5.2); G.add(cTop);
    for (let i = 0; i < 4; i++) { const bn = box(0.34, 0.05, 0.28, new THREE.MeshStandardMaterial({ color: ["#7a1d1d", "#1b3f6b", "#2a2a2a", "#2f6b3a"][i], roughness: 0.6 })); bn.position.set(X(26.1 + i * 0.4), 1.09 + (i % 2) * 0.05, -5.2); bn.rotation.y = (i - 1.5) * 0.12; G.add(bn); }
    const regScr = new THREE.Mesh(new THREE.PlaneGeometry(0.55, 0.36), new THREE.MeshBasicMaterial({ toneMapped: false, map: tex(320, 210, (g) => { g.fillStyle = "#12020c"; g.fillRect(0, 0, 320, 210); g.strokeStyle = PINK; g.lineWidth = 4; g.strokeRect(4, 4, 312, 202); g.fillStyle = PINK; g.font = "900 30px " + SANS; g.textAlign = "center"; g.fillText("CLAIM YOUR", 160, 80); g.fillText("OG INK", 160, 122); g.fillStyle = "#7af7ff"; g.font = "700 17px " + SANS; g.fillText("FREE FOR INKED ALIENS", 160, 166); }) }));
    regScr.position.set(X(27.6), 1.34, -5.45); regScr.rotation.x = -0.2; G.add(regScr);
    this.ab(X(25.7), X(28.1), -5.62, -4.78);
    // stand-here floor mark: the Alien waits here while you pick flash; the shop camera frames it
    const at = new THREE.Vector3(X(29.1), 0, -2.7); this.spots.ink.copy(at);
    const mark = new THREE.Mesh(new THREE.CircleGeometry(0.62, 40), new THREE.MeshBasicMaterial({ color: "#000", transparent: true, opacity: 0.35, depthWrite: false })); mark.rotation.x = -Math.PI / 2; mark.position.set(at.x, 0.03, at.z); G.add(mark);
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.6, 0.66, 40), new THREE.MeshBasicMaterial({ color: "#ffd6a0", toneMapped: false })); ring.rotation.x = -Math.PI / 2; ring.position.set(at.x, 0.035, at.z); G.add(ring);
    this.hots.push({ target: { kind: "ink", label: "ABDUCTION INK · get inked" }, at: at.clone().setY(1.2), r: 2.6 });
    this.hots.push({ target: { kind: "ink", label: "ABDUCTION INK · booking desk" }, at: new THREE.Vector3(X(26.9), 1.2, -4.3), r: 1.7 });
  }

  private offworld() {
    const G = this.group, X = (a: number) => a, MINT = "#5dffc6", { x0, x1, zf } = SHOP, cx = X((x0 + x1) / 2);
    const backer = box(8.2, 1.9, 0.12, new THREE.MeshLambertMaterial({ color: "#060a09" })); backer.position.set(cx, 4.55, zf + 0.33); G.add(backer);
    const s1 = neonWord("OFFWORLD", MINT, 7.4, 1.25, { track: 0.12 }); s1.position.set(cx, 4.78, zf + 0.42);
    const s2 = neonWord("SUPPLY FOR THE ABDUCTED", "#e9fff7", 5.4, 0.36, { track: 0.2, weight: "700" }); s2.position.set(cx, 3.98, zf + 0.42);
    G.add(s1, s2); this.flick.push(s2);
    for (const y of [3.62, 5.48]) { const t = tube(8.0, MINT, 0.018); t.rotation.z = Math.PI / 2; t.position.set(cx, y, zf + 0.4); G.add(t); }
    const blade = box(0.12, 1.6, 0.9, new THREE.MeshLambertMaterial({ color: "#060a09" })); blade.position.set(X(x0 + 0.05), 4.4, zf + 0.9); G.add(blade);
    const bladeT = neonWord("OFF", MINT, 0.8, 1.4, { outline: true }); bladeT.rotation.y = -Math.PI / 2; bladeT.position.set(X(x0 + 0.05) - 0.07, 4.4, zf + 0.9); G.add(bladeT);
    const bladeT2 = bladeT.clone(); bladeT2.rotation.y = Math.PI / 2; bladeT2.position.x += 0.14; G.add(bladeT2);
    const wl = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 0.9), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false, map: tex(1024, 200, (g) => { g.fillStyle = "rgba(255,255,255,.9)"; g.font = "700 46px " + SANS; g.textAlign = "center"; g.fillText("DROP 001 · WEAR FROM BEYOND", 512, 86); g.font = "600 30px " + SANS; g.fillStyle = "rgba(150,255,220,.9)"; g.fillText("HEADWEAR · CHAINS · OUTERWEAR · FIT SCANNER", 512, 150); }) }));
    wl.scale.setScalar(0.8); wl.position.set(X(31.2), 0.9, zf + 0.16); G.add(wl);
    // ── HD stock (Dec 17 2026): replaces every placeholder garment / mannequin coat / pedestal piece.
    // Back-wall rail uses the teaser layout (offworld_layout.json: 6 pieces, 1.4 m apart, centred), with the
    // approved cheetah v5c in the cheetah slot; approved brown v5 on the window mannequin stand.
    this.stockOffworld(G, X, MINT);
    // checkout counter
    const counter = box(2.0, 1.0, 0.7, new THREE.MeshStandardMaterial({ color: "#e6ecea", roughness: 0.3, metalness: 0.1 })); counter.position.set(X(30.9), 0.5, -6.3); G.add(counter);
    const cStrip = box(2.0, 0.03, 0.02, new THREE.MeshBasicMaterial({ color: MINT, toneMapped: false })); cStrip.position.set(X(30.9), 0.95, -5.94); G.add(cStrip);
    const logoWall = neonWord("OFFWORLD", MINT, 2.6, 0.5, { outline: true, track: 0.15 }); logoWall.position.set(X(30.9), 2.5, SHOP.z0 + 0.06); G.add(logoWall);
    // fitting mirror (tall, framed) + FIT SCANNER pedestal in front of it
    const mirror = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 2.3), new THREE.MeshStandardMaterial({ color: "#7f8a8c", metalness: 1, roughness: 0.06 }));
    mirror.position.set(X(29.0), 1.35, SHOP.z0 + 0.08); G.add(mirror);
    const mf = box(1.24, 2.44, 0.03, new THREE.MeshBasicMaterial({ color: MINT, toneMapped: false })); mf.position.set(X(29.0), 1.35, SHOP.z0 + 0.05); G.add(mf);
    const at = new THREE.Vector3(X(29.4), 0, -3.4); this.spots.fit.copy(at);
    this.pedestal(at, MINT, "#e9fff7");
    this.hots.push({ target: { kind: "fit", label: "OFFWORLD · fit scanner" }, at: at.clone().setY(1.2), r: 2.6 });
    this.hots.push({ target: { kind: "fit", label: "OFFWORLD · checkout" }, at: new THREE.Vector3(X(30.9), 1.2, -5.8), r: 1.7 });
    // props that block (racks, plinths, counter, window mannequin)
    for (const rz of [-1.8, -4.6]) this.ab(X(33.25), X(34.4), rz - 1.2, rz + 1.2);
    for (const [px, pz] of [[26.3, -1.9], [26.3, -4.0], [28.6, -6.2]]) this.ab(X(px - 0.36), X(px + 0.36), pz - 0.36, pz + 0.36);
    this.ab(X(29.85), X(31.95), -6.7, -5.92);
    this.ab(X(30.9), X(31.5), -0.9, -0.3);
  }


  /** OFFWORLD HD stock: web-optimised copies (meshopt + webp) of our wearables/accessories in /offworld/. */
  stockLoaded: string[] = [];
  stockErrors: string[] = [];
  stockReady: Promise<void> = Promise.resolve();
  private stockOffworld(G: THREE.Group, X: (a: number) => number, MINT: string) {
    const { z0 } = SHOP, cx = X((SHOP.x0 + SHOP.x1) / 2);
    const metal = new THREE.MeshStandardMaterial({ color: "#a9b3b1", roughness: 0.25, metalness: 1 });
    const dark = new THREE.MeshStandardMaterial({ color: "#0e1413", roughness: 0.3, metalness: 0.4 });
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const cache = new Map<string, Promise<THREE.Object3D>>();
    const load = (f: string) => {
      if (!cache.has(f)) cache.set(f, loader.loadAsync("/offworld/" + f).then((g) => {
        g.scene.traverse((o) => {
          const m = o as THREE.Mesh;
          if (!m.isMesh) return;
          if (/icosphere/i.test(m.name)) m.visible = false;
        });
        this.stockLoaded.push(f);
        return g.scene as THREE.Object3D;
      }).catch((e) => { this.stockErrors.push(f + ": " + String(e)); throw e; }));
      return cache.get(f)!;
    };
    /** Bake skinning at bind pose into static meshes (skinned clones would follow the shared skeleton at the origin). */
    const bake = (src: THREE.Object3D) => {
      src.updateMatrixWorld(true);
      const out = new THREE.Group();
      src.traverse((o) => {
        const m = o as THREE.SkinnedMesh;
        if (!(m as THREE.Mesh).isMesh || !m.visible) return;
        const g = m.geometry.clone();
        if (m.isSkinnedMesh) {
          m.skeleton.update();
          // quantized (normalized int) attributes would clamp baked metre values: bake into Float32 attributes
          for (const an of ["position", "normal"]) {
            const a = g.attributes[an] as THREE.BufferAttribute | undefined;
            if (!a) continue;
            const f = new Float32Array(a.count * 3);
            for (let i = 0; i < a.count; i++) { f[i * 3] = a.getX(i); f[i * 3 + 1] = a.getY(i); f[i * 3 + 2] = a.getZ(i); }
            g.setAttribute(an, new THREE.BufferAttribute(f, 3));
          }
          const pos = g.attributes.position, nor = g.attributes.normal;
          const v = new THREE.Vector3(), n = new THREE.Vector3();
          for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i); m.applyBoneTransform(i, v); pos.setXYZ(i, v.x, v.y, v.z);
            if (nor) { n.fromBufferAttribute(nor, i); m.applyBoneTransform(i, n).sub(m.applyBoneTransform(i, v.set(0, 0, 0))); nor.setXYZ(i, n.x, n.y, n.z); }
          }
          pos.needsUpdate = true; if (nor) nor.needsUpdate = true;
          g.deleteAttribute("skinIndex"); g.deleteAttribute("skinWeight");
        }
        g.applyMatrix4(m.matrixWorld);
        g.computeBoundingBox(); g.computeBoundingSphere();
        const mesh = new THREE.Mesh(g, m.material);
        mesh.name = m.name;
        out.add(mesh);
      });
      return out;
    };
    /** recentre: bbox centred on x/z; anchor top/bottom/centre placed at y = 0 */
    const prep = (src: THREE.Object3D, anchor: "top" | "bottom" | "center") => {
      const c = bake(src);
      const bb = new THREE.Box3();
      for (const o of c.children) bb.union((o as THREE.Mesh).geometry.boundingBox!);
      const ctr = bb.getCenter(new THREE.Vector3());
      const y = anchor === "top" ? bb.max.y : anchor === "bottom" ? bb.min.y : ctr.y;
      for (const o of c.children) { o.position.set(-ctr.x, -y, -ctr.z); }
      const g = new THREE.Group(); g.add(c);
      g.userData.size = bb.getSize(new THREE.Vector3());
      return g;
    };
    const jobs: Promise<unknown>[] = [];
    const put = (file: string, anchor: "top" | "bottom" | "center", place: (g: THREE.Group) => void) => {
      jobs.push(load(file).then((src) => { const g = prep(src, anchor); place(g); G.add(g); }).catch(() => {}));
    };

    // back-wall rail (chrome) with the 6 teaser-layout pieces, facing into the shop (+z)
    const railZ = z0 + 0.36, railY = 2.02;
    const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 8.6, 12), metal); rail.rotation.z = Math.PI / 2; rail.position.set(cx, railY, railZ); G.add(rail);
    for (const dx of [-4.3, 4.3]) { const br = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.36, 8), metal); br.rotation.x = Math.PI / 2; br.position.set(cx + dx, railY, railZ - 0.18); G.add(br); }
    const railLight = box(8.4, 0.03, 0.05, new THREE.MeshBasicMaterial({ color: "#e9fff7", toneMapped: false })); railLight.position.set(cx, 2.75, z0 + 0.1); G.add(railLight);
    // layout from offworld_layout.json (x offsets from OFFWORLD centre); cheetah slot = approved cheetah v5c
    const railItems: [string, number][] = [
      ["coat_black_fur_v4.glb", -3.6], ["coat_blue_fur_v4.glb", -2.2], ["humans_tee.glb", -0.8],
      ["coat_purple_v4.glb", 0.8], ["coat_hot_pink_v4.glb", 2.2], ["coat_cheetah_v5c.glb", 3.6],
    ];
    for (const [f, dx] of railItems) {
      const hook = new THREE.Mesh(new THREE.TorusGeometry(0.03, 0.006, 6, 14, Math.PI * 1.5), metal); hook.position.set(cx + dx, railY - 0.03, railZ); G.add(hook);
      put(f, "top", (g) => { g.rotation.y = 0; g.position.set(cx + dx, railY - 0.08, railZ + 0.05); });
    }

    // outer-wall racks -> accessory rails: bandanas + chains
    const sideX = X(33.62);
    const sideItems: [number, string[]][] = [
      [-1.8, ["acc_blue_bandana.glb", "acc_red_bandana.glb", "acc_orange_bandana.glb", "acc_pink_bandana.glb"]],
      [-4.6, ["acc_Gold.glb", "acc_Rose_gold.glb", "acc_white_gold.glb", "acc_Black_diamond.glb"]],
    ];
    for (const [rz, items] of sideItems) {
      const rail2 = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 2.2, 8), metal); rail2.rotation.x = Math.PI / 2; rail2.position.set(sideX, 1.95, rz); G.add(rail2);
      for (const dz of [-1.1, 1.1]) { const up = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 1.95, 8), metal); up.position.set(sideX, 0.975, rz + dz); G.add(up); }
      const light = box(0.04, 0.03, 2.1, new THREE.MeshBasicMaterial({ color: "#e9fff7", toneMapped: false })); light.position.set(X(33.9), 2.35, rz); G.add(light);
      items.forEach((f, i) => {
        const zz = rz - 0.78 + i * 0.52;
        put(f, "top", (g) => {
          g.scale.setScalar(f.includes("bandana") ? 1.35 : 1.25);
          g.rotation.y = -Math.PI / 2;
          g.position.set(sideX - 0.14, 1.9, zz);
        });
      });
    }

    // pedestals -> accessory stands
    const ped: [number, number, string][] = [[26.3, -1.9, "acc_buckle_hat.glb"], [26.3, -4.0, "acc_GOchain.glb"], [28.6, -6.2, "acc_Gold.glb"]];
    for (const [px, pz, f] of ped) {
      const pl = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.38, 0.95, 28), dark); pl.position.set(X(px), 0.475, pz); G.add(pl);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.345, 0.012, 6, 40), new THREE.MeshBasicMaterial({ color: MINT, toneMapped: false })); ring.rotation.x = Math.PI / 2; ring.position.set(X(px), 0.96, pz); G.add(ring);
      const beamM = new THREE.MeshBasicMaterial({ color: MINT, transparent: true, opacity: 0.08, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
      const cone = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.34, 0.9, 24, 1, true), beamM); cone.position.set(X(px), 1.42, pz); G.add(cone);
      put(f, "bottom", (g) => {
        const sz = g.userData.size as THREE.Vector3;
        g.scale.setScalar((f.includes("buckle_hat") ? 0.5 : 0.42) / Math.max(sz.x, sz.y, sz.z));
        g.position.set(X(px), 1.1, pz);
        this.spin.push({ o: g, k: 0.5, bob: 0.02, y0: 1.1 });
      });
    }

    // window mannequin stand with the approved brown v5 coat
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.75, 8), metal); pole.position.set(X(31.2), 0.4, -0.6); G.add(pole);
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.04, 24), metal); foot.position.set(X(31.2), 0.12, -0.6); G.add(foot);
    put("coat_brown_v5.glb", "bottom", (g) => { g.rotation.y = 0; g.position.set(X(31.2), 0.74, -0.6); });

    // lighting for the PBR stock
    const key = new THREE.PointLight("#fff4e8", 22, 10, 1.2); key.position.set(cx, 3.0, z0 + 2.2); G.add(key);
    const key2 = new THREE.PointLight("#eafff7", 12, 8, 1.2); key2.position.set(X(32.2), 2.6, -3.0); G.add(key2);
    const key3 = new THREE.PointLight("#fff4e8", 6, 6, 1.4); key3.position.set(X(31.2), 2.6, -0.2); G.add(key3);

    this.stockReady = Promise.all(jobs).then(() => undefined);
  }

  /** glowing scanner disc the avatar stands on (flush with the floor, so it never blocks walking) */
  /** flat floor disc the Alien stands on in OFFWORLD (nothing floats at head height) */
  private pedestal(at: THREE.Vector3, c1: string, c2: string) {
    const G = this.group;
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.75, 0.8, 0.06, 40), new THREE.MeshStandardMaterial({ color: "#0b0a10", roughness: 0.25, metalness: 0.6 }));
    disc.position.set(at.x, 0.03, at.z); G.add(disc);
    const r1 = new THREE.Mesh(new THREE.TorusGeometry(0.72, 0.018, 8, 64), new THREE.MeshBasicMaterial({ color: c1, toneMapped: false })); r1.rotation.x = Math.PI / 2; r1.position.set(at.x, 0.065, at.z); G.add(r1);
    const r2 = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.01, 6, 48), new THREE.MeshBasicMaterial({ color: c2, toneMapped: false, transparent: true, opacity: 0.85 })); r2.rotation.x = Math.PI / 2; r2.position.set(at.x, 0.07, at.z); G.add(r2);
  }

  update(t: number, motion: boolean) {
    for (const s of this.spin) {
      if (s.k) s.o.rotation.y = t * s.k;
      if (s.bob && s.y0 !== undefined) s.o.position.y = s.y0 + (s.bob > 0.5 ? Math.sin(t * 1.3) * 0.75 + 0.75 : Math.sin(t * 1.7 + s.k * 9) * s.bob);
    }
    for (const g of this.glow) { const k = 0.75 + 0.25 * Math.sin(t * 2 + g.k); if ((g.m as THREE.MeshStandardMaterial).isMeshStandardMaterial) (g.m as THREE.MeshStandardMaterial).emissiveIntensity = g.base * k; else g.m.opacity = g.base * k; }
    for (const [i, m] of this.flick.entries()) { const on = !motion || Math.sin(t * 11 + i * 5) > -0.94 || Math.sin(t * 1.9 + i) > 0.25; (m.material as THREE.MeshBasicMaterial).opacity = on ? 1 : 0.3; }
  }
}
