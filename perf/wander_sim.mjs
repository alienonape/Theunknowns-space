// Hover Unknowns collision check: accelerated sim (SIM_MIN minutes, player random-walking among them) + real-time sampling.
import { chromium } from "/workspace/pwtest/node_modules/playwright/index.mjs";
const BASE = (process.env.BASE || "http://127.0.0.1:4795").replace(/\/$/, "");
const SHARE = process.env.SHARE || "";
const SIM_MIN = Number(process.env.SIM_MIN || 10);
const RT_S = Number(process.env.RT_S || 120);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", ignoreDefaultArgs: ["--disable-gpu"], args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const ctx = await b.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const page = await ctx.newPage();
if (SHARE) await page.goto(`${BASE}/?_vercel_share=${SHARE}`, { waitUntil: "domcontentloaded" });
await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
await page.locator('[data-testid="walk-enter"]').tap({ timeout: 60000 });
await page.waitForSelector('[data-entered="yes"]', { timeout: 60000 });
await page.waitForFunction(() => window.__world?.wanderers?.ready && window.__world.wanderers.bodies.length >= 8, null, { timeout: 90000 });
await sleep(4000); // cabinets GLB swap etc.
const MEASURE = `(() => {
  const w = window.__world, W = w.wanderers, B = W.bodies.map((x) => x.root.position);
  const inNav = (bx) => !(bx.x1 < -9.7 || bx.x0 > 9.7 || bx.z1 < -22.6 || bx.z0 > 0.6);
  const boxes = w.boxes.filter(inNav);
  let pair = 99, ply = 99, wall = 99;
  for (let i = 0; i < B.length; i++) {
    for (let j = i + 1; j < B.length; j++) pair = Math.min(pair, Math.hypot(B[i].x - B[j].x, B[i].z - B[j].z));
    ply = Math.min(ply, Math.hypot(B[i].x - w.pos.x, B[i].z - w.pos.z));
    for (const q of boxes) { const cx = Math.max(q.x0, Math.min(B[i].x, q.x1)), cz = Math.max(q.z0, Math.min(B[i].z, q.z1)); wall = Math.min(wall, Math.hypot(B[i].x - cx, B[i].z - cz)); }
  }
  return { pair, ply, wall };
})()`;
// ---- accelerated sim
const sim = await page.evaluate(({ steps, MEASURE }) => {
  const w = window.__world, W = w.wanderers;
  const measure = new Function("return " + MEASURE);
  let t = 1000, minPair = 99, minPly = 99, minWall = 99, moving = 0, samples = 0, travelled = 0;
  const last = W.bodies.map((x) => ({ x: x.root.position.x, z: x.root.position.z }));
  let heading = 0;
  for (let k = 0; k < steps; k++) {
    // player random walk on the floor (same rules as the real controls: walls + Unknowns block)
    if (k % 90 === 0) heading = Math.random() * Math.PI * 2;
    const dx = Math.sin(heading) * 3.4 / 30, dz = Math.cos(heading) * 3.4 / 30;
    const nx = w.pos.x + dx, nz = w.pos.z + dz;
    if (nz < -0.8 && nz > -21.6 && !w.collide(nx, nz) && !W.blocksPlayer(nx, nz, w.pos.x, w.pos.z)) { w.pos.x = nx; w.pos.z = nz; } else heading += 1.7;
    W.update(1 / 30, t, w.pos, (x, z) => w.collide(x, z), true, w.boxVer * 2 + (w.mintPassOk ? 1 : 0));
    t += 1 / 30;
    if (k % 3 === 0) {
      const m = measure(); samples++;
      minPair = Math.min(minPair, m.pair); minPly = Math.min(minPly, m.ply); minWall = Math.min(minWall, m.wall);
      W.bodies.forEach((x, i) => { travelled += Math.hypot(x.root.position.x - last[i].x, x.root.position.z - last[i].z); last[i] = { x: x.root.position.x, z: x.root.position.z }; });
      moving += W.bodies.filter((x) => x.path.length > 0).length;
    }
  }
  return { minPair, minPly, minWall, samples, avgMoving: moving / samples, travelled };
}, { steps: Math.round(SIM_MIN * 60 * 30), MEASURE });
console.log(`SIM ${SIM_MIN} min: min Unknown-Unknown ${sim.minPair.toFixed(3)} m · min Unknown-player ${sim.minPly.toFixed(3)} m · min Unknown-obstacle ${sim.minWall.toFixed(3)} m · avg moving ${sim.avgMoving.toFixed(1)}/8 · travelled ${sim.travelled.toFixed(0)} m`);
// ---- real time (normal render loop), player parked in busy aisles
let rt = { pair: 99, ply: 99, wall: 99 };
const spots = [[0, -9], [-3, -5.5], [3, -9.5], [0, -13.5], [-4.5, -17.5], [6.8, -4.6]];
const t0 = Date.now(); let k = 0;
while (Date.now() - t0 < RT_S * 1000) {
  if (k % 50 === 0) { const s = spots[(k / 50) % spots.length]; await page.evaluate(([x, z]) => { window.__world.pos.x = x; window.__world.pos.z = z; }, s); await sleep(1000); }
  const m = await page.evaluate(MEASURE);
  rt = { pair: Math.min(rt.pair, m.pair), ply: Math.min(rt.ply, m.ply), wall: Math.min(rt.wall, m.wall) };
  k++; await sleep(200);
}
console.log(`REALTIME ${RT_S}s: min Unknown-Unknown ${rt.pair.toFixed(3)} m · min Unknown-player ${rt.ply.toFixed(3)} m · min Unknown-obstacle ${rt.wall.toFixed(3)} m`);
const BODY = 0.4, PL = 0.32;
const pass = sim.minPair >= 2 * BODY - 0.02 && rt.pair >= 2 * BODY - 0.02 && Math.min(sim.minWall, rt.wall) >= BODY && sim.minPly >= BODY + PL - 0.02;
console.log(pass ? "PASS no overlaps / clipping (body radius 0.40 m, player 0.32 m)" : "FAIL overlap or clip");
await page.evaluate(() => { const w = window.__world; w.pos.x = 0; w.pos.z = -3; w.yaw = 0; w.pitch = -0.08; });
await sleep(1500);
await page.screenshot({ path: process.env.SHOT || "/workspace/unknowns_arcade_shots/coin_single/412_wanderers.png" });
await b.close();
