import puppeteer from "puppeteer-core";
const BASE = "http://127.0.0.1:4762/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", protocolTimeout: 20000, args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required"] });
const p = await b.newPage();
await p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
p.on("console", (m) => console.log("console", m.type(), m.text().slice(0, 200)));
const cdp = await p.createCDPSession();
await cdp.send("Debugger.enable");
cdp.on("Debugger.paused", (e) => { console.log("PAUSED stack:"); for (const f of e.callFrames.slice(0, 15)) console.log("  ", f.functionName, f.url.split("/").pop(), f.location.lineNumber + 1, f.location.columnNumber); });
await p.goto(BASE, { waitUntil: "networkidle2" });
await p.evaluate(() => localStorage.clear()); await p.reload({ waitUntil: "networkidle2" }); await sleep(1500);
const tapSel = async (s) => { await p.waitForSelector(s, { timeout: 15000 }); await p.tap(s); await sleep(350); };
await tapSel('[data-testid="walk-enter"]');
await p.waitForSelector('[data-entered="yes"]', { timeout: 40000 });
await p.evaluate(() => { const w = window.__world; w.pos.set(-6.6, 1.6, -7.2); w.yaw = Math.PI / 2; w.pitch = 0; }); await sleep(1200);
await tapSel('[data-testid="walk-prompt"] button');
for (const s of ['[data-testid="cab-connect"]', '[data-testid="connect-glyph"]', '[data-testid="glyph-approve"]', '[data-testid="who-visitor"]', '[data-testid="human-check"] button']) await tapSel(s);
await sleep(1300); await tapSel('[data-testid="cab-token"]');
await p.waitForSelector('[data-testid="arc-start"]', { timeout: 20000 }); await tapSel('[data-testid="arc-start"]');
await sleep(1500);
const box = await (await p.$(".arc-stage")).boundingBox();
for (let i = 0; i < 36; i++) {
  const t0 = Date.now();
  try {
    const x = box.x + box.width * (0.3 + 0.4 * Math.random()), y = box.y + box.height * (0.35 + 0.3 * Math.random()); await p.touchscreen.tap(x, y);
    const ph = await p.evaluate(() => document.querySelector('[data-testid="arcade"]')?.getAttribute("data-phase") + " " + JSON.stringify(window.__arcadeAudio));
    console.log("tap", i, Date.now() - t0, "ms", ph.slice(0, 90));
  } catch (e) {
    console.log("tap", i, "HUNG", String(e).slice(0, 100));
    await cdp.send("Debugger.pause").catch((e) => console.log("pause err", String(e)));
    await sleep(3000);
    break;
  }
  await sleep(100);
}
await b.close().catch(() => {});
process.exit(0);
