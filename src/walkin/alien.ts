/**
 * Third-person Alien on Ape avatar for the walk-in (preview).
 * Locomotion = the live AoA Studio Armory controller (armory.js / armory_loco.js, build ar202611191500):
 *  - the same baked mocap clip set (UAL CC0 + CMU mocap + Mixamo idle) retargeted at runtime onto the AoA rig (armory_loco.js, unchanged),
 *  - the same Leo control laws (analog stick speed, accel 42 / friction 34 / turn grip 10, walk 1.3 / run 3.4 m/s),
 *  - the same gait blend (critically damped speed spring, blendSeconds 0.2), phase-locked gait cycle (feet planted),
 *    turning layer (bank / hip / chest / head lead), and the runtime stance plant-lock (2-bone leg IK, footLock).
 * Wearables use the Studio's bindToBody(): every AoA part GLB shares the body's inverse-bind matrices, so its skinned
 * meshes are re-bound onto the body skeleton by bone name and follow the same pose.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";
import { DecalGeometry } from "three/examples/jsm/geometries/DecalGeometry.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { loadLoco, rigFor, applyClips } from "./armory_loco.js";

export const AVATAR_URL = "/characters/aoa_3314_aqua.glb";
const DEG = Math.PI / 180;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const sm = (x: number) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
export const damp = (a: number, b: number, l: number, dt: number) => lerp(a, b, 1 - Math.exp(-l * dt));
export const angDamp = (a: number, b: number, l: number, dt: number) => { const d = ((b - a + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI; return a + d * (1 - Math.exp(-l * dt)); };

/** Armory LEO numbers (armory.js ar202611191500) */
export const LEO = {
  walk: 1.3, jog: 2.5, run: 3.4,
  gWalkEnd: 1.35, gJogFull: 2.4, gSprintIn: 2.6, gSprintFull: 3.2,
  blendSeconds: 0.2,
  accel: 42, friction: 34, turnGrip: 10,
  face: 12, faceMin: 0.15, legLead: 10,
  rim: 0.92, stickDead: 0.08, stickFull: 0.8,
  camDist: 3.4, camShoulder: 0.32, camPitch: -0.18, camBack: 4, camClear: 0.22,
  hz: 120,
};
function gaitW(sp: number) {
  const mv = sm(sp / 0.5), j = sm((sp - LEO.gWalkEnd) / (LEO.gJogFull - LEO.gWalkEnd)), r = sm((sp - LEO.gSprintIn) / (LEO.gSprintFull - LEO.gSprintIn));
  return { mv, idle: 1 - mv, walk: mv * (1 - j), jog: mv * j * (1 - r), sprint: mv * j * r } as Record<string, number>;
}
const GAIT: [string, string][] = [["walk", "Walk_Loop"], ["jog", "Jog_Fwd_Loop"], ["sprint", "Sprint_Loop"]];

const _v1 = new THREE.Vector3(), _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion();
/** The Studio Poser's bone API (poses.js), only the parts the Armory loco uses. */
class Poser {
  b: Record<string, THREE.Bone>;
  basis: { left: THREE.Vector3; up: THREE.Vector3; fwd: THREE.Vector3 };
  stageQ = new THREE.Quaternion();
  restQ: Record<string, THREE.Quaternion> = {};
  lift = 0;
  constructor(bones: Record<string, THREE.Bone>, basis: Poser["basis"]) {
    this.b = bones; this.basis = basis;
    for (const [k, b] of Object.entries(bones)) this.restQ[k] = b.quaternion.clone();
  }
  w(x: number, y: number, z: number, out = new THREE.Vector3()) {
    const { left, up, fwd } = this.basis;
    out.set(0, 0, 0).addScaledVector(left, x).addScaledVector(up, y).addScaledVector(fwd, z);
    return out.applyQuaternion(this.stageQ).normalize();
  }
  pos(name: string, out = new THREE.Vector3()) { const b = this.b[name]; b.updateWorldMatrix(true, false); return out.setFromMatrixPosition(b.matrixWorld); }
  worldRotate(name: string, qWorld: THREE.Quaternion) {
    const b = this.b[name]; if (!b || !b.parent) return;
    b.updateWorldMatrix(true, false); b.getWorldQuaternion(_q1); b.parent.getWorldQuaternion(_q2);
    _q3.copy(qWorld).multiply(_q1); b.quaternion.copy(_q2.invert().multiply(_q3)); b.updateMatrixWorld(true);
  }
  rot(name: string, axis: number[], deg: number) { if (!deg || !this.b[name]) return; this.worldRotate(name, new THREE.Quaternion().setFromAxisAngle(this.w(axis[0], axis[1], axis[2], _v1), deg * DEG)); }
  spine(axis: number[], deg: number) { for (const n of ["spine_01", "spine_02", "spine_03"]) this.rot(n, axis, deg / 3); }
  head(axis: number[], deg: number) { this.rot("neck_01", axis, deg * 0.4); this.rot("head", axis, deg * 0.6); }
  pelvis(axis: number[], deg: number) { this.rot("pelvis", axis, deg); }
}

function collectBones(root: THREE.Object3D) { const out: Record<string, THREE.Bone> = {}; root.traverse((o) => { if ((o as THREE.Bone).isBone && !out[o.name]) out[o.name] = o as THREE.Bone; }); return out; }

const S3B = "https://alienonape.s3.us-east-2.amazonaws.com/";
const baseCache = new Map<string, Promise<THREE.Group>>();
/**
 * Body GLB (read-only GET). The parsed scene is cached but NEVER placed in a world: every caller gets its own clone, so a
 * second world / a re-entry / a swapped Alien always starts from the pristine bind pose (a shared, already-posed skeleton
 * is what twists the torso: the Poser's basis and rest rotations would be measured from a mid-animation pose).
 */
