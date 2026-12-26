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
  await sleep(2500);
  await p.keyboard.press("Escape");
  return p;
}
const shot = async (p, n) => {
  await p.evaluate(() => { for (let i = 0; i < 4; i++) window.__world?.renderNow?.(); });
  await p.screenshot({ path: OUT + n + ".png" });
  console.log("wrote", n);
};
const p = await page(920, 1030);
await p.click('[data-testid="walk-enter"]').catch(() => null);
await sleep(3000);
await p.waitForSelector('[data-entered="yes"]', { timeout: 30000 }).catch(() => null);
await sleep(600);
await p.evaluate(() => window.__setPanel?.("change"));
await sleep(700);
const changeText = await p.evaluate(() => document.querySelector(".change")?.innerText || "NO CHANGE PANEL");
console.log("---CHANGE---\n" + changeText + "\n---END---");
await shot(p, "eth_change_920x1030");

await p.evaluate(() => window.__setPanel?.(null));
await sleep(200);
await p.evaluate(() => window.__openGame?.("pilot"));
await sleep(1500);
const hooks = await p.evaluate(() => ({
  open: typeof window.__openGame,
  phase: typeof window.__setArcadePhase,
  screen: document.querySelector("[data-testid=arc-ready], [data-testid=arc-pay], .arc-modal")?.getAttribute("data-testid") || document.body.innerText.slice(0, 200),
}));
console.log("hooks", hooks);
await p.evaluate(() => window.__setArcadePhase?.("paying"));
await sleep(800);
const payText = await p.evaluate(() => document.querySelector("[data-testid=arc-pay]")?.innerText || "NO ARC-PAY");
const soon = await p.evaluate(() => [...document.querySelectorAll("small")].map((s) => s.textContent).filter((t) => /soon/i.test(t || "")));
const assets = await p.evaluate(() => [...document.querySelectorAll("[data-testid^=arc-pay-asset-]")].map((b) => ({ id: b.getAttribute("data-testid"), text: b.innerText, disabled: b.disabled })));
console.log("---CONTINUE---\n" + payText + "\n---END---");
console.log("soon chips", soon);
console.log("assets", assets);
await shot(p, "eth_continue_920x1030");

const p2 = await page(344, 882);
await p2.click('[data-testid="walk-enter"]').catch(() => null);
await sleep(2500);
await p2.waitForSelector('[data-entered="yes"]', { timeout: 20000 }).catch(() => null);
await p2.evaluate(() => window.__setPanel?.("change"));
await sleep(700);
await p2.screenshot({ path: OUT + "eth_change_folded_344x882.png" });
console.log("wrote folded change");
await browser.close();
