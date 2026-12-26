/**
 * ABDUCTION INK · BODY INK — full-body standalone rigged tattoo traits (Dec 13 2026).
 * Each GLB is one skin-hugging bodysuit mesh skinned to the exact 89-bone Alien armature; it re-binds onto the live Alien by
 * bone name (Studio bindToBody), same as the chest / face pieces. Files are 10-14 MB, so loading is a staged, cancelable
 * pipeline (download with real byte progress → parse → texture upload + shader warm-up → lock) and every stage is reported
 * to the HUD. The lock-on is a feet-to-head energy scan (shader discard edge + scan ring + rim-light pulse + camera kick).
 * Read-only GETs of static files; nothing is written anywhere.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { AlienBody } from "./alien";

export type BodyId = "celestial_sigil" | "scifi_glow" | "bold_blackwork_v2" | "bold_blackwork_samurai";
/** FULL FACE / HEAD INK (live editor catalog, unknowns_test/Glb/ink_face_*): its own layer, can stack with the single face tat */
export type FaceInkId = "ff_celestial_sigil" | "ff_scifi_glow" | "ff_bold_blackwork" | "ff_bold_blackwork_samurai";
export type InkTraitId = BodyId | FaceInkId;
export type BodyDef = { id: BodyId; name: string; sub: string; note: string; url: string; bytes: number; color: string; glow: boolean; cr: number; thumb: string };
export const BODIES: BodyDef[] = [
  { id: "celestial_sigil", name: "Celestial Sigil Bodysuit", sub: "Full-body sigils · OG black", note: "Matte black celestial linework from neck to ankle", url: "/tattoos/glb/ink_body_celestial_sigil.glb", bytes: 10458772, color: "#ff8ad8", glow: false, cr: 18, thumb: "/tattoos/body/celestial_sigil.webp" },
  { id: "scifi_glow", name: "Sci-Fi Metallic Glow Bodysuit", sub: "Metallic circuitry · emissive glow", note: "Chrome-etched circuitry that charges up under UV", url: "/tattoos/glb/ink_body_scifi_metallic_glow.glb", bytes: 13972328, color: "#29f3ff", glow: true, cr: 26, thumb: "/tattoos/body/scifi_glow.webp" },
  { id: "bold_blackwork_v2", name: "Geometric Bold Blackwork v2 Bodysuit", sub: "Bold blackwork · geometric", note: "Thick blackwork geometry from neck to ankle", url: "/tattoos/glb/ink_body_bold_blackwork_v2.glb", bytes: 11732760, color: "#e9dcbd", glow: false, cr: 22, thumb: "/tattoos/body/bold_blackwork_v2.webp" },
  { id: "bold_blackwork_samurai", name: "Samurai Bold Blackwork Bodysuit", sub: "Bold blackwork · samurai back piece", note: "Samurai centrepiece on the back, blackwork sleeves and legs", url: "/tattoos/glb/ink_body_bold_blackwork_samurai.glb", bytes: 16565360, color: "#ffb347", glow: false, cr: 24, thumb: "/tattoos/body/bold_blackwork_samurai.webp" },
];
export const FACES: BodyDef[] = [
  { id: "ff_celestial_sigil" as BodyId, name: "Celestial Sigil · Full Face", sub: "Full head + neck · matches the bodysuit", note: "", url: "/tattoos/glb/ink_face_celestial_sigil.glb", bytes: 3265244, color: "#ff8ad8", glow: false, cr: 10, thumb: "/tattoos/body/face_celestial_sigil.webp" },
  { id: "ff_scifi_glow" as BodyId, name: "Sci-Fi Metallic Glow · Full Face", sub: "Full head + neck · matches the bodysuit", note: "", url: "/tattoos/glb/ink_face_scifi_metallic_glow.glb", bytes: 5558956, color: "#29f3ff", glow: true, cr: 12, thumb: "/tattoos/body/face_scifi_metallic_glow.webp" },
  { id: "ff_bold_blackwork" as BodyId, name: "Bold Blackwork · Full Face", sub: "Full head + neck · geometric blackwork", note: "", url: "/tattoos/glb/ink_face_bold_blackwork.glb", bytes: 5551396, color: "#e9dcbd", glow: false, cr: 10, thumb: "/tattoos/body/face_bold_blackwork.webp" },
  { id: "ff_bold_blackwork_samurai" as BodyId, name: "Samurai Bold Blackwork · Full Face", sub: "Full head + neck · samurai blackwork", note: "", url: "/tattoos/glb/ink_face_bold_blackwork_samurai.glb", bytes: 7207308, color: "#ffb347", glow: false, cr: 12, thumb: "/tattoos/body/face_bold_blackwork_samurai.webp" },
];
export const bodyDef = (id: BodyId) => BODIES.find((b) => b.id === id)!;
export const faceDef = (id: FaceInkId) => FACES.find((b) => (b.id as string) === id)!;
export const traitDef = (id: InkTraitId) => [...BODIES, ...FACES].find((b) => (b.id as string) === id)!;

