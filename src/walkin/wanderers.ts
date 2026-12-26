/**
 * Floor presence for the walk-in preview — Unknowns ONLY, as real 3D models
 * assembled from the collection Glb_parts library (tools/build_unknowns3d.py).
 * Unknowns HOVER (collection energy) — they never walk (no legs / walk cycle).
 * They HOVER-DRIFT around the floor like other customers: pick a spot (a
 * cabinet front, the prize case, change machine, board, or an aisle point),
 * glide there on a collision-free grid path, turn to face it, hang out for a
 * few seconds, then drift somewhere else. Bob, sway and pose flicker continue
 * the whole time; they lean slightly into the glide.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

export type CollideFn = (x: number, z: number) => boolean;

type HoverUnk = {
  root: THREE.Group;
  body: THREE.Group; // bobs / sways
  poses: THREE.Object3D[];
  shadow: THREE.Mesh;
  glow: THREE.Mesh;
  baseY: number;
  baseYaw: number;
  phase: number;
  bobSpeed: number;
  bobAmp: number;
  poseI: number;
  poseT: number;
  poseHold: number;
  pop: number;
  yawOff: number;
  yawTarget: number;
  yawT: number;
  name: string;
  // drift state
  path: { x: number; z: number }[];
  spot: number; // index into SPOTS, -1 = none
  wait: number; // seconds left hanging out at the spot
  heading: number; // current facing (root yaw)
  speed: number;
  vel: number; // current speed (eased)
  lean: number;
  stuck: number;
};

/** Places a customer would drift to. look = point they turn to face when they arrive. */
const SPOTS: { x: number; z: number; lx: number; lz: number; hold: [number, number] }[] = [
  // cabinets (stand ~1.2 m in front of the screen)
  { x: -7.05, z: -7.2, lx: -8.35, lz: -7.2, hold: [4, 8] },
  { x: -7.05, z: -11.2, lx: -8.35, lz: -11.2, hold: [4, 8] },
  { x: 7.05, z: -7.2, lx: 8.35, lz: -7.2, hold: [4, 8] },
  { x: 7.05, z: -11.2, lx: 8.35, lz: -11.2, hold: [4, 8] },
  { x: 0, z: -13.5, lx: 0, lz: -15.2, hold: [4, 8] },
  { x: -1.3, z: -13.7, lx: 0, lz: -15.2, hold: [3, 6] },
  { x: 1.3, z: -13.7, lx: 0, lz: -15.2, hold: [3, 6] },
  // leaderboard wall
  { x: -1.8, z: -20.1, lx: -1.8, lz: -21.8, hold: [3, 6] },
  { x: 1.2, z: -20.3, lx: 0.4, lz: -21.8, hold: [3, 6] },
  // prize case, change machine, card kiosk, player desk
  { x: 7.4, z: -16.6, lx: 9.0, lz: -16.6, hold: [3, 6] },
  { x: 7.1, z: -4.6, lx: 8.8, lz: -4.6, hold: [2, 4] },
  { x: 6.5, z: -2.6, lx: 7.9, lz: -2.6, hold: [2, 4] },
  { x: -5.9, z: -3.2, lx: -7.6, lz: -3.2, hold: [2, 4] },
  // aisle loiter points
  { x: -3, z: -5.5, lx: 0, lz: -9, hold: [1.5, 3.5] },
  { x: 3, z: -5.5, lx: 0, lz: -9, hold: [1.5, 3.5] },
  { x: -3.5, z: -9.5, lx: -8, lz: -9.2, hold: [1.5, 3.5] },
  { x: 3.5, z: -9.5, lx: 8, lz: -9.2, hold: [1.5, 3.5] },
  { x: -4.5, z: -17.5, lx: 0, lz: -15.2, hold: [1.5, 3.5] },
  { x: 4.5, z: -18, lx: 0, lz: -15.2, hold: [1.5, 3.5] },
  { x: 0, z: -9, lx: 0, lz: -15.2, hold: [1.5, 3] },
];

// navigation grid over the arcade floor only (never the street, back room, or yard)
const NAV = { x0: -9.0, x1: 9.0, z0: -21.5, z1: -0.9, cell: 0.25 };
const NAV_W = Math.round((NAV.x1 - NAV.x0) / NAV.cell) + 1;
const NAV_H = Math.round((NAV.z1 - NAV.z0) / NAV.cell) + 1;
const UNK_R = 0.22; // extra clearance on top of the scene collide radius (0.32)
/** Hover body collider (circle on the floor) and the player's circle: bodies never overlap each other or the player. */
export const BODY_R = 0.4;
export const PLAYER_R = 0.32;
const BODY_GAP = BODY_R * 2 + 0.06; // centre-to-centre target between two Unknowns
const PLAYER_GAP = BODY_R + PLAYER_R + 0.06;

