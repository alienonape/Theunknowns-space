import puppeteer from "puppeteer-core";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const p = await browser.newPage();
p.on("console", (m) => console.log("C", m.type(), m.text().slice(0, 300)));
await p.goto("http://localhost:4755/", { waitUntil: "networkidle2" });
await sleep(12000);
const out = await p.evaluate(() => {
  const w = window.__world; const res = [];
  w.scene.traverse((o) => {
    if (o.isMesh && (o.isSkinnedMesh || /Coat|Tee|Mesh_/.test(o.name))) {
      o.geometry.computeBoundingBox();
      const e = o.matrixWorld.elements;
      res.push({ n: o.name, sk: !!o.isSkinnedMesh, vis: o.visible, bb: [o.geometry.boundingBox.min.toArray().map(v=>+v.toFixed(2)), o.geometry.boundingBox.max.toArray().map(v=>+v.toFixed(2))], wp: [e[12], e[13], e[14]].map(v=>+v.toFixed(2)), parent: o.parent?.type, mat: o.material?.type, scale: o.matrixWorld.getMaxScaleOnAxis?.() });
    }
  });
  return res;
});
console.log(JSON.stringify(out, null, 0));
await browser.close();