export function loadAvatarBase(url: string) {
  let p = baseCache.get(url);
  if (!p) { p = new GLTFLoader().loadAsync(url).then((g) => g.scene); baseCache.set(url, p); p.catch(() => baseCache.delete(url)); }
  return p.then((s) => {
    const c = SkeletonUtils.clone(s) as THREE.Group;
    c.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.frustumCulled = false; m.castShadow = false; } });
    return c;
  });
}
export type MmlAlien = { id: number; body: string; parts: { file: string; cls: string }[] };
const fileOfUrl = (u: string) => decodeURIComponent(u.split("/Glb/").pop() || "").replace(/\+/g, " ");
/** the Alien's real MML (same file the Otherside avatar uses): <m-character src=body> + <m-model class=chains|headwear|eyes> parts */
export async function loadMml(id: number): Promise<MmlAlien> {
  const t = await (await fetch(S3B + "Mml/" + id + ".mml")).text();
  const doc = new DOMParser().parseFromString("<root>" + t + "</root>", "text/html");
  const ch = doc.querySelector("m-character");
  const body = ch?.getAttribute("src") || "";
  if (!body) throw new Error("no body in MML " + id);
  const parts: { file: string; cls: string }[] = [];
  doc.querySelectorAll("m-model").forEach((m) => { const s = m.getAttribute("src"); if (s) parts.push({ file: fileOfUrl(s), cls: m.getAttribute("class") || "" }); });
  return { id, body: S3B + "Glb/" + fileOfUrl(body).split(" ").map(encodeURIComponent).join("+"), parts };
}

/** Loco state per body (the Armory LOCO object, minus weapon / crouch / jump). */
type Loco = { cyc: number; spd: number; aSp: number; aSpV: number; idleT: number; dir: number; legYaw: number; bank: number; lean: number; leanV: number; headTurn: number; hipTurn: number; chestTurn: number; tBody: number; tHead: number; turnRate: number; accel: number; spPrev: number; face: number };
const newLoco = (): Loco => ({ cyc: Math.random() * 10, spd: 0, aSp: 0, aSpV: 0, idleT: Math.random() * 5, dir: 1, legYaw: 0, bank: 0, lean: 0, leanV: 0, headTurn: 0, hipTurn: 0, chestTurn: 0, tBody: 0, tHead: 0, turnRate: 0, accel: 0, spPrev: 0, face: 0 });

/** seated pose angles (degrees, about the Alien's left axis) — tuning hook for the harness */
export const SIT = { thigh: -86, calf: 26, foot: -20, uaX: -18, uaZ: 14, laX: -20, spine: -9, head: 7 };
if (typeof window !== "undefined") (window as unknown as { __SIT?: typeof SIT }).__SIT = SIT;
export class AlienBody {
  root = new THREE.Group();          // world position + facing (face = 0 looks down +Z)
  inner = new THREE.Group();         // turns the rig so its own forward is +Z
  stage = new THREE.Group();         // carries the clip's pelvis lift (P.lift), like the Studio stage
  scene: THREE.Object3D;
  bones: Record<string, THREE.Bone>;
  P: Poser;
  R: any = null;
  L: Loco = newLoco();
  height = 1.78;
  scale = 1;
  full: boolean;                     // full layer set (turning layer + foot plant-lock); bench crowd skips them
  body: THREE.SkinnedMesh | null = null;
  vel = new THREE.Vector3();
  /** ABDUCTION INK chair: sitK eases the seated pose in (0 = standing locomotion, 1 = in the chair), tremor = machine recoil / breathing */
  unmapped: string[] | null = null;
  sitK = 0; sitDrop = 0.3; tremor = 0; sitT = 0;
  /** ABDUCTION INK bed: lieK tips the seated Alien back onto the flattened chair (0 = sitting, 1 = lying on his back) */
  lieK = 0; lieOff = new THREE.Vector3(-0.17, -0.02, -0.25); lieYaw = -0.42; lieArm = -70;
  FL = { l: { on: false, px: 0, pz: 0, dx: 0, dz: 0, dy: 0, cx: NaN, cz: 0, vx: 0, vz: 0, vy: 0 }, r: { on: false, px: 0, pz: 0, dx: 0, dz: 0, dy: 0, cx: NaN, cz: 0, vx: 0, vz: 0, vy: 0 }, t: -1 };

  constructor(src: THREE.Object3D, full: boolean, shared?: AlienBody) {
    this.full = full;
    this.scene = shared ? SkeletonUtils.clone(src) : src;   // clones share geometry, materials and textures (one GPU copy)
    this.bones = collectBones(this.scene);
    this.root.add(this.inner); this.inner.add(this.stage); this.stage.add(this.scene);
    this.scene.updateMatrixWorld(true);
    const pl = new THREE.Vector3().setFromMatrixPosition(this.bones.upperarm_l.matrixWorld);
    const pr = new THREE.Vector3().setFromMatrixPosition(this.bones.upperarm_r.matrixWorld);
    const left = pl.sub(pr).setY(0).normalize(), up = new THREE.Vector3(0, 1, 0), fwd = new THREE.Vector3().crossVectors(left, up).normalize();
    this.P = new Poser(this.bones, { left, up, fwd });
    this.inner.rotation.y = -Math.atan2(fwd.x, fwd.z);
    const box = new THREE.Box3().setFromObject(this.scene);
    const h = box.max.y - box.min.y;
    if (h > 0.3 && (h < 1.4 || h > 2.3)) { this.scale = 1.78 / h; this.inner.scale.setScalar(this.scale); }
    this.height = h * this.scale;
    this.scene.traverse((o) => { const m = o as THREE.SkinnedMesh; if (m.isSkinnedMesh && (!this.body || m.geometry.attributes.position.count > this.body.geometry.attributes.position.count)) this.body = m; });
    if (shared?.R) this.shareRig(shared);
  }
  /** bake the Armory clip set onto this rig (first body only) */
  async rig() { await loadLoco(); if (!this.R) this.R = rigFor(this.P); return !!this.R; }
  /** clones use the baked frames of the first body (identical skeleton) and write their own bones */
  shareRig(src: AlienBody) { const R = src.R; if (!R) return; this.R = { ...R, bones: R.names.map((n: string) => this.bones[n]), B: this.bones, restQ: this.P.restQ }; }

