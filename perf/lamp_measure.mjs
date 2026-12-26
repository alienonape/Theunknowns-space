// Lamp buzz gain at the post / 3 m / 6 m / far (reads the distance-gated lamp gains).
import { chromium } from "/workspace/unknowns_walkin/node_modules/playwright/index.mjs";
const BASE = process.env.BASE || "http://127.0.0.1:4795/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--autoplay-policy=user-gesture-required"] });
const page = await (await b.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 60000 });
await sleep(2500); await page.mouse.click(640, 90); await sleep(800);
await page.locator('[data-testid="walk-enter"]').click();
await page.waitForSelector('[data-entered="yes"]', { timeout: 45000 }); await sleep(800);
const spots = [["at the post", -10, 6], ["1 m", -10, 7], ["3 m", -10, 9], ["5 m", -10, 11], ["6 m", -10, 12], ["street 19 m", 0, 14 + 3], ["far (floor)", 0, -10]];
let fail = 0;
for (const [id, x, z] of spots) {
  await page.evaluate(([x, z]) => { const w = window.__world; w.pos.x = x; w.pos.z = z; }, [x, z]);
  await sleep(1200);
  const g = await page.evaluate(() => (window.__arcadeAudio?.lamp || []).map((v) => +v.toFixed(5)));
  const max = Math.max(0, ...g);
  const d = Math.min(...[[-10, 6], [10, 6]].map(([lx, lz]) => Math.hypot(x - lx, z - lz)));
  console.log(id.padEnd(12), `dist ${d.toFixed(1)} m`, "lamp gain", max);
  if (d >= 5.5 && max > 0.00001) fail++;
  if (d < 0.5 && max < 0.01) fail++;
}
console.log(fail ? "FAIL lamp only up close" : "PASS lamp only up close (full at the post, 0 from 5.5 m)");
await b.close();
