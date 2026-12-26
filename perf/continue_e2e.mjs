// Continue regression (every game): two paid Continues in one run (double-tapped Confirm), Continue right after buying
// credits, and after closing + reopening the checkout. BASE = gate-off build (free runs, preview payments).
import { chromium } from "/workspace/pwtest/node_modules/playwright/index.mjs";
const BASE = (process.env.BASE || "http://127.0.0.1:4797").replace(/\/$/, "");
const SHARE = process.env.SHARE || "";
const GAMES = (process.env.GAMES || "stack,pilot,orbit,flip").split(",");
const VIEW = process.env.VIEW || "fold";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", ignoreDefaultArgs: ["--disable-gpu"], args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const VIEWS = { fold: { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, foldopen: { viewport: { width: 884, height: 1004 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, desktop: { viewport: { width: 1440, height: 900 } } };
const results = [];
const check = (name, ok, extra = "") => { results.push({ name, ok: !!ok }); console.log(ok ? "PASS" : "FAIL", name, extra); };
const ctx = await b.newContext(VIEWS[VIEW]);
const page = await ctx.newPage();
const verifies = [];
page.on("response", async (r) => { if (r.url().includes("/api/pay/verify")) verifies.push({ status: r.status(), body: await r.json().catch(() => ({})) }); });
if (SHARE) await page.goto(`${BASE}/?_vercel_share=${SHARE}`, { waitUntil: "domcontentloaded" });
await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded", timeout: 90000 });
await page.waitForFunction(() => !!window.__openGame && !!window.__openInsertCoin, null, { timeout: 90000 });
await sleep(800);
const phase = () => page.getAttribute("[data-testid=arcade]", "data-phase").catch(() => null);

/** buy credits through the Insert coin checkout; optionally close + reopen it first */
async function leaveArcade() {
  for (let i = 0; i < 8 && (await page.locator("[data-testid=arcade]").count()); i++) {
    const ph = await phase();
    if (ph === "continue") await page.click("[data-testid=arc-end]").catch(() => {});
    else if (ph === "paying") await page.click("[data-testid=arc-pay] .btn.ghost").catch(() => {});
    else await page.click("[data-testid=arc-quit]").catch(() => {});
    await sleep(900);
  }
}
async function buyCredits(reopen) {
  await leaveArcade();
  await page.evaluate(() => window.__openInsertCoin?.("WalletConnect"));
  await page.waitForSelector("[data-testid=panel-pay]");
  if (reopen) {
    await page.waitForFunction(() => /left/.test(document.querySelector("[data-testid=pay-lock]")?.textContent || ""), null, { timeout: 30000 }).catch(() => {});
    await page.click("[data-testid=sheet-x]");
    await page.waitForFunction(() => !document.querySelector(".walk-sheet"), null, { timeout: 3000 }).catch(() => {});
    await page.evaluate(() => window.__openInsertCoin?.("WalletConnect"));
    await page.waitForSelector("[data-testid=panel-pay]");
  }
  const btn = page.locator("[data-testid=panel-pay] button.btn", { hasText: /Confirm|Pay/ }).first();
  await page.waitForFunction(() => { const x = [...document.querySelectorAll("[data-testid=panel-pay] button.btn")].find((e) => /Confirm|Pay/.test(e.textContent || "")); return x && !x.disabled; }, null, { timeout: 30000 });
  const n0 = verifies.length;
  await btn.dblclick();
  await page.waitForFunction(() => !document.querySelector("[data-testid=panel-pay]") || /verified|added|✓/i.test(document.querySelector("[data-testid=panel-pay]")?.textContent || ""), null, { timeout: 15000 }).catch(() => {});
  await sleep(800);
  const v = verifies.slice(n0);
  const err = await page.textContent("[data-testid=panel-pay] .warn").catch(() => "");
  await page.click("[data-testid=sheet-x]").catch(() => {});
  // the bought play opens the cabinet run: leave it from the ready screen
  await sleep(2500);
  for (let i = 0; i < 6 && (await page.locator("[data-testid=arcade]").count()); i++) {
    const ph = await phase();
    if (ph === "play") await page.click("[data-testid=arc-quit]").catch(() => {});
    else if (ph === "continue") await page.click("[data-testid=arc-end]").catch(() => {});
    else await page.click("[data-testid=arc-quit]").catch(() => {});
    await sleep(900);
  }
  return { ok: v.length >= 1 && v[0].status === 200 && !v.some((x) => /already used/.test(x.body?.error || "")), v: v.map((x) => x.status).join(","), err };
}

