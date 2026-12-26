/**
 * ABDUCTION INK — approved standalone rigged MML tattoo traits (Dec 12 2026): 4 logos × 5 finishes = 20 GLBs.
 * Each GLB carries a chest piece + a face piece, skin-hugging meshes skinned to the exact 89-bone Alien armature
 * (inverse binds identical to the body), so they re-bind onto any complete Alien by bone name (Studio bindToBody).
 * Materials load straight from the GLB (KHR_materials_emissive_strength / specular / ior, PBR metal-rough, alpha BLEND);
 * on top we only add: the getting-inked reveal (shader discard edge), a stencil ghost, wet sheen, the glow breathing,
 * a chrome reflection map and the blacklight (UV) response. Read-only GETs of static files; nothing is written anywhere.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { AlienBody } from "./alien";

export type InkLogo = "btc" | "eth" | "xrp" | "ape";
export type InkFinish = "og" | "slime_glow" | "liquid_chrome" | "bio_cyan" | "plasma_pink";
export type InkSlot = "chest" | "face";
/** one tattoo in one slot: chest and face are independent slots (mix logos / finishes freely) */
export type InkPiece = { logo: InkLogo; finish: InkFinish };
export type InkReq = InkPiece & { slot: InkSlot };

export const LOGOS: { id: InkLogo; name: string; sub: string }[] = [
  { id: "btc", name: "Bitcoin", sub: "₿ chest + under-eye" },
  { id: "eth", name: "Ethereum", sub: "6-facet shaded" },
  { id: "xrp", name: "XRP", sub: "Ledger mark" },
  { id: "ape", name: "ApeCoin", sub: "Gorilla mark" },
];
export const FINISHES: { id: InkFinish; name: string; note: string; color: string; glow: boolean }[] = [
  { id: "og", name: "OG Black", note: "Classic matte black ink", color: "#141018", glow: false },
  { id: "slime_glow", name: "Radioactive Slime", note: "Wet acid-green · glows under UV", color: "#8dff2b", glow: true },
  { id: "liquid_chrome", name: "Liquid Chrome", note: "Solidified mirror-metal ink", color: "#dfe7f2", glow: false },
  { id: "bio_cyan", name: "Bioluminescent Cyan", note: "Living ice-cyan glow", color: "#29f3ff", glow: true },
  { id: "plasma_pink", name: "Plasma Pink", note: "White-hot magenta plasma", color: "#ff2fb4", glow: true },
];
export const SLOTS: { id: InkSlot; name: string; sub: string }[] = [
  { id: "chest", name: "Chest Tattoo", sub: "Left pec" },
  { id: "face", name: "Face Tattoo", sub: "Under the left eye" },
];
export const traitUrl = (logo: InkLogo, finish: InkFinish) => "/tattoos/glb/alien_" + logo + "_tattoo_" + finish + "_trait.glb";
export const flashUrl = (logo: InkLogo, finish: InkFinish) => "/tattoos/flash/" + logo + "_" + finish + ".webp";
export const ALL_TRAITS = LOGOS.flatMap((l) => FINISHES.map((f) => ({ logo: l.id, finish: f.id, url: traitUrl(l.id, f.id) })));

const srcCache = new Map<string, Promise<THREE.Group>>();
export function prefetchTrait(logo: InkLogo, finish: InkFinish) {
  const url = traitUrl(logo, finish);
  let p = srcCache.get(url);
  if (!p) { p = new GLTFLoader().loadAsync(url).then((g) => g.scene); srcCache.set(url, p); p.catch(() => srcCache.delete(url)); }
  return p;
}

let envTex: THREE.Texture | null = null;
function chromeEnv(renderer: THREE.WebGLRenderer) { if (!envTex) { const pm = new THREE.PMREMGenerator(renderer); envTex = pm.fromScene(new RoomEnvironment(), 0.04).texture; pm.dispose(); } return envTex; }

