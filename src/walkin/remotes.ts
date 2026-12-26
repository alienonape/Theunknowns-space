/**
 * Other real players in the same walk-in instance, drawn as Aliens (shared GPU copy of the crowd prototype).
 * Poses arrive with each presence heartbeat (~1.2 s); each remote Alien glides toward its latest pose and the
 * Armory locomotion turns that motion into walk / jog / idle, so nobody slides.
 */
import * as THREE from "three";
import { AlienBody, angDamp } from "./alien";

export type RemotePose = { id: string; x: number; z: number; yaw: number; a?: number; n?: string; v?: number };

type Remote = {
  a: AlienBody;
  label: THREE.Sprite;
  labelText: string;
  tx: number; tz: number; tyaw: number;
  voice: boolean;
  seen: number;
};

function labelSprite(text: string, voice: boolean) {
  const c = document.createElement("canvas");
  c.width = 256; c.height = 64;
  const g = c.getContext("2d")!;
  g.font = "700 30px Inter, Arial, sans-serif";
  const t = (voice ? "🎙 " : "") + text;
  const w = Math.min(244, g.measureText(t).width + 28);
  g.fillStyle = "rgba(6,5,12,0.72)";
  g.beginPath();
  g.roundRect((256 - w) / 2, 10, w, 44, 22);
  g.fill();
  g.fillStyle = voice ? "#8dff2b" : "#eef";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(t, 128, 33, 236);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  s.scale.set(1.6, 0.4, 1);
  s.position.y = 2.12;
  return s;
}

export class RemotePlayers {
  scene: THREE.Scene;
  proto: AlienBody;
  map = new Map<string, Remote>();
  speaking = new Set<string>();
  constructor(scene: THREE.Scene, proto: AlienBody) { this.scene = scene; this.proto = proto; }

  get count() { return this.map.size; }

  sync(peers: RemotePose[], ground: (x: number, z: number) => number) {
    const now = performance.now();
    const ids = new Set<string>();
    for (const p of peers) {
      if (!p || typeof p.id !== "string") continue;
      ids.add(p.id);
      const voice = !!p.v;
      const name = String(p.n || "Guest").slice(0, 18);
      const text = name + (voice ? "|v" : "");
      let r = this.map.get(p.id);
      if (!r) {
        const a = new AlienBody(this.proto.scene, false, this.proto);
        a.root.position.set(p.x, ground(p.x, p.z), p.z);
        a.L.face = p.yaw;
        const label = labelSprite(name, voice);
        a.root.add(label);
        this.scene.add(a.root);
        r = { a, label, labelText: text, tx: p.x, tz: p.z, tyaw: p.yaw, voice, seen: now };
        this.map.set(p.id, r);
        continue;
      }
      r.tx = p.x; r.tz = p.z; r.tyaw = p.yaw; r.voice = voice; r.seen = now;
      if (r.labelText !== text) {
        r.a.root.remove(r.label);
        (r.label.material as THREE.SpriteMaterial).map?.dispose();
        (r.label.material as THREE.SpriteMaterial).dispose();
        r.label = labelSprite(name, voice);
        r.a.root.add(r.label);
        r.labelText = text;
      }
    }
    for (const [id, r] of this.map) if (!ids.has(id)) this.drop(id, r);
  }

  private drop(id: string, r: Remote) {
    this.scene.remove(r.a.root);
    (r.label.material as THREE.SpriteMaterial).map?.dispose();
    (r.label.material as THREE.SpriteMaterial).dispose();
    this.map.delete(id);
  }

  clear() { for (const [id, r] of this.map) this.drop(id, r); }

  update(dt: number, t: number, ground: (x: number, z: number) => number) {
    for (const r of this.map.values()) {
      const a = r.a, p = a.root.position;
      const dx = r.tx - p.x, dz = r.tz - p.z, d = Math.hypot(dx, dz);
      if (d > 8) { p.x = r.tx; p.z = r.tz; a.vel.set(0, 0, 0); }
      else if (d > 0.03) {
        // close the gap over ~0.35 s, capped at a sprint so a lag spike never teleports the walk cycle
        const sp = Math.min(4.2, d / 0.35 + 0.2);
        const k = Math.min(d, sp * dt) / d;
        const nx = dx * k, nz = dz * k;
        p.x += nx; p.z += nz;
        a.vel.x = nx / Math.max(dt, 1e-3); a.vel.z = nz / Math.max(dt, 1e-3);
      } else {
        a.vel.x *= 0.8; a.vel.z *= 0.8;
        if (Math.hypot(a.vel.x, a.vel.z) < 0.05) { a.vel.set(0, 0, 0); a.L.face = angDamp(a.L.face, r.tyaw, 6, dt); }
      }
      p.y = ground(p.x, p.z);
      a.drive(dt);
      a.pose(t);
    }
  }
}
