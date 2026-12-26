import puppeteer from "puppeteer-core";
import fs from "fs";
const OUT = "/workspace/abdink_chair/traits/"; fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--force-dark-mode"] });
const p = await browser.newPage(); await p.setViewport({ width: 1100, height: 680 });
const bad = [];
p.on("response", (r) => { if (r.status() >= 400) bad.push(r.status() + " " + r.url()); });
await p.goto("http://localhost:5198/", { waitUntil: "networkidle2", timeout: 90000 });
for (let i = 0; i < 120; i++) { if (await p.evaluate(() => window.__world?.avatar === "ready")) break; await sleep(500); }
await p.evaluate(() => { [...document.querySelectorAll("button")].find((x) => /Skip the doorway/.test(x.textContent || ""))?.click(); });
await sleep(800);
await p.evaluate(() => window.__openShop("ink")); await sleep(3000);
const list = [["body","celestial_sigil"],["body","scifi_glow"],["body","bold_blackwork_v2"],["body","bold_blackwork_samurai"],["face","ff_celestial_sigil"],["face","ff_scifi_glow"],["face","ff_bold_blackwork"],["face","ff_bold_blackwork_samurai"]];
for (const [m, id] of list) {
  await p.click(m === "body" ? '[data-testid="ink-slot-body"]' : '[data-testid="ink-slot-fullface"]'); await sleep(400);
  const sel = '[data-testid="' + (m === "body" ? "body-pick-" : "face-pick-") + id + '"]';
  const el = await p.$(sel); if (!el) { console.log(id, "NO BUTTON"); continue; }
  await el.click();
  const key = m === "body" ? "bodyInk" : "fullFaceInk";
  let st;
  for (let i = 0; i < 80; i++) { st = await p.evaluate((k) => window.__world[k]?.state, key); if (st && st.id === id && !["download","parse","bind"].includes(st.phase)) break; await sleep(500); }
  await sleep(3500);
  const meshes = await p.evaluate((k) => { let n = 0; window.__world[k]?.cur?.root?.traverse?.((o) => { if (o.isSkinnedMesh) n++; }); return n; }, key);
  await p.evaluate((m) => { const w = window.__world; w.draw(); }, m);
  await p.screenshot({ path: OUT + id + ".png" });
  console.log(id, JSON.stringify(st), "skinned", meshes);
}
console.log("bad", bad);
await browser.close();
