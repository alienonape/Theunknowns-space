import puppeteer from "puppeteer-core";
const BASE = process.env.BASE || "http://127.0.0.1:4762/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await puppeteer.launch({ protocolTimeout: +(process.env.PT || 30000), executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--autoplay-policy=no-user-gesture-required"] });
const errs = []; const out = [];
const RUNS = (process.env.RUNS || "stack:0,pilot:0").split(",").map((r) => { const [g, t] = r.split(":"); return [g, g === "pilot" ? -11.2 : -7.2, t === "1"]; });
for (const [game, z, touch] of RUNS) {
  console.log("run", game, touch);
  const p = await b.newPage();
  try {
  await p.setViewport(touch ? { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 1 } : { width: 1280, height: 800 });
  p.on("pageerror", (e) => errs.push(`${game} ${e}`)); p.on("console", (m) => m.type() === "error" && errs.push(`${game} ${m.text()}`));
  await p.evaluateOnNewDocument(() => { navigator.share = () => Promise.resolve(); window.open = () => null; });
  await p.goto(BASE, { waitUntil: "networkidle2" });
  await p.evaluate(() => { localStorage.clear(); localStorage.setItem("unknowns.walkin.v1", JSON.stringify({ credits: 6 })); }); await p.reload({ waitUntil: "networkidle2" }); await sleep(1500);
  const tapSel = async (s) => { console.log("  step", s); await p.waitForSelector(s, { timeout: 15000 }); if (touch) await p.tap(s); else await p.click(s); await sleep(350); };
  await tapSel('[data-testid="walk-enter"]');
  await p.waitForSelector('[data-entered="yes"]', { timeout: 40000 });
  await p.evaluate((z) => { const w = window.__world; w.pos.set(-6.6, 1.6, z); w.yaw = Math.PI / 2; w.pitch = 0; }, z); await sleep(1200);
  if (touch) await tapSel('[data-testid="walk-prompt"] button'); else { await p.keyboard.press("e"); await sleep(500); }
  for (const s of ['[data-testid="cab-connect"]', '[data-testid="connect-glyph"]', '[data-testid="glyph-approve"]', '[data-testid="who-visitor"]', '[data-testid="human-check"] button']) await tapSel(s);
  await sleep(1300);
  await tapSel('[data-testid="cab-token"]');
  await sleep(800);
  await p.waitForSelector('[data-testid="arc-start"]', { timeout: 20000 }); await tapSel('[data-testid="arc-start"]');
  await p.waitForFunction(() => document.querySelector('[data-testid="arcade"]')?.getAttribute("data-phase") === "play", { timeout: 20000 });
  const snap = () => p.evaluate(() => { const d = window.__arcadeAudio; return { starts: { ...d.gameStarts }, stops: d.gameStops, track: d.track, steps: d.steps, song: +d.songTime.toFixed(2), ctx: +d.ctxTime.toFixed(2) }; });
  const s0 = await snap();
  const box = await (await p.$(".arc-stage")).boundingBox();
  const samples = [];
  let taps = 0, replays = 0;
  for (let i = 0; i < 36; i++) {
    const x = box.x + box.width * (0.3 + 0.4 * Math.random()), y = box.y + box.height * (0.35 + 0.3 * Math.random());
    const ph = await p.evaluate(() => document.querySelector('[data-testid="arcade"]')?.getAttribute("data-phase"));
    if (ph === "results") { await p.evaluate(() => [...document.querySelectorAll("button")].find((b) => /play again/i.test(b.textContent))?.click()); replays++; await sleep(600); }
    else if (ph !== "play") { await sleep(300); }
    console.log("  tap", i, ph); if (touch) await p.touchscreen.tap(x, y); else await p.mouse.click(x, y);
    taps++;
    await sleep(70);
    if (i % 6 === 5) samples.push({ ...(await snap()), phase: await p.evaluate(() => document.querySelector('[data-testid="arcade"]')?.getAttribute("data-phase")) });
  }
  const s1 = await snap();
  console.log("RESULT", JSON.stringify({ game, touch, taps, replays, before: s0, after: s1, samples: samples.map((s) => `${s.phase}:${s.track}:starts=${JSON.stringify(s.starts)}:steps=${s.steps}:song=${s.song}s:ctx=${s.ctx}s`) }));
  for (let k = 0; k < 2; k++) { await p.evaluate(() => document.querySelector('[data-testid="arc-quit"]')?.click()); await sleep(900); }
  const ex = await p.evaluate(() => ({ track: window.__arcadeAudio.track, stops: window.__arcadeAudio.gameStops, steps: window.__arcadeAudio.steps, arcade: !!document.querySelector('[data-testid="arcade"]') }));
  await sleep(1000); const ex2 = await p.evaluate(() => window.__arcadeAudio.steps);
  console.log("EXIT", JSON.stringify({ ...ex, stepsLater: ex2 }));
  out.push({ game, touch, taps, before: s0, samples: samples.map((s) => `${s.phase}:${s.track}:starts=${JSON.stringify(s.starts)}:steps=${s.steps}`), after: s1 });
  } catch (e) { console.log("FAIL", game, touch, String(e).slice(0, 200)); out.push({ game, touch, fail: String(e).slice(0, 200), ids: "" }); await p.screenshot({ path: `/tmp/mt_fail_${game}_${touch}.png` }).catch(() => {}); }
  await p.close();
}
console.log(JSON.stringify(out, null, 1)); console.log("errors", errs);
await b.close();
