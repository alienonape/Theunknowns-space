// Real-device-ish audio regression (Playwright WebKit iPhone + Chromium Android):
//  - emulates the mobile autoplay policy (context starts suspended; resume only after a real activation event)
//  - taps every AudioNode → destination connection into an AnalyserNode (actual output level, phone-speaker band)
//  - records every AudioContext / media element / AudioBufferSourceNode.start → detects ANY restart
import { webkit, chromium, devices } from "/workspace/pwtest/node_modules/playwright/index.mjs";
const BASE = process.env.BASE || "http://127.0.0.1:4799/";
const WHICH = (process.env.WHICH || "webkit,chromium").split(",");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const INIT = () => {
  const L = (window.__aud = { ctxs: 0, mediaNew: 0, mediaPlays: 0, starts: [], resumeCalls: 0, resumeBlocked: 0, activated: false, actBy: "" });
  const act = (e) => {
    if (e.type === "pointerdown" && e.pointerType !== "mouse") return;
    if (e.type === "pointerup" && e.pointerType === "mouse") return;
    if (!L.activated) L.actBy = e.type;
    L.activated = true;
  };
  for (const t of ["keydown", "mousedown", "pointerdown", "pointerup", "touchend"]) window.addEventListener(t, act, true);
  const AC = window.AudioContext || window.webkitAudioContext;
  const R = AC.prototype.resume;
  AC.prototype.resume = function () {
    L.resumeCalls += 1;
    if (!L.activated) { L.resumeBlocked += 1; return Promise.resolve(); }
    return R.call(this);
  };
  const origConnect = AudioNode.prototype.connect;
  const tapOf = (ctx) => {
    if (ctx.__tap) return ctx.__tap;
    const g = ctx.createGain();
    const an = ctx.createAnalyser();
    an.fftSize = 4096; an.smoothingTimeConstant = 0;
    origConnect.call(g, an);
    origConnect.call(g, ctx.destination);
    ctx.__tap = { g, an };
    return ctx.__tap;
  };
  AudioNode.prototype.connect = function (dest, ...rest) {
    if (dest && typeof AudioDestinationNode !== "undefined" && dest instanceof AudioDestinationNode && this.context && !(this.context instanceof OfflineAudioContext)) {
      return origConnect.call(this, tapOf(this.context).g, ...rest);
    }
    return origConnect.call(this, dest, ...rest);
  };
  class Wrapped extends AC {
    constructor(...a) {
      super(...a);
      L.ctxs += 1;
      window.__ctx = this;
      if (!L.activated) this.suspend();
      tapOf(this);
    }
  }
  window.AudioContext = Wrapped;
  if (window.webkitAudioContext) window.webkitAudioContext = Wrapped;
  const S = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (when = 0, off = 0, ...r) {
    if (!(this.context instanceof OfflineAudioContext) && this.buffer && this.buffer.duration > 1) {
      L.starts.push({ when, off, loop: this.loop, dur: this.buffer.duration, ctxT: this.context.currentTime });
    }
    return S.call(this, when, off, ...r);
  };
  const P = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () { L.mediaPlays += 1; return P.call(this); };
  const OA = window.Audio;
  window.Audio = function (...a) { L.mediaNew += 1; return new OA(...a); };
  window.__pos = () => {
    const c = window.__ctx; const s = L.starts.filter((x) => x.loop);
    if (!c || !s.length) return { pos: 0, loops: s.length, dur: 0, ct: c ? c.currentTime : 0 };
    const x = s[s.length - 1];
    const t0 = Math.max(x.when, x.ctxT);
    const pos = x.off + Math.max(0, c.currentTime - t0);
    return { pos, wrap: Math.floor(pos / x.dur), inLoop: pos % x.dur, loops: s.length, dur: x.dur, ct: c.currentTime };
  };
  window.__meter = (ms) => new Promise((res) => {
    const c = window.__ctx;
    if (!c || !c.__tap) return res({ rmsDb: -200, bandDb: -200, peak: 0, state: c ? c.state : "none" });
    const an = c.__tap.an; const td = new Float32Array(an.fftSize); const fd = new Float32Array(an.frequencyBinCount);
    let maxR = 0, sumR = 0, n = 0, peak = 0, bandMax = -200; const bands = [-200, -200, -200, -200];
    const hz = c.sampleRate / an.fftSize;
    const iv = setInterval(() => {
      an.getFloatTimeDomainData(td);
      let s = 0; for (const v of td) { s += v * v; peak = Math.max(peak, Math.abs(v)); }
      const r = Math.sqrt(s / td.length); maxR = Math.max(maxR, r); sumR += r; n += 1;
      an.getFloatFrequencyData(fd);
      let p = 0; for (let i = Math.floor(500 / hz); i < Math.min(fd.length, Math.floor(8000 / hz)); i++) if (isFinite(fd[i])) p += Math.pow(10, fd[i] / 10);
      bandMax = Math.max(bandMax, 10 * Math.log10(p + 1e-20));
      const edges = [0, 300, 1000, 4000, 16000];
      for (let b = 0; b < 4; b++) { let q = 0; for (let i = Math.max(1, Math.floor(edges[b] / hz)); i < Math.min(fd.length, Math.floor(edges[b + 1] / hz)); i++) if (isFinite(fd[i])) q += Math.pow(10, fd[i] / 10); bands[b] = Math.max(bands[b], 10 * Math.log10(q + 1e-20)); }
    }, 40);
    setTimeout(() => { clearInterval(iv); res({ rmsDb: +(20 * Math.log10(maxR + 1e-10)).toFixed(1), meanRmsDb: +(20 * Math.log10(sumR / Math.max(1, n) + 1e-10)).toFixed(1), peak: +peak.toFixed(4), band500_8kDb: +bandMax.toFixed(1), bandsDb_lt300_300to1k_1to4k_gt4k: bands.map((x) => +x.toFixed(1)), state: c.state }); }, ms);
  });
  // never leave the page in tests (share sheet / X intent)
  navigator.share = undefined;
  window.open = () => null;
};

