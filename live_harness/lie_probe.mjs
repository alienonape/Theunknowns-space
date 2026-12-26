
import puppeteer from "puppeteer-core";
import fs from "fs";
const OUT = "/workspace/abdink_chair/"; fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--force-dark-mode"] });
const p = await browser.newPage();
await p.setViewport({ width: 960, height: 600 });
p.on("pageerror", (e) => console.log("ERR", String(e)));
await p.goto("http://localhost:5198/", { waitUntil: "networkidle2", timeout: 90000 });
for (let i = 0; i < 120; i++) { if (await p.evaluate(() => window.__world?.avatar === "ready")) break; await sleep(500); }
await p.evaluate(() => { [...document.querySelectorAll("button")].find((x) => /Skip the doorway/.test(x.textContent || ""))?.click(); });
await sleep(800);
await p.evaluate(() => window.__openShop("ink")); await sleep(3000);
const side = () => p.evaluate(() => { const w = window.__world, ch = w.shops.chair; w.camera.position.set(ch.x + 2.4, 1.25, ch.z - 0.3); w.camera.lookAt(ch.x, 0.75, ch.z - 0.3); w.camera.updateMatrixWorld(); for (let i = 0; i < 2; i++) w.draw(); });
const bones = () => p.evaluate(() => { const P = window.__world.player; const b = {}; for (const n of ["pelvis","head","foot_l","spine_05"]) b[n] = P.P.pos(n).toArray().map(v=>+v.toFixed(3)); b.stageRot = +P.stage.rotation.x.toFixed(2); b.inner = P.inner.quaternion.toArray().map(v=>+v.toFixed(2)); b.rootRot=+P.root.rotation.y.toFixed(2); return b; });
await p.evaluate(() => { const w = window.__world; w.running = false; cancelAnimationFrame(w.raf); w.noClip = true; const P = w.player, ch = w.shops.chair;
  w.pos.x = ch.x; w.pos.z = ch.z; P.sitK = 1; P.sitDrop = Math.max(0.2, P.P.pos("pelvis").y - P.root.position.y - 0.66);
  for (let i = 0; i < 5; i++) { w.player.L.face = 0; w.step(1/60); } });
console.log("sit", JSON.stringify(await bones())); await side(); await p.screenshot({ path: OUT + "sit.png" });
await p.evaluate(() => { const w = window.__world; w.player.lieK = 1; w.shops.setChairFlat(1); for (let i = 0; i < 5; i++) { w.player.L.face = 0; w.step(1/60); } });
console.log("lie", JSON.stringify(await bones())); await side(); await p.screenshot({ path: OUT + "lie0_side.png" });
await browser.close();
