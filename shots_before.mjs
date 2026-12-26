import puppeteer from "puppeteer-core";
const BASE = "http://127.0.0.1:4741/";
const OUT = "/workspace/unknowns_arcade_shots/fix_20261110/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: "new",
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
const errors = [];
const p = await browser.newPage();
await p.setViewport({ width: 920, height: 1030, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
p.on("pageerror", (e) => errors.push("page " + String(e)));
p.on("console", (m) => { if (m.type() === "error") errors.push("cons " + m.text()); });
await p.goto(BASE, { waitUntil: "networkidle2", timeout: 60000 });
await p.evaluate(() => localStorage.clear());
await p.reload({ waitUntil: "networkidle2", timeout: 60000 });
await sleep(3000);
const shot = async (n) => {
  await p.evaluate(() => { for (let i = 0; i < 4; i++) window.__world?.renderNow?.(); });
  await p.screenshot({ path: OUT + n + ".png" });
  console.log("wrote", n);
};
await shot("before_landing_920x1030");
await p.click('[data-testid="walk-enter"]');
await sleep(3500);
await p.waitForSelector('[data-entered="yes"]', { timeout: 30000 }).catch(() => null);
await sleep(2000);
await shot("before_inside_door_920x1030");
await p.evaluate(() => {
  const w = window.__world;
  if (w) { w.pos.set(-6.6, 1.6, -7.2); w.yaw = Math.PI / 2; w.pitch = -0.12; for (let i = 0; i < 4; i++) w.renderNow?.(); }
});
await sleep(800);
await shot("before_walkin_stack_920x1030");
await p.evaluate(() => {
  const w = window.__world;
  if (w) { w.pos.set(0, 1.6, -12.5); w.yaw = 0; w.pitch = -0.05; for (let i = 0; i < 4; i++) w.renderNow?.(); }
});
await sleep(600);
await shot("before_walkin_floor_920x1030");
// HUD crop is the full page with HUD visible
await shot("before_hud_920x1030");
// try to open player card via preview connect, else desk
const openCard = async () => {
  const hud = await p.$('[data-testid="hud-card"]');
  if (hud) { await hud.click(); await sleep(500); }
  const deskCard = await p.$('[data-testid="desk-card"]');
  if (deskCard && await deskCard.evaluate((e) => !e.disabled)) {
    await deskCard.click();
    await sleep(1500);
    return;
  }
  // try preview connect flow
  const conn = await p.$('[data-testid="desk-connect"]');
  if (conn) { await conn.click(); await sleep(400); }
  const wc = await p.$('[data-testid="connect-wc"]');
  if (wc) { await wc.click(); await sleep(400); }
  const ap = await p.$('[data-testid="wc-approve"]');
  if (ap) { await ap.click(); await sleep(800); }
  const who = await p.$('[data-testid="who-holder"]');
  if (who) { await who.click(); await sleep(400); }
  const again = await p.$('[data-testid="desk-card"]');
  if (again && await again.evaluate((e) => !e.disabled)) {
    await again.click();
    await sleep(2000);
  }
};
await openCard();
await shot("before_card_modal_920x1030");
const cabState = await p.evaluate(() => window.__world?.cabState || "no-world");
console.log("cabState", cabState);
console.log("errors", errors.slice(0, 20));
await browser.close();
