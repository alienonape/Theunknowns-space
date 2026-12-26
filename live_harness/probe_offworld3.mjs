import puppeteer from "puppeteer-core";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const p = await browser.newPage();
await p.goto("http://localhost:4755/", { waitUntil: "networkidle2" });
await sleep(12000);
const out = await p.evaluate(() => {
  const w = window.__world; const res = [];
  w.scene.traverse((o) => {
    if (o.isMesh && /CheetahCoat|FurCards/.test(o.name)) {
      const pos = o.geometry.attributes.position;
      let mn=[1e9,1e9,1e9], mx=[-1e9,-1e9,-1e9];
      for (let i=0;i<pos.count;i++){ const a=[pos.getX(i),pos.getY(i),pos.getZ(i)]; for(let k=0;k<3;k++){mn[k]=Math.min(mn[k],a[k]); mx[k]=Math.max(mx[k],a[k]);} }
      res.push({n:o.name, mn, mx, mw: Array.from(o.matrixWorld.elements).map(v=>+v.toFixed(3)), par: o.parent.parent?.position.toArray(), gp: o.parent.position.toArray()});
    }
  });
  return res;
});
console.log(JSON.stringify(out, null, 0));
await browser.close();
