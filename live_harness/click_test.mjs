
import puppeteer from "puppeteer-core";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mode = process.argv[2] || "body";
const delay = Number(process.argv[3] || 0); // ms after picking before clicking pay
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--force-dark-mode"] });
const p = await browser.newPage();
await p.setViewport({ width: 1100, height: 680 });
await p.goto(process.env.LIVE || "http://localhost:5198/", { waitUntil: "networkidle2", timeout: 120000 });
for (let i = 0; i < 120; i++) { if (await p.evaluate(() => window.__world?.avatar === "ready")) break; await sleep(500); }
await p.evaluate(() => { [...document.querySelectorAll("button")].find((x) => /Skip the doorway/.test(x.textContent || ""))?.click(); });
await sleep(800);
await p.evaluate(() => { const w = window.__world; w.pos.x = -29.1; w.pos.z = -1.2; });
await p.evaluate(() => window.__openShop("ink")); await sleep(3000);
await p.evaluate((m) => document.querySelector(m === "body" ? '[data-testid="ink-slot-body"]' : '[data-testid="ink-slot-fullface"]')?.click(), mode); await sleep(600);
const pick = mode === "body" ? "bold_blackwork_samurai" : "ff_celestial_sigil";
const paySel = mode === "body" ? '[data-testid="body-pay"]' : '[data-testid="fullface-pay"]';
await p.evaluate((s) => document.querySelector(s)?.click(), '[data-testid="' + (mode === "body" ? "body-pick-" : "face-pick-") + pick + '"]');
await sleep(delay);
const before = await p.evaluate((s) => { const b = document.querySelector(s); return { disabled: b?.disabled, text: b?.textContent?.slice(0, 40) }; }, paySel);
// real mouse click on the button centre
const btn = await p.$(paySel);
if (btn) await btn.click().catch((e) => console.log("click err", String(e)));
let started = false;
for (let i = 0; i < 60; i++) { if (await p.evaluate(() => !!window.__world.chairJob)) { started = true; break; } await sleep(250); }
console.log(JSON.stringify({ mode, delay, before, started }));
await browser.close();