  /** Armory stepPlay's animation half: turning layer, gait speed spring, leg lead, gait cycle. sp = ground speed (m/s). */
  drive(dt: number) {
    const L = this.L, sp = Math.hypot(this.vel.x, this.vel.z);
    const prev = L.face;
    if (sp > LEO.faceMin) L.face = angDamp(L.face, Math.atan2(this.vel.x, this.vel.z), LEO.face, dt);
    const dYaw = Math.atan2(Math.sin(L.face - prev), Math.cos(L.face - prev));
    L.turnRate = damp(L.turnRate, dYaw / Math.max(dt, 1e-3), 10, dt);
    L.accel = damp(L.accel, (sp - L.spPrev) / Math.max(dt, 1e-3), 10, dt); L.spPrev = sp;
    { const r = clamp(L.turnRate, -3, 3), d = Math.min(dt, 0.05), c = sm(sp / 2);
      L.tBody += (r - L.tBody) * (1 - Math.exp(-d * 5)); L.tHead += (r - L.tHead) * (1 - Math.exp(-d * 12));
      L.bank = clamp(L.tBody * sp * 0.018, -0.45, 0.45) * c * 0.5;
      L.hipTurn = L.tBody * 0.045 * c * 0.5; L.chestTurn = L.tBody * 0.075 * c * 0.5;
      L.headTurn = clamp(L.tHead * 0.2, -0.65, 0.65) * c; }
    { const tgt = clamp(L.accel * 0.012, -0.1, 0.16); L.leanV += (70 * (tgt - L.lean) - 14 * L.leanV) * dt; L.lean += L.leanV * dt; }
    { const f = sp, w = 4 / (LEO.blendSeconds * (f < L.aSp ? 1.3 : 1)), e = Math.exp(-w * dt), x = L.aSp - f, v = L.aSpV + w * x;
      L.aSp = f + (x + v * dt) * e; L.aSpV = (L.aSpV - w * v * dt) * e; if (L.aSp < 0) { L.aSp = 0; L.aSpV = 0; } }
    { const sf = Math.sin(L.face), cf = Math.cos(L.face), vF = this.vel.x * sf + this.vel.z * cf, vL = this.vel.x * cf - this.vel.z * sf;
      let tgt = 0;
      if (sp > 0.3) { const rel = Math.atan2(vL, vF); if (Math.abs(rel) <= 1.75) { tgt = rel; L.dir = 1; } else { tgt = rel - Math.sign(rel) * Math.PI; L.dir = -1; } }
      else if (sp < 0.1) L.dir = 1;
      L.legYaw = angDamp(L.legYaw, clamp(tgt, -1.15, 1.15), LEO.legLead, dt); }
    const R = this.R;
    if (R) {
      const W = gaitW(L.aSp); let tw = 0, tr = 0;
      for (const [k, n] of GAIT) { const c = R.clips[n]; if (c && W[k] > 0) { tw += W[k]; tr += W[k] * c.travel * this.scale; } }
      if (tw > 1e-3 && sp > 0.02) L.cyc = (L.cyc + dt * sp / Math.max(0.2, tr / tw)) % 1000;
    }
    L.spd = sp; L.idleT += dt;
    this.root.rotation.y = L.face;
  }

  /** Armory clipLoco: blend the baked clips, then the turning layer and the stance plant-lock. */
  pose(t: number) {
    const R = this.R, L = this.L; if (!R) return;
    const C = R.clips, W = gaitW(L.aSp);
    const lu = (n: string) => L.cyc * L.dir + (C[n]?.off || 0);
    const lay: [string, number, number, number][] = [["Idle_Loop", L.idleT / (C.Idle_Loop?.dur || 1), W.idle, 0]];
    for (const [k, n] of GAIT) lay.push([n, lu(n), W[k], 0]);
    // Bones the baked clips do not drive (spine_02, spine_04, neck_02 …) keep whatever the layers wrote last frame, so every
    // Poser layer (leg lead, bank, hip / chest turn, lean) piled up on them frame after frame — the twisted spine / arms. Reset them.
    if (!this.unmapped) { const names = new Set<string>(R.names); this.unmapped = Object.keys(this.bones).filter((n) => !names.has(n) && !!this.P.restQ[n] && !/^ik_|^root$/.test(n)); }
    for (const n of this.unmapped) this.bones[n].quaternion.copy(this.P.restQ[n]);
    const res = applyClips(R, lay);
    this.P.lift = res ? res.lift : 0;
    this.stage.position.y = this.P.lift - (this.sitK > 0.001 ? this.sitDrop * this.sitK : 0);
    if (!this.full) return;
    this.root.updateMatrixWorld(true);
    this.P.stageQ.copy(this.root.getWorldQuaternion(_q1)).multiply(this.inner.quaternion);
    const P = this.P;
    if (Math.abs(L.legYaw) > 1e-3) { P.pelvis([0, 1, 0], L.legYaw / DEG); P.spine([0, 1, 0], -L.legYaw / DEG * 0.9); }
    P.pelvis([0, 0, 1], -L.bank / DEG * 0.35); P.spine([0, 0, 1], -L.bank / DEG * 0.65);
    if (L.hipTurn || L.chestTurn) { P.pelvis([0, 1, 0], L.hipTurn / DEG); P.spine([0, 1, 0], L.chestTurn / DEG); }
    P.spine([1, 0, 0], L.lean / DEG);
    P.head([0, 1, 0], L.headTurn / DEG);
    this.stage.quaternion.identity(); this.stage.position.x = 0; this.stage.position.z = 0;
    if (this.sitK > 0.001) { this.applySit(this.sitK, t); if (this.lieK > 0.001) this.applyLie();
      return; }
    this.footLock(t);
  }

  /** Seated in the tattoo chair: thighs forward, shins down onto the leg rest, back reclined, forearms on the armrests. */
  applySit(k: number, t: number) {
    const P = this.P, e = k * k * (3 - 2 * k), C = SIT;
    for (const s of ["l", "r"]) {
      P.rot("thigh_" + s, [1, 0, 0], C.thigh * e); P.rot("calf_" + s, [1, 0, 0], C.calf * e); P.rot("foot_" + s, [1, 0, 0], C.foot * e);
      const sd = s === "l" ? 1 : -1;
      P.rot("upperarm_" + s, [1, 0, 0], C.uaX * e); P.rot("upperarm_" + s, [0, 0, 1], -sd * C.uaZ * e);
      P.rot("lowerarm_" + s, [1, 0, 0], C.laX * e);
    }
    P.spine([1, 0, 0], C.spine * e); P.head([1, 0, 0], C.head * e);
    const tr = this.tremor * e;
    if (tr > 0) { P.spine([1, 0, 0], Math.sin(t * 2.1) * 0.9 * tr); this.stage.position.y += Math.sin(t * 119) * 0.0012 * tr; }
  }

