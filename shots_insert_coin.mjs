import puppeteer from "puppeteer-core";
const BASE = process.env.SHOT_BASE || "https://unknowns-arcade-preview-alien-e91e.vercel.app/?_vercel_share=REDACTED";
const OUT = "/workspace/unknowns_arcade_shots/fix_20261110/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: "new",
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
});

function parseAmt(text) {
  const m = String(text || "").replace(/,/g, "").match(/([0-9]*\.?[0-9]+)/);
  return m ? Number(m[1]) : NaN;
}

async function openPage(w, h) {
  const p = await browser.newPage();
  await p.setViewport({ width: w, height: h, deviceScaleFactor: 1, isMobile: w < 900, hasTouch: true });
  await p.goto(BASE, { waitUntil: "networkidle2", timeout: 90000 });
  await sleep(2500);
  await p.keyboard.press("Escape");
  return p;
}

async function shot(p, name) {
  await p.evaluate(() => { for (let i = 0; i < 4; i++) window.__world?.renderNow?.(); });
  await p.screenshot({ path: OUT + name + ".png" });
  console.log("wrote", name);
}

async function inspectLanding(p, name) {
  const info = await p.evaluate(() => {
    const w = window.__world;
    if (!w) return { cabState: "no-world", cabs: [] };
    const cabs = (w.cabSlots || []).map((s) => ({ id: s.id, x: +s.G.position.x.toFixed(2), z: +s.G.position.z.toFixed(2) }));
    const streetCabs = cabs.filter((c) => c.z > 0);
    return { cabState: w.cabState, n: cabs.length, cabs, streetCabs };
  });
  console.log("landing cabinets", JSON.stringify(info));
  await shot(p, name);
  return info;
}

async function openInsert(p) {
  await p.evaluate(() => window.__openInsertCoin?.("WalletConnect"));
  await p.waitForSelector("[data-testid=qty-picker]", { timeout: 15000 });
  await sleep(400);
}

async function quoteFor(p, n, asset) {
  if (asset) {
    await p.click(`[data-testid=pay-asset-${asset}]`);
    await sleep(200);
  }
  const cur = await p.evaluate(() => document.querySelector("[data-testid=qty-input]")?.innerText || "");
  if (String(cur) !== String(n)) {
    const quick = await p.$(`[data-testid=qty-${n}]`);
    if (quick) await quick.click();
    else await p.evaluate((v) => {
      const plus = document.querySelector("[data-testid=qty-plus]");
      const minus = document.querySelector("[data-testid=qty-minus]");
      const now = Number(document.querySelector("[data-testid=qty-input]")?.innerText || "1");
      const clicks = v - now;
      const btn = clicks > 0 ? plus : minus;
      for (let i = 0; i < Math.abs(clicks); i++) btn?.click();
    }, n);
  }
  await p.waitForFunction(() => {
    const amt = document.querySelector("[data-testid=pay-amount]")?.textContent || "";
    const conf = document.querySelector("[data-testid=pay-confirm]")?.textContent || "";
    return /[0-9]/.test(amt) && /Confirm/.test(conf) && !/Getting price/.test(conf);
  }, { timeout: 20000 });
  await sleep(200);
  return p.evaluate(() => ({
    qty: document.querySelector("[data-testid=qty-input]")?.innerText || document.querySelector("[data-testid=qty-input]")?.value || "",
    total: document.querySelector("[data-testid=qty-total]")?.textContent || "",
    youPay: document.querySelector("[data-testid=pay-amount]")?.textContent || "",
    confirm: document.querySelector("[data-testid=pay-confirm]")?.textContent || "",
    rate: document.querySelector("[data-testid=pay-rate]")?.textContent || "",
    lock: document.querySelector("[data-testid=pay-lock]")?.textContent || "",
    assets: [...document.querySelectorAll("[data-testid^=pay-asset-]")].map((b) => ({ id: b.getAttribute("data-testid"), text: b.innerText, disabled: b.disabled })),
    soon: [...document.querySelectorAll("small")].map((el) => el.textContent).filter((t) => /soon/i.test(t || "")),
    title: document.querySelector(".pay h2")?.textContent || "",
    price: document.querySelector("[data-testid=pay-usd]")?.textContent || "",
    picker: !!document.querySelector("[data-testid=qty-picker]"),
  }));
}

const pPhone = await openPage(785, 1024);
await inspectLanding(pPhone, "insert_coin_stepper_landing_785x1024");
await openInsert(pPhone);
const oneApe = await quoteFor(pPhone, 1, "ape-apechain");
console.log("APE 1", JSON.stringify(oneApe, null, 2));
await shot(pPhone, "insert_coin_stepper_1_ape_785x1024");
const twentyFiveApe = await quoteFor(pPhone, 25);
console.log("APE 25", JSON.stringify(twentyFiveApe, null, 2));
const a1 = parseAmt(oneApe.youPay);
const a25 = parseAmt(twentyFiveApe.youPay);
console.log("APE ratio 25/1", a25 / a1, "youPay", a1, a25, "confirm", twentyFiveApe.confirm);
if (!(a25 / a1 > 24.2 && a25 / a1 < 25.8)) console.log("WARN APE ratio off");
await shot(pPhone, "insert_coin_stepper_25_ape_785x1024");

const oneBase = await quoteFor(pPhone, 1, "eth-base");
console.log("BASE 1", JSON.stringify(oneBase, null, 2));
const twentyFiveBase = await quoteFor(pPhone, 25, "eth-base");
console.log("BASE 25", JSON.stringify(twentyFiveBase, null, 2));
const b1 = parseAmt(oneBase.youPay);
const b25 = parseAmt(twentyFiveBase.youPay);
console.log("BASE ratio 25/1", b25 / b1, "youPay", b1, b25, "confirm", twentyFiveBase.confirm);
if (!(b25 / b1 > 24.2 && b25 / b1 < 25.8)) console.log("WARN BASE ratio off");
await shot(pPhone, "insert_coin_stepper_25_eth_base_785x1024");

const pDesk = await openPage(1440, 900);
await inspectLanding(pDesk, "insert_coin_stepper_landing_1440x900");
await openInsert(pDesk);
const d1 = await quoteFor(pDesk, 1, "ape-apechain");
const d25 = await quoteFor(pDesk, 25);
console.log("DESK APE 1", JSON.stringify(d1));
console.log("DESK APE 25", JSON.stringify(d25));
const da1 = parseAmt(d1.youPay);
const da25 = parseAmt(d25.youPay);
console.log("DESK ratio 25/1", da25 / da1, "youPay", da1, da25, "confirm", d25.confirm);
if (!(da25 / da1 > 24.2 && da25 / da1 < 25.8)) console.log("WARN DESK ratio off");
await shot(pDesk, "insert_coin_stepper_25_ape_1440x900");

const ethLive = await pDesk.evaluate(() => {
  const ids = ["eth-ethereum", "eth-robinhood", "eth-base"];
  return ids.map((id) => {
    const b = document.querySelector(`[data-testid=pay-asset-${id}]`);
    return { id, text: b?.innerText, disabled: !!(b && b.disabled) };
  });
});
console.log("ETH chips", JSON.stringify(ethLive));

await browser.close();
