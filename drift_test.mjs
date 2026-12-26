import puppeteer from "puppeteer-core";
const BASE = process.env.BASE || "http://127.0.0.1:4751/";
const OUT = "/workspace/unknowns_arcade_shots/walkin/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required"] });
const errors = [];
const p = await browser.newPage();
await p.setViewport({ width: 1440, height: 900 });
p.on("pageerror", (e) => errors.push(String(e)));
p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
await p.evaluateOnNewDocument(() => {
  window.__aud = { src: 0, loops: 0, osc: 0 };
  const P = (window.AudioContext || window.webkitAudioContext).prototype;
  const cbs = P.createBufferSource; P.createBufferSource = function () { const s = cbs.call(this); window.__aud.src++; const st = s.start.bind(s); s.start = (...a) => { if (s.loop) window.__aud.loops++; return st(...a); }; return s; };
  const co = P.createOscillator; P.createOscillator = function () { window.__aud.osc++; return co.call(this); };
});
await p.goto(BASE, { waitUntil: "networkidle2" });
await p.evaluate(() => localStorage.clear());
await p.reload({ waitUntil: "networkidle2" });
await sleep(2000);
await p.click('[data-testid="walk-enter"]');
await p.waitForSelector('[data-entered="yes"]', { timeout: 30000 });
await sleep(2500);
const sound = await p.evaluate(() => document.body.innerText.includes("♪"));
const tp = (x, z, yaw, pitch = 0) => p.evaluate((x, z, yaw, pitch) => { const w = window.__world; w.pos.set(x, 1.6, z); w.yaw = yaw; w.pitch = pitch; }, x, z, yaw, pitch);
const shot = async (n) => { await p.evaluate(() => { for (let i = 0; i < 2; i++) window.__world?.renderNow(); }); await p.screenshot({ path: OUT + n + ".png" }); };
const st = () => p.evaluate(() => { const w = window.__world; return w.wanderers.status().map(s => ({ ...s, hit: w.collide(s.x, s.z) })); });
await tp(0, -0.9, 0, -0.12);
const a0 = await p.evaluate(() => ({ ...window.__world.__aud, ...window.__aud }));
const samples = [];
let collisions = 0;
for (let i = 0; i < 24; i++) { const s = await st(); samples.push(s); collisions += s.filter(x => x.hit).length; if (i === 6) await shot("83_unknowns_drift_frameA"); if (i === 9) await shot("84_unknowns_drift_frameB"); await sleep(1000); }
const a1 = await p.evaluate(() => ({ ...window.__aud }));
const first = samples[0], last = samples[samples.length - 1];
console.log("names", first.map(s => s.name).join(", "));
for (let k = 0; k < first.length; k++) {
  let dist = 0; for (let i = 1; i < samples.length; i++) dist += Math.hypot(samples[i][k].x - samples[i-1][k].x, samples[i][k].z - samples[i-1][k].z);
  console.log(first[k].name, `(${first[k].x},${first[k].z}) -> (${last[k].x},${last[k].z}) travelled ${dist.toFixed(1)}m spot ${last[k].spot}`);
}
console.log("frameA", JSON.stringify(samples[6].map(s=>[s.x,s.z])));
console.log("frameB", JSON.stringify(samples[9].map(s=>[s.x,s.z])));
console.log("collisions", collisions, "audio during idle floor", JSON.stringify(a1), "sound btn", sound);
await tp(0, -9.5, 0, -0.06); await sleep(4000); await shot("85_back_floor_unknowns_drifting");
const n = await p.evaluate(() => { const names = []; window.__world.scene.traverse(o => { if (/chesp|3314/i.test(o.name)) names.push(o.name); }); return names; });
const txt = await p.evaluate(() => document.body.innerText);
console.log("chesp/3314 nodes", n, "in text", /chesp|3314/i.test(txt));
console.log("errors", errors);
await browser.close();
