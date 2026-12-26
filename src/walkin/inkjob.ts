import * as THREE from "three";
import { tattooMachine, arcadeMuted } from "../arcadeAudio";
import type { ArcadeWorld } from "./scene";
import { FINISHES, type InkFinish, type InkSlot } from "./traitInk";

export type InkPieceReq = { slot: InkSlot; finish: InkFinish };
type Phase = "approach" | "sit" | "stencil" | "ink" | "wipe" | "sweep" | "stand" | "done";

const sm = (k: number) => { k = Math.max(0, Math.min(1, k)); return k * k * (3 - 2 * k); };
/** where the close-up camera sits for each placement (character space: +x = the Alien's left, +z = forward) and how far */
const FOC: Record<InkSlot, { bone: string; off: [number, number, number]; cam: [number, number, number] }> = {
  chest: { bone: "spine_05", off: [0.085, -0.03, 0.1], cam: [0.2, 0.16, 0.92] },
  face: { bone: "head", off: [0.075, 0.07, 0.1], cam: [0.22, 0.08, 0.5] },
};

/**
 * ABDUCTION INK — the getting-inked sequence. Walk to the hydraulic chair and sit, purple stencil (~0.9 s), machine inking
 * (~2.4 s per piece: buzz, glowing needle tracing the reveal edge, ink mist, recoil + breathing), wet wipe / sheen with the
 * lamp brightening (~1 s), a camera sweep around the fresh piece, stand up, control returns. Skip jumps to the finished state.
 */
export class InkJob {
  phase: Phase = "approach";
  t = 0; i = 0; done = false;
  label = "";
  camWant: { pos: THREE.Vector3; look: THREE.Vector3 } | null = null;
  private w: ArcadeWorld;
  private pieces: InkPieceReq[];
  private from = new THREE.Vector2();
  private seat = new THREE.Vector2();
  private spot = new THREE.Vector2();
  private buzz: { stop: () => void } | null = null;
  private needle = new THREE.Group();
  private tip = new THREE.Mesh(new THREE.SphereGeometry(0.011, 10, 8), new THREE.MeshBasicMaterial({ color: "#ff8ad8", toneMapped: false }));
  private mist: THREE.Points;
  private mv: { v: THREE.Vector3; life: number }[] = [];
  private lastTip = new THREE.Vector3();
  private boost = 0;
  private sheenK = 0;