export type BodyPhaseId = "idle" | "download" | "parse" | "bind" | "lock" | "done" | "error";
export type BodyState = { phase: BodyPhaseId; id: InkTraitId | null; pct: number; loaded: number; total: number; cinematic: boolean; msg: string };
export const IDLE_BODY: BodyState = { phase: "idle", id: null, pct: 0, loaded: 0, total: 0, cinematic: false, msg: "" };

const srcCache = new Map<string, THREE.Group>();
const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
let envTex: THREE.Texture | null = null;
function chromeEnv(renderer: THREE.WebGLRenderer) { if (!envTex) { const pm = new THREE.PMREMGenerator(renderer); envTex = pm.fromScene(new RoomEnvironment(), 0.04).texture; pm.dispose(); } return envTex; }
const sm = (k: number) => { k = Math.max(0, Math.min(1, k)); return k * k * (3 - 2 * k); };

type Std = THREE.MeshStandardMaterial;
type U = { lie: { value: number }; yEdge: { value: number }; pulse: { value: number }; color: { value: THREE.Color }; band: { value: number } };
type Fx = { root: THREE.Object3D; id: InkTraitId; mats: Std[]; emis: number[]; env: number[]; def: BodyDef; u: U };
class Abort extends Error {}

/** the full-body tattoo on the Alien: one independent slot next to chest + face */
export class BodyInk {
  body: AlienBody;
  renderer: THREE.WebGLRenderer;
  camera: THREE.Camera;
  scene: THREE.Scene;
  cur: Fx | null = null;
  state: BodyState = { ...IDLE_BODY };
  onState: ((s: BodyState) => void) | null = null;
  /** camera kick (1 → 0) the scene reads for the dolly punch at lock-on */
  kick = 0;
  /** true while the lock-on scan plays or the body is loading (turntable showcase) */
  get busy() { return this.state.phase === "download" || this.state.phase === "parse" || this.state.phase === "bind" || this.state.phase === "lock"; }
  private seq = 0;
  private ctl: AbortController | null = null;
  private get u(): U { return this.cur?.u || this.nullU; }
  private nullU: U = { lie: { value: 0 }, yEdge: { value: 99 }, pulse: { value: 0 }, color: { value: new THREE.Color("#ff8ad8") }, band: { value: 0.1 } };
  private scan = 0;      // 0..1 progress of the lock-on scan, -1 idle
  private scanDur = 2.1;
  private ring: THREE.Group | null = null;
  private light: THREE.PointLight | null = null;
  private uvK = 0;
  private doneT = 0;
  constructor(body: AlienBody, renderer: THREE.WebGLRenderer, camera: THREE.Camera, scene: THREE.Scene) { this.body = body; this.renderer = renderer; this.camera = camera; this.scene = scene; this.scan = -1; }
  get id(): InkTraitId | null { return this.cur?.id || null; }
  private emit(p: Partial<BodyState>) { this.state = { ...this.state, ...p }; this.onState?.(this.state); }