  /** lying on the flattened chair: legs straighten out along the leg rest, arms rest at the sides, then the whole body tips back */
  applyLie() {
    const P = this.P, e = this.lieK * this.lieK * (3 - 2 * this.lieK), C = SIT;
    // back to the relaxed standing pose (legs straight down, arms at the sides), blended by e
    const names = ["thigh_l", "thigh_r", "calf_l", "calf_r", "foot_l", "foot_r", "upperarm_l", "upperarm_r", "lowerarm_l", "lowerarm_r", "spine_01", "spine_02", "spine_03", "neck_01", "head"];
    for (const n of names) { const b = this.bones[n], r = P.restQ[n]; if (b && r) b.quaternion.slerp(r, e); }
    for (const sd of ["l", "r"]) { const k = sd === "l" ? 1 : -1; P.rot("upperarm_" + sd, [0, 0, 1], k * this.lieArm * e); P.rot("lowerarm_" + sd, [0, 0, 1], k * this.lieArm * 0.3 * e); }
    this.scene.updateMatrixWorld(true);
    void C;
    const pel = P.pos("pelvis").clone();
    this.stage.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.lieYaw * e).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -(Math.PI / 2 - 0.06) * e));
    this.stage.updateMatrixWorld(true);
    const pel2 = P.pos("pelvis");
    this.stage.position.add(pel.sub(pel2));
    this.stage.position.addScaledVector(this.lieOff, e);
    this.stage.updateMatrixWorld(true);
  }

  /** Armory footLock (ar202611181900): pins a planted toe in world space with a 2-bone leg IK while moving. */
  footLock(t: number) {
    const FL = this.FL, P = this.P;
    const dt = FL.t >= 0 && t > FL.t ? Math.min(0.1, t - FL.t) : 0; FL.t = t;
    const _fa = new THREE.Vector3(), _fb = new THREE.Vector3(), _fh = new THREE.Vector3(), _fk = new THREE.Vector3(), _ft = new THREE.Vector3(), _fq = new THREE.Quaternion(), _fq2 = new THREE.Quaternion();
    const FL_ON = 0.04, FL_OFF = 0.045, FL_MAX = 0.22, FL_CLEAR = 0.052, FL_REL = 1 / 0.07, FL_LIFT = 1 / 0.025;
    const floor = this.root.position.y;
    const spd = this.L.spd, moving = this.L.aSp > 0.25 && spd > 0.15;
    for (const s of ["l", "r"] as const) {
      const st = FL[s], th = P.b["thigh_" + s], ca = P.b["calf_" + s], ft = P.b["foot_" + s], ba = P.b["ball_" + s] || ft; if (!th || !ca || !ft) continue;
      P.pos(ba.name, _fb); P.pos(ft.name, _fa);
      const low = Math.min(_fb.y, _fa.y) - floor;
      const vC = dt > 0 && st.cx === st.cx ? Math.hypot(_fb.x - st.cx, _fb.z - st.cz) / dt : 0; st.cx = _fb.x; st.cz = _fb.z;
      const live = moving;
      if (!live) st.on = false;
      else if (st.on) { if (low > FL_OFF || Math.hypot(_fb.x - st.px, _fb.z - st.pz) > FL_MAX) st.on = false; }
      else if (low < FL_ON && vC < 0.45 * spd + 0.3) { st.on = true; st.px = _fb.x + st.dx; st.pz = _fb.z + st.dz; if (Math.hypot(st.dx, st.dz) > FL_MAX) { st.px = _fb.x; st.pz = _fb.z; } }
      let dx: number, dz: number, dy: number;
      if (st.on) { dx = st.px - _fb.x; dz = st.pz - _fb.z; dy = 0; if (dt > 0) { st.vx = (dx - st.dx) / dt; st.vz = (dz - st.dz) / dt; st.vy = -st.dy / dt; } }
      else if (dt > 0) {
        const cd = (x: number, v: number, T: number, w: number) => { const e = Math.exp(-w * dt), y = x - T, q = (v + w * y) * dt; return [T + (y + q) * e, (v - w * q) * e]; };
        [dx, st.vx] = cd(st.dx, st.vx, 0, FL_REL); [dz, st.vz] = cd(st.dz, st.vz, 0, FL_REL);
        [dy, st.vy] = cd(st.dy, st.vy, live && low < FL_CLEAR ? FL_CLEAR - low : 0, FL_LIFT);
        if (low + dy < 0) { dy = -low; st.vy = Math.max(0, st.vy); }
      } else { dx = st.dx; dz = st.dz; dy = st.dy; }
      st.dx = dx; st.dz = dz; st.dy = dy;
      if (Math.hypot(dx, dz, dy) < 1e-4) continue;
      P.pos(th.name, _fh); P.pos(ca.name, _fk); _ft.set(_fa.x + dx, _fa.y + dy, _fa.z + dz);
      const a = _fk.distanceTo(_fh), bl = _fa.distanceTo(_fk), HT = _ft.clone().sub(_fh), cl = Math.min(HT.length(), (a + bl) * 0.995), dir = HT.normalize();
      if (cl < 1e-3) continue;
      _ft.copy(_fh).addScaledVector(dir, cl);
      const bend = _fk.clone().sub(_fh); bend.addScaledVector(dir, -bend.dot(dir)); if (bend.lengthSq() < 1e-8) bend.copy(P.w(0, 0, 1)).addScaledVector(dir, -P.w(0, 0, 1).dot(dir)); bend.normalize();
      const cosA = clamp((a * a + cl * cl - bl * bl) / (2 * a * cl), -1, 1), An = Math.acos(cosA);
      const K2 = _fh.clone().addScaledVector(dir, a * Math.cos(An)).addScaledVector(bend, a * Math.sin(An));
      ft.getWorldQuaternion(_fq);
      P.worldRotate(th.name, _fq2.setFromUnitVectors(_fk.clone().sub(_fh).normalize(), K2.sub(_fh).normalize()));
      P.pos(ca.name, _fk); P.pos(ft.name, _fa);
      P.worldRotate(ca.name, _fq2.setFromUnitVectors(_fa.clone().sub(_fk).normalize(), _ft.clone().sub(_fk).normalize()));
      ca.getWorldQuaternion(_fq2); ft.quaternion.copy(_fq2.invert().multiply(_fq)); ft.updateMatrixWorld(true);
    }
  }
}

// ───────────────────────────── wearables (Studio bindToBody) ─────────────────────────────
const S3 = "https://alienonape.s3.us-east-2.amazonaws.com/Glb/";
const partCache = new Map<string, Promise<THREE.Group | null>>();
export function partUrl(file: string) { return file.startsWith("/") ? file : S3 + encodeURIComponent(file).replace(/%20/g, "+"); }
/** Load an AoA part GLB (read-only GET) and re-bind it onto the body skeleton by bone name. */
export async function wearPart(body: AlienBody, file: string) {
  if (!partCache.has(file)) partCache.set(file, new GLTFLoader().loadAsync(partUrl(file)).then((g) => g.scene).catch(() => null));
  const src = await partCache.get(file)!;
  if (!src) return null;
  const part = SkeletonUtils.clone(src);
  part.traverse((o) => {
    const m = o as THREE.SkinnedMesh; if (!m.isSkinnedMesh) return;
    m.frustumCulled = false;
    const bones = m.skeleton.bones.map((b) => body.bones[b.name] || b);
    m.bind(new THREE.Skeleton(bones, m.skeleton.boneInverses.map((x) => x.clone())), m.bindMatrix);
  });
  body.scene.add(part);
  return part;
}

