
import puppeteer from "puppeteer-core";
import fs from "fs";
const OUT = "/workspace/abdink_chair/"; fs.mkdirSync(OUT, { recursive: true });
const mode = process.argv[2] || "body"; // body | face
const pick = process.argv[3] || (mode === "body" ? "bold_blackwork_samurai" : "ff_bold_blackwork_samurai");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--force-dark-mode"] });
const p = await browser.newPage();
await p.setViewport({ width: 1100, height: 680 });
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
await p.goto(process.env.LIVE || "http://localhost:5198/", { waitUntil: "networkidle2", timeout: 90000 });
for (let i = 0; i < 120; i++) { if (await p.evaluate(() => window.__world?.avatar === "ready")) break; await sleep(500); }
await p.evaluate(() => { [...document.querySelectorAll("button")].find((x) => /Skip the doorway/.test(x.textContent || ""))?.click(); });
await sleep(800);
await p.evaluate(() => { const w = window.__world; w.pos.x = -29.1; w.pos.z = -1.2; w.vel.set(0,0,0); });
await p.evaluate(() => window.__openShop("ink")); await sleep(3000);
await p.click(mode === "body" ? '[data-testid="ink-slot-body"]' : '[data-testid="ink-slot-fullface"]'); await sleep(500);
await p.click('[data-testid="' + (mode === "body" ? "body-pick-" : "face-pick-") + pick + '"]');
const key = mode === "body" ? "bodyInk" : "fullFaceInk";
for (let i = 0; i < 80; i++) { const st = await p.evaluate((k) => window.__world[k]?.state, key); if (st && st.id === pick && !["download","parse","bind"].includes(st.phase)) break; await sleep(500); }
await sleep(1500);
const state = () => p.evaluate((k) => { const w = window.__world, P = w.player; return [w.chairJob?.phase ?? "none", +(P.sitK||0).toFixed(2), +(P.lieK||0).toFixed(2), w[k]?.id, w[k]?.state?.phase, +w.pos.x.toFixed(2), +w.pos.z.toFixed(2)]; }, key);
console.log("preview", JSON.stringify(await state()));
await p.evaluate(() => { const w = window.__world; w.running = false; cancelAnimationFrame(w.raf); });
const shot = async (name) => { await p.evaluate(() => { const w = window.__world; w.draw(); w.draw(); }); await p.screenshot({ path: OUT + mode + "_" + pick + "_" + name + ".png" }); console.log(name, JSON.stringify(await state())); };
await shot("0_preview");
const btn = await p.$('[data-testid="' + (mode === "body" ? "body" : "fullface") + '-pay"]');
console.log("pay disabled", await p.evaluate((b) => b.disabled, btn));
await btn.click(); await sleep(300);
const adv = (phase, maxSec) => p.evaluate((phase, maxSec) => { const w = window.__world; let n = 0; while (w.chairJob && w.chairJob.phase !== phase && n < maxSec * 60) { w.step(1 / 60); n++; } return n; }, phase, maxSec);
const dt = (sec) => p.evaluate((sec) => { const w = window.__world; for (let i = 0; i < Math.round(sec * 60); i++) w.step(1 / 60); }, sec);
await adv("sit", 6); await shot("1_walked");
await dt(0.45); await shot("2_sitting_down");
await adv(mode === "body" ? "recline" : "ink", 3); await shot("3_seated");
if (mode === "body") { await dt(0.8); await shot("4_reclining"); await adv("ink", 3); }
await dt(1.2); await shot("5_inking_a");
await dt(1.2); await shot("6_inking_b");
if (mode === "body") { await adv("rise", 3); await dt(0.8); await shot("7_rising"); }
await adv("stand", 4); await dt(0.4); await shot("8_standing_up");
for (let i = 0; i < 200 && (await p.evaluate(() => !!window.__world.chairJob)); i++) await dt(0.1);
await shot("9_done");
console.log("errors", errors.slice(0, 5));
await browser.close();
