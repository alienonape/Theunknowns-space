// Live-preview positional audio QC (Playwright). Read-only: does not sign in,
// start a run, or write preview/production data. Inspects WebAudio panners/gains.
import { chromium } from "/workspace/unknowns_walkin/node_modules/playwright/index.mjs";

const BASE =
  process.env.BASE ||
  "https://unknowns-arcade-preview-alien-e91e.vercel.app/?_vercel_share=REDACTED";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const INIT = () => {
  const qa = (window.__qa = {
    panners: [],
    destGains: [],
    loopingStarts: 0,
    oscStarts: 0,
    ctx: null,
  });
  const origConnect = AudioNode.prototype.connect;
  const origPanner = AudioContext.prototype.createPanner;
  const origGain = AudioContext.prototype.createGain;
  AudioContext.prototype.createPanner = function (...a) {
    const p = origPanner.apply(this, a);
    const rec = { p, tap: null, kind: "unknown", born: this.currentTime };
    qa.panners.push(rec);
    return p;
  };
  AudioContext.prototype.createGain = function (...a) {
    const g = origGain.apply(this, a);
    g.__qa = { g, toDest: false };
    return g;
  };
  AudioNode.prototype.connect = function (dest, ...rest) {
    if (dest && typeof PannerNode !== "undefined" && dest instanceof PannerNode && this instanceof GainNode) {
      const rec = qa.panners.find((x) => x.p === dest);
      if (rec) rec.gain = this;
    }
    if (this instanceof PannerNode) {
      const rec = qa.panners.find((x) => x.p === this) || { p: this, tap: null };
      if (!rec.tap) {
        const an = this.context.createAnalyser();
        an.fftSize = 2048;
        an.smoothingTimeConstant = 0.2;
        origConnect.call(this, an);
        rec.tap = an;
      }
    }
    if (dest && typeof AudioDestinationNode !== "undefined" && dest instanceof AudioDestinationNode) {
      if (this instanceof GainNode) {
        this.__qa = this.__qa || { g: this, toDest: true };
        this.__qa.toDest = true;
        qa.destGains.push(this);
      }
    }
    return origConnect.call(this, dest, ...rest);
  };
  const AC = window.AudioContext || window.webkitAudioContext;
  const Wrapped = class extends AC {
    constructor(...a) {
      super(...a);
      window.__ctx = this;
      qa.ctx = this;
    }
  };
  window.AudioContext = Wrapped;
  if (window.webkitAudioContext) window.webkitAudioContext = Wrapped;
  const S = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...a) {
    if (!(this.context instanceof OfflineAudioContext) && this.loop) qa.loopingStarts += 1;
    return S.apply(this, a);
  };
  const OS = OscillatorNode.prototype.start;
  OscillatorNode.prototype.start = function (...a) {
    if (!(this.context instanceof OfflineAudioContext)) qa.oscStarts += 1;
    return OS.apply(this, a);
  };
};

function invGain(refD, maxD, rolloff, dist) {
  const d = Math.min(Math.max(dist, refD), maxD);
  return refD / (refD + rolloff * (d - refD));
}

