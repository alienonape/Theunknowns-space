import puppeteer from "puppeteer-core";
import fs from "fs";
const BASE = process.env.BASE || process.env.LIVE;
const OUT = "/workspace/unknowns_arcade_shots/env_preview_20261212/";
fs.mkdirSync(OUT, { recursive: true });
const only = process.argv[2] || "all";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--force-dark-mode"] });
const errors = [];
const report = {};
async function open(vp, q = "") {
  const p = await browser.newPage();
  await p.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
  await p.setViewport(vp);
  p.on("pageerror", (e) => errors.push("page " + String(e)));
  p.on("console", (m) => { if (m.type() === "error") errors.push("cons " + m.text()); if (/armory|walkin/.test(m.text())) console.log("  [log]", m.text().slice(0, 160)); });
  p.on("requestfailed", (r) => errors.push("reqfail " + r.url().slice(0, 120) + " " + (r.failure()?.errorText || "")));
  await p.goto(BASE + (q ? "&" + q.slice(1) : ""), { waitUntil: "networkidle2", timeout: 90000 });
  await p.evaluate(() => localStorage.clear());
  await p.reload({ waitUntil: "networkidle2", timeout: 90000 });
  await sleep(1500);
  await p.keyboard.press("Escape");
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) { const a = await p.evaluate(() => window.__world?.avatar); if (a && a !== "loading") { console.log("avatar", a, Date.now() - t0, "ms"); break; } await sleep(500); }
  // skip the doorway
  await p.evaluate(() => { const b = [...document.querySelectorAll("button")].find((x) => /Skip the doorway/.test(x.textContent || "")); b?.click(); });
  await sleep(800);
  return p;
}
const frames = (p, n = 6) => p.evaluate((n) => { for (let i = 0; i < n; i++) window.__world?.renderNow?.(); }, n);
const shot = async (p, n) => { await frames(p); await p.screenshot({ path: OUT + n + ".png" }); console.log("wrote", n); };
const place = (p, x, z, yaw, pitch = 0.0, face) => p.evaluate(({ x, z, yaw, pitch, face }) => { const w = window.__world; w.pos.x = x; w.pos.z = z; w.yaw = yaw; w.pitch = pitch; w.vel.set(0, 0, 0); w.camCur = 3.4; if (w.player) { w.player.root.position.set(x, w.ground(x, z), z); if (face !== undefined) w.player.L.face = face; } }, { x, z, yaw, pitch, face });
const debugCam = async (p, n, pos, look, fov) => { await p.evaluate(({ pos, look, fov }) => { const w = window.__world; w.running = false; cancelAnimationFrame(w.raf); for (let i = 0; i < 4; i++) w.step(1 / 60); const c = w.camera; const f0 = c.fov; if (fov) { c.fov = fov; c.updateProjectionMatrix(); } c.position.set(...pos); c.lookAt(...look); w.renderer.render(w.scene, c); c.fov = f0; c.updateProjectionMatrix(); }, { pos, look, fov }); await p.screenshot({ path: OUT + n + ".png" }); await p.evaluate(() => window.__world.start()); console.log("wrote", n); };
// deterministic walk: hold a key for N simulated 60 Hz frames (headless swiftshader is ~2 fps, so wall-clock holds barely move)
const simWalk = (p, key, frames) => p.evaluate(({ key, frames }) => { const w = window.__world; w.keys.add(key); for (let i = 0; i < frames; i++) w.step(1 / 60); w.keys.delete(key); for (let i = 0; i < 30; i++) w.step(1 / 60); return { x: +w.pos.x.toFixed(2), z: +w.pos.z.toFixed(2), zone: w.zone }; }, { key, frames });

