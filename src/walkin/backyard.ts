/**
 * Out-back set dressing (surprise, not a centerpiece): a dark pasture behind the
 * arcade, seen only through the two back-wall windows. A few UFOs cruise, probe,
 * and beam up random cows, which later reappear grazing.
 */
import * as THREE from "three";

type Cow = { g: THREE.Group; home: THREE.Vector3; state: "graze" | "lift" | "gone"; t: number; phase: number };
type Ufo = {
  g: THREE.Group;
  beam: THREE.Mesh;
  probe: THREE.Mesh;
  lights: THREE.Mesh[];
  state: "cruise" | "seek" | "probe" | "beam" | "leave";
  t: number;
  cow: Cow | null;
  center: THREE.Vector2;
  phase: number;
  speed: number;
  cool: number;
};

const vox = (w: number, h: number, d: number, c: string) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshLambertMaterial({ color: c }));

function makeCow(): THREE.Group {
  const g = new THREE.Group();
  const body = vox(1.2, 0.6, 0.6, "#f2efe8");
  body.position.y = 0.75;
  g.add(body);
  for (const [x, z, w] of [[-0.25, 0.31, 0.35], [0.3, -0.31, 0.3], [0.1, 0.31, 0.2]] as const) {
    const spot = vox(w, 0.35, 0.02, "#1a1a1f");
    spot.position.set(x, 0.8, z);
    g.add(spot);
  }
  const head = vox(0.42, 0.4, 0.42, "#f2efe8");
  head.position.set(0.72, 0.92, 0);
  head.name = "head";
  g.add(head);
  const snout = vox(0.12, 0.2, 0.32, "#f3a7b8");
  snout.position.set(0.95, 0.85, 0);
  head.add(snout);
  snout.position.set(0.23, -0.07, 0);
  for (const s of [-1, 1]) {
    const horn = vox(0.06, 0.14, 0.06, "#d9c79a");
    horn.position.set(0.05, 0.25, s * 0.16);
    head.add(horn);
  }
  for (const [x, z] of [[-0.45, -0.2], [-0.45, 0.2], [0.45, -0.2], [0.45, 0.2]]) {
    const leg = vox(0.14, 0.45, 0.14, "#e7e3da");
    leg.position.set(x, 0.23, z);
    g.add(leg);
  }
  return g;
}

function makeUfo(rim: string): Omit<Ufo, "state" | "t" | "cow" | "center" | "phase" | "speed" | "cool"> {
  const g = new THREE.Group();
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(1.7, 2.2, 0.38, 24), new THREE.MeshLambertMaterial({ color: "#9aa3b5", emissive: "#2a3040", emissiveIntensity: 0.6 }));
  g.add(disc);
  const under = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 1.1, 0.3, 24), new THREE.MeshLambertMaterial({ color: "#5b6274" }));
  under.position.y = -0.33;
  g.add(under);
  const dome = new THREE.Mesh(new THREE.SphereGeometry(0.95, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshBasicMaterial({ color: "#8ff7d0", transparent: true, opacity: 0.75, fog: false }));
  dome.position.y = 0.18;
  g.add(dome);
  const lights: THREE.Mesh[] = [];
  for (let i = 0; i < 10; i += 1) {
    const a = (i / 10) * Math.PI * 2;
    const l = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), new THREE.MeshBasicMaterial({ color: rim, fog: false }));
    l.position.set(Math.cos(a) * 2.0, -0.05, Math.sin(a) * 2.0);
    g.add(l);
    lights.push(l);
  }
  const beam = new THREE.Mesh(
    new THREE.CylinderGeometry(0.6, 1.9, 1, 24, 1, true),
    new THREE.MeshBasicMaterial({ color: "#b8ffdf", transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false }),
  );
  beam.visible = false;
  g.add(beam);
  const probe = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1, 6), new THREE.MeshBasicMaterial({ color: "#ff5ad1", fog: false }));
  probe.visible = false;
  g.add(probe);
  return { g, beam, probe, lights };
}