  constructor(w: ArcadeWorld, pieces: InkPieceReq[]) {
    this.w = w; this.pieces = pieces;
    const ch = w.shops.chair;
    this.seat.set(ch.x, ch.z - 0.05);
    this.spot.set(w.shops.spots.ink.x, w.shops.spots.ink.z + 0.02);
    // machine + glowing tip
    const steel = new THREE.MeshStandardMaterial({ color: "#2b2d33", metalness: 0.8, roughness: 0.35 });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.016, 0.1, 10), steel); body.position.y = 0.075;
    const coil = new THREE.Mesh(new THREE.CylinderGeometry(0.021, 0.021, 0.034, 10), new THREE.MeshStandardMaterial({ color: "#8d96a6", metalness: 1, roughness: 0.2 })); coil.position.y = 0.11;
    const nd = new THREE.Mesh(new THREE.CylinderGeometry(0.0015, 0.005, 0.03, 6), new THREE.MeshStandardMaterial({ color: "#d9dde6", metalness: 1, roughness: 0.15 })); nd.position.y = 0.015;
    const glow = new THREE.Mesh(new THREE.SphereGeometry(0.03, 10, 8), new THREE.MeshBasicMaterial({ color: "#ff5cc8", transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    this.needle.add(body, coil, nd, glow); this.needle.scale.setScalar(0.6); this.needle.visible = false; w.scene.add(this.needle);
    this.tip.visible = false; w.scene.add(this.tip);
    const N = 36, pos = new Float32Array(N * 3); const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const mc = document.createElement("canvas"); mc.width = mc.height = 32; const mg = mc.getContext("2d")!; const grd = mg.createRadialGradient(16, 16, 0, 16, 16, 16); grd.addColorStop(0, "rgba(255,255,255,1)"); grd.addColorStop(0.45, "rgba(255,255,255,.55)"); grd.addColorStop(1, "rgba(255,255,255,0)"); mg.fillStyle = grd; mg.fillRect(0, 0, 32, 32);
    this.mist = new THREE.Points(geo, new THREE.PointsMaterial({ map: new THREE.CanvasTexture(mc), size: 0.03, color: "#ff8ad8", transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    this.mist.frustumCulled = false; this.mist.visible = false; w.scene.add(this.mist);
    for (let k = 0; k < N; k++) this.mv.push({ v: new THREE.Vector3(), life: 0 });
    // the pieces start hidden (the live preview is replaced by the reveal)
    for (const p of pieces) w.ink!.beginInk(p.slot);
    w.noClip = true;
    const ap = this.approachPt();
    w.auto = { x: ap.x, z: ap.y, face: 0 };
    this.setLabel("");
  }
  private approachPt() { return new THREE.Vector2(this.seat.x, this.seat.y + 1.15); }
  private setLabel(l: string) { this.label = l; this.w.onInk?.(l, !this.done); }
  private go(p: Phase) { this.phase = p; this.t = 0; }
  private finishColor() { const f = FINISHES.find((x) => x.id === this.pieces[Math.min(this.i, this.pieces.length - 1)].finish); return f && f.id !== "og" ? f.color : "#ff8ad8"; }

  update(dt: number) {
    if (this.done) return;
    const w = this.w, P = w.player!, ink = w.ink!, L = P.L; this.t += dt;
    const piece = this.pieces[Math.min(this.i, this.pieces.length - 1)];
    switch (this.phase) {
      case "approach": {
        const ap = this.approachPt(), d = Math.hypot(w.pos.x - ap.x, w.pos.z - ap.y);
        if ((d < 0.14 && Math.hypot(w.vel.x, w.vel.z) < 0.5) || this.t > 4) { this.from.set(w.pos.x, w.pos.z); w.auto = null; w.vel.set(0, 0, 0); P.sitDrop = Math.max(0.2, P.P.pos("pelvis").y - P.root.position.y - 0.66); this.go("sit"); }
        break; }
      case "sit": {
        const e = sm(this.t / 0.8); w.vel.set(0, 0, 0); L.face = 0;
        w.pos.x = this.from.x + (this.seat.x - this.from.x) * e; w.pos.z = this.from.y + (this.seat.y - this.from.y) * e; P.sitK = e;
        this.camWant = this.cam(piece.slot, 0, 0);
        if (this.t >= 0.8) { this.setLabel("STENCIL APPLIED"); this.go("stencil"); }
        break; }
      case "stencil": {
        w.vel.set(0, 0, 0); P.tremor = 0.3; this.camWant = this.cam(piece.slot, 0, 0);
        const a = Math.min(1, this.t / 0.22) * 0.88; for (const p of this.pieces) ink.stencil(p.slot, a);
        if (this.t >= 0.9) { this.i = 0; this.startInk(); this.go("ink"); }
        break; }
      case "ink": {
        w.vel.set(0, 0, 0); P.tremor = 1;
        const T = 2.4, p = Math.min(1, this.t / T), pe = p * p * (3 - 2 * p) * 0.4 + p * 0.6;
        ink.reveal(piece.slot, pe);
        this.camWant = this.cam(piece.slot, 0, 0.03 * Math.sin(this.t * 1.7));
        // needle rides the reveal edge in a tight zig-zag, ink mist off the tip
        const v = 1.14 * pe - 0.03, u = 0.5 + 0.4 * Math.sin(this.t * 10.5);
        const ok = ink.tipAt(piece.slot, u, Math.max(0.02, Math.min(0.98, v)), this.lastTip);
        if (ok) this.placeNeedle(this.lastTip, dt, true);
        this.sheenK = 0;
        if (this.t >= T) { ink.reveal(piece.slot, 1.2); ink.stencil(piece.slot, 0.0); this.i++; if (this.i < this.pieces.length) { this.go("ink"); this.setLabel("INKING " + (this.i + 1) + "/" + this.pieces.length); } else { this.stopBuzz(); this.needle.visible = this.tip.visible = false; this.setLabel("FRESH INK"); this.go("wipe"); } }
        break; }
      case "wipe": {
        w.vel.set(0, 0, 0); P.tremor = 0.2;
        const k = Math.min(1, this.t / 1.0); this.boost = sm(k); this.sheenK = Math.sin(k * Math.PI * 0.5 + 0.3) ;
        for (const p of this.pieces) { ink.stencil(p.slot, 0); ink.reveal(p.slot, 2); ink.sheen(p.slot, this.sheenK); }
        this.placeNeedle(this.lastTip, dt, false);
        this.camWant = this.cam(piece.slot, 0, 0);
        if (this.t >= 1.0) this.go("sweep");
        break; }
      case "sweep": {
        w.vel.set(0, 0, 0); P.tremor = 0;
        const k = Math.min(1, this.t / 1.5), e = sm(k);
        this.camWant = this.cam(this.pieces[0].slot, -1.15 * e, 0.0, 1 + 0.35 * e);
        this.sheenK = 1 - sm(this.t / 1.4); for (const p of this.pieces) ink.sheen(p.slot, this.sheenK);
        this.boost = 1 - 0.4 * e;
        if (this.t >= 1.5) { this.setLabel(""); this.from.set(w.pos.x, w.pos.z); this.go("stand"); }
        break; }
      case "stand": {
        const e = sm(this.t / 0.7); w.vel.set(0, 0, 0); L.face = 0;
        w.pos.x = this.from.x + (this.spot.x - this.from.x) * e; w.pos.z = this.from.y + (this.spot.y - this.from.y) * e; P.sitK = 1 - e;
        this.boost = 0.6 * (1 - e);
        this.camWant = null;
        if (this.t >= 0.7) this.finish();
        break; }
    }
    // lamp brightens for the reveal
    const lamp = w.shops.lamp; if (lamp) lamp.intensity = w.shops.lampBase * (1 + 0.9 * this.boost);
    this.updateMist(dt);
  }

  private startInk() { this.buzz = arcadeMuted ? null : tattooMachine(1); this.setLabel("INKING"); }
  private stopBuzz() { this.buzz?.stop(); this.buzz = null; }
  /** the machine sits toward the camera side of the tip so it reads as being held to the skin */
  private placeNeedle(tip: THREE.Vector3, dt: number, active: boolean) {
    const w = this.w;
    if (!active) { this.needle.visible = this.tip.visible = false;
    for (const m of this.mv) m.life = 0; // ink mist stops with the machine
    return; }
    const toCam = w.camera.position.clone().sub(tip).normalize();
    const dir = toCam.multiplyScalar(0.8).add(new THREE.Vector3(0.45, 0.55, 0)).normalize();
    this.needle.position.copy(tip); this.needle.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    this.needle.visible = true;
    this.tip.position.copy(tip); this.tip.visible = true;
    (this.tip.material as THREE.MeshBasicMaterial).color.set(this.finishColor());
    // emit
    const pos = this.mist.geometry.attributes.position as THREE.BufferAttribute;
    let n = 0; for (let k = 0; k < this.mv.length && n < 2; k++) if (this.mv[k].life <= 0) { const m = this.mv[k]; m.life = 0.35 + Math.random() * 0.35; m.v.set((Math.random() - 0.5) * 0.12, 0.05 + Math.random() * 0.1, (Math.random() - 0.5) * 0.12).addScaledVector(toCam, 0.05); pos.setXYZ(k, tip.x, tip.y, tip.z); n++; }
    void dt;
  }
  private updateMist(dt: number) {
    const pos = this.mist.geometry.attributes.position as THREE.BufferAttribute; let any = false;
    for (let k = 0; k < this.mv.length; k++) { const m = this.mv[k]; if (m.life > 0) { m.life -= dt; pos.setXYZ(k, pos.getX(k) + m.v.x * dt, pos.getY(k) + m.v.y * dt, pos.getZ(k) + m.v.z * dt); any = true; if (m.life <= 0) pos.setXYZ(k, 0, -50, 0); } else pos.setXYZ(k, 0, -50, 0); }
    pos.needsUpdate = true; this.mist.visible = any;
    (this.mist.material as THREE.PointsMaterial).color.set(this.finishColor());
  }
  /** close-up camera for a placement; swing = radians around the piece, lift = extra height, scale = distance multiplier */
  private cam(slot: InkSlot, swing: number, lift: number, scale = 1) {
    const P = this.w.player!, F = FOC[slot];
    const t = P.P.pos(F.bone).clone();
    const root = P.root; const ry = root.rotation.y, c = Math.cos(ry), s = Math.sin(ry);
    const loc = (x: number, y: number, z: number) => new THREE.Vector3(x * c + z * s, y, -x * s + z * c);
    const look = t.clone().add(loc(F.off[0], F.off[1], F.off[2]));
    const off = loc(F.cam[0] * scale, F.cam[1] + lift, F.cam[2] * scale);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), swing); off.applyQuaternion(q);
    return { pos: look.clone().add(off), look };
  }
  skip() {
    if (this.done) return;
    const w = this.w, P = w.player!, ink = w.ink!;
    this.stopBuzz();
    for (const p of this.pieces) { ink.stencil(p.slot, 0); ink.reveal(p.slot, 2); ink.sheen(p.slot, 0); }
    w.pos.x = this.spot.x; w.pos.z = this.spot.y; P.sitK = 0; P.L.face = 0; w.vel.set(0, 0, 0);
    this.finish();
  }
  private finish() {
    const w = this.w, P = w.player!, ink = w.ink!;
    this.stopBuzz(); P.sitK = 0; P.tremor = 0; w.noClip = false; w.auto = null; w.vel.set(0, 0, 0);
    for (const p of this.pieces) ink.endInk(p.slot);
    this.needle.parent?.remove(this.needle); this.tip.parent?.remove(this.tip); this.mist.parent?.remove(this.mist);
    this.mist.geometry.dispose(); (this.mist.material as THREE.Material).dispose();
    if (w.shops.lamp) w.shops.lamp.intensity = w.shops.lampBase;
    this.camWant = null; this.phase = "done"; this.done = true; this.label = "";
  }
}


type ChairPhase = "approach" | "sit" | "recline" | "ink" | "rise" | "stand" | "done";
/**
 * ABDUCTION INK — full-face and full-body sittings on the chair.
 * Full face / head: walk to the chair, sit, ink reveal while seated, stand up.
 * Full body: walk to the chair, sit, the chair reclines flat into a bed while he lies back, ink reveal while lying,
 * the bed comes back up to a chair as he sits up, stand up, walk back to the shop spot.
 */
export class ChairJob {
  phase: ChairPhase = "approach";
  t = 0; done = false;
  camWant: { pos: THREE.Vector3; look: THREE.Vector3 } | null = null;
  private w: ArcadeWorld;
  private bed: boolean;
  private trait: { play: () => void; holdForReveal?: () => void } | null;
  private from = new THREE.Vector2();
  private seat = new THREE.Vector2();
  private spot = new THREE.Vector2();
  private buzz: { stop: () => void } | null = null;
  private played = false;

  constructor(w: ArcadeWorld, bed: boolean, trait: { play: () => void; holdForReveal?: () => void } | null) {
    this.w = w; this.bed = bed; this.trait = trait;
    const ch = w.shops.chair;
    this.seat.set(ch.x, ch.z);
    this.spot.set(w.shops.spots.ink.x, w.shops.spots.ink.z + 0.02);
    w.noClip = true;
    w.auto = { x: this.seat.x, z: this.seat.y + 1.15, face: 0 };
    w.onInk?.("", true);
    w.shops.setChairFlat(0);
    trait?.holdForReveal?.();
  }
  private go(p: ChairPhase) { this.phase = p; this.t = 0; }

  update(dt: number) {
    if (this.done) return;
    const w = this.w, P = w.player!; this.t += dt;
    P.L.face = 0;
    switch (this.phase) {
      case "approach": {
        const d = Math.hypot(w.pos.x - this.seat.x, w.pos.z - (this.seat.y + 1.15));
        if ((d < 0.14 && Math.hypot(w.vel.x, w.vel.z) < 0.5) || this.t > 4) { this.from.set(w.pos.x, w.pos.z); w.auto = null; w.vel.set(0, 0, 0); P.sitDrop = Math.max(0.2, P.P.pos("pelvis").y - P.root.position.y - 0.66); this.go("sit"); }
        break; }
      case "sit": {
        const e = sm(this.t / 0.8); w.vel.set(0, 0, 0);
        w.pos.x = this.from.x + (this.seat.x - this.from.x) * e; w.pos.z = this.from.y + (this.seat.y - this.from.y) * e; P.sitK = e;
        this.camWant = this.cam();
        if (this.t >= 0.8) this.go(this.bed ? "recline" : "ink");
        break; }
      case "recline": {
        const e = sm(this.t / 1.6); w.vel.set(0, 0, 0); P.sitK = 1;
        w.shops.setChairFlat(e); P.lieK = e;
        this.camWant = this.cam();
        if (this.t >= 1.6) this.go("ink");
        break; }
      case "ink": {
        w.vel.set(0, 0, 0); P.sitK = 1; P.tremor = 0.6;
        if (this.bed) { P.lieK = 1; w.shops.setChairFlat(1); }
        if (!this.played) { this.played = true; this.trait?.play(); this.buzz = arcadeMuted ? null : tattooMachine(1); w.onInk?.(this.bed ? "INKING FULL BODY" : "INKING FULL FACE", true); }
        this.camWant = this.cam(0.02 * Math.sin(this.t * 1.7));
        if (this.t >= 3.4) { this.buzz?.stop(); this.buzz = null; P.tremor = 0; w.onInk?.("FRESH INK", true); this.from.set(w.pos.x, w.pos.z); this.go(this.bed ? "rise" : "stand"); }
        break; }
      case "rise": {
        const e = sm(this.t / 1.6); w.vel.set(0, 0, 0); P.sitK = 1;
        w.shops.setChairFlat(1 - e); P.lieK = 1 - e;
        this.camWant = this.cam();
        if (this.t >= 1.6) { P.lieK = 0; w.shops.setChairFlat(0); this.go("stand"); }
        break; }
      case "stand": {
        const e = sm(this.t / 0.8); w.vel.set(0, 0, 0); P.lieK = 0;
        w.pos.x = this.from.x + (this.spot.x - this.from.x) * e; w.pos.z = this.from.y + (this.spot.y - this.from.y) * e; P.sitK = 1 - e;
        this.camWant = e > 0.5 ? null : this.cam();
        if (this.t >= 0.8) this.finish();
        break; }
    }
  }
  private cam(lift = 0) {
    const w = this.w, P = w.player!;
    if (this.bed) {
      // full body: side + above, close, whole reclined body in frame so the feet-to-head sweep reads big
      const pel = P.P.pos("pelvis"), head = P.P.pos("head"), foot = P.P.pos("foot_l");
      const lie = P.lieK;
      const mid = pel.clone().lerp(head.clone().add(foot).multiplyScalar(0.5), lie);
      const look = mid.clone(); look.y = pel.y + 0.05;
      const pos = look.clone().add(new THREE.Vector3(-(1.45 + 0.75 * (1 - lie)), 0.8 + 0.8 * lie + lift, 0.35 - 0.15 * lie));   // -X side: the floor lamp stands on the +X side
      return { pos, look };
    }
    // full face / head: front three-quarter, close on the seated head
    const head = P.P.pos("head");
    const look = head.clone(); look.y -= 0.06;
    const pos = look.clone().add(new THREE.Vector3(0.42, 0.1 + lift, 0.92));
    return { pos, look };
  }
  skip() {
    if (this.done) return;
    const w = this.w, P = w.player!;
    if (!this.played) this.trait?.play();
    w.pos.x = this.spot.x; w.pos.z = this.spot.y; P.sitK = 0; P.lieK = 0; w.shops.setChairFlat(0);
    this.finish();
  }
  private finish() {
    const w = this.w, P = w.player!;
    this.buzz?.stop(); this.buzz = null;
    if (P) { P.sitK = 0; P.lieK = 0; P.tremor = 0; P.L.face = 0; }
    w.shops.setChairFlat(0);
    w.noClip = false; w.auto = null; w.vel.set(0, 0, 0);
    this.camWant = null; this.phase = "done"; this.done = true; w.onInk?.("", false);
  }
}
