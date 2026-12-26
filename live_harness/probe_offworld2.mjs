import puppeteer from "puppeteer-core";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const p = await browser.newPage();
await p.goto("http://localhost:4755/", { waitUntil: "networkidle2" });
await sleep(12000);
const out = await p.evaluate(async () => {
  const THREE = null;
  const w = window.__world; const res = [];
  w.scene.updateMatrixWorld(true);
  w.scene.traverse((o) => {
    if ((o.isMesh) && /CheetahCoat|bandana|FurCards|SM_Humans|Cube00|node_0/.test(o.name)) {
      const b = new o.geometry.boundingBox.constructor();
      // world bounds via vertices
      const pos = o.geometry.attributes.position; const v = new pos.array.constructor(3);
      let mn=[1e9,1e9,1e9], mx=[-1e9,-1e9,-1e9];
      const V = o.position.constructor;
      const tmp = new o.position.constructor();
      for (let i=0;i<pos.count;i+=7){ tmp.fromBufferAttribute(pos,i); tmp.applyMatrix4(o.matrixWorld); mn=[Math.min(mn[0],tmp.x),Math.min(mn[1],tmp.y),Math.min(mn[2],tmp.z)]; mx=[Math.max(mx[0],tmp.x),Math.max(mx[1],tmp.y),Math.max(mx[2],tmp.z)]; }
      res.push({n:o.name, mn:mn.map(x=>+x.toFixed(2)), mx:mx.map(x=>+x.toFixed(2)), sc:o.scale.toArray(), bindMode:o.bindMode, frustum:o.frustumCulled});
    }
  });
  return res;
});
console.log(JSON.stringify(out));
await browser.close();
