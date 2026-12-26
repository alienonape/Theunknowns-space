import puppeteer from "puppeteer-core";
import fs from "fs";
const OUT = "/workspace/unknowns_arcade_shots/env_preview_20261212/body/"; fs.mkdirSync(OUT, { recursive: true });
const tag = process.argv[2] || "b1";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--force-dark-mode"] });
const p = await browser.newPage(); await p.setViewport({ width: 900, height: 900 });
const errors = []; p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(process.env.LIVE, { waitUntil: "networkidle2", timeout: 90000 });
await p.evaluate(() => localStorage.clear()); await p.reload({ waitUntil: "networkidle2", timeout: 90000 });
for (let i = 0; i < 120; i++) { if (await p.evaluate(() => window.__world?.avatar === "ready")) break; await sleep(500); }
await p.evaluate(() => { [...document.querySelectorAll("button")].find((x) => /Skip the doorway/.test(x.textContent || ""))?.click(); }); await sleep(1000);
await p.addStyleTag({ content: "aside, .walk-hud, [class*=hud], .walk-toast, header, .walk-help, .walk-intro { visibility: hidden !important }" });
await p.evaluate(() => { const w = window.__world; w.running = false; cancelAnimationFrame(w.raf); w.auto = null; w.intro = null; });
// stress: 20 s of random stick input incl. hard reversals (this is what used to pile up on the un-reset spine bones)
const stress = (sec) => p.evaluate((sec) => { const w = window.__world; let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  w.pos.x = 0; w.pos.z = 14; let a = 0;
  for (let i = 0; i < sec * 60; i++) { if (i % 40 === 0) a = rnd() * Math.PI * 2; const m = rnd() < 0.2 ? 0 : (rnd() < 0.5 ? 0.5 : 1); w.stick.x = Math.cos(a) * m; w.stick.y = Math.sin(a) * m; w.step(1 / 60); if (Math.abs(w.pos.x) > 20) w.pos.x = 0; if (w.pos.z < 8 || w.pos.z > 40) w.pos.z = 14; }
  w.stick.x = w.stick.y = 0; const P = w.player; const q = (n) => P.bones[n].quaternion.toArray().map((v) => +v.toFixed(3)).join(","); return { sp2: q("spine_02"), sp4: q("spine_04"), neck2: q("neck_02") }; }, sec);
console.log("rest", JSON.stringify(await p.evaluate(() => { const P = window.__world.player; const q = (n) => P.P.restQ[n].toArray().map((v) => +v.toFixed(3)).join(","); return { sp2: q("spine_02"), sp4: q("spine_04"), neck2: q("neck_02") }; })));
console.log("after 20s stress", JSON.stringify(await stress(20)));
const settle = (sec) => p.evaluate((sec) => { const w = window.__world; w.stick.x = w.stick.y = 0; for (let i = 0; i < sec * 60; i++) w.step(1 / 60); }, sec);
await settle(3);
const view = async (name, ang, dist = 3.0, h = 1.0) => {
  await p.evaluate(({ ang, dist, h }) => { const w = window.__world, P = w.player; w.pos.x = 0; w.pos.z = 14; P.root.position.set(0, 0.1, 14); P.L.face = 0; P.root.rotation.y = 0; for (let i = 0; i < 30; i++) w.step(1 / 60);
    const c = w.camera; c.fov = 32; c.updateProjectionMatrix(); c.clearViewOffset(); c.position.set(Math.sin(ang) * dist, h + 0.2, 14 + Math.cos(ang) * dist); c.lookAt(0, h, 14); w.renderer.render(w.scene, c); }, { ang, dist, h });
  await p.screenshot({ path: OUT + tag + "_" + name + ".png" });
};
await view("idle_front", 0); await view("idle_side", Math.PI / 2); await view("idle_back", Math.PI);
// walking / jogging / running frames mid-gait
const gait = async (name, sp, ang) => {
  await p.evaluate(({ sp, ang }) => { const w = window.__world, P = w.player; w.pos.x = 0; w.pos.z = 14; P.root.position.set(0, 0.1, 14); for (let i = 0; i < 20; i++) { w.stick.x = 0; w.stick.y = -sp; w.yaw = 0; w.step(1 / 60); }
    for (let i = 0; i < 70; i++) { w.stick.x = 0; w.stick.y = -sp; w.yaw = 0; w.step(1 / 60); if (w.pos.z < 9) w.pos.z = 14; }
    const R = P.root.position, c = w.camera; c.fov = 32; c.updateProjectionMatrix(); c.position.set(R.x + Math.sin(ang) * 3.4, 1.3, R.z + Math.cos(ang) * 3.4); c.lookAt(R.x, 0.95, R.z); w.renderer.render(w.scene, c); w.stick.x = w.stick.y = 0; }, { sp, ang });
  await p.screenshot({ path: OUT + tag + "_" + name + ".png" });
};
await gait("walk_side", 0.45, Math.PI / 2); await gait("jog_front", 0.85, 0); await gait("run_side", 1, Math.PI / 2); await gait("run_back", 1, Math.PI);
console.log("ERR", errors);
await browser.close();