async function run(kind) {
  const browser = kind === "webkit" ? await webkit.launch() : await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-dev-shm-usage", "--js-flags=--max-old-space-size=2048"] });
  const dev = kind === "webkit" ? devices["iPhone 13"] : devices["Pixel 7"];
  const ctx = await browser.newContext({ ...dev });
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e)));
  await page.addInitScript(INIT);
  await page.goto(BASE, { waitUntil: "load" });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "load" });
  await sleep(3000);
  const R = { kind, device: kind === "webkit" ? "iPhone 13 (WebKit)" : "Pixel 7 (Chromium)" };
  const A = () => page.evaluate(() => ({ ...window.__pos(), ctxs: window.__aud.ctxs, starts: window.__aud.starts.length, media: window.__aud.mediaNew + window.__aud.mediaPlays, state: window.__ctx?.state, dbg: { fs: window.__arcadeAudio?.floorStarts, fx: window.__arcadeAudio?.floorStops, pres: window.__arcadeAudio?.presence } }));
  R.landingBefore = { ...(await A()), meter: await page.evaluate(() => window.__meter(800)) };
  // FIRST real touch anywhere on the landing (empty sky above the copy, not the Walk In button)
  const vp = page.viewportSize();
  await page.touchscreen.tap(Math.round(vp.width / 2), 70);
  await sleep(1200);
  R.landingAfterTap = { ...(await A()), actBy: await page.evaluate(() => window.__aud.actBy), meter: await page.evaluate(() => window.__meter(2500)), chip: await page.locator('[data-testid="sound-chip"]').count() };
  // Walk in
  await page.locator('[data-testid="walk-enter"]').tap();
  try { await page.waitForSelector('[data-entered="yes"]', { timeout: 45000 }); } catch (e) { await page.screenshot({ path: `/tmp/aud_fail_${kind}.png` }); throw new Error("walk-in never entered: " + JSON.stringify(await page.evaluate(() => ({ intro: !!document.querySelector('[data-testid=walk-intro]'), w: !!window.__world, pos: window.__world && window.__world.pos, entered: document.querySelector('[data-entered]')?.getAttribute('data-entered') })))); }
  await sleep(600);
  R.inside = { ...(await A()), meter: await page.evaluate(() => window.__meter(1500)) };
  // connect at the desk, then every player-card button
  const steps = [];
  let last = await A();
  let worst = { back: 0, newStarts: 0, newCtx: 0 };
  const tap = async (label, sel, wait = 500) => {
    const loc = page.locator(sel).first();
    try {
      await loc.waitFor({ state: "visible", timeout: 8000 });
      await loc.tap({ timeout: 8000 });
    } catch (e) {
      steps.push({ label, skipped: String(e).split("\n")[0].slice(0, 120) });
      await page.screenshot({ path: `/tmp/aud_skip_${kind}_${label.replace(/\W+/g, "_")}.png` }).catch(() => {});
      return;
    }
    await sleep(wait);
    const now = await A();
    const d = { label, pos: +now.pos.toFixed(3), dPos: +(now.pos - last.pos).toFixed(3), inLoop: +(now.inLoop || 0).toFixed(2), wrap: now.wrap, newStarts: now.starts - last.starts, newCtx: now.ctxs - last.ctxs, media: now.media, state: now.state };
    if (d.dPos < 0) worst.back += 1;
    worst.newStarts += d.newStarts; worst.newCtx += d.newCtx;
    steps.push(d);
    last = now;
  };
  await tap("HUD card → desk", '[data-testid="hud-card"]');
  await tap("desk connect", '[data-testid="desk-connect"]');
  await tap("connect glyph", '[data-testid="connect-glyph"]');
  await tap("glyph approve", '[data-testid="glyph-approve"]', 900);
  await tap("who visitor", '[data-testid="who-visitor"]');
  await tap("desk → card", '[data-testid="desk-card"]', 1800);
  await tap("card flip", '[data-testid="player-card"] .vip3d-stage', 900);
  await tap("card flip back", '[data-testid="player-card"] .vip3d-stage', 900);
  for (const t of ["guest", "member", "alien", "roller", "member"]) await tap(`tier ${t}`, `[data-testid="tier-${t}"]`, 500);
  await tap("share card", '[data-testid="share-card"]');
  await tap("post on X", '[data-testid="share-x"]');
  await tap("copy link", '[data-testid="share-copy"]');
  await tap("download image", '[data-testid="share-dl"]', 900);
  await tap("share close", '[data-testid="share-close"]');
  await tap("close card", ".sheet-x");
  await tap("HUD card → card", '[data-testid="hud-card"]', 1500);
  await tap("close", ".sheet-x");
  await tap("HUD credits silver", '[data-testid="hud-credits-silver"]');
  await tap("close", ".sheet-x");
  await tap("HUD credits gold", '[data-testid="hud-credits-gold"]');
  await tap("close", ".sheet-x");
  await tap("leaderboard", '[aria-label="Leaderboard"]');
  await tap("close", ".sheet-x");
  await tap("mute", '[aria-label="Sound"]', 600);
  await tap("unmute", '[aria-label="Sound"]', 900);
  await tap("help", '[aria-label="Help"]');
  await tap("close", ".sheet-x");
  // share-sheet return / tab switch: page hidden → visible
  await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }); document.dispatchEvent(new Event("visibilitychange")); window.__ctx.suspend(); });
  await sleep(700);
  await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" }); document.dispatchEvent(new Event("visibilitychange")); });
  await sleep(900);
  const afterVis = await A();
  steps.push({ label: "hide→show (share sheet return)", pos: +afterVis.pos.toFixed(3), dPos: +(afterVis.pos - last.pos).toFixed(3), newStarts: afterVis.starts - last.starts, state: afterVis.state });
  last = afterVis;
  await tap("HUD card after return", '[data-testid="hud-card"]', 1200);
  R.end = { ...(await A()), meter: await page.evaluate(() => window.__meter(1500)) };
  R.steps = steps;
  R.summary = { taps: steps.length, positionWentBack: worst.back, newSourceStarts: worst.newStarts, newAudioContexts: worst.newCtx, totalAudioContexts: R.end.ctxs, mediaElements: R.end.media, loopSeconds: +(R.end.dur || 0).toFixed(2), loopWrapsDuringTaps: (R.end.wrap || 0) - (R.inside.wrap || 0), songPosStart: +R.inside.pos.toFixed(2), songPosEnd: +R.end.pos.toFixed(2) };
  R.errors = errs;
  await browser.close();
  return R;
}
const out = [];
for (const k of WHICH) {
  try { out.push(await run(k)); } catch (e) { out.push({ kind: k, fail: String(e).slice(0, 600) }); }
}
console.log(JSON.stringify(out, null, 1));