async function snapshot(page, label) {
  await sleep(450);
  return page.evaluate((label) => {
    const qa = window.__qa;
    const ctx = window.__ctx;
    const L = ctx?.listener;
    const listener = L
      ? {
          x: +((L.positionX && L.positionX.value) || 0).toFixed(3),
          y: +((L.positionY && L.positionY.value) || 0).toFixed(3),
          z: +((L.positionZ && L.positionZ.value) || 0).toFixed(3),
        }
      : null;
    const w = window.__world;
    const pos = w?.pos ? { x: +w.pos.x.toFixed(3), y: +w.pos.y.toFixed(3), z: +w.pos.z.toFixed(3) } : null;
    const inv = (refD, maxD, rolloff, dist) => {
      const d = Math.min(Math.max(dist, refD), maxD);
      return refD / (refD + rolloff * (d - refD));
    };
    const rmsOf = (an) => {
      if (!an) return null;
      const td = new Float32Array(an.fftSize);
      an.getFloatTimeDomainData(td);
      let s = 0;
      for (const v of td) s += v * v;
      const r = Math.sqrt(s / td.length);
      return { rms: +r.toFixed(6), db: +(20 * Math.log10(r + 1e-10)).toFixed(1) };
    };
    const panners = (qa?.panners || []).map((rec) => {
      const p = rec.p;
      const x = p.positionX ? p.positionX.value : 0;
      const y = p.positionY ? p.positionY.value : 0;
      const z = p.positionZ ? p.positionZ.value : 0;
      const dist = listener ? Math.hypot(x - listener.x, y - listener.y, z - listener.z) : null;
      const pg = dist == null ? null : inv(p.refDistance, p.maxDistance, p.rolloffFactor, dist);
      // upstream gain: first GainNode we can find is not stored; read from a tag later
      let kind = "other";
      if (Math.abs(p.refDistance - 6) < 0.01 && Math.abs(p.maxDistance - 40) < 0.1) kind = "arcade";
      else if (Math.abs(p.refDistance - 1.2) < 0.01 && Math.abs(p.maxDistance - 5) < 0.1) kind = "lamp";
      else if (Math.abs(p.refDistance - 4) < 0.01 && Math.abs(p.maxDistance - 22) < 0.1) kind = "ufo";
      else if (Math.abs(p.refDistance - 3) < 0.01 && Math.abs(p.maxDistance - 16) < 0.1) kind = "cow";
      const srcGain = rec.gain ? +rec.gain.gain.value.toFixed(6) : null;
      const effective = srcGain == null || pg == null ? null : +(srcGain * pg).toFixed(6);
      return {
        kind,
        x: +x.toFixed(2),
        y: +y.toFixed(2),
        z: +z.toFixed(2),
        refDistance: p.refDistance,
        maxDistance: p.maxDistance,
        rolloff: p.rolloffFactor,
        dist: dist == null ? null : +dist.toFixed(2),
        srcGain,
        pannerGain: pg == null ? null : +pg.toFixed(4),
        effective,
        measured: rmsOf(rec.tap),
      };
    });
    const destGains = (qa?.destGains || []).map((g) => +g.gain.value.toFixed(5));
    const dbg = window.__arcadeAudio
      ? {
          state: window.__arcadeAudio.ctxState,
          unlocked: window.__arcadeAudio.unlocked,
          presence: window.__arcadeAudio.presence,
          floorStarts: window.__arcadeAudio.floorStarts,
          gameStarts: { ...window.__arcadeAudio.gameStarts },
          track: window.__arcadeAudio.track,
        }
      : null;
    return {
      label,
      pos,
      listener,
      panners,
      destGains,
      loopingStarts: qa?.loopingStarts || 0,
      oscStarts: qa?.oscStarts || 0,
      ctxState: ctx?.state || "none",
      dbg,
    };
  }, label);
}

const fails = [];
const check = (ok, msg, extra) => {
  const line = `${ok ? "PASS" : "FAIL"}  ${msg}${extra ? "  " + extra : ""}`;
  if (!ok) fails.push(msg);
  console.log(line);
  return ok;
};

const browser = await chromium.launch({
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required"],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(String(e)));
await page.addInitScript(INIT);
await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 60000 });
await page.waitForTimeout(2500);

// Unlock audio, then walk in. No wallet / no Glyph.
await page.mouse.click(640, 90);
await sleep(800);
const enter = page.locator('[data-testid="walk-enter"]');
await enter.waitFor({ state: "visible", timeout: 120000 });
await enter.click();
try {
  await page.waitForSelector('[data-entered="yes"]', { timeout: 240000 });
} catch (e) {
  const info = await page.evaluate(() => ({
    intro: !!document.querySelector("[data-testid=walk-intro]"),
    w: !!window.__world,
    entered: document.querySelector("[data-entered]")?.getAttribute("data-entered"),
    title: document.title,
    body: document.body?.innerText?.slice(0, 200),
  }));
  await page.screenshot({ path: "/tmp/aud_spatial_fail.png" }).catch(() => {});
  console.log("WALK-IN FAILED", info);
  throw e;
}
await sleep(800);

const teleport = async (x, z, yaw = 0) => {
  await page.evaluate(
    ({ x, z, yaw }) => {
      const w = window.__world;
      if (!w) throw new Error("no __world");
      w.pos.x = x;
      w.pos.z = z;
      if (w.yaw != null) w.yaw = yaw;
    },
    { x, z, yaw },
  );
  await sleep(Number(process.env.TP_WAIT || 600));
  console.log("TP", x, z, JSON.stringify(await page.evaluate(() => ({ x: window.__world.pos.x, z: window.__world.pos.z }))));
};