// ───────────────────────────── tattoos (ink slots) ─────────────────────────────
export type InkSlot = "chest" | "face" | "arm" | "neck" | "head";
export type InkDesign = "xrp_chest" | "eth_chest" | "btc_chest" | "btc_face" | "head_sigil";
export const HEAD_TEXT_MAX = 12;
export const cleanHeadText = (t: string) => (t || "").toUpperCase().replace(/[^A-Z0-9 .\-#★]/g, "").slice(0, HEAD_TEXT_MAX);
/** Blackletter tattoo-script face, bundled (Pirata One, OFL) so the lettering renders identically on Chrome / Safari / Android / iPhone */
let tattooFontOk = false, tattooFontP: Promise<boolean> | null = null;
export function ensureTattooFont() {
  if (!tattooFontP) {
    tattooFontP = (typeof FontFace === "undefined" ? Promise.resolve(false) : new FontFace("AoA Blackletter", "url(/fonts/PirataOne-Regular.woff2)").load().then((f) => { document.fonts.add(f); tattooFontOk = true; return true; }).catch(() => false));
  }
  return tattooFontP;
}
if (typeof document !== "undefined") void ensureTattooFont();
const BL = '"AoA Blackletter", "Pirata One", "UnifrakturCook", "Old English Text MT", Georgia, serif';
type Pt = [number, number];
const bez = (p0: Pt, p1: Pt, p2: Pt, p3: Pt) => (t: number): Pt => { const u = 1 - t; return [u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0], u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]]; };
/** filled stroke whose width follows w(t): tapered thorns, whip lines, swashes (the way a tattooer pulls a liner) */
function taper(g: CanvasRenderingContext2D, pt: (t: number) => Pt, w: (t: number) => number, n = 64) {
  const L: Pt[] = [], R: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, a = pt(Math.max(0, t - 0.003)), b = pt(Math.min(1, t + 0.003)), p = pt(t);
    let dx = b[0] - a[0], dy = b[1] - a[1]; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
    const h = Math.max(0, w(t)) / 2; L.push([p[0] - dy * h, p[1] + dx * h]); R.push([p[0] + dy * h, p[1] - dx * h]);
  }
  g.beginPath(); g.moveTo(L[0][0], L[0][1]);
  for (const q of L) g.lineTo(q[0], q[1]);
  for (let i = R.length - 1; i >= 0; i--) g.lineTo(R[i][0], R[i][1]);
  g.closePath(); g.fill();
}
const dot = (g: CanvasRenderingContext2D, x: number, y: number, r: number) => { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); };
/**
 * ABDUCTION INK signature cranial piece — Old English / Chicano script on an arch, with a dagger-teardrop crown,
 * sweeping thorn flourishes, a pulled swash under the lettering, whip-shaded temple tails and dotwork (blackwork flash).
 * Pure ink on transparent; every finish (OG matte black → neon / chrome) is applied as a material, never in the art.
 */
