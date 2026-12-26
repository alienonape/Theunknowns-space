import puppeteer from "puppeteer-core";
const BASE = "http://127.0.0.1:4741/";
const OUT = "/workspace/unknowns_arcade_shots/fix_20261110/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: "new",
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
async function page(w, h) {
  const p = await browser.newPage();
  await p.setViewport({ width: w, height: h, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  await p.goto(BASE, { waitUntil: "networkidle2", timeout: 60000 });
  await p.evaluate(() => localStorage.clear());
  await p.reload({ waitUntil: "networkidle2", timeout: 60000 });
  await sleep(3000);
  await p.keyboard.press("Escape");
  return p;
}
const shot = async (p, n) => {
  await p.evaluate(() => { for (let i = 0; i < 4; i++) window.__world?.renderNow?.(); });
  await p.screenshot({ path: OUT + n + ".png" });
  console.log("wrote", n);
};
const p = await page(920, 1030);
await sleep(1500);
await shot(p, "after_landing_920x1030");
await p.click('[data-testid="walk-enter"]');
await sleep(3000);
await p.waitForSelector('[data-entered="yes"]', { timeout: 30000 }).catch(() => null);
await sleep(800);
await p.evaluate(() => window.__setPanel?.("change"));
await sleep(700);
await shot(p, "after_change_920x1030");
await p.evaluate(() => window.__setPanel?.("board"));
await sleep(500);
await shot(p, "after_board_920x1030");
const p2 = await page(344, 882);
await p2.click('[data-testid="walk-enter"]').catch(() => null);
await sleep(2500);
await p2.waitForSelector('[data-entered="yes"]', { timeout: 20000 }).catch(() => null);
await p2.evaluate(() => window.__setPanel?.("change"));
await sleep(700);
await p2.screenshot({ path: OUT + "after_change_folded_344x882.png" });
console.log("wrote folded change");
await p2.evaluate(() => { for (let i = 0; i < 3; i++) window.__world?.renderNow?.(); });
await p2.keyboard.press("Escape");
await sleep(400);
await p2.screenshot({ path: OUT + "after_landing_folded_344x882.png" });
console.log("wrote folded landing? maybe inside. skip");
console.log("cabState", await p.evaluate(() => window.__world?.cabState));
await browser.close();