  /** put a body piece on (null = clean skin). cinematic = show the loading HUD + play the lock-on scan */
  async set(id: InkTraitId | null, cinematic = false): Promise<boolean> {
    const seq = ++this.seq;
    this.ctl?.abort(); this.ctl = null;      // a newer pick cancels the stale download
    if (!id) { this.clear(); this.emit({ ...IDLE_BODY }); return true; }
    if (this.cur && this.cur.id === id) { if (["download", "parse", "bind", "error"].includes(this.state.phase)) this.emit({ ...IDLE_BODY }); return true; }
    const def = traitDef(id);
    this.emit({ phase: "download", id, pct: 0, loaded: 0, total: def.bytes, cinematic, msg: "Downloading body ink" });
    try {
      const src = await this.fetchSrc(def, seq, cinematic);
      if (seq !== this.seq) throw new Abort();
      this.emit({ phase: "bind", pct: 94, msg: "Binding to the 89-bone armature" });
      await frame();
      const fx = this.attach(src, def, cinematic);
      await this.warm(fx, seq);
      if (seq !== this.seq) { this.detach(fx); throw new Abort(); }
      this.clear(); this.cur = fx;
      fx.u.yEdge.value = cinematic ? this.body.root.position.y - 0.5 : 99;     // cinematic: hidden until the scan reveals it
      this.scene.add(fx.root);
      this.setUV(this.uvK);
      if (cinematic) this.play();
      else { this.u.yEdge.value = 99; this.emit({ phase: "idle", pct: 100, msg: "" }); }
      return true;
    } catch (e) {
      if (e instanceof Abort || (e as Error)?.name === "AbortError") return false;
      console.warn("[body-ink] failed", id, e);
      if (seq === this.seq) this.emit({ phase: "error", pct: 0, msg: "Could not load this body ink · tap to retry" });
      return false;
    }
  }

