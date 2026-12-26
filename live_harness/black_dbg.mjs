
import puppeteer from "puppeteer-core";
import fs from "fs";
const OUT = "/workspace/abdink_black/" + (process.argv[3] || ""); fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--force-dark-mode"] });
const p = await browser.newPage();
await p.setViewport({ width: 1100, height: 680 });
await p.goto(process.env.LIVE || "http://localhost:5198/", { waitUntil: "networkidle2", timeout: 120000 });
for (let i = 0; i < 120; i++) { if (await p.evaluate(() => window.__world?.avatar === "ready")) break; await sleep(500); }
await p.evaluate(() => { [...document.querySelectorAll("button")].find((x) => /Skip the doorway/.test(x.textContent || ""))?.click(); });
await sleep(800);
await p.evaluate(() => { const w = window.__world; w.pos.x = -29.1; w.pos.z = -1.2; w.vel.set(0,0,0); });
await p.evaluate(() => window.__openShop("ink")); await sleep(3000);
const mode = process.argv[2] || "body";
await p.evaluate((m) => document.querySelector(m === "body" ? '[data-testid="ink-slot-body"]' : '[data-testid="ink-slot-fullface"]')?.click(), mode); await sleep(700);
const pick = mode === "body" ? "bold_blackwork_samurai" : "ff_celestial_sigil";
await p.evaluate((s) => document.querySelector(s)?.click(), '[data-testid="' + (mode === "body" ? "body-pick-" : "face-pick-") + pick + '"]');
await sleep(9000);
await p.evaluate(() => { const w = window.__world; w.running = false; cancelAnimationFrame(w.raf); });
await p.evaluate((m) => document.querySelector(m === "body" ? '[data-testid="body-pay"]' : '[data-testid="fullface-pay"]')?.click(), mode); await sleep(500);
let prev = "";
for (let i = 0; i < 150; i++) {
  const info = await p.evaluate(() => {
    const w = window.__world; for (let k = 0; k < 6; k++) w.step(1/60); w.draw();
    const c = w.camera; const d = c.getWorldDirection(c.position.clone());
    const cp = c.position; const nearL = []; w.scene.traverse((o) => { if (!o.isMesh || !o.visible) return; let vis = true; o.traverseAncestors?.(()=>{}); let q = o; while (q) { if (!q.visible) vis = false; q = q.parent; } if (!vis) return; const wp = o.getWorldPosition(cp.clone()); const dd = wp.distanceTo(cp); if (dd < 1.2) { o.geometry.computeBoundingSphere(); const r = o.geometry.boundingSphere.radius * o.getWorldScale(cp.clone()).x; if (dd < r + 0.6) nearL.push([o.name || o.type, o.parent?.name || o.parent?.type, wp.toArray().map(v=>+v.toFixed(2)), o.geometry.type, +dd.toFixed(2), +r.toFixed(2), o.material?.type, o.material?.color?.getHexString?.()]); } });
    return { nearL, ph: w.chairJob?.phase ?? "none", t: +(w.chairJob?.t ?? 0).toFixed(2), cam: c.position.toArray().map(v=>+v.toFixed(2)), dir: d.toArray().map(v=>+v.toFixed(2)), near: c.near, lie: +w.player.lieK.toFixed(2) };
  });
  await sleep(60);
  await p.screenshot({ path: OUT + mode + "_" + String(i).padStart(3, "0") + ".png" });
  console.log(i, JSON.stringify(info));
  if (info.ph === "none" && i > 5) break;
}
await browser.close();
