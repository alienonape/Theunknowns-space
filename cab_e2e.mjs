// Cabinet GLB e2e + FPS: desktop (1440x900) and phone (430x900 @2x, touch).
// BASE=http://127.0.0.1:4763/ OUT=/workspace/unknowns_arcade_shots/cabinets_v3/ TAG=local MODE=desktop|phone node cab_e2e.mjs
import puppeteer from "puppeteer-core";
import fs from "fs";
const BASE = process.env.BASE || "http://127.0.0.1:4763/";
const OUT = process.env.OUT || "/workspace/unknowns_arcade_shots/cabinets_v3/";
const TAG = process.env.TAG || "local";
const MODE = process.env.MODE || "desktop";
const FPS_ONLY = process.env.FPS_ONLY === "1";
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const phone = MODE === "phone";
const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", protocolTimeout: 180000, timeout: 120000, args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required"] });
const p = await b.newPage();
await p.setViewport(phone ? { width: 430, height: 900, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : { width: 1440, height: 900 });
const errs = [];
p.on("pageerror", (e) => errs.push("pageerror " + String(e)));
p.on("console", (m) => { if (m.type() === "error" && !/favicon|ERR_ABORTED|401|403/.test(m.text())) errs.push("console " + m.text()); });
p.on("requestfailed", (r) => { if (/cabinets/.test(r.url())) errs.push("reqfail " + r.url()); });
const results = [];
const frames = (n) => p.evaluate((n) => new Promise((res) => { let k = 0; const f = () => (++k >= n ? res() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
const shot = async (path) => { for (let k = 0; k < 3; k++) { try { await p.screenshot({ path, optimizeForSpeed: true }); return true; } catch (e) { console.log("shot retry", path, String(e).slice(0, 80)); await sleep(3000); } } return false; };
const check = (name, ok, extra = "") => { results.push({ name, ok: !!ok, extra }); console.log(ok ? "PASS" : "FAIL", name, extra); };
await p.goto(BASE, { waitUntil: "networkidle2", timeout: 90000 });
await p.evaluate(() => localStorage.clear());
await p.reload({ waitUntil: "networkidle2", timeout: 90000 });
await sleep(1500);
await shot(`${OUT}${TAG}_${MODE}_00_street.png`);
await p.click('[data-testid="walk-enter"]');
await sleep(1500);
await p.evaluate(() => { const w = window.__world; if (!w.entered) w.skipIntro(); }); // swiftshader on a loaded box: don't wait out the 3.4 s walk-in at <2 fps
await p.waitForSelector('[data-entered="yes"]', { timeout: 60000 });
const st = await p.waitForFunction(() => { const w = window.__world; return w && (w.cabState === "glb" || w.cabState === "procedural" || w.cabState === undefined) && w.cabState; }, { timeout: 60000 }).then((h) => h.jsonValue()).catch(() => "timeout");
check("cabinets loaded from GLB", st === "glb", `state=${st}`);
const tp = (x, z, yaw, pitch = 0) => p.evaluate((x, z, yaw, pitch) => { const w = window.__world; w.pos.set(x, 1.6, z); w.yaw = yaw; w.pitch = pitch; }, x, z, yaw, pitch);
// --- FPS: main floor view down the hall (all cabinets in frustum)
async function fps(label, x, z, yaw, pitch = -0.05) {
  await tp(x, z, yaw, pitch); await sleep(1200);
  const r = await p.evaluate(() => new Promise((res) => {
    const w = window.__world; let n = 0; const t0 = performance.now(); let worst = 0; let last = t0;
    const f = () => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; n++; if (now - t0 < 5000) requestAnimationFrame(f); else res({ fps: +(n / ((now - t0) / 1000)).toFixed(1), worstMs: +worst.toFixed(1), calls: w.renderer.info.render.calls, tris: w.renderer.info.render.triangles, textures: w.renderer.info.memory.textures, geometries: w.renderer.info.memory.geometries, programs: w.renderer.info.programs?.length }); };
    requestAnimationFrame(f);
  }));
  const cpu = await p.evaluate(() => { const w = window.__world; const t0 = performance.now(); for (let i = 0; i < 10; i++) w.renderer.render(w.scene, w.camera); return +((performance.now() - t0) / 10).toFixed(2); });
  const o = { label, ...r, renderMs: cpu };
  console.log("FPS", JSON.stringify(o));
  return o;
}
const fpsRes = [];
fpsRes.push(await fps("hall_entry", 0, -3.6, 0));
fpsRes.push(await fps("mid_floor_back", 0, -9.5, 0));
fpsRes.push(await fps("left_row", 2.5, -9.2, Math.PI / 2 + 0.25));
fs.writeFileSync(`${OUT}${TAG}_${MODE}_fps.json`, JSON.stringify(fpsRes, null, 2));
if (!FPS_ONLY) {
  await tp(0, -3.6, 0, -0.05); await sleep(800);
  await shot(`${OUT}${TAG}_${MODE}_01_floor.png`);
  const CABS = [
    { id: "stack", x: -8.35, z: -7.2, ry: Math.PI / 2 },
    { id: "pilot", x: -8.35, z: -11.2, ry: Math.PI / 2 },
    { id: "orbit", x: 8.35, z: -7.2, ry: -Math.PI / 2 },
    { id: "beam", x: 8.35, z: -11.2, ry: -Math.PI / 2 },
    { id: "flip", x: 0, z: -15.2, ry: 0 },
  ];
  let i = 2;
  for (const c of CABS) {
    const fx = Math.sin(c.ry), fz = Math.cos(c.ry);
    const px = c.x + fx * 1.75, pz = c.z + fz * 1.75;
    const yaw = Math.atan2(fx, fz); // face back toward the cabinet: forward=(-sin,-cos) => (-fx,-fz)
    await tp(px, pz, yaw, -0.08); await frames(3); await sleep(300);
    const near = await p.evaluate(() => window.__world.near);
    check(`${c.id}: proximity target`, near?.kind === "cabinet" && near.id === c.id, JSON.stringify(near));
    const v0 = await p.evaluate((id) => window.__world.screens.find((s) => s.id === id)?.tex.version, c.id);
    await frames(4);
    const v1 = await p.evaluate((id) => window.__world.screens.find((s) => s.id === id)?.tex.version, c.id);
    check(`${c.id}: live attract screen animating`, v1 > v0, `v ${v0}->${v1}`);
    const onMesh = await p.evaluate((id) => { const w = window.__world; const s = w.screens.find((q) => q.id === id); let hit = false; w.scene.traverse((o) => { if (o.isMesh && o.material && o.material.map === s.tex) hit = true; }); return hit; }, c.id);
    check(`${c.id}: canvas texture on GLB screen mesh`, onMesh);
    await shot(`${OUT}${TAG}_${MODE}_${String(i).padStart(2, "0")}_${c.id}.png`);
    i++;
    // use it: E on desktop, tap on phone (alternate with the prompt chip)
    if (phone) {
      if (c.id === "orbit") await p.click('[data-testid="walk-prompt"] button').catch(() => {});
      else { await p.evaluate(() => { window.__world.paused = true; }); /* free the main thread so touchstart→touchend stays a <450 ms tap under swiftshader */ for (let k = 0; k < 4; k++) { try { await p.touchscreen.tap(300, 300); break; } catch (e) { console.log("tap retry", String(e).slice(0, 60)); await sleep(2500); } } }
    } else await p.keyboard.press("e");
    await p.evaluate(() => { window.__world.paused = false; });
    await frames(3); await sleep(500);
    const opened = await p.$('[data-testid="cab-connect"]');
    check(`${c.id}: ${phone ? (c.id === "orbit" ? "chip" : "tap") : "E"} opens cabinet sheet`, !!opened);
    await p.keyboard.press("Escape"); await frames(2);
    await p.click(".sheet-x").catch(() => {}); await frames(2);
  }
  // Unknowns feature cabinet
  await tp(-6.4, -15.2, Math.PI / 2 - 0.0, -0.05); await sleep(900);
  await shot(`${OUT}${TAG}_${MODE}_${String(i++).padStart(2, "0")}_unknowns.png`);
  const unk = await p.evaluate(() => !!window.__world.scene.getObjectByName("cab_unknowns"));
  check("cab_unknowns placed", unk);
  // walk path still open: back floor from entry to the board along the left aisle and past unknowns
  const path = await p.evaluate(() => { const w = window.__world; const pts = [[-6.9, -13.0], [-7.0, -15.2], [-7.0, -17.5], [-8.6, -13.5]]; return pts.map(([x, z]) => w.collide(x, z)); });
  check("aisle next to unknowns walkable + coin spot reachable", path.every((x) => !x), JSON.stringify(path));
  // angle shot of the whole floor
  await tp(5.5, -2.6, 0.55, -0.12); await sleep(900);
  await shot(`${OUT}${TAG}_${MODE}_${String(i++).padStart(2, "0")}_floor_angle.png`);
  await tp(-1.5, -12.6, Math.PI * 0.62, -0.1); await sleep(900);
  await shot(`${OUT}${TAG}_${MODE}_${String(i++).padStart(2, "0")}_left_wall.png`);
}
check("no page errors", errs.length === 0, errs.slice(0, 5).join(" | "));
fs.writeFileSync(`${OUT}${TAG}_${MODE}_results.json`, JSON.stringify({ results, fps: fpsRes, errs }, null, 2));
console.log("SUMMARY", MODE, results.filter((r) => r.ok).length + "/" + results.length);
await b.close();
