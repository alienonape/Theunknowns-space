
import puppeteer from "puppeteer-core";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--force-dark-mode"] });
const p = await browser.newPage();
await p.setViewport({ width: 960, height: 600 });
await p.goto("http://localhost:5198/", { waitUntil: "networkidle2", timeout: 90000 });
for (let i = 0; i < 120; i++) { if (await p.evaluate(() => window.__world?.avatar === "ready")) break; await sleep(500); }
await p.evaluate(() => { [...document.querySelectorAll("button")].find((x) => /Skip the doorway/.test(x.textContent || ""))?.click(); });
await sleep(800);
await p.evaluate(() => window.__openShop("ink")); await sleep(3000);
await p.evaluate((LIE, YAW, ARM) => { const w = window.__world; w.running = false; cancelAnimationFrame(w.raf); w.noClip = true; const P = w.player, ch = w.shops.chair;
  w.pos.x = ch.x; w.pos.z = ch.z; P.sitK = 1; P.lieK = LIE; P.lieOff.set(-0.17, -0.02, -0.25); P.lieYaw = YAW; P.lieArm = ARM; w.shops.setChairFlat(1); P.sitDrop = Math.max(0.2, P.P.pos("pelvis").y - P.root.position.y - 0.66);
  for (let i = 0; i < 5; i++) { P.L.face = 0; w.step(1/60); } P.root.rotation.y = 0; P.root.updateMatrixWorld(true); }, process.argv[2] === "0" ? 0 : 1, Number(process.argv[3] || 0), Number(process.argv[4] || 0));
console.log(await p.evaluate(() => { const w = window.__world, P = w.player; const out = {};
  const box = (o) => { const v = []; o.updateMatrixWorld(true); o.traverse(m => { if (m.isMesh) { m.geometry.computeBoundingBox(); const b = m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld); v.push([b.min.toArray(), b.max.toArray()].flat().map(x=>+x.toFixed(2))); } }); return v; };
  out.back = box(w.shops.chairRig.back); out.leg = box(w.shops.chairRig.leg);
  const bones = {}; for (const n of ["pelvis","head","foot_l","foot_r","thigh_l","thigh_r","calf_l","calf_r"]) bones[n] = P.P.pos(n).toArray().map(v=>+v.toFixed(3));
  out.bones = bones; out.chair = w.shops.chair; out.rootRy = P.root.rotation.y; out.q = {}; for (const n of ["thigh_l","thigh_r","calf_l","calf_r"]) out.q[n] = P.bones[n].quaternion.toArray().map(v=>+v.toFixed(2)); out.sq = P.stage.getWorldQuaternion(P.root.quaternion.clone()).toArray().map(v=>+v.toFixed(3)); out.sp = P.stage.position.toArray().map(v=>+v.toFixed(3)); out.rp = P.root.position.toArray().map(v=>+v.toFixed(3)); return JSON.stringify(out); }));
for (const [n, off] of [["side", [2.6, 1.1, -0.3]], ["q", [2.0, 1.9, 1.8]], ["top", [0.3, 3.2, -0.3]]]) {
  await p.evaluate((off) => { const w = window.__world, ch = w.shops.chair; w.camera.position.set(ch.x + off[0], off[1], ch.z + off[2]); w.camera.lookAt(ch.x, 0.6, ch.z - 0.3); w.camera.updateMatrixWorld(); w.draw(); w.draw(); }, off);
  await p.screenshot({ path: "/workspace/abdink_chair/lie1_" + n + ".png" });
}
await browser.close();
