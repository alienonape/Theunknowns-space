import puppeteer from "puppeteer-core";
import fs from "fs";
const BASE = process.env.BASE || "http://127.0.0.1:4762/";
const OUT = "/workspace/unknowns_arcade_shots/vipcard3d/";
const TAG = process.env.TAG || "local";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const ctx = browser.defaultBrowserContext();
await ctx.overridePermissions(new URL(BASE).origin, ["clipboard-read", "clipboard-write", "clipboard-sanitized-write"]);
const errors = []; const report = [];
const runs = [
  ["desktop", "alien", { width: 1440, height: 900 }],
  ["desktop", "roller", { width: 1440, height: 900 }],
  ["mobile", "alien", { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }],
  ["mobile", "roller", { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }],
];
for (const [vn, want, vp] of runs) {
  const p = await browser.newPage();
  await p.setViewport(vp);
  const tag = `${vn}/${want}`;
  p.on("pageerror", (e) => errors.push(`${tag} pageerror: ${e}`));
  p.on("console", (m) => { if (m.type() === "error") errors.push(`${tag} console: ${m.text()}`); });
  p.on("response", (r) => { if (r.status() >= 400) errors.push(`${tag} http ${r.status()} ${r.url()}`); });
  await p.evaluateOnNewDocument(() => {
    window.__opened = []; window.open = (u) => { window.__opened.push(String(u)); return null; };
    if (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) {
      window.__shared = []; navigator.share = (d) => { window.__shared.push({ url: d.url, text: d.text, files: !!d.files }); return Promise.resolve(); };
    }
  });
  const dl = `/tmp/share_dl_${vn}_${want}`; fs.rmSync(dl, { recursive: true, force: true }); fs.mkdirSync(dl, { recursive: true });
  const cdp = await p.createCDPSession(); await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dl }).catch(() => cdp.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: dl }));
  await p.goto(BASE, { waitUntil: "networkidle2" });
  await p.evaluate((w) => { localStorage.clear(); if (w === "roller") localStorage.setItem("unknowns.walkin.v1", JSON.stringify({ purchased: 8, credits: 14 })); }, want);
  await p.reload({ waitUntil: "networkidle2" });
  await sleep(1500);
  const tap = async (sel) => { await p.waitForSelector(sel, { timeout: 10000 }); if (vp.hasTouch) await p.tap(sel); else await p.click(sel); await sleep(450); };
  await tap('[data-testid="walk-enter"]');
  await p.waitForSelector('[data-entered="yes"]', { timeout: 40000 });
  await sleep(1200);
  await p.evaluate(() => { const w = window.__world; w.pos.set(-5.2, 1.6, -3.2); w.yaw = Math.PI / 2; w.pitch = -0.1; });
  await sleep(500);
  if (vp.hasTouch) await tap('[data-testid="walk-prompt"] button'); else { await p.keyboard.press("e"); await sleep(500); }
  for (const id of ["desk-connect", "connect-wc", "wc-approve", "who-holder", "desk-verify"]) await tap(`[data-testid="${id}"]`);
  await sleep(1200);
  await tap('[data-testid="desk-x"]');
  await p.type('[data-testid="x-handle"]', "alienonape");
  await tap('[data-testid="x-approve"]');
  await sleep(1000);
  await tap('[data-testid="desk-card"]');
  await p.waitForSelector('[data-testid="player-card"][data-ready="ready"]', { timeout: 40000 });
  const real = await p.evaluate(() => document.querySelector('[data-testid="player-card"]').dataset.tier);
  const other = real === "alien" ? "member" : "guest";
  await sleep(1200);
  await p.evaluate(() => { const v = window.__vipCard; v.motion = false; v.showFace("front", true); v.renderNow(); });
  await sleep(300);
  await (await p.$(".vip3d-stage")).screenshot({ path: `${OUT}${TAG}_share_${vn}_${real}_cardfront.png` });
  await tap(`[data-testid="tier-${other}"]`); // share while viewing a SAMPLE LOOK tab
  await sleep(600);
  await tap('[data-testid="share-card"]');
  await sleep(800);
  const r = { tag, real };
  if (vp.hasTouch) {
    r.shared = await p.evaluate(() => window.__shared);
    await p.evaluate(() => { navigator.share = undefined; });
    await tap('[data-testid="share-card"]');
  }
  await p.waitForSelector('[data-testid="share-menu"]', { timeout: 10000 });
  await p.waitForFunction(() => { const i = document.querySelector('[data-testid="share-img"]'); return i && i.complete && i.naturalWidth > 0; }, { timeout: 30000 });
  r.img = await p.evaluate(() => { const i = document.querySelector('[data-testid="share-img"]'); return { w: i.naturalWidth, h: i.naturalHeight, src: i.src }; });
  const payload = r.img.src.split("/").pop().replace(/\.png.*$/, "").split(".").pop();
  r.payloadTier = JSON.parse(Buffer.from(payload, "base64url").toString()).t;
  r.cardUrl = await p.evaluate(() => document.querySelector('[data-testid="share-card"]').dataset.cardUrl);
  await tap('[data-testid="share-x"]');
  r.opened = await p.evaluate(() => window.__opened);
  await tap('[data-testid="share-copy"]');
  r.copyNote = await p.evaluate(() => document.querySelector('[data-testid="share-note"]').textContent);
  await tap('[data-testid="share-dl"]');
  await sleep(2500);
  r.dlNote = await p.evaluate(() => document.querySelector('[data-testid="share-note"]').textContent);
  r.downloaded = fs.readdirSync(dl);
  await p.evaluate(() => document.querySelector('[data-testid="share-menu"]').scrollIntoView({ block: "center" }));
  await sleep(300);
  await p.screenshot({ path: `${OUT}${TAG}_share_${vn}_${real}_menu.png` });
  const png = await p.evaluate(async (u) => { const b = await (await fetch(u)).arrayBuffer(); let s = ""; new Uint8Array(b).forEach((x) => (s += String.fromCharCode(x))); return btoa(s); }, r.img.src);
  fs.writeFileSync(`${OUT}${TAG}_og_${vn}_${real}.png`, Buffer.from(png, "base64"));
  const cp = await browser.newPage(); await cp.setViewport(vp);
  cp.on("pageerror", (e) => errors.push(`${tag} cardpage pageerror: ${e}`));
  cp.on("console", (m) => { if (m.type() === "error") errors.push(`${tag} cardpage console: ${m.text()}`); });
  const share = new URL(BASE).searchParams.get("_vercel_share");
  const cu = r.cardUrl + (share ? `?_vercel_share=${share}` : "");
  const resp = await cp.goto(cu, { waitUntil: "networkidle2" });
  r.cardPage = { status: resp.status(), meta: await cp.evaluate(() => ({ card: document.querySelector('meta[name="twitter:card"]')?.content, img: document.querySelector('meta[property="og:image"]')?.content, enter: document.querySelector("a.enter")?.getAttribute("href") })) };
  await cp.screenshot({ path: `${OUT}${TAG}_cardpage_${vn}_${real}.png` });
  await cp.close();
  report.push(r);
  await p.close();
}
console.log(JSON.stringify(report, null, 1));
console.log("errors:", JSON.stringify(errors, null, 1));
await browser.close();