function drawHeadSigil(g: CanvasRenderingContext2D, text: string, S: number) {
  const k = S / 1024;
  g.clearRect(0, 0, S, S);
  g.save(); g.translate(S / 2, S / 2 + 20 * k); g.scale(k, k);
  g.fillStyle = g.strokeStyle = "#141018"; g.lineCap = "round"; g.lineJoin = "round";
  const sym = (fn: (s: number) => void) => { fn(1); g.save(); g.scale(-1, 1); fn(1); g.restore(); };
  // — lettering on the arch (Title case, like real script flash: "Offworld")
  const raw = cleanHeadText(text) || "OFFWORLD";
  const t = raw.charAt(0) + raw.slice(1).toLowerCase();
  const Rr = 600, cy = 560;
  let size = 190; g.font = size + "px " + BL;
  const span = () => { let w = 0; for (const ch of t) w += g.measureText(ch).width * 0.96; return w; };
  while (span() > 600 && size > 64) { size -= 4; g.font = size + "px " + BL; }
  const total = span(); let a = -total / 2 / Rr;
  g.textAlign = "center"; g.textBaseline = "alphabetic"; g.lineWidth = 8;
  for (const ch of t) {
    const w = g.measureText(ch).width * 0.96; a += w / 2 / Rr;
    g.save(); g.translate(Math.sin(a) * Rr, cy - Math.cos(a) * Rr); g.rotate(a);
    g.fillText(ch, 0, 0); g.strokeText(ch, 0, 0); g.restore(); a += w / 2 / Rr;
  }
  // — dagger-teardrop crown above the lettering (with the skin-colour cut-out highlight)
  g.beginPath(); g.moveTo(0, -330);
  g.bezierCurveTo(16, -278, 46, -240, 38, -198); g.bezierCurveTo(32, -166, -32, -166, -38, -198); g.bezierCurveTo(-46, -240, -16, -278, 0, -330);
  g.fill();
  g.save(); g.globalCompositeOperation = "destination-out";
  g.beginPath(); g.moveTo(0, -262); g.bezierCurveTo(8, -240, 20, -226, 16, -208); g.bezierCurveTo(12, -194, -12, -194, -16, -208); g.bezierCurveTo(-20, -226, -8, -240, 0, -262); g.fill();
  g.restore();
  g.beginPath(); g.arc(0, -198, 6, 0, Math.PI * 2); g.fill();
  taper(g, bez([0, -168], [0, -160], [0, -150], [0, -138]), (u) => 16 * (1 - u) + 3);
  // — cybersigilism thorns sweeping off the crown, nested and tapering to needle points
  sym(() => {
    taper(g, bez([30, -214], [130, -320], [300, -300], [408, -150]), (u) => 42 * Math.pow(Math.sin(Math.PI * Math.min(1, u * 0.5 + 0.05)), 1) * Math.pow(1 - u, 0.85));
    taper(g, bez([30, -186], [120, -262], [250, -246], [336, -118]), (u) => 30 * Math.pow(Math.sin(Math.PI * Math.min(1, u * 0.5 + 0.06)), 1) * Math.pow(1 - u, 0.8));
    taper(g, bez([50, -240], [100, -330], [190, -352], [262, -318]), (u) => 22 * Math.pow(Math.sin(Math.PI * Math.min(1, u * 0.5 + 0.08)), 1) * Math.pow(1 - u, 0.8));
    taper(g, bez([252, -218], [290, -200], [320, -182], [338, -150]), (u) => 9 * (1 - u));
    for (let i = 0; i < 5; i++) dot(g, 100 + i * 52, -262 + Math.sin(i * 0.9) * 8 + i * 12, 5.5 - i * 0.7);
  });
  // — swash pulled under the lettering + a downward dagger, dotwork row
  const sw = (rad: number, th: number, wmax: number) => taper(g, (u) => { const q = (u * 2 - 1) * th; return [Math.sin(q) * rad, cy - Math.cos(q) * rad]; }, (u) => wmax * Math.pow(Math.sin(Math.PI * u), 0.75) + 0.6);
  sw(Rr - 52, 0.7, 28); sw(Rr - 88, 0.5, 12);
  for (let i = -5; i <= 5; i++) { const q = i * 0.075; dot(g, Math.sin(q) * (Rr - 116), cy - Math.cos(q) * (Rr - 116), 6.2 - Math.abs(i) * 0.7); }
  g.beginPath(); g.moveTo(0, 130); g.bezierCurveTo(-10, 98, -30, 74, -24, 48); g.bezierCurveTo(-18, 26, 18, 26, 24, 48); g.bezierCurveTo(30, 74, 10, 98, 0, 130); g.fill();
  // — temple tails: whip-shaded curls that taper toward the temples, curling at the tip
  sym(() => {
    taper(g, bez([318, 12], [400, 70], [478, 40], [500, -60]), (u) => 36 * Math.pow(Math.sin(Math.PI * Math.min(1, u * 0.6 + 0.1)), 1) * Math.pow(1 - u, 0.7));
    taper(g, bez([296, 52], [372, 126], [456, 124], [494, 52]), (u) => 22 * Math.pow(Math.sin(Math.PI * Math.min(1, u * 0.6 + 0.1)), 1) * Math.pow(1 - u, 0.7));
    dot(g, 420, 150, 7); dot(g, 456, 140, 5.5); dot(g, 488, 118, 4.2); dot(g, 512, 86, 3);
  });
  g.restore();
}
export type InkFinish = "og" | "cyan" | "pink" | "acid" | "chrome";
export const FINISHES: { id: InkFinish; name: string; color: string; note: string }[] = [
  { id: "og", name: "OG Ink", color: "#141018", note: "Original black ink" },
  { id: "cyan", name: "Neon Cyan", color: "#29f3ff", note: "Bioluminescent glow" },
  { id: "pink", name: "Plasma Pink", color: "#ff2fb4", note: "Plasma-charged pigment" },
  { id: "acid", name: "UV Acid Green", color: "#8dff2b", note: "Glows under UV" },
  { id: "chrome", name: "Liquid Chrome", color: "#dfe7f2", note: "Mirror-metal ink" },
];
/** where each slot sits, in the rig's character space (x = alien's left, y = up, z = forward) relative to a bone */
const SLOTS: Record<InkSlot, { bone: string; off: [number, number, number]; size: number; dir: [number, number, number]; spin: number }> = {
  chest: { bone: "spine_05", off: [0.1, -0.12, 0], size: 0.06, dir: [0, 0, 1], spin: 0 },
  face: { bone: "head", off: [0.08, 0.092, 0], size: 0.023, dir: [0, 0, 1], spin: 0 },
  arm: { bone: "upperarm_l", off: [0.15, -0.015, 0], size: 0.085, dir: [0.35, 0, 1], spin: 0 },
  neck: { bone: "neck_01", off: [0.045, 0.03, 0], size: 0.06, dir: [1, 0, 0.55], spin: 0 },
  head: { bone: "head", off: [0, 0.235, 0], size: 0.29, dir: [0, 0.18, 1], spin: 0 },
};
const texCache = new Map<string, THREE.Texture>();
function inkTex(design: InkDesign, kind: "ink" | "mask", text = "") {
  const key = design + kind + (design === "head_sigil" ? "|" + cleanHeadText(text) : ""); const hit = texCache.get(key); if (hit) return hit;
  if (texCache.size > 40) { for (const [k2, t2] of texCache) if (k2.startsWith("head_sigil")) { t2.dispose(); texCache.delete(k2); } }
  const N = design === "head_sigil" ? 1024 : 512;
  const c = document.createElement("canvas"); c.width = c.height = N;
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  const img = new Image();
  const paint = (g: CanvasRenderingContext2D) => {
    g.clearRect(0, 0, N, N);
    if (design === "head_sigil") drawHeadSigil(g, text, N); else g.drawImage(img, 0, 0, 512, 512);
    if (kind === "mask") {   // luminance-preserving white mask (keeps the ETH facets) for the coloured inks
      const d = g.getImageData(0, 0, N, N); const p = d.data;
      for (let i = 0; i < p.length; i += 4) { const l = (p[i] + p[i + 1] + p[i + 2]) / 3; const v = 255 - l * 1.6; p[i] = p[i + 1] = p[i + 2] = clamp(v, 120, 255); }
      g.putImageData(d, 0, 0);
    }
    t.needsUpdate = true;
  };
  if (design === "head_sigil") { paint(c.getContext("2d")!); if (!tattooFontOk) void ensureTattooFont().then((ok) => { if (ok) paint(c.getContext("2d", { willReadFrequently: true })!); }); }
  else { img.onload = () => paint(c.getContext("2d")!); img.src = "/tattoos/" + design + ".png"; }
  texCache.set(key, t); return t;
}
let envTex: THREE.Texture | null = null;
function chromeEnv(renderer: THREE.WebGLRenderer) { if (!envTex) { const pm = new THREE.PMREMGenerator(renderer); envTex = pm.fromScene(new RoomEnvironment(), 0.04).texture; pm.dispose(); } return envTex; }
export function inkMaterial(design: InkDesign, finish: InkFinish, renderer: THREE.WebGLRenderer, text = "") {
  const base = { transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4, alphaTest: 0.02 };
  if (finish === "og") return new THREE.MeshStandardMaterial({ ...base, map: inkTex(design, "ink", text), roughness: design === "head_sigil" ? 0.92 : 0.75, metalness: 0, opacity: design === "head_sigil" ? 0.97 : 1 });
  const f = FINISHES.find((x) => x.id === finish)!;
  if (finish === "chrome") return new THREE.MeshStandardMaterial({ ...base, map: inkTex(design, "mask", text), color: f.color, metalness: 1, roughness: 0.16, envMap: chromeEnv(renderer), envMapIntensity: 1.6 });
  const m = new THREE.MeshStandardMaterial({ ...base, map: inkTex(design, "mask", text), color: f.color, emissive: new THREE.Color(f.color), emissiveMap: inkTex(design, "mask", text), emissiveIntensity: 1.5, roughness: 0.4 });
  m.userData.glow = true;
  return m;
}

