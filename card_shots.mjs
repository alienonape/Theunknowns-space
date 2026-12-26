import puppeteer from "puppeteer-core";
const BASE = process.env.BASE || "http://127.0.0.1:4762/";
const OUT = process.env.OUT || "/workspace/unknowns_arcade_shots/vipcard3d/";
const TAG = process.env.TAG || "local";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required"] });
const errors = []; const report = [];
const vps = [
  ["desktop", { width: 1440, height: 900 }],
  ["mobile", { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }],
];
for (const [vn, vp] of vps) {
  const p = await browser.newPage();
  await p.setViewport(vp);
  p.on("pageerror", (e) => errors.push(`${vn} pageerror: ${e}`));
  p.on("console", (m) => { if (m.type() === "error") errors.push(`${vn} console: ${m.text()}`); });
  p.on("requestfailed", (r) => errors.push(`${vn} reqfail: ${r.url()} ${r.failure()?.errorText}`));
  p.on("response", (r) => { if (r.status() >= 400) errors.push(`${vn} http ${r.status()} ${r.url()}`); });
  await p.goto(BASE, { waitUntil: "networkidle2" });
  await p.evaluate(() => localStorage.clear());
  await p.reload({ waitUntil: "networkidle2" });
  await sleep(2000);
  const tap = async (sel) => { await p.waitForSelector(sel, { timeout: 10000 }); if (vp.hasTouch) await p.tap(sel); else await p.click(sel); await sleep(450); };
  await tap('[data-testid="walk-enter"]');
  await p.waitForSelector('[data-entered="yes"]', { timeout: 40000 });
  await sleep(1500);
  // desk flow: connect (WalletConnect sim) → holder → verify → X → print card
  await p.evaluate(() => { const w = window.__world; w.pos.set(-5.2, 1.6, -3.2); w.yaw = Math.PI / 2; w.pitch = -0.1; });
  await sleep(600);
  if (vp.hasTouch) await tap('[data-testid="walk-prompt"] button'); else { await p.keyboard.press("e"); await sleep(500); }
  await tap('[data-testid="desk-connect"]');
  await tap('[data-testid="connect-wc"]');
  await tap('[data-testid="wc-approve"]');
  await tap('[data-testid="who-holder"]');
  await tap('[data-testid="desk-verify"]');
  await sleep(1500);
  await tap('[data-testid="desk-x"]');
  await p.type('[data-testid="x-handle"]', "alienonape");
  await tap('[data-testid="x-approve"]');
  await sleep(1200);
  await tap('[data-testid="desk-card"]');
  await p.waitForSelector('[data-testid="player-card"][data-ready="ready"]', { timeout: 40000 });
  await sleep(1200);
  const info = await p.evaluate(() => ({
    tier: document.querySelector('[data-testid="player-card"]').dataset.tier,
    name: document.querySelector('[data-testid="card-name"]').textContent,
    handle: document.querySelector('[data-testid="card-handle"]').textContent,
    credits: document.querySelector('[data-testid="card-credits"]').textContent,
    hud: document.querySelector('[data-testid="hud-credits"]')?.textContent?.trim(),
  }));
  report.push([vn, info]);
  const stage = async () => p.$(".vip3d-stage");
  const snap = async (n) => { await p.evaluate(() => window.__vipCard?.renderNow()); const s = await stage(); await s.screenshot({ path: `${OUT}${TAG}_${vn}_${n}.png` }); };
  const full = async (n) => { await p.screenshot({ path: `${OUT}${TAG}_${vn}_${n}_full.png` }); };
  for (const tier of ["alien", "roller", "member", "guest"]) {
    if (tier !== info.tier) { await tap(`[data-testid="tier-${tier}"]`); await p.waitForSelector(`[data-testid="player-card"][data-tier="${tier}"][data-ready="ready"]`, { timeout: 30000 }); await sleep(1500); }
    await p.evaluate(() => { const v = window.__vipCard; v.motion = false; v.showFace("front", true); });
    await sleep(400);
    await snap(`${tier}_front`);
    if (tier === "alien" || tier === "roller") await full(`${tier}_front`);
    // real tap to flip
    await tap(".vip3d-stage");
    await sleep(1800);
    const face = await p.evaluate(() => document.querySelector('[data-testid="player-card"]').dataset.face);
    report.push([vn, tier, "after tap face=", face]);
    await snap(`${tier}_back`);
    if (tier === "alien" || tier === "roller") await full(`${tier}_back`);
    await p.evaluate(() => { window.__vipCard.motion = true; });
  }
  await p.close();
}
console.log(JSON.stringify(report));
console.log("errors:", JSON.stringify(errors, null, 1));
await browser.close();
