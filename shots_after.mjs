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
async function run(vp, prefix) {
  const p = await browser.newPage();
  await p.setViewport({ ...vp, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  p.on("pageerror", (e) => errors.push(String(e)));
  p.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await p.goto(BASE, { waitUntil: "networkidle2", timeout: 60000 });
  await p.evaluate(() => localStorage.clear());
  await p.reload({ waitUntil: "networkidle2", timeout: 60000 });
  await sleep(2500);
  await p.keyboard.press("Escape");
  const shot = async (n) => {
    await p.evaluate(() => { for (let i = 0; i < 4; i++) window.__world?.renderNow?.(); });
    await p.screenshot({ path: OUT + n + ".png" });
    console.log("wrote", n);
  };
  await sleep(1500);
  await p.keyboard.press("Escape");
  await shot(`${prefix}_landing_920x1030`.replace("fold_", "").replace("344_", "folded_"));
  // fix names below explicitly
  return { p, shot };
}

const p = await browser.newPage();
await p.setViewport({ width: 920, height: 1030, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
p.on("pageerror", (e) => errors.push("page " + String(e)));
p.on("console", (m) => { if (m.type() === "error") errors.push("cons " + m.text()); });
await p.goto(BASE, { waitUntil: "networkidle2", timeout: 60000 });
await p.evaluate(() => localStorage.clear());
await p.reload({ waitUntil: "networkidle2", timeout: 60000 });
await sleep(3000);
await p.keyboard.press("Escape");
const shot = async (n) => {
  await p.evaluate(() => { for (let i = 0; i < 4; i++) window.__world?.renderNow?.(); });
  await p.screenshot({ path: OUT + n + ".png" });
  console.log("wrote", n);
};
await shot("after_landing_920x1030");
await p.click('[data-testid="walk-enter"]');
await sleep(3500);
await p.waitForSelector('[data-entered="yes"]', { timeout: 30000 }).catch(() => null);
await sleep(2000);
await p.keyboard.press("Escape");
await shot("after_inside_door_920x1030");
await p.evaluate(() => {
  const w = window.__world;
  if (w) { w.pos.set(-6.6, 1.6, -7.2); w.yaw = Math.PI / 2; w.pitch = -0.12; for (let i = 0; i < 4; i++) w.renderNow?.(); }
});
await sleep(800);
await shot("after_walkin_stack_920x1030");
await p.evaluate(() => {
  const w = window.__world;
  if (w) { w.pos.set(0, 1.6, -12.5); w.yaw = 0; w.pitch = -0.05; for (let i = 0; i < 4; i++) w.renderNow?.(); }
});
await sleep(600);
await shot("after_hud_920x1030");
await p.evaluate(() => window.__setPanel?.("card"));
await sleep(2000);
await p.keyboard.press("Escape"); // dismiss vite overlay if any, might also close panel
await sleep(200);
const panelOpen = await p.$('[data-testid="player-card"]');
if (!panelOpen) {
  await p.evaluate(() => window.__setPanel?.("card"));
  await sleep(2000);
}
await shot("after_card_modal_920x1030");
await p.evaluate(() => window.__setPanel?.(null));
await sleep(300);
await p.evaluate(() => window.__setPanel?.("change"));
await sleep(600);
await shot("after_change_920x1030");
const cabState = await p.evaluate(() => window.__world?.cabState || "no-world");
console.log("cabState", cabState);

// folded picker
const p2 = await browser.newPage();
await p2.setViewport({ width: 344, height: 882, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
await p2.goto(BASE, { waitUntil: "networkidle2", timeout: 60000 });
await p2.evaluate(() => localStorage.clear());
await p2.reload({ waitUntil: "networkidle2", timeout: 60000 });
await sleep(2500);
await p2.keyboard.press("Escape");
await p2.click('[data-testid="walk-enter"]').catch(() => null);
await sleep(2000);
await p2.waitForSelector('[data-entered="yes"]', { timeout: 20000 }).catch(() => null);
await p2.evaluate(() => window.__setPanel?.("change"));
await sleep(600);
await p2.screenshot({ path: OUT + "after_change_folded_344x882.png" });
console.log("wrote after_change_folded_344x882");
await p2.evaluate(() => window.__setPanel?.("card"));
await sleep(2000);
await p2.screenshot({ path: OUT + "after_card_folded_344x882.png" });
console.log("wrote after_card_folded");
console.log("errors", [...new Set(errors)].slice(0, 15));
await browser.close();