const spots = [
  { id: "floor_center", x: 0, z: -10, yaw: 0 },
  { id: "street_far", x: 0, z: 14, yaw: Math.PI },
  { id: "lamp_near", x: -10, z: 6, yaw: 0 },
  { id: "lamp_far", x: 0, z: -10, yaw: 0 },
  { id: "window_near", x: -7.4, z: -21.5, yaw: Math.PI },
  { id: "window_far_floor", x: 0, z: -10, yaw: 0 },
  { id: "cabinet_stack", x: -8.35, z: -6.55, yaw: Math.PI / 2 },
];

const samples = {};
for (const s of spots) {
  await teleport(s.x, s.z, s.yaw);
  samples[s.id] = await snapshot(page, s.id);
  const got = samples[s.id].pos;
  console.log(
    `SPOT ${s.id}  wanted (${s.x}, ${s.z})  got (${got?.x}, ${got?.z})  presence=${samples[s.id].dbg?.presence}  panners=${samples[s.id].panners.length}`,
  );
}

console.log("COWS", JSON.stringify(await page.evaluate(() => (window.__world.backyard?.cows || []).map((c) => [c.g.position.x, c.g.position.y, c.g.position.z, c.g.visible, c.state]))));
console.log("CTX", JSON.stringify(await page.evaluate(async () => { const c = window.__ctx; const t0 = c.currentTime; const w0 = performance.now(); await new Promise((r) => setTimeout(r, 2000)); return { state: c.state, adv: c.currentTime - t0, wall: (performance.now() - w0) / 1000, all: (window.__qa?.ctxs || []).length }; })));
console.log("HASBY", await page.evaluate(() => !!window.__world.backyard));
const summarize = (snap, kind) => {
  const list = (snap.panners || []).filter((p) => p.kind === kind);
  const maxPg = list.reduce((m, p) => Math.max(m, p.pannerGain ?? 0), 0);
  const maxSrc = list.reduce((m, p) => Math.max(m, p.srcGain ?? 0), 0);
  const maxEff = list.reduce((m, p) => Math.max(m, p.effective ?? 0), 0);
  const maxRms = list.reduce((m, p) => Math.max(m, p.measured?.rms ?? 0), 0);
  const maxDb = list.reduce((m, p) => Math.max(m, p.measured?.db ?? -200), -200);
  const closest = list.slice().sort((a, b) => (a.dist ?? 99) - (b.dist ?? 99))[0];
  return { n: list.length, maxPg, maxSrc, maxEff, maxRms, maxDb, closest, all: list };
};

// ---- (a) main arcade sound is positional ----
const aFloor = summarize(samples.floor_center, "arcade");
const aStreet = summarize(samples.street_far, "arcade");
const arcadeOk =
  aFloor.n === 1 &&
  aStreet.n === 1 &&
  aFloor.closest &&
  Math.abs(aFloor.closest.x) < 0.2 &&
  Math.abs(aFloor.closest.z + 10) < 0.5 &&
  aFloor.maxPg > aStreet.maxPg * 2 &&
  samples.floor_center.dbg?.presence === "inside" &&
  samples.street_far.dbg?.presence === "outside";
check(
  arcadeOk,
  "main arcade sound is positional",
  `floorCenter pannerGain=${aFloor.maxPg} dist=${aFloor.closest?.dist} rmsDb=${aFloor.maxDb}; streetFar pannerGain=${aStreet.maxPg} dist=${aStreet.closest?.dist} rmsDb=${aStreet.maxDb}; presence ${samples.floor_center.dbg?.presence} vs ${samples.street_far.dbg?.presence}`,
);

// ---- (b) UFO + cows only near the window ----
const ufoNear = summarize(samples.window_near, "ufo");
const cowNear = summarize(samples.window_near, "cow");
const ufoFar = summarize(samples.window_far_floor, "ufo");
const cowFar = summarize(samples.window_far_floor, "cow");
const ufoStreet = summarize(samples.street_far, "ufo");
const cowStreet = summarize(samples.street_far, "cow");
// Window gate is on the GainNode in front of the panner (not the panner itself).
// Measure via the analyser tap on the panner output: far should be silent, near audible.
const extNearSrc = Math.max(ufoNear.maxSrc, cowNear.maxSrc);
const extFarSrc = Math.max(ufoFar.maxSrc, cowFar.maxSrc, ufoStreet.maxSrc, cowStreet.maxSrc);
const extNearRms = Math.max(ufoNear.maxRms, cowNear.maxRms);
const extFarRms = Math.max(ufoFar.maxRms, cowFar.maxRms, ufoStreet.maxRms, cowStreet.maxRms);
const extNearDb = Math.max(ufoNear.maxDb, cowNear.maxDb);
const extFarDb = Math.max(ufoFar.maxDb, cowFar.maxDb, ufoStreet.maxDb, cowStreet.maxDb);
const windowPosOk = samples.window_near.pos && samples.window_near.pos.z < -20;
// Gate lives on the upstream GainNode (windowNear). Far must be ~0; near must be open.
const extOk =
  windowPosOk &&
  ufoNear.n >= 1 &&
  cowNear.n >= 1 &&
  extNearSrc > 0.005 &&
  extFarSrc < 0.001;
