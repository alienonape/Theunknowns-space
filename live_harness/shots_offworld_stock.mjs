import puppeteer from "puppeteer-core";
import fs from "fs";
const BASE = process.env.BASE || "http://localhost:4755/";
const OUT = process.env.OUT || "/workspace/offworld_stock/shots/";
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--force-dark-mode"] });
const errors = []; const reqs = [];
async function open(vp) {
  const p = await browser.newPage();
  await p.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
  await p.setViewport(vp);
  p.on("pageerror", (e) => errors.push("page " + String(e)));
  p.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") errors.push(m.type() + " " + m.text().slice(0, 200)); });
  p.on("requestfailed", (r) => errors.push("reqfail " + r.url().slice(0, 120)));
  p.on("response", (r) => { if (r.url().includes("/offworld/")) reqs.push(r.status() + " " + r.url().split("/").pop()); if (r.status() >= 400) errors.push("http " + r.status() + " " + r.url().slice(0, 120)); });
  await p.goto(BASE, { waitUntil: "networkidle2", timeout: 90000 });
  await p.evaluate(() => localStorage.clear());
  await p.reload({ waitUntil: "networkidle2", timeout: 90000 });
  await sleep(1500);
  await p.keyboard.press("Escape");
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) { const a = await p.evaluate(() => window.__world?.avatar); if (a && a !== "loading") break; await sleep(500); }
  await p.evaluate(() => { const b = [...document.querySelectorAll("button")].find((x) => /Skip the doorway/.test(x.textContent || "")); b?.click(); });
  await sleep(800);
  return p;
}
const dbg = async (p, n, pos, look, fov) => { await p.evaluate(({ pos, look, fov }) => { const w = window.__world; w.running = false; cancelAnimationFrame(w.raf); for (let i = 0; i < 4; i++) w.step(1 / 60); const c = w.camera; const f0 = c.fov; if (fov) { c.fov = fov; c.updateProjectionMatrix(); } c.position.set(...pos); c.lookAt(...look); w.renderer.render(w.scene, c); c.fov = f0; c.updateProjectionMatrix(); }, { pos, look, fov }); await sleep(300); await p.evaluate(({ pos, look }) => { const w = window.__world; w.camera.position.set(...pos); w.camera.lookAt(...look); w.renderer.render(w.scene, w.camera); }, { pos, look }); await p.screenshot({ path: OUT + n + ".png" }); await p.evaluate(() => window.__world.start()); console.log("wrote", n); };
const views = JSON.parse(process.env.VIEWS || "null") || [
  ["01_offworld_interior_back_rail", [27.2, 1.7, -1.2], [30.0, 1.6, -7.2], 70],
  ["02_offworld_back_rail_close", [29.4, 1.8, -3.6], [29.4, 1.7, -7.3], 75],
  ["03_offworld_side_racks", [30.0, 1.7, -3.2], [34.2, 1.5, -3.2], 70],
  ["04_offworld_pedestals_left", [29.6, 1.8, -2.8], [26.0, 1.1, -3.2], 70],
  ["05_offworld_window_brown", [29.0, 1.7, -3.6], [31.2, 1.2, -0.4], 70],
];
const p = await open({ width: 1440, height: 810 });
await sleep(Number(process.env.WAIT || 8000));
const st = await p.evaluate(() => { let s = null; window.__world.scene.traverse(() => {}); return s; });
for (const [n, pos, look, fov] of views) await dbg(p, n, pos, look, fov);
if (process.env.MOBILE) {
  const m = await open({ width: 412, height: 915, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await sleep(8000);
  await dbg(m, "06_mobile_offworld_interior", [27.6, 1.7, -1.0], [30.0, 1.5, -7.2], 80);
}
console.log(JSON.stringify({ reqs, errors }, null, 1));
await browser.close();