export class Backyard {
  cows: Cow[] = [];
  ufos: Ufo[] = [];
  seed = 4242;
  constructor(private scene: THREE.Scene) {}
  private rng() {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }
  private pasture() {
    return new THREE.Vector3(-14 + this.rng() * 26, 0, -28 - this.rng() * 14);
  }

  build() {
    const S = this.scene;
    // pasture ground
    const grass = new THREE.Mesh(new THREE.PlaneGeometry(90, 50), new THREE.MeshLambertMaterial({ color: "#0f2418" }));
    grass.rotation.x = -Math.PI / 2;
    grass.position.set(0, -0.03, -47.5);
    S.add(grass);
    // fence line
    const post = new THREE.MeshLambertMaterial({ color: "#3b2a1e" });
    for (let x = -24; x <= 24; x += 3) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.15, 1.1, 0.15), post);
      p.position.set(x, 0.55, -44);
      S.add(p);
    }
    for (const y of [0.45, 0.9]) {
      const r = new THREE.Mesh(new THREE.BoxGeometry(48, 0.08, 0.06), post);
      r.position.set(0, y, -44);
      S.add(r);
    }
    // barn silhouette + moon
    const barn = vox(8, 5, 5, "#3a1418");
    barn.position.set(-16, 2.5, -50);
    S.add(barn);
    const roof = new THREE.Mesh(new THREE.ConeGeometry(6, 2.6, 4), new THREE.MeshLambertMaterial({ color: "#24090c" }));
    roof.rotation.y = Math.PI / 4;
    roof.position.set(-16, 6.3, -50);
    S.add(roof);
    const moon = new THREE.Mesh(new THREE.CircleGeometry(3, 28), new THREE.MeshBasicMaterial({ color: "#fff4d6", fog: false }));
    moon.position.set(14, 22, -70);
    S.add(moon);
    const moonLight = new THREE.DirectionalLight("#9fb4ff", 0.5);
    moonLight.position.set(10, 20, -60);
    moonLight.target.position.set(0, 0, -30);
    S.add(moonLight, moonLight.target);

    for (let i = 0; i < 7; i += 1) {
      const g = makeCow();
      const home = this.pasture();
      g.position.copy(home);
      g.rotation.y = this.rng() * Math.PI * 2;
      g.scale.setScalar(1.15);
      S.add(g);
      this.cows.push({ g, home, state: "graze", t: 0, phase: this.rng() * 6 });
    }
    const rims = ["#ff148c", "#00c4e0", "#ffd400"];
    for (let i = 0; i < 3; i += 1) {
      const u = makeUfo(rims[i]);
      u.g.position.set(-10 + i * 10, 9 + i, -34 - i * 3);
      S.add(u.g);
      this.ufos.push({ ...u, state: "cruise", t: this.rng() * 3, cow: null, center: new THREE.Vector2(-8 + i * 8, -34 - i * 2), phase: this.rng() * 6, speed: 0.25 + this.rng() * 0.15, cool: 2 + i * 3 });
    }
  }

  update(dt: number, t: number, motion: boolean) {
    const k = motion ? 1 : 0.35;
    for (const c of this.cows) {
      if (c.state === "graze") {
        const head = c.g.getObjectByName("head");
        if (head) head.rotation.z = -0.35 - Math.max(0, Math.sin(t * 0.8 + c.phase)) * 0.4;
      } else if (c.state === "gone") {
        c.t -= dt;
        if (c.t <= 0) {
          c.home = this.pasture();
          c.g.position.copy(c.home);
          c.g.rotation.set(0, this.rng() * Math.PI * 2, 0);
          c.g.scale.setScalar(1.15);
          c.g.visible = true;
          c.state = "graze";
        }
      }
    }
    for (const u of this.ufos) {
      u.t += dt * k;
      for (const [i, l] of u.lights.entries()) (l.material as THREE.MeshBasicMaterial).opacity = 1, (l.visible = Math.floor(t * 6 + i) % 3 !== 0);
      u.g.rotation.y += dt * 0.8 * k;
      const p = u.g.position;
      if (u.state === "cruise") {
        const a = u.t * u.speed + u.phase;
        const tx = u.center.x + Math.sin(a) * 9;
        const tz = u.center.y + Math.sin(a * 1.7) * 4;
        p.x += (tx - p.x) * Math.min(1, dt * 1.5);
        p.z += (tz - p.z) * Math.min(1, dt * 1.5);
        p.y = 9 + Math.sin(t * 1.3 + u.phase) * 0.6;
        u.cool -= dt * k;
        if (u.cool <= 0) {
          const free = this.cows.filter((c) => c.state === "graze" && !this.ufos.some((o) => o.cow === c));
          if (free.length) {
            u.cow = free[Math.floor(this.rng() * free.length)];
            u.state = "seek";
            u.t = 0;
          } else u.cool = 3;
        }
      } else if (u.state === "seek" && u.cow) {
        const c = u.cow.g.position;
        p.x += (c.x - p.x) * Math.min(1, dt * 1.2 * k);
        p.z += (c.z - p.z) * Math.min(1, dt * 1.2 * k);
        p.y += (6 - p.y) * Math.min(1, dt * 1.2 * k);
        if (Math.hypot(c.x - p.x, c.z - p.z) < 0.25 || u.t > 6) {
          u.state = "probe";
          u.t = 0;
        }
      } else if (u.state === "probe" && u.cow) {
        // probe arm pokes down, cow startles
        const len = Math.min(1, u.t / 0.8) * (p.y - 1.6);
        u.probe.visible = true;
        u.probe.scale.y = Math.max(0.01, len);
        u.probe.position.y = -0.45 - len / 2;
        u.probe.rotation.y = -u.g.rotation.y;
        u.cow.g.position.y = Math.abs(Math.sin(u.t * 18)) * 0.08;
        if (u.t > 1.8) {
          u.probe.visible = false;
          u.state = "beam";
          u.t = 0;
          u.cow.state = "lift";
          u.beam.visible = true;
        }
      } else if (u.state === "beam" && u.cow) {
        const h = p.y;
        u.beam.scale.set(1, h, 1);
        u.beam.position.y = -h / 2 - 0.3;
        (u.beam.material as THREE.MeshBasicMaterial).opacity = Math.min(0.32, u.t * 0.6) * (0.85 + 0.15 * Math.sin(t * 20));
        const lift = Math.min(1, u.t / 3.2);
        const cg = u.cow.g;
        cg.position.x += (p.x - cg.position.x) * Math.min(1, dt * 2);
        cg.position.z += (p.z - cg.position.z) * Math.min(1, dt * 2);
        cg.position.y = lift * lift * (h - 1.2);
        cg.rotation.y += dt * 2.2;
        cg.rotation.z = Math.sin(t * 3) * 0.3 * lift;
        cg.scale.setScalar(1.15 * (1 - lift * 0.75));
        if (lift >= 1) {
          cg.visible = false;
          u.cow.state = "gone";
          u.cow.t = 6 + this.rng() * 8;
          u.cow = null;
          u.state = "leave";
          u.t = 0;
        }
      } else if (u.state === "leave") {
        const m = u.beam.material as THREE.MeshBasicMaterial;
        m.opacity = Math.max(0, m.opacity - dt * 0.8);
        if (m.opacity <= 0) u.beam.visible = false;
        p.y += (9 - p.y) * Math.min(1, dt * 0.8);
        if (u.t > 2) {
          u.state = "cruise";
          u.t = 0;
          u.cool = 4 + this.rng() * 6;
        }
      }
    }
  }
}