type Std = THREE.MeshStandardMaterial;
type SlotFx = { root: THREE.Object3D; piece: InkPiece; mesh: THREE.SkinnedMesh; mat: Std; u: { value: number }; stencil: THREE.SkinnedMesh | null; rough: number; emis: number; env: number; uvs: Float32Array };
/** uv pairs read through the accessor (works for interleaved / offset buffers too) */
const uvFlat = (a?: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => { const n = a ? a.count : 0, o = new Float32Array(n * 2); for (let i = 0; i < n; i++) { o[i * 2] = a!.getX(i); o[i * 2 + 1] = a!.getY(i); } return o; };
const meshSlot = (name: string): InkSlot => (/face/i.test(name) ? "face" : "chest");

/** The tattoos on the Alien: an independent chest slot and face slot, each its own trait GLB piece. */
export class TraitInk {
  body: AlienBody;
  renderer: THREE.WebGLRenderer;
  slots = new Map<InkSlot, SlotFx>();
  uvK = 0;
  private seq: Record<InkSlot, number> = { chest: 0, face: 0 };
  constructor(body: AlienBody, renderer: THREE.WebGLRenderer) { this.body = body; this.renderer = renderer; }
  piece(slot: InkSlot) { return this.slots.get(slot)?.piece || null; }

  /** put a piece in one slot (null = clean skin there). hidden = ink starts invisible (the getting-inked reveal follows). */
  async set(slot: InkSlot, p: InkPiece | null, hidden = false) {
    const seq = ++this.seq[slot];
    const cur = this.slots.get(slot);
    if (p && cur && cur.piece.logo === p.logo && cur.piece.finish === p.finish) { if (hidden) cur.u.value = 0; return true; }
    if (!p) { this.clear(slot); return true; }
    let src: THREE.Group;
    try { src = await prefetchTrait(p.logo, p.finish); } catch (e) { console.warn("[ink] trait failed", p, e); return false; }
    if (seq !== this.seq[slot]) return false;
    this.clear(slot);
    const part = SkeletonUtils.clone(src) as THREE.Group;
    const B = this.body;
    let fx: SlotFx | null = null;
    const drop: THREE.Object3D[] = [];
    part.traverse((o) => {
      const m = o as THREE.SkinnedMesh; if (!m.isSkinnedMesh) return;
      if (meshSlot(m.name) !== slot) { drop.push(m); return; }   // keep only this slot's named mesh
      m.frustumCulled = false; m.renderOrder = 3;
      const bones = m.skeleton.bones.map((b) => B.bones[b.name] || b);
      m.bind(new THREE.Skeleton(bones, m.skeleton.boneInverses.map((x) => x.clone())), m.bindMatrix);
      const mat = (m.material as Std).clone();
      mat.transparent = true; mat.depthWrite = false; mat.polygonOffset = true; mat.polygonOffsetFactor = -4; mat.polygonOffsetUnits = -4;
      if (mat.metalness > 0.5 && !mat.envMap) { mat.envMap = chromeEnv(this.renderer); mat.envMapIntensity = 1.35; }
      const F = FINISHES.find((f) => f.id === p.finish)!;
      const u = { value: hidden ? 0 : 2 }, edge = { value: new THREE.Color(F.glow ? F.color : "#ff8ad8") };
      mat.onBeforeCompile = (sh) => {
        sh.uniforms.uReveal = u; sh.uniforms.uEdge = edge;
        sh.fragmentShader = "uniform float uReveal;\nuniform vec3 uEdge;\n" + sh.fragmentShader
          .replace("#include <map_fragment>", "#include <map_fragment>\n float rvE = uReveal * 1.14 - vMapUv.y + 0.025 * sin(vMapUv.x * 38.0 + uReveal * 24.0); if (rvE < 0.0) discard;")
          .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\n if (rvE < 0.06) totalEmissiveRadiance += uEdge * (1.0 - rvE / 0.06) * 2.2 * diffuseColor.a;");
      };
      mat.customProgramCacheKey = () => "abdink-reveal";
      m.material = mat;
      const uvA = m.geometry.attributes.uv as THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined;
      fx = { root: part, piece: { ...p }, mesh: m, mat, u, stencil: null, rough: mat.roughness, emis: mat.emissiveIntensity, env: mat.envMapIntensity, uvs: uvFlat(uvA) };
    });
    for (const d of drop) d.parent?.remove(d);
    if (!fx) return false;
    B.scene.add(part);
    this.slots.set(slot, fx);
    this.setUV(this.uvK);
    return true;
  }
  clear(slot?: InkSlot) {
    for (const s of slot ? [slot] : ([...this.slots.keys()] as InkSlot[])) {
      const f = this.slots.get(s); if (!f) continue;
      this.dropStencil(s);
      f.root.parent?.remove(f.root); f.mat.dispose();
      this.slots.delete(s);
    }
  }
  // ───────── getting-inked hooks (InkJob) ─────────
  beginInk(slot: InkSlot) {
    const f = this.slots.get(slot); if (!f) return;
    f.u.value = 0;
    if (!f.stencil) {
      const st = new THREE.MeshBasicMaterial({ map: f.mat.map, color: "#9a6bff", transparent: true, opacity: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, toneMapped: false });
      st.onBeforeCompile = (sh) => { sh.fragmentShader = sh.fragmentShader.replace("#include <map_fragment>", "#include <map_fragment>\n diffuseColor.rgb = diffuse; diffuseColor.a = smoothstep(0.08, 0.5, diffuseColor.a) * opacity;"); };
      st.customProgramCacheKey = () => "abdink-stencil";
      const m = new THREE.SkinnedMesh(f.mesh.geometry, st);
      m.frustumCulled = false; m.renderOrder = 2; f.mesh.parent!.add(m);
      m.position.copy(f.mesh.position); m.quaternion.copy(f.mesh.quaternion); m.scale.copy(f.mesh.scale);
      m.bind(f.mesh.skeleton, f.mesh.bindMatrix);
      f.stencil = m;
    }
  }
  stencil(slot: InkSlot, a: number) { const f = this.slots.get(slot); if (f?.stencil) { (f.stencil.material as THREE.MeshBasicMaterial).opacity = a; f.stencil.visible = a > 0.001; } }
  reveal(slot: InkSlot, p: number) { const f = this.slots.get(slot); if (f) f.u.value = p; }
  sheen(slot: InkSlot, k: number) { const f = this.slots.get(slot); if (f) f.mat.roughness = f.rough + (0.08 - f.rough) * k; }
  private dropStencil(slot: InkSlot) { const f = this.slots.get(slot); if (f?.stencil) { f.stencil.parent?.remove(f.stencil); (f.stencil.material as THREE.Material).dispose(); f.stencil = null; } }
  endInk(slot: InkSlot) { const f = this.slots.get(slot); if (!f) return; f.u.value = 2; f.mat.roughness = f.rough; this.dropStencil(slot); }
  /** world position on the piece at the reveal edge (the needle tip): nearest vertex to (u, v), skinned */
  tipAt(slot: InkSlot, u: number, v: number, out: THREE.Vector3) {
    const f = this.slots.get(slot); if (!f || !f.uvs.length) return false;
    let best = -1, bd = 1e9; const a = f.uvs;
    for (let i = 0; i < a.length; i += 2) { const d = (a[i] - u) ** 2 + (a[i + 1] - v) ** 2; if (d < bd) { bd = d; best = i >> 1; } }
    if (best < 0) return false;
    f.mesh.getVertexPosition(best, out); f.mesh.localToWorld(out); return true;
  }
  /** 0..1 blacklight: glow inks charge up, chrome dims to what the UV tube gives it */
  setUV(k: number) {
    this.uvK = k;
    for (const f of this.slots.values()) {
      if (f.emis > 0 && f.mat.emissiveMap) f.mat.userData.uvBoost = 1 + 0.5 * k;
      if (f.mat.envMap) f.mat.envMapIntensity = f.env * (1 - 0.8 * k);
    }
  }
  tick(t: number) {
    for (const f of this.slots.values()) {
      if (!(f.emis > 0 && f.mat.emissiveMap)) continue;
      const b = (f.mat.userData.uvBoost as number) || 1;
      f.mat.emissiveIntensity = f.emis * b * (0.9 + 0.1 * Math.sin(t * 2.2));
    }
  }
}