  private async fetchSrc(def: BodyDef, seq: number, cinematic: boolean): Promise<THREE.Group> {
    const hit = srcCache.get(def.id); if (hit) return hit;
    const ctl = new AbortController(); this.ctl = ctl;
    const res = await fetch(def.url, { signal: ctl.signal });
    if (!res.ok || !res.body) throw new Error("HTTP " + res.status);
    const total = def.bytes, chunks: Uint8Array[] = []; let loaded = 0, lastEmit = 0;
    const rd = res.body.getReader();
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      chunks.push(value); loaded += value.length;
      const now = performance.now();
      if (seq === this.seq && now - lastEmit > 60) { lastEmit = now; this.emit({ phase: "download", loaded, total: Math.max(total, loaded), pct: Math.min(86, Math.round((loaded / Math.max(total, loaded)) * 86)) }); }
    }
    if (seq !== this.seq) throw new Abort();
    const buf = new Uint8Array(loaded); let o = 0; for (const c of chunks) { buf.set(c, o); o += c.length; }
    this.emit({ phase: "parse", pct: 88, loaded, total: Math.max(total, loaded), msg: "Decoding textures" });
    await frame();
    const gltf = await new GLTFLoader().parseAsync(buf.buffer, "");
    if (seq !== this.seq) throw new Abort();
    void cinematic;
    srcCache.set(def.id, gltf.scene);
    return gltf.scene;
  }

  private attach(src: THREE.Group, def: BodyDef, cinematic: boolean): Fx {
    const part = SkeletonUtils.clone(src) as THREE.Group;
    const B = this.body, mats: Std[] = [], emis: number[] = [], env: number[] = [];
    const u: U = { lie: { value: 0 }, yEdge: { value: -9 }, pulse: { value: 0 }, color: { value: new THREE.Color(def.glow ? def.color : "#ff8ad8") }, band: { value: 0.07 * B.height } };
    part.traverse((o) => {
      const m = o as THREE.SkinnedMesh; if (!m.isSkinnedMesh) return;
      m.frustumCulled = false; m.renderOrder = 2;
      const bones = m.skeleton.bones.map((b) => B.bones[b.name] || b);
      m.bind(new THREE.Skeleton(bones, m.skeleton.boneInverses.map((x) => x.clone())), m.bindMatrix);
      const mat = (m.material as Std).clone();
      mat.transparent = true; mat.depthWrite = false; mat.polygonOffset = true; mat.polygonOffsetFactor = -2; mat.polygonOffsetUnits = -2;
      if (mat.metalness > 0.5 && !mat.envMap) { mat.envMap = chromeEnv(this.renderer); mat.envMapIntensity = 1.35; }
      mat.onBeforeCompile = (sh) => {
        sh.uniforms.uYe = u.yEdge; sh.uniforms.uLie = u.lie; sh.uniforms.uPulse = u.pulse; sh.uniforms.uEdge = u.color; sh.uniforms.uBand = u.band;
        sh.vertexShader = "varying vec3 vBW;\n" + sh.vertexShader.replace("#include <project_vertex>", "#include <project_vertex>\n vBW = (modelMatrix * vec4(transformed, 1.0)).xyz;");
        sh.fragmentShader = "uniform float uYe;\nuniform float uLie;\nuniform float uPulse;\nuniform vec3 uEdge;\nuniform float uBand;\nvarying vec3 vBW;\n" + sh.fragmentShader
          .replace("#include <map_fragment>", "#include <map_fragment>\n float rvC = mix(vBW.y, -vBW.z, uLie); float rvE = uYe - rvC + 0.012 * sin(vBW.x * 46.0 + vBW.z * 38.0 + uYe * 22.0); if (rvE < 0.0) discard;")
          .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\n float rvG = (1.0 - clamp(rvE / uBand, 0.0, 1.0)) * step(rvE, uBand); totalEmissiveRadiance += uEdge * (rvG * 2.8 + uPulse * 1.1) * diffuseColor.a;");
      };
      mat.customProgramCacheKey = () => "abdink-body-reveal";
      m.material = mat; mats.push(mat); emis.push(mat.emissiveIntensity); env.push(mat.envMapIntensity);
    });
    void cinematic;
    return { root: part, id: def.id, mats, emis, env, def, u };
  }

  /** upload textures + compile the program while the HUD is still up, so the lock-on never hitches */
  private async warm(fx: Fx, seq: number) {
    const tex = new Set<THREE.Texture>();
    for (const m of fx.mats) for (const k of ["map", "normalMap", "emissiveMap", "roughnessMap", "metalnessMap", "aoMap"] as const) { const t = m[k] as THREE.Texture | null; if (t) tex.add(t); }
    let i = 0; const n = tex.size || 1;
    for (const t of tex) {
      if (seq !== this.seq) return;
      try { this.renderer.initTexture(t); } catch { /* ignore */ }
      i++; this.emit({ phase: "bind", pct: Math.round(94 + (i / n) * 4), msg: "Uploading ink textures" });
      await frame();
    }
    if (seq !== this.seq) return;
    try {
      this.scene.add(fx.root);
      await this.renderer.compileAsync(fx.root, this.camera, this.scene);
    } catch { /* first draw compiles it instead */ }
    fx.root.parent?.remove(fx.root);
  }
  private detach(fx: Fx) { fx.root.parent?.remove(fx.root); for (const m of fx.mats) m.dispose(); }

  clear() {
    const f = this.cur; if (!f) return;
    this.detach(f); this.cur = null;
    this.scan = -1;
    this.dropFx();
  }
  /** hide the current piece until the chair sequence plays its scan (the reveal on the chair/bed is the only scan) */
  holdForReveal() {
    if (!this.cur) return;
    this.scan = -1; this.doneT = 0;
    this.u.yEdge.value = -1e3;
    if (this.ring) this.ring.visible = false;
  }

  /** feet-to-head energy scan + rim pulse + camera kick (lock-on, and again on a purchase) */
  play() {
    if (!this.cur) return;
    this.scan = 0; this.doneT = 0; this.kick = 1;
    this.ensureFx();
    this.emit({ phase: "lock", pct: 100, msg: "Body ink locked" });
  }
  private ensureFx() {
    if (this.ring) return;
    const g = new THREE.Group();
    const col = this.u.color.value;
    const mk = (r: number, tube: number, op: number) => { const t = new THREE.Mesh(new THREE.TorusGeometry(r, tube, 8, 72), new THREE.MeshBasicMaterial({ color: col.clone(), transparent: true, opacity: op, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false })); t.rotation.x = Math.PI / 2; t.frustumCulled = false; return t; };
    g.add(mk(0.42, 0.006, 0.95), mk(0.46, 0.02, 0.22), mk(0.38, 0.012, 0.35));
    // soft scan curtain trailing under the edge
    const cm = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
      uniforms: { c: { value: col } },
      vertexShader: "varying float vY; void main(){ vY = position.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
      fragmentShader: "uniform vec3 c; varying float vY; void main(){ float a = smoothstep(-0.34, 0.0, vY) * 0.32; gl_FragColor = vec4(c * 1.4, a); }",
    });
    const cur = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.44, 0.34, 56, 1, true), cm); cur.position.y = -0.17; cur.frustumCulled = false;
    g.add(cur); g.visible = false; g.renderOrder = 6;
    this.scene.add(g); this.ring = g;
    this.light = new THREE.PointLight(col.clone(), 0, 5, 1.4); this.scene.add(this.light);
  }
  private dropFx() {
    if (this.ring) { this.ring.parent?.remove(this.ring); this.ring.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); } }); this.ring = null; }
    if (this.light) { this.light.parent?.remove(this.light); this.light.dispose(); this.light = null; }
  }

  /** per frame: lock-on scan, pulse decay, glow breathing */
  update(dt: number, t: number) {
    const B = this.body, h = B.height, y0 = B.root.position.y, y1 = y0 + h * 1.04;
    this.kick = Math.max(0, this.kick - dt * 0.9);
    if (this.scan >= 0) {
      this.scan += dt / this.scanDur;
      const k = sm(this.scan / 0.86);
      // lying on the bed the body runs along -Z, so the scan sweeps feet -> head along Z instead of up Y
      const lie = B.lieK > 0.5 ? 1 : 0; this.u.lie.value = lie;
      const yE = lie ? -(B.root.position.z + 1.05) + 2.1 * k : y0 - 0.05 + (y1 - y0 + 0.1) * k;
      this.u.yEdge.value = this.scan >= 0.86 ? 99 : yE;
      if (this.ring) {
        const live = this.scan < 0.9;
        this.ring.visible = live;
        if (lie) { this.ring.position.set(B.root.position.x, B.root.position.y + 0.62, -yE); this.ring.rotation.x = Math.PI / 2; }
        else { this.ring.position.set(B.root.position.x, yE, B.root.position.z); this.ring.rotation.x = 0; }
        const s = 1 + 0.06 * Math.sin(t * 18); this.ring.scale.set(s, 1, s);
      }
      if (this.light) { this.light.position.set(B.root.position.x, y0 + h * 0.62, B.root.position.z - 1.1); this.light.intensity = 10 * Math.sin(Math.min(1, this.scan) * Math.PI) ** 1.5; }
      this.u.pulse.value = Math.max(this.u.pulse.value, sm((this.scan - 0.78) / 0.12) * (1 - sm((this.scan - 0.92) / 0.5)) * 1.0);
      if (this.scan >= 1) {
        this.scan = -1; this.doneT = 0; this.kick = Math.max(this.kick, 0.7);
        if (this.ring) this.ring.visible = false;
        this.emit({ phase: "done", pct: 100, msg: "Body ink locked" });
      }
    } else {
      this.doneT += dt;
      if (this.u.pulse.value > 0) this.u.pulse.value = Math.max(0, this.u.pulse.value - dt * 1.4);
      if (this.light && this.light.intensity > 0) { this.light.intensity = Math.max(0, this.light.intensity - dt * 18); if (this.light.intensity === 0) this.dropFx(); }
      if (this.state.phase === "done" && this.doneT > 1.4) this.emit({ phase: "idle", msg: "" });
    }
    const f = this.cur; if (!f) return;
    f.mats.forEach((m, i) => {
      if (!(f.emis[i] > 0 && m.emissiveMap)) return;
      const b = (m.userData.uvBoost as number) || 1;
      m.emissiveIntensity = f.emis[i] * b * (0.9 + 0.1 * Math.sin(t * 2.2));
    });
  }
  /** 0..1 blacklight: glow inks charge up, metal dims to what the UV tube gives it */
  setUV(k: number) {
    this.uvK = k;
    const f = this.cur; if (!f) return;
    f.mats.forEach((m, i) => {
      if (f.emis[i] > 0 && m.emissiveMap) m.userData.uvBoost = 1 + 0.5 * k;
      if (m.envMap) m.envMapIntensity = f.env[i] * (1 - 0.8 * k);
    });
  }
}
