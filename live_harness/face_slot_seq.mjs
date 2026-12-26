
import puppeteer from "puppeteer-core";
import fs from "fs";
const OUT = "/workspace/abdink_black/faceslot/"; fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--force-dark-mode"] });
const p = await browser.newPage();
await p.setViewport({ width: 1100, height: 680 });
await p.goto(process.env.LIVE || "http://localhost:5198/", { waitUntil: "networkidle2", timeout: 120000 });
for (let i = 0; i < 120; i++) { if (await p.evaluate(() => window.__world?.avatar === "ready")) break; await sleep(500); }
await p.evaluate(() => { [...document.querySelectorAll("button")].find((x) => /Skip the doorway/.test(x.textContent || ""))?.click(); });
await sleep(800);
await p.evaluate(() => { const w = window.__world; w.pos.x = -29.1; w.pos.z = -1.2; });
await p.evaluate(() => window.__openShop("ink")); await sleep(3000);
await p.evaluate(() => document.querySelector('[data-testid="ink-slot-face"]')?.click()); await sleep(500);
await p.evaluate(() => document.querySelector('[data-testid="ink-logo-btc"]')?.click()); await sleep(2500);
await p.evaluate(() => { const w = window.__world; w.running = false; cancelAnimationFrame(w.raf); });
await p.evaluate(() => document.querySelector('[data-testid="ink-pay"]')?.click()); await sleep(1500);
const adv = (phase, maxSec) => p.evaluate((phase, maxSec) => { const w = window.__world; let n = 0; while (w.inkJob && w.inkJob.phase !== phase && n < maxSec * 60) { w.step(1 / 60); n++; } return w.inkJob?.phase; }, phase, maxSec);
const dt = (sec) => p.evaluate((sec) => { const w = window.__world; for (let i = 0; i < Math.round(sec * 60); i++) w.step(1 / 60); }, sec);
const shot = async (n) => { await p.evaluate(() => { const w = window.__world; w.draw(); w.draw(); }); await p.screenshot({ path: OUT + "face_" + n + ".png" }); console.log(n, await p.evaluate(() => window.__world.inkJob?.phase)); };
console.log(await adv("sit", 6)); await shot("1_walked");
console.log(await adv("ink", 4)); await dt(1.0); await shot("2_ink_a"); await dt(1.0); await shot("3_ink_b");
console.log(await adv("sweep", 6)); await dt(0.7); await shot("4_sweep");
await browser.close();
