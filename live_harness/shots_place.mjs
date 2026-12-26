import puppeteer from "puppeteer-core";
import fs from "fs";
const OUT = "/workspace/unknowns_arcade_shots/env_preview_20261212/placement/"; fs.mkdirSync(OUT, { recursive: true });
const tag = process.argv[2] || "p1";
const over = process.argv[3] ? JSON.parse(process.argv[3]) : {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const p = await browser.newPage(); await p.setViewport({ width: 800, height: 800 });
const errors = []; p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(process.env.LIVE, { waitUntil: "networkidle2", timeout: 90000 });
for (let i = 0; i < 120; i++) { if (await p.evaluate(() => window.__world?.avatar === "ready")) break; await sleep(500); }
await p.evaluate(() => { document.querySelector(".walk-intro")?.remove(); document.querySelector(".walk-hud")?.remove(); });
const shoot = async (name, mk, cam, look, fov) => {
  await p.evaluate(({ mk, cam, look, fov, over }) => {
    const w = window.__world; w.running = false; cancelAnimationFrame(w.raf);
    for (const [k, v] of Object.entries(over)) Object.assign(w.ink.slots[k], v); w.ink.geo.clear();
    for (const s of ["chest", "face", "arm", "neck", "head"]) w.ink.set(s, null);
    for (const [slot, d, f] of mk) w.ink.set(slot, d, f);
    w.pos.x = 0; w.pos.z = 6; w.player.root.position.set(0, 0.1, 6); w.player.L.face = 0;
    for (let i = 0; i < 8; i++) w.step(1 / 60); w.player.root.rotation.y = 0;
    for (let i = 0; i < 3; i++) w.step(1 / 60);
  }, { mk, cam, look, fov, over });
  await sleep(1500);
  await p.evaluate(({ cam, look, fov }) => { const w = window.__world; const c = w.camera; c.fov = fov; c.updateProjectionMatrix(); c.clearViewOffset();
    c.position.set(cam[0], cam[1], 6 + cam[2]); c.lookAt(look[0], look[1], 6 + look[2]); w.renderer.render(w.scene, c); }, { cam, look, fov });
  await p.screenshot({ path: OUT + tag + "_" + name + ".png" });
};
await shoot("chest_btc", [["chest", "btc_chest", "og"]], [0.04, 1.2, 0.95], [0.04, 1.2, 0], 30);
await shoot("chest_xrp", [["chest", "xrp_chest", "og"]], [0.04, 1.2, 0.95], [0.04, 1.2, 0], 30);
await shoot("chest_eth", [["chest", "eth_chest", "og"]], [0.04, 1.2, 0.95], [0.04, 1.2, 0], 30);
await shoot("face_btc", [["face", "btc_face", "og"]], [0.0, 1.55, 1.15], [0.0, 1.52, 0], 24);
await shoot("full", [["chest", "btc_chest", "og"], ["face", "btc_face", "og"]], [0, 1.1, 3.6], [0, 1.0, 0], 30);
console.log("ERR", errors);
await browser.close();