/** play with taps until the Continue offer shows (score > 0) */
let orbitTry = 0;
async function untilContinue(game) {
  const orbitGap = [0, 1400, 900, 2200, 600, 3000][orbitTry++ % 6];
  let lastTap = Date.now();
  const c = await page.locator("[data-testid=arc-canvas]").boundingBox();
  const t0 = Date.now();
  while (Date.now() - t0 < 90000) {
    const ph = await phase();
    if (ph === "continue" || ph === "results" || ph === "error") return ph;
    if (ph === "play") {
      const r = Math.random();
      if (game === "pilot") { if (r < 0.55) await page.mouse.click(c.x + c.width / 2, c.y + c.height / 2); }
      else if (game === "stack") await page.mouse.click(c.x + c.width / 2, c.y + c.height / 2);
      else if (game === "orbit") { if (orbitGap && Date.now() - lastTap > orbitGap) { lastTap = Date.now(); await page.mouse.click(c.x + c.width / 2, c.y + c.height / 2); } }
      else if (r < 0.5) await page.mouse.click(c.x + c.width / 2, c.y + c.height / 2);
    }
    await sleep(game === "pilot" ? 160 : game === "stack" ? 650 : 420);
  }
  return await phase();
}
async function payContinue(label) {
  await page.click("[data-testid=arc-continue-btn]");
  await page.waitForSelector("[data-testid=arc-pay]");
  await page.waitForFunction(() => { const x = document.querySelector("[data-testid=arc-pay-confirm]"); return x && !x.disabled && /Confirm/.test(x.textContent || ""); }, null, { timeout: 30000 });
  const n0 = verifies.length;
  await page.locator("[data-testid=arc-pay-confirm]").dblclick(); // double tap
  await page.waitForFunction(() => ["play", "error", "results"].includes(document.querySelector("[data-testid=arcade]")?.getAttribute("data-phase") || ""), null, { timeout: 20000 }).catch(() => {});
  const ph = await phase();
  const err = ph === "error" ? await page.textContent("[data-testid=arc-error]").catch(() => "") : "";
  const v = verifies.slice(n0);
  return { ok: ph === "play" && !/already used/i.test(err), ph, err: err.replace(/\s+/g, " ").slice(0, 90), verifies: v.map((x) => x.status).join(",") };
}

const perGame = {};
for (const [gi, game] of GAMES.entries()) {
  perGame[game] = [];
  // credits bought right before this game's run (every other game: after closing + reopening the checkout)
  const bought = await buyCredits(gi % 2 === 1);
  check(`${game}: buy credits${gi % 2 === 1 ? " after close + reopen" : ""} (double tap)`, bought.ok, `verify=${bought.v} ${bought.err || ""}`);
  let got = 0;
  for (let attempt = 0; attempt < (game === "orbit" || game === "flip" ? 12 : 6) && got < 2; attempt++) {
    await page.evaluate((g) => window.__openGame(g), game);
    await page.waitForSelector("[data-testid=arc-start]", { timeout: 30000 });
    await page.click("[data-testid=arc-start]");
    await page.waitForSelector("[data-testid=arcade][data-phase=play]", { timeout: 30000 });
    while (got < 2) {
      const ph = await untilContinue(game);
      if (ph !== "continue") break;
      const r = await payContinue();
      got++;
      check(`${game}: Continue #${got}${got === 1 ? " right after buying credits" : " (same run, fresh quote)"} · double tap`, r.ok, `phase=${r.ph} verify=${r.verifies} ${r.err}`);
      perGame[game].push(r.ok);
      if (!r.ok) break;
    }
    if (perGame[game].includes(false)) break;
    // leave the run
    const ph = await phase();
    if (ph === "play") await page.click("[data-testid=arc-quit]").catch(() => {});
    if (ph === "continue") await page.click("[data-testid=arc-end]").catch(() => {});
    await page.waitForFunction(() => ["results", "error"].includes(document.querySelector("[data-testid=arcade]")?.getAttribute("data-phase") || ""), null, { timeout: 30000 }).catch(() => {});
    await page.click("[data-testid=arc-quit]").catch(() => {});
    await sleep(600);
  }
  if (got < 2) check(`${game}: reached two Continue offers`, false, `got ${got}`);
}
console.log("PER GAME", JSON.stringify(perGame));
console.log(results.every((r) => r.ok) ? "ALL PASS" : "SOME FAIL", `${results.filter((r) => r.ok).length}/${results.length}`);
await b.close();
