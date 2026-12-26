import puppeteer from "puppeteer-core";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const p = await browser.newPage(); await p.setViewport({ width: 1100, height: 680 });
await p.goto("http://localhost:5198/", { waitUntil: "networkidle2", timeout: 90000 });
for (let i = 0; i < 120; i++) { if (await p.evaluate(() => window.__world?.avatar === "ready")) break; await sleep(500); }
await p.evaluate(() => { [...document.querySelectorAll("button")].find((x) => /Skip the doorway/.test(x.textContent || ""))?.click(); });
await sleep(800);
await p.evaluate(() => { const w = window.__world; w.pos.x = -29.1; w.pos.z = -1.2; });
await p.evaluate(() => window.__openShop("ink")); await sleep(3000);
await p.click('[data-testid="ink-slot-body"]'); await sleep(400);
await p.click('[data-testid="body-pick-celestial_sigil"]'); await sleep(6000);
await p.evaluate(() => { const w = window.__world; w.running = false; cancelAnimationFrame(w.raf); });
await p.click('[data-testid="body-pay"]'); await sleep(300);
for (let s = 0; s < 14; s++) {
  const info = await p.evaluate(() => { const w = window.__world; for (let i = 0; i < 30; i++) w.step(1/60); w.draw(); const c = w.camera; return [w.chairJob?.phase, c.position.toArray().map(v=>+v.toFixed(2)), +c.near.toFixed(2)]; });
  console.log(s, JSON.stringify(info));
  await p.screenshot({ path: "/workspace/abdink_chair/dbg_" + s + ".png" });
}
await browser.close();
