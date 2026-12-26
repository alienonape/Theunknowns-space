import puppeteer from "puppeteer-core";
const BASE = "http://127.0.0.1:4741/";
const OUT = "/workspace/unknowns_arcade_shots/fix_20261110/landing_no_street_cabs_920x1030.png";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: "new",
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});
const p = await browser.newPage();
await p.setViewport({ width: 920, height: 1030, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
await p.goto(BASE, { waitUntil: "networkidle2", timeout: 60000 });
await p.evaluate(() => localStorage.clear());
await p.reload({ waitUntil: "networkidle2", timeout: 60000 });
await sleep(3500);
await p.keyboard.press("Escape");
await sleep(800);
const info = await p.evaluate(() => {
  const world = window.__world;
  const street = [];
  world?.scene?.traverse?.((o) => { if (o.name === "street_cab") street.push(o.name); });
  return {
    cabState: world?.cabState,
    streetCount: street.length,
    entered: document.querySelector("[data-entered]")?.getAttribute("data-entered") || null,
  };
});
console.log(info);
await p.evaluate(() => { for (let i = 0; i < 6; i++) window.__world?.renderNow?.(); });
await p.screenshot({ path: OUT });
console.log("wrote", OUT);
await browser.close();