check(
  extOk,
  "outside UFO and cows audible only near the window",
  `window z=${samples.window_near.pos?.z}; near srcGain=${extNearSrc} rms=${extNearRms.toFixed(6)} (${extNearDb} dB) ufoN=${ufoNear.n} cowN=${cowNear.n} cowSrc=${cowNear.maxSrc}; far srcGain=${extFarSrc} rms=${extFarRms.toFixed(6)} (${extFarDb} dB) street src=${Math.max(ufoStreet.maxSrc, cowStreet.maxSrc)} floor src=${Math.max(ufoFar.maxSrc, cowFar.maxSrc)}`,
);
console.log("street_far ufo/cow", JSON.stringify([...summarize(samples.street_far, "ufo").all, ...summarize(samples.street_far, "cow").all].map((p) => ({ kind: p.kind, srcGain: p.srcGain, rms: p.measured?.rms, db: p.measured?.db }))));
console.log("window_far ufo/cow", JSON.stringify([...ufoFar.all, ...cowFar.all].map((p) => ({ kind: p.kind, srcGain: p.srcGain, rms: p.measured?.rms, db: p.measured?.db }))));

// ---- (c) cabinet game sounds only in an active run ----
const gameFloor = samples.floor_center.dbg?.gameStarts || {};
const gameCab = samples.cabinet_stack.dbg?.gameStarts || {};
const gameKeys = [...new Set([...Object.keys(gameFloor), ...Object.keys(gameCab)])];
const gameActive = (samples.cabinet_stack.dbg?.track || samples.floor_center.dbg?.track || "") !== "";
const gameOk = gameKeys.length === 0 && !gameActive;
check(
  gameOk,
  "cabinet game sounds play only while in an active game run",
  `floor gameStarts=${JSON.stringify(gameFloor)} track=${samples.floor_center.dbg?.track || '""'} loopingBeds=${samples.floor_center.loopingStarts}; at cabinet gameStarts=${JSON.stringify(gameCab)} track=${samples.cabinet_stack.dbg?.track || '""'} (no run started — would write preview credit/run data)`,
);

// ---- (d) light post only when close ----
const lampNear = summarize(samples.lamp_near, "lamp");
const lampFar = summarize(samples.lamp_far, "lamp");
const lampStreet = summarize(samples.street_far, "lamp");
// Prefer computed panner gain (stable); also report measured RMS.
const lampNearG = lampNear.maxEff || lampNear.maxPg;
const lampFarG = Math.max(lampFar.maxEff || lampFar.maxPg, lampStreet.maxEff || lampStreet.maxPg);
const lampRatio = lampFarG > 0 ? lampNearG / lampFarG : Infinity;
const lampOk =
  lampNear.n === 2 &&
  lampNear.closest &&
  lampFar.closest &&
  lampFar.closest.dist > 8 &&
  lampNearG > lampFarG * 8;
check(
  lampOk,
  "light post heard only when close",
  `near dist=${lampNear.closest?.dist} srcGain=${lampNear.maxSrc} pannerGain=${lampNear.maxPg} effective=${lampNear.maxEff} rmsDb=${lampNear.maxDb}; far dist=${lampFar.closest?.dist} effective=${lampFar.maxEff} pannerGain=${lampFar.maxPg} rmsDb=${lampFar.maxDb}; street effective=${lampStreet.maxEff}; near/far=${lampRatio.toFixed(2)}x`,
);

console.log("\n--- panner inventory at floor_center ---");
console.log(JSON.stringify(samples.floor_center.panners, null, 2));
console.log("\n--- window_near panners (ufo/cow) ---");
console.log(JSON.stringify([...ufoNear.all, ...cowNear.all], null, 2));
console.log("\nerrors", errs);
console.log(fails.length ? `AUDIO SPATIAL FAILED (${fails.length})` : "AUDIO SPATIAL OK");

await browser.close();
process.exit(fails.length ? 1 : 0);