/** Projects a tattoo onto the body mesh in its bind pose and skins the decal to the same skeleton (follows every pose). */
export class InkLayer {
  body: AlienBody;
  renderer: THREE.WebGLRenderer;
  meshes = new Map<InkSlot, THREE.SkinnedMesh>();
  geo = new Map<string, THREE.BufferGeometry>();
  info: Record<string, unknown> = {};
  slots = SLOTS;   // tuning hook (dev / screenshot harness)
  constructor(body: AlienBody, renderer: THREE.WebGLRenderer) { this.body = body; this.renderer = renderer; }
  private build(slot: InkSlot, design: InkDesign) {
    const key = slot + design; const hit = this.geo.get(key); if (hit) return hit;
    const B = this.body, mesh = B.body!; const P = B.P, S = this.slots[slot];
    // bind pose: zero the skeleton to rest, root at origin
    const saved = Object.entries(B.bones).map(([k, b]) => [k, b.quaternion.clone(), b.position.clone()] as const);
    for (const [k, q] of Object.entries(P.restQ)) B.bones[k].quaternion.copy(q);
    const r0 = B.root.position.clone(), ry = B.root.rotation.y, sy = B.stage.position.y;
    B.root.position.set(0, 0, 0); B.root.rotation.y = 0; B.stage.position.y = 0; B.root.updateMatrixWorld(true);
    P.stageQ.copy(B.inner.quaternion);
    const left = P.w(1, 0, 0), up = P.w(0, 1, 0);
    const anchor = P.pos(S.bone).addScaledVector(left, S.off[0] * B.scale).addScaledVector(up, S.off[1] * B.scale);
    const dirW = P.w(S.dir[0], S.dir[1], S.dir[2]);
    const ray = new THREE.Raycaster(anchor.clone().addScaledVector(dirW, 0.6), dirW.clone().negate(), 0, 1.2);
    const hits = ray.intersectObject(mesh, false);
    const head = P.pos("head"), eyeL = B.bones.FACIAL_L_Eye ? P.pos("FACIAL_L_Eye") : null;
    this.info[slot] = { anchor: anchor.toArray().map((v) => +v.toFixed(3)), head: head.toArray().map((v) => +v.toFixed(3)), eyeL: eyeL?.toArray().map((v) => +v.toFixed(3)), hit: hits[0]?.point.toArray().map((v) => +v.toFixed(3)), n: hits.length, left: left.toArray().map((v) => +v.toFixed(2)), fwd: P.w(0, 0, 1).toArray().map((v) => +v.toFixed(2)) };
    let geom: THREE.BufferGeometry;
    if (hits.length) {
      const h = hits[0]; const fn = h.face ? h.face.normal.clone().transformDirection(mesh.matrixWorld) : dirW;
      // smooth: the low-poly pec's face normal tilts the mark; blend with the placement direction so it reads upright like the NFT art
      const n = slot === "head" ? fn : fn.multiplyScalar(0.3).addScaledVector(dirW, 0.7).normalize();
      const m = new THREE.Matrix4().lookAt(h.point.clone().add(n), h.point, up); const e = new THREE.Euler().setFromRotationMatrix(m);
      e.z += S.spin;
      // true-to-metadata scale: the ink traits are small marks (≈8–9 % of the shoulder width); the art fills a different share of each square
      const sz = S.size * B.scale * (design === "xrp_chest" ? 0.75 : design === "eth_chest" ? 1.03 : design === "btc_chest" ? 0.97 : 1);
      const dg = new DecalGeometry(mesh as unknown as THREE.Mesh, h.point, e, new THREE.Vector3(sz, sz, sz * 1.6));
      // world (= bind) → mesh local, then copy skin weights from the nearest body vertex
      const inv = new THREE.Matrix4().copy(mesh.matrixWorld).invert();
      dg.applyMatrix4(inv);
      const pos = dg.attributes.position, src = mesh.geometry.attributes.position, si = mesh.geometry.attributes.skinIndex, sw = mesh.geometry.attributes.skinWeight;
      const nI = new Uint16Array(pos.count * 4), nW = new Float32Array(pos.count * 4), v = new THREE.Vector3(), u = new THREE.Vector3();
      const nrm = dg.attributes.normal;
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i); let best = 0, bd = 1e9;
        for (let j = 0; j < src.count; j++) { u.fromBufferAttribute(src, j); const d = u.distanceToSquared(v); if (d < bd) { bd = d; best = j; } }
        for (let k = 0; k < 4; k++) { nI[i * 4 + k] = si.getComponent(best, k); nW[i * 4 + k] = sw.getComponent(best, k); }
        if (nrm) { u.fromBufferAttribute(nrm, i); v.addScaledVector(u, 0.0012 / B.scale); pos.setXYZ(i, v.x, v.y, v.z); }
      }
      dg.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(nI, 4));
      dg.setAttribute("skinWeight", new THREE.Float32BufferAttribute(nW, 4));
      geom = dg;
    } else { geom = new THREE.BufferGeometry(); geom.setAttribute("position", new THREE.Float32BufferAttribute([], 3)); geom.setAttribute("skinIndex", new THREE.Uint16BufferAttribute([], 4)); geom.setAttribute("skinWeight", new THREE.Float32BufferAttribute([], 4)); }
    for (const [k, q, p] of saved) { B.bones[k].quaternion.copy(q); B.bones[k].position.copy(p); }
    B.root.position.copy(r0); B.root.rotation.y = ry; B.stage.position.y = sy; B.root.updateMatrixWorld(true);
    this.geo.set(key, geom); return geom;
  }
  set(slot: InkSlot, design: InkDesign | null, finish: InkFinish = "og", text = "") {
    const old = this.meshes.get(slot);
    if (old) { old.parent?.remove(old); (old.material as THREE.Material).dispose(); this.meshes.delete(slot); }
    if (!design || !this.body.body) return;
    const body = this.body.body;
    const sm2 = new THREE.SkinnedMesh(this.build(slot, design), inkMaterial(design, finish, this.renderer, text));
    sm2.frustumCulled = false; sm2.renderOrder = 2;
    body.parent!.add(sm2);
    sm2.position.copy(body.position); sm2.quaternion.copy(body.quaternion); sm2.scale.copy(body.scale);
    sm2.bind(body.skeleton, body.bindMatrix);
    this.meshes.set(slot, sm2);
  }
  // ───────── getting-inked reveal (ABDUCTION INK): stencil → progressive ink → wipe / sheen ─────────
  fx = new Map<InkSlot, { u: { value: number }; stencil: THREE.SkinnedMesh | null; mat: THREE.MeshStandardMaterial; rough: number }>();
  /** place the piece with its ink fully hidden (reveal = 0); the purple stencil is shown separately */
  beginInk(slot: InkSlot, design: InkDesign, finish: InkFinish, text = "") {
    this.endInk(slot, false);
    this.set(slot, design, finish, text);
    const m = this.meshes.get(slot); if (!m) return;
    const mat = m.material as THREE.MeshStandardMaterial, u = { value: 0 };
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uReveal = u;
      sh.fragmentShader = "uniform float uReveal;\n" + sh.fragmentShader
        .replace("#include <map_fragment>", "#include <map_fragment>\n float rvE = uReveal * 1.14 - (1.0 - vMapUv.y) + 0.03 * sin(vMapUv.x * 36.0 + uReveal * 24.0); if (rvE < 0.0) discard;")
        .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\n if (rvE < 0.07) totalEmissiveRadiance += vec3(1.0, 0.35, 0.8) * (1.0 - rvE / 0.07) * 1.6;");
    };
    mat.customProgramCacheKey = () => "inkreveal";
    mat.needsUpdate = true;
    const stMat = new THREE.MeshBasicMaterial({ map: inkTex(design, "mask", text), color: "#9a6bff", transparent: true, opacity: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, alphaTest: 0.02, toneMapped: false });
    const st = new THREE.SkinnedMesh(m.geometry, stMat);
    st.frustumCulled = false; st.renderOrder = 1; m.parent!.add(st);
    st.position.copy(m.position); st.quaternion.copy(m.quaternion); st.scale.copy(m.scale); st.bind(m.skeleton, m.bindMatrix);
    this.fx.set(slot, { u, stencil: st, mat, rough: mat.roughness });
  }
  stencil(slot: InkSlot, a: number) { const f = this.fx.get(slot); if (f?.stencil) (f.stencil.material as THREE.MeshBasicMaterial).opacity = a; }
  reveal(slot: InkSlot, p: number) { const f = this.fx.get(slot); if (f) f.u.value = p; }
  /** 0..1 wet sheen on the fresh ink (lower roughness + a glossy flash that fades) */
  sheen(slot: InkSlot, k: number) { const f = this.fx.get(slot); if (f) f.mat.roughness = f.rough + (0.12 - f.rough) * k; }
  endInk(slot: InkSlot, keep = true) {
    const f = this.fx.get(slot); if (!f) return;
    f.u.value = 2; f.mat.roughness = f.rough;
    if (f.stencil) { f.stencil.parent?.remove(f.stencil); (f.stencil.material as THREE.Material).dispose(); }
    this.fx.delete(slot);
    if (!keep) { /* caller replaces the piece */ }
  }
  /** world position on the decal where the reveal edge is (the needle tip): nearest decal vertex to (u, v) */
  tipAt(slot: InkSlot, u: number, v: number, out: THREE.Vector3) {
    const m = this.meshes.get(slot); if (!m) return false;
    const uv = m.geometry.attributes.uv; if (!uv) return false;
    let best = -1, bd = 1e9;
    for (let i = 0; i < uv.count; i++) { const d = (uv.getX(i) - u) ** 2 + (uv.getY(i) - v) ** 2; if (d < bd) { bd = d; best = i; } }
    if (best < 0) return false;
    m.getVertexPosition(best, out); m.localToWorld(out); return true;
  }
  tick(t: number) { for (const m of this.meshes.values()) { const mat = m.material as THREE.MeshStandardMaterial; if (mat.userData.glow) mat.emissiveIntensity = 1.25 + Math.sin(t * 2.4) * 0.35; } }
}

