import puppeteer from "puppeteer-core";
import fs from "fs";
const OUT = "/workspace/unknowns_arcade_shots/env_preview_20261212/head_ink/"; fs.mkdirSync(OUT, { recursive: true });
const tag = process.argv[2] || "v2";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--force-dark-mode"] });
const errors = [];
const p = await browser.newPage();
await p.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
await p.setViewport({ width: 1440, height: 810 });
p.on("pageerror", (e) => errors.push("page " + String(e)));
p.on("console", (m) => { if (m.type() === "error") errors.push("cons " + m.text()); });
await p.goto(process.env.LIVE, { waitUntil: "networkidle2", timeout: 90000 });
await p.evaluate(() => localStorage.clear());
await p.reload({ waitUntil: "networkidle2", timeout: 90000 });
for (let i = 0; i < 120; i++) { if (await p.evaluate(() => window.__world?.avatar === "ready")) break; await sleep(500); }
await p.evaluate(() => { [...document.querySelectorAll("button")].find((x) => /Skip the doorway/.test(x.textContent || ""))?.click(); });
await sleep(800);
await p.evaluate(() => { const w = window.__world; w.pos.x = -29.6; w.pos.z = -1.5; w.yaw = 0; w.vel.set(0,0,0); w.player.root.position.set(-29.6, 0, -1.5); });
await p.evaluate(() => window.__openShop("ink")); await sleep(2500);
const click = async (id) => { await p.click('[data-testid="' + id + '"]'); await sleep(700); };
const frames = (n = 6) => p.evaluate((n) => { for (let i = 0; i < n; i++) window.__world.renderNow(); }, n);
const closeup = async (name, fov = 24) => {
  await p.evaluate((fov) => { const w = window.__world; w.running = false; cancelAnimationFrame(w.raf); const P = w.player; P.L.face = 0; P.root.rotation.y = 0; w.vel.set(0, 0, 0); w.auto = null;
    for (let i = 0; i < 40; i++) { P.L.face = 0; w.step(1 / 60); }
    const hp = P.P.pos("head"), c = w.camera; c.fov = fov; c.updateProjectionMatrix(); c.clearViewOffset();
    const ctr = hp.clone(); w.ink.tipAt("head", 0.5, 0.5, ctr); const core = hp.clone(); core.y += 0.08; const nrm = ctr.clone().sub(core).setY((ctr.y - core.y - 0.03) * 0.3).normalize();
    const look = ctr.clone().addScaledVector(nrm, -0.0); look.y -= 0.01; c.position.copy(ctr).addScaledVector(nrm, 0.62); c.lookAt(look); w.renderer.render(w.scene, c); }, fov);
  await p.addStyleTag({ content: ".noui aside, .noui .walk-hud, .noui [class*=hud], .noui .walk-toast, .noui header { visibility: hidden !important }" });
  await p.evaluate(() => document.body.classList.add("noui")); await sleep(150);
  await p.screenshot({ path: OUT + name + ".png" });
  await p.evaluate(() => document.body.classList.remove("noui"));
  await p.evaluate(() => window.__world.start());
};
const dumpTex = (name) => p.evaluate(() => { const m = window.__world.ink.meshes.get("head"); return m.material.map.image.toDataURL(); }).then((d) => fs.writeFileSync(OUT + name + ".png", Buffer.from(d.split(",")[1], "base64")));
const shot = async (name) => { await frames(); await p.screenshot({ path: OUT + name + ".png" }); };
await click("ink-design-head_sigil");
await p.click('[data-testid="ink-text"]', { clickCount: 3 }); await p.keyboard.type("OFFWORLD"); await sleep(900);
await click("ink-finish-og"); await sleep(1200);
await dumpTex("art_" + tag + "_og_offworld");
await shot("ui_" + tag + "_og_offworld");
await closeup("closeup_" + tag + "_og_offworld");
await p.click('[data-testid="ink-text"]', { clickCount: 3 }); await p.keyboard.type("ALIEN"); await click("ink-finish-pink"); await sleep(1200);
await dumpTex("art_" + tag + "_pink_alien");
await shot("ui_" + tag + "_pink_alien");
await closeup("closeup_" + tag + "_pink_alien");
if (true) {
  for (const f of ["cyan", "acid", "chrome"]) { await click("ink-finish-" + f); await sleep(800); await closeup("closeup_" + tag + "_" + f + "_alien"); }
}
console.log("ERRORS", errors.length, JSON.stringify([...new Set(errors)].slice(0, 10)));
await browser.close();