if (only === "all" || only === "street") {
  const p = await open({ width: 1440, height: 810 });
  report.avatar = await p.evaluate(() => window.__world.avatar);
  await debugCam(p, "01_establishing_debugcam", [0, 11, 36], [0, 2.5, -1], 60);
  await place(p, -0.2, 9.5, 0, 0.05, Math.PI); await shot(p, "02_tp_street_arcade");
  await place(p, -27, 6.5, 0, 0.08, Math.PI); await shot(p, "03_tp_abduction_ink_front");
  await place(p, 27, 6.5, 0, 0.08, Math.PI); await shot(p, "04_tp_offworld_front");
  // walk through the ink door with keys (no invisible wall)
  await place(p, -27, 2.2, 0, 0.0, Math.PI);
  report.inkWalk = await simWalk(p, "w", 150);
  await shot(p, "05_tp_ink_walked_in");
  await place(p, -29.6, -0.6, 0, 0.0, Math.PI); await shot(p, "06_ink_interior_flash_wall");
  await place(p, -27.5, -3.0, -Math.PI / 2, 0.05); await shot(p, "07_ink_interior_posters");
  await place(p, 27, 2.2, 0, 0.0, Math.PI);
  report.fitWalk = await simWalk(p, "w", 150);
  report.fitWalkOut = await p.evaluate(() => { const w = window.__world; w.yaw = Math.PI; return 0; });
  report.fitWalkOut = await simWalk(p, "w", 200);
  await place(p, 27, -2.5, 0, 0.0, Math.PI); report.fitWalkBack = await simWalk(p, "w", 400);
  await shot(p, "08_offworld_interior");
  await place(p, 30, -1.0, Math.PI / 2 + 0.6, 0.0); await shot(p, "09_offworld_racks");
  // walking anim mid-stride
  await place(p, 14, 6.5, -Math.PI / 2, 0.0, 0); report.streetToEnd = await simWalk(p, "w", 900);
  await place(p, 0, 8, Math.PI / 2, 0.05, 0);
  await p.keyboard.down("a"); await sleep(900); await frames(p, 2); await p.screenshot({ path: OUT + "10_tp_walk_stride.png" }); await p.keyboard.up("a");
  await p.close();
}
if (only === "all" || only === "ink") {
  const p = await open({ width: 1440, height: 810 });
  await place(p, -29.6, -1.5, 0, 0);
  await p.evaluate(() => window.__openShop("ink")); await sleep(2500);
  await shot(p, "11_ink_ui_default");
  const click = async (id) => { await p.click('[data-testid="' + id + '"]'); await sleep(900); };
  await p.evaluate(() => { const b = [...document.querySelectorAll(".sh-as button")].find((x) => x.textContent.includes("#66")); b.click(); }); await sleep(800);
  await shot(p, "12_ink_btc_og_claim_offer");
  await click("ink-claim"); await sleep(1200); { const __w = async () => { await sleep(600); for (let i = 0; i < 900 && await p.evaluate(() => !!window.__world.inkBusy); i++) await sleep(500); await sleep(1200); }; await __w(); }
 await shot(p, "13_ink_btc_claimed");
  for (const f of ["cyan", "pink", "acid", "chrome"]) { await click("ink-finish-" + f); await sleep(800); await shot(p, "14_ink_chest_" + f); }
  await click("ink-slot-face"); await click("ink-finish-cyan"); await sleep(900); await shot(p, "15_ink_face_cyan");
  await click("ink-design-head_sigil"); await p.click('[data-testid="ink-text"]', { clickCount: 3 }); await p.keyboard.type("ALIEN"); await click("ink-finish-pink"); await sleep(1200); await shot(p, "16_ink_head_sigil_alien_pink");
  await click("ink-finish-chrome"); await sleep(800); await shot(p, "17_ink_head_sigil_chrome");
  await click("ink-pay"); await sleep(1000); { const __w = async () => { await sleep(600); for (let i = 0; i < 900 && await p.evaluate(() => !!window.__world.inkBusy); i++) await sleep(500); await sleep(1200); }; await __w(); }
 await shot(p, "18_ink_head_paid");
  report.inkState = await p.evaluate(() => localStorage.getItem("unk_shop_preview_v1"));
  await p.evaluate(() => window.__openShop(null)); await sleep(1200); await place(p, -29.6, -1.5, Math.PI, 0.05, 0); await shot(p, "19_ink_after_close_tp");
  await p.close();
}
if (only === "all" || only === "fit") {
  const p = await open({ width: 1440, height: 810 });
  await place(p, 29.4, -1.5, 0, 0);
  await p.evaluate(() => window.__openShop("fit")); await sleep(2000);
  await p.click('[data-testid="fit-item-chain_rose"]');
  const t0 = Date.now(); while (Date.now() - t0 < 60000) { const b = await p.evaluate(() => document.querySelector('[data-testid="fit-act"]').textContent); if (!/FITTING/.test(b)) break; await sleep(500); }
  await sleep(1000); await shot(p, "20_fit_rose_gold_tryon");
  await p.click('[data-testid="fit-act"]'); await sleep(800);
  await p.click('[data-testid="fit-cat-head"]'); await sleep(300); await p.click('[data-testid="fit-item-bandana_blue"]');
  const t1 = Date.now(); while (Date.now() - t1 < 60000) { const b = await p.evaluate(() => document.querySelector('[data-testid="fit-act"]').textContent); if (!/FITTING/.test(b)) break; await sleep(500); }
  await sleep(1000); await shot(p, "21_fit_bandana_tryon");
  await p.click('[data-testid="fit-act"]'); await sleep(800); await shot(p, "22_fit_bought");
  report.fitState = await p.evaluate(() => localStorage.getItem("unk_shop_preview_v1"));
  await p.close();
}
if (only === "all" || only === "mobile") {
  const p = await open({ width: 412, height: 915, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  await place(p, -27, 6.5, 0, 0.08, Math.PI); await shot(p, "23_mobile_street_ink");
  await place(p, -29.6, -1.5, 0, 0);
  await p.evaluate(() => window.__openShop("ink")); await sleep(2500); await shot(p, "24_mobile_ink_sheet");
  await p.evaluate(() => window.__openShop(null)); await sleep(500);
  await place(p, 29.4, -1.5, 0, 0);
  await p.evaluate(() => window.__openShop("fit")); await sleep(2000); await shot(p, "25_mobile_offworld_sheet");
  await p.close();
}
if (only === "all" || only === "bench") {
  const p = await open({ width: 1440, height: 810 }, "?bench=16");
  await place(p, 0, 11.5, 0, 0.1, Math.PI); await sleep(4000);
  await shot(p, "26_bench16");
  report.bench16 = await p.evaluate(() => ({ ...window.__world.stats, bots: window.__world.crowd?.bots.length }));
  await p.evaluate(() => window.__world.setBench(48)); await sleep(5000); await shot(p, "27_bench48");
  report.bench48 = await p.evaluate(() => ({ ...window.__world.stats, bots: window.__world.crowd?.bots.length }));
  await p.close();
}
console.log("REPORT", JSON.stringify(report, null, 1));
console.log("ERRORS", errors.length, JSON.stringify([...new Set(errors)].slice(0, 30), null, 1));
await browser.close();