// ───────────────────────────── ?bench=N crowd ─────────────────────────────
export const BENCH_STEPS = [1, 4, 8, 12, 16, 24, 32, 48];
type Bot = { a: AlienBody; tx: number; tz: number; wait: number; speed: number };
/** N animated Aliens (clones sharing one set of textures) walking / idling on the street, sidewalk and plaza. */
export class Crowd {
  scene: THREE.Scene;
  proto: AlienBody;
  bots: Bot[] = [];
  area = { x0: -33, x1: 33, z0: 3.7, z1: 12.4 };
  constructor(scene: THREE.Scene, proto: AlienBody) { this.scene = scene; this.proto = proto; }
  private pick(b: Bot) { const A = this.area; b.tx = lerp(A.x0, A.x1, Math.random()); b.tz = lerp(A.z0, A.z1, Math.random()); b.speed = Math.random() < 0.25 ? LEO.jog * (0.85 + Math.random() * 0.25) : LEO.walk * (0.75 + Math.random() * 0.3); }
  setCount(n: number) {
    while (this.bots.length > n) { const b = this.bots.pop()!; this.scene.remove(b.a.root); }
    while (this.bots.length < n) {
      const a = new AlienBody(this.proto.scene, false, this.proto);
      const A = this.area; a.root.position.set(lerp(A.x0, A.x1, Math.random()), 0, lerp(A.z0, A.z1, Math.random()));
      a.L.face = Math.random() * Math.PI * 2;
      const b: Bot = { a, tx: 0, tz: 0, wait: Math.random() * 2, speed: LEO.walk };
      this.pick(b); this.scene.add(a.root); this.bots.push(b);
    }
  }
  update(dt: number, t: number, ground?: (x: number, z: number) => number) {
    for (const b of this.bots) {
      const a = b.a, p = a.root.position;
      let want = 0;
      if (b.wait > 0) { b.wait -= dt; } else {
        const dx = b.tx - p.x, dz = b.tz - p.z, d = Math.hypot(dx, dz);
        if (d < 0.4) { b.wait = 1 + Math.random() * 4; this.pick(b); }
        else { want = b.speed; const k = Math.min(1, d / 1.2); a.vel.x = damp(a.vel.x, (dx / d) * want * k, 3, dt); a.vel.z = damp(a.vel.z, (dz / d) * want * k, 3, dt); }
      }
      if (!want) { a.vel.x = damp(a.vel.x, 0, 4, dt); a.vel.z = damp(a.vel.z, 0, 4, dt); }
      p.x += a.vel.x * dt; p.z += a.vel.z * dt;
      if (ground) p.y = ground(p.x, p.z);
      a.drive(dt); a.pose(t);
    }
  }
}
