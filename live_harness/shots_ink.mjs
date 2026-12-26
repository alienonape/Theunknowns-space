import puppeteer from "puppeteer-core";
import fs from "fs";
const OUT = "/workspace/unknowns_arcade_shots/env_preview_20261212/inking/"; fs.mkdirSync(OUT, { recursive: true });
const tag = process.argv[2] || "a"; const alienId = process.argv[3] || "132";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--force-dark-mode"] });
const errors = [];
const p = await browser.newPage();
await p.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
await p.setViewport({ width: 1280, height: 720 });
p.on("pageerror", (e) => errors.push("page " + String(e)));
p.on("console", (m) => { if (m.type() === "error") errors.push("cons " + m.text()); });
await p.goto(process.env.LIVE, { waitUntil: "networkidle2", timeout: 90000 });
await p.evaluate(() => localStorage.clear());
await p.reload({ waitUntil: "networkidle2", timeout: 90000 });
for (let i = 0; i < 120; i++) { if (await p.evaluate(() => window.__world?.avatar === "ready")) break; await sleep(500); }
await p.evaluate(() => { [...document.querySelectorAll("button")].find((x) => /Skip the doorway/.test(x.textContent || ""))?.click(); });
await sleep(800);
await p.evaluate(() => { const w = window.__world; w.pos.x = -29.1; w.pos.z = -1.2; w.yaw = 0; w.vel.set(0,0,0); w.player.root.position.set(-29.1, 0, -1.2); });
await p.evaluate(() => window.__openShop("ink")); await sleep(2500);
// pick Alien
await p.evaluate((id) => { [...document.querySelectorAll(".sh-as button")].find((b) => b.textContent.includes("#" + id))?.click(); }, alienId);
for (let i = 0; i < 80; i++) { if (await p.evaluate((id) => window.__world.alienId === Number(id) && !window.__world.swapping, alienId)) break; await sleep(500); }
await sleep(2500);
const shot = async (name, n = 3) => { await p.evaluate((n) => { const w = window.__world; for (let i = 0; i < n; i++) w.renderNow(); }, n); await p.screenshot({ path: OUT + tag + "_" + name + ".png" }); };
await p.evaluate(() => { const w = window.__world; w.running = false; cancelAnimationFrame(w.raf); for (let i = 0; i < 120; i++) w.step(1 / 60); });
await shot("0_shop_mirror");
// free claim → drive the sequence deterministically
const claim = await p.$('[data-testid="ink-claim"]');
console.log("claim button", !!claim);
if (claim) await claim.click(); else await p.click('[data-testid="ink-pay"]');
await sleep(300);
const adv = (phase, maxSec) => p.evaluate((phase, maxSec) => { const w = window.__world; let n = 0; while (w.inkJob && w.inkJob.phase !== phase && n < maxSec * 60) { w.step(1 / 60); n++; } return [w.inkJob?.phase, n]; }, phase, maxSec);
const dt = (sec) => p.evaluate((sec) => { const w = window.__world; for (let i = 0; i < sec * 60; i++) w.step(1 / 60); return w.inkJob?.phase; }, sec);
console.log("approach", await adv("sit", 6)); await shot("1_approach_end");
console.log(await dt(0.5)); await sleep(200); await shot("2_sitting");
console.log(await adv("stencil", 3)); await dt(0.5); await shot("3_stencil");
console.log(await adv("ink", 3)); await dt(0.9); await shot("4_ink_early");
await dt(0.8); await shot("5_ink_mid");
console.log(await adv("wipe", 6)); await dt(0.5); await shot("6_wipe");
console.log(await adv("sweep", 3)); await dt(0.8); await shot("7_sweep");
console.log(await adv("done", 6));
await sleep(500); await shot("8_after", 4);
console.log("hud", await p.evaluate(() => !!document.querySelector('[data-testid="ink-hud"]')), "busy", await p.evaluate(() => window.__world.inkBusy));
console.log("ERRORS", errors.length, JSON.stringify([...new Set(errors)].slice(0, 10)));
await browser.close();