const POSES = ["both_arms_up", "wave_left", "arms_down", "wave_right"];
const HEIGHT = 1.05; // metres, chunky hoverer

const UNK_SPECS: { file: string; name: string; x: number; z: number; scale: number }[] = [
  { file: "unknown_1", name: "Unknown #1", x: -3.2, z: -3.8, scale: 1.1 },
  { file: "unk_var_1_cyan", name: "Unknown Cyan", x: 3.6, z: -3.4, scale: 1.0 },
  { file: "unk_var_2_gold", name: "Unknown Gold", x: -5.4, z: -6.2, scale: 1.05 },
  { file: "unk_var_3_pink", name: "Unknown Pink", x: 5.2, z: -6.8, scale: 1.0 },
  { file: "unk_var_4_teal", name: "Unknown Teal", x: -4.2, z: -12.4, scale: 1.05 },
  { file: "unk_var_5_blue", name: "Unknown Blue", x: 4.4, z: -12.8, scale: 1.0 },
  { file: "unk_var_6_silver", name: "Unknown Silver", x: -2.4, z: -18.2, scale: 1.05 },
  { file: "unk_var_7_spring", name: "Unknown Spring", x: 2.8, z: -17.6, scale: 1.05 },
];

export class Wanderers {
  scene: THREE.Scene;
  bodies: HoverUnk[] = [];
  ready = false;
  seed = 3333;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
  }

  private rng() {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }

  async load() {
    const gltf = new GLTFLoader();
    // soft fill so the 3D vinyl reads under arcade neon
    const hemi = new THREE.HemisphereLight("#d8e6ff", "#2a1640", 0.9);
    this.scene.add(hemi);

    await Promise.all(
      UNK_SPECS.map(async (spec) => {
        const loaded = await Promise.all(
          POSES.map((p) => gltf.loadAsync(`/characters/unknowns3d/${spec.file}__${p}.glb`).catch(() => null)),
        );
        const poses = loaded.filter(Boolean).map((g) => g!.scene);
        if (!poses.length) return;
        const box = new THREE.Box3().setFromObject(poses[0]);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const s = (HEIGHT * spec.scale) / Math.max(0.001, size.y);
        const body = new THREE.Group();
        for (const m of poses) {
          m.scale.setScalar(s);
          m.position.set(-center.x * s, -box.min.y * s, -center.z * s);
          m.traverse((o) => {
            const mesh = o as THREE.Mesh;
            if (mesh.isMesh) {
              mesh.frustumCulled = true;
              // lift the vinyl colours a touch under the arcade neon
              const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
              for (const mm of mats) {
                const sm = mm as THREE.MeshStandardMaterial;
                if (sm && sm.color && sm.emissive && !sm.map) {
                  sm.emissive.copy(sm.color);
                  sm.emissiveIntensity = 0.32;
                }
              }
            }
          });
          m.visible = false;
          body.add(m);
        }
        const root = new THREE.Group();
        root.position.set(spec.x, 0, spec.z); // starting spot; drifts from here
        // face roughly toward the entrance / centre aisle
        const baseYaw = Math.atan2(0 - spec.x, 0 - spec.z) * 0.6;
        root.rotation.y = baseYaw;
        const baseY = 0.38;
        body.position.y = baseY;
        root.add(body);

        const shadow = new THREE.Mesh(
          new THREE.CircleGeometry(0.34, 24),
          new THREE.MeshBasicMaterial({ color: "#000", transparent: true, opacity: 0.4, depthWrite: false }),
        );
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.y = 0.02;
        root.add(shadow);
        const glow = new THREE.Mesh(
          new THREE.RingGeometry(0.4, 0.48, 32),
          new THREE.MeshBasicMaterial({ color: "#7cf7ff", transparent: true, opacity: 0.25, depthWrite: false }),
        );
        glow.rotation.x = -Math.PI / 2;
        glow.position.y = 0.025;
        root.add(glow);
        this.scene.add(root);

        const poseI = Math.floor(this.rng() * poses.length);
        poses[poseI].visible = true;
        this.bodies.push({
          root, body, poses, shadow, glow, baseY, baseYaw,
          phase: this.rng() * Math.PI * 2,
          bobSpeed: 1.3 + this.rng() * 0.7,
          bobAmp: 0.12 + this.rng() * 0.06,
          poseI, poseT: 0, poseHold: 0.5 + this.rng() * 1.4, pop: 0,
          yawOff: 0, yawTarget: (this.rng() - 0.5) * 1.2, yawT: 2 + this.rng() * 4,
          name: spec.name,
          path: [], spot: -1, wait: 0.5 + this.rng() * 2.5, heading: baseYaw,
          speed: 0.55 + this.rng() * 0.25, vel: 0, lean: 0, stuck: 0,
        });
      }),
    );
    this.bodies.sort((a, b) => UNK_SPECS.findIndex((s) => s.name === a.name) - UNK_SPECS.findIndex((s) => s.name === b.name));
    this.ready = true;
  }

  names(): string[] {
    return this.bodies.map((b) => b.name);
  }

  private setPose(b: HoverUnk, i: number) {
    b.poses[b.poseI].visible = false;
    b.poseI = i;
    b.poses[i].visible = true;
  }

  /* ---------------- navigation ---------------- */
  private grid: Uint8Array | null = null; // 1 = blocked
  private gridVer = -1;

  private buildGrid(collide: CollideFn) {
    const g = new Uint8Array(NAV_W * NAV_H);
    const o = UNK_R;
    const offs = [[0, 0], [o, 0], [-o, 0], [0, o], [0, -o], [o * 0.7, o * 0.7], [-o * 0.7, o * 0.7], [o * 0.7, -o * 0.7], [-o * 0.7, -o * 0.7]];
    for (let j = 0; j < NAV_H; j += 1) {
      for (let i = 0; i < NAV_W; i += 1) {
        const x = NAV.x0 + i * NAV.cell;
        const z = NAV.z0 + j * NAV.cell;
        g[j * NAV_W + i] = offs.some(([dx, dz]) => collide(x + dx, z + dz)) ? 1 : 0;
      }
    }
    this.grid = g;
  }

  private cellOf(x: number, z: number): [number, number] {
    const i = Math.max(0, Math.min(NAV_W - 1, Math.round((x - NAV.x0) / NAV.cell)));
    const j = Math.max(0, Math.min(NAV_H - 1, Math.round((z - NAV.z0) / NAV.cell)));
    return [i, j];
  }

  private free(i: number, j: number) {
    return i >= 0 && j >= 0 && i < NAV_W && j < NAV_H && this.grid![j * NAV_W + i] === 0;
  }

  /** nearest free cell to (i,j) — used when a spot or start lands on a blocked cell */
  private nearestFree(i: number, j: number): [number, number] | null {
    if (this.free(i, j)) return [i, j];
    for (let r = 1; r < 12; r += 1) {
      for (let dj = -r; dj <= r; dj += 1) for (let di = -r; di <= r; di += 1) {
        if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
        if (this.free(i + di, j + dj)) return [i + di, j + dj];
      }
    }
    return null;
  }

  private lineFree(ax: number, az: number, bx: number, bz: number) {
    const d = Math.hypot(bx - ax, bz - az);
    const n = Math.max(1, Math.ceil(d / (NAV.cell * 0.5)));
    for (let k = 0; k <= n; k += 1) {
      const [i, j] = this.cellOf(ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n);
      if (!this.free(i, j)) return false;
    }
    return true;
  }

  /** BFS (8-neighbour, no corner cutting) then string-pull to a few smooth waypoints */
  private findPath(sx: number, sz: number, tx: number, tz: number): { x: number; z: number }[] | null {
    const s0 = this.cellOf(sx, sz);
    const st = this.nearestFree(s0[0], s0[1]);
    const t0 = this.cellOf(tx, tz);
    const tt = this.nearestFree(t0[0], t0[1]);
    if (!st || !tt) return null;
    const N = NAV_W * NAV_H;
    const prev = new Int32Array(N).fill(-2);
    const start = st[1] * NAV_W + st[0];
    const goal = tt[1] * NAV_W + tt[0];
    const q = new Int32Array(N);
    let qh = 0;
    let qt = 0;
    q[qt++] = start;
    prev[start] = -1;
    const nb = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
    while (qh < qt) {
      const c = q[qh++];
      if (c === goal) break;
      const ci = c % NAV_W;
      const cj = (c - ci) / NAV_W;
      for (const [di, dj] of nb) {
        const ni = ci + di;
        const nj = cj + dj;
        if (!this.free(ni, nj)) continue;
        if (di && dj && (!this.free(ci + di, cj) || !this.free(ci, cj + dj))) continue;
        const n = nj * NAV_W + ni;
        if (prev[n] !== -2) continue;
        prev[n] = c;
        q[qt++] = n;
      }
    }
    if (prev[goal] === -2) return null;
    const cells: { x: number; z: number }[] = [];
    for (let c = goal; c !== -1; c = prev[c]) {
      const ci = c % NAV_W;
      cells.push({ x: NAV.x0 + ci * NAV.cell, z: NAV.z0 + ((c - ci) / NAV_W) * NAV.cell });
    }
    cells.reverse();
    // final point = exact spot if it is free, else the nearest free cell
    const out: { x: number; z: number }[] = [];
    let ax = sx;
    let az = sz;
    let k = 0;
    while (k < cells.length - 1) {
      let far = k + 1;
      for (let m = cells.length - 1; m > k + 1; m -= 1) {
        if (this.lineFree(ax, az, cells[m].x, cells[m].z)) { far = m; break; }
      }
      out.push(cells[far]);
      ax = cells[far].x;
      az = cells[far].z;
      k = far;
    }
    if (!out.length) out.push(cells[cells.length - 1]);
    return out;
  }

  private pickSpot(b: HoverUnk) {
    const taken = new Set(this.bodies.filter((o) => o !== b).map((o) => o.spot));
    for (let tries = 0; tries < 12; tries += 1) {
      const k = Math.floor(this.rng() * SPOTS.length);
      if (k === b.spot || taken.has(k)) continue;
      const sp = SPOTS[k];
      // prefer not too far: half the time, skip spots > 12 m away
      const d = Math.hypot(sp.x - b.root.position.x, sp.z - b.root.position.z);
      if (d > 12 && this.rng() < 0.5) continue;
      const path = this.findPath(b.root.position.x, b.root.position.z, sp.x, sp.z);
      if (!path) continue;
      b.spot = k;
      b.path = path;
      b.stuck = 0;
      return;
    }
    b.wait = 0.8; // try again soon
  }

  /** debug/screens: where everyone is headed */
  status() {
    return this.bodies.map((b) => ({ name: b.name, x: +b.root.position.x.toFixed(2), z: +b.root.position.z.toFixed(2), spot: b.spot, moving: b.path.length > 0 }));
  }

  /** true if a body's circle would overlap the player at (x, z) — the scene uses it to stop the player walking into one */
  blocksPlayer(x: number, z: number, fromX: number, fromZ: number) {
    for (const b of this.bodies) {
      const R = b.root.position;
      const d = Math.hypot(x - R.x, z - R.z);
      if (d < BODY_R + PLAYER_R && d < Math.hypot(fromX - R.x, fromZ - R.z)) return true;
    }
    return false;
  }

  /** move a body by (dx, dz) only onto free nav cells (walls / cabinets / desk / kiosk / change machine / window stay clear) */
  private tryMove(b: HoverUnk, dx: number, dz: number) {
    const R = b.root.position;
    const nx = R.x + dx;
    const nz = R.z + dz;
    if (this.free(...this.cellOf(nx, nz))) { R.x = nx; R.z = nz; return true; }
    if (dx && this.free(...this.cellOf(R.x + dx, R.z))) { R.x += dx; return true; }
    if (dz && this.free(...this.cellOf(R.x, R.z + dz))) { R.z += dz; return true; }
    return false;
  }

  /** separation: push overlapping bodies apart (and away from the player), a few cheap passes over 8 bodies */
  private separate(player: THREE.Vector3) {
    const B = this.bodies;
    for (let pass = 0; pass < 3; pass += 1) {
      let moved = false;
      for (let i = 0; i < B.length; i += 1) {
        const a = B[i].root.position;
        for (let j = i + 1; j < B.length; j += 1) {
          const c = B[j].root.position;
          let dx = c.x - a.x;
          let dz = c.z - a.z;
          let d = Math.hypot(dx, dz);
          if (d >= BODY_GAP) continue;
          if (d < 1e-4) { dx = 1; dz = 0; d = 1e-4; }
          const push = (BODY_GAP - d) / 2;
          const ux = dx / Math.max(d, 1e-4);
          const uz = dz / Math.max(d, 1e-4);
          const okA = this.tryMove(B[i], -ux * push, -uz * push);
          const okB = this.tryMove(B[j], ux * push * (okA ? 1 : 2), uz * push * (okA ? 1 : 2));
          if (!okB && okA) this.tryMove(B[i], -ux * push, -uz * push);
          moved = true;
        }
        const pdx = a.x - player.x;
        const pdz = a.z - player.z;
        const pd = Math.hypot(pdx, pdz);
        if (pd < PLAYER_GAP) {
          const k = (PLAYER_GAP - pd) / Math.max(pd, 1e-4);
          this.tryMove(B[i], pdx * k, pdz * k);
          moved = true;
        }
      }
      if (!moved) break;
    }
  }

  update(dt: number, t: number, player: THREE.Vector3, collide: CollideFn, motion: boolean, staticVer = 0) {
    if (!this.ready) return;
    if (!this.grid || staticVer !== this.gridVer) {
      this.buildGrid(collide);
      this.gridVer = staticVer;
      // obstacles changed (cabinets swapped in): anyone now inside a blocked cell steps to the nearest free one
      for (const b of this.bodies) {
        const R = b.root.position;
        const [i, j] = this.cellOf(R.x, R.z);
        if (!this.free(i, j)) {
          const f = this.nearestFree(i, j);
          if (f) { R.x = NAV.x0 + f[0] * NAV.cell; R.z = NAV.z0 + f[1] * NAV.cell; }
        }
        b.path = [];
        b.spot = -1;
      }
    }
    dt = Math.min(dt, 0.1);
    for (const b of this.bodies) {
      /* ---------- hover-drift between spots ---------- */
      const R = b.root.position;
      if (b.path.length === 0) {
        b.vel = Math.max(0, b.vel - dt * 1.5);
        b.wait -= dt;
        if (b.spot >= 0) {
          const sp = SPOTS[b.spot];
          const want = Math.atan2(sp.lx - R.x, sp.lz - R.z);
          b.heading += angDiff(b.heading, want) * Math.min(1, dt * 2.2);
        }
        if (b.wait <= 0) this.pickSpot(b);
      } else {
        const wp = b.path[0];
        const dx = wp.x - R.x;
        const dz = wp.z - R.z;
        const d = Math.hypot(dx, dz);
        const last = b.path.length === 1;
        if (d < (last ? 0.06 : 0.3)) {
          b.path.shift();
          if (b.path.length === 0 && b.spot >= 0) {
            const h = SPOTS[b.spot].hold;
            b.wait = h[0] + this.rng() * (h[1] - h[0]);
          }
        } else {
          const want = Math.atan2(dx, dz);
          b.heading += angDiff(b.heading, want) * Math.min(1, dt * 3.2);
          // yield to the player and to other Unknowns that are in front
          let yieldK = 1;
          const fx = Math.sin(b.heading);
          const fz = Math.cos(b.heading);
          const ahead = (ox: number, oz: number, r: number) => {
            const rx = ox - R.x;
            const rz = oz - R.z;
            const dist = Math.hypot(rx, rz);
            if (dist > r) return 1;
            const front = (rx * fx + rz * fz) / Math.max(0.001, dist);
            return front > 0.3 ? Math.max(0, (dist - 0.75) / (r - 0.75)) : 1;
          };
          yieldK = Math.min(yieldK, ahead(player.x, player.z, 1.8));
          for (const o of this.bodies) if (o !== b) yieldK = Math.min(yieldK, ahead(o.root.position.x, o.root.position.z, 1.6));
          const facing = Math.max(0, Math.cos(angDiff(b.heading, want))); // turn first, then glide
          const target = b.speed * (motion ? 1 : 0.5) * yieldK * facing * Math.min(1, d / 0.6 + 0.25);
          b.vel += (target - b.vel) * Math.min(1, dt * 2.5);
          const step = Math.min(d, b.vel * dt);
          // steering avoidance: slide sideways around Unknowns and the player close ahead
          let sx = dx / d;
          let sz = dz / d;
          const avoid = (ox: number, oz: number, r: number) => {
            const rx = R.x - ox;
            const rz = R.z - oz;
            const dist = Math.hypot(rx, rz);
            if (dist > r || dist < 1e-4) return;
            const w = (r - dist) / r;
            // sideways (perpendicular to travel), on the side we are already on
            const side = Math.sign(rx * -sz + rz * sx) || 1;
            const px = -sz * side;
            const pz = sx * side;
            sx += (px * 0.9 + (rx / dist) * 0.5) * w;
            sz += (pz * 0.9 + (rz / dist) * 0.5) * w;
          };
          for (const o of this.bodies) if (o !== b) avoid(o.root.position.x, o.root.position.z, 1.5);
          avoid(player.x, player.z, 1.4);
          const sl = Math.hypot(sx, sz) || 1;
          let ok = this.tryMove(b, (sx / sl) * step, (sz / sl) * step);
          if (!ok) ok = this.tryMove(b, (dx / d) * step, (dz / d) * step);
          if (!ok && !this.free(...this.cellOf(R.x, R.z))) { R.x += (dx / d) * step; R.z += (dz / d) * step; }
          if (!ok && step > 1e-4) b.stuck += dt * 0.6;
          if (yieldK < 0.05) b.stuck += dt;
          else b.stuck = Math.max(0, b.stuck - dt);
          if (b.stuck > 4) {
            // blocked for a while (player standing in the way, or a face-off): pick somewhere else
            b.path = [];
            b.spot = -1;
            b.wait = 0.4 + this.rng();
            b.stuck = 0;
          }
        }
      }
      b.root.rotation.y = b.heading;
      b.lean += ((b.vel / 0.8) * 0.14 - b.lean) * Math.min(1, dt * 3);

      // pose flicker (slower with reduced motion)
      b.poseT += dt;
      if (b.poses.length > 1 && b.poseT > b.poseHold * (motion ? 1 : 2.5)) {
        b.poseT = 0;
        const big = this.rng() < 0.3;
        let next = b.poseI;
        if (big) {
          while (next === b.poseI) next = Math.floor(this.rng() * b.poses.length);
          b.pop = 1;
          b.poseHold = 1.2 + this.rng() * 1.6;
        } else {
          next = (b.poseI + (this.rng() < 0.5 ? 1 : b.poses.length - 1)) % b.poses.length;
          b.poseHold = 0.4 + this.rng() * 0.9;
        }
        this.setPose(b, next);
      }

      if (!motion) {
        b.body.position.y = b.baseY;
        b.body.rotation.set(b.lean, 0, 0);
        b.body.scale.setScalar(1);
        continue;
      }

      // small idle look-around only while hanging out at a spot
      const idle = b.path.length === 0;
      b.yawT -= dt;
      if (b.yawT <= 0) {
        b.yawTarget = idle ? (this.rng() - 0.5) * 0.9 : 0;
        b.yawT = 2.5 + this.rng() * 4;
      }
      if (!idle) b.yawTarget = 0;
      b.yawOff += (b.yawTarget - b.yawOff) * Math.min(1, dt * 1.8);

      b.pop = Math.max(0, b.pop - dt * 2.6);
      const ph = t * b.bobSpeed + b.phase;
      const hop = Math.sin(b.pop * Math.PI) * 0.16;
      const y = b.baseY + Math.sin(ph) * b.bobAmp + Math.sin(ph * 2.3) * 0.02 + hop;
      b.body.position.y = y;
      b.body.rotation.y = b.yawOff + Math.sin(t * 0.7 + b.phase) * 0.1 + b.pop * 0.5;
      b.body.rotation.z = Math.sin(t * 0.9 + b.phase * 1.7) * 0.06;
      b.body.rotation.x = Math.sin(ph + 0.6) * 0.04 + b.lean;
      const sq = 1 + b.pop * 0.08;
      b.body.scale.set(2 - sq, sq, 2 - sq);

      const lift = (y - b.baseY + b.bobAmp) / (2 * b.bobAmp + 0.2);
      const ss = 1.1 - lift * 0.35;
      b.shadow.scale.set(ss, ss, 1);
      (b.shadow.material as THREE.MeshBasicMaterial).opacity = 0.42 - lift * 0.18;
      const gp = 0.5 + 0.5 * Math.sin(t * 2.4 + b.phase);
      (b.glow.material as THREE.MeshBasicMaterial).opacity = 0.12 + gp * 0.22 + b.pop * 0.3;
      const gs = 1 + gp * 0.12 + b.pop * 0.25;
      b.glow.scale.set(gs, gs, 1);
    }
    this.separate(player);
  }
}

function angDiff(a: number, b: number) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}
