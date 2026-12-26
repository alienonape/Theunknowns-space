import puppeteer from "puppeteer-core";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const p = await browser.newPage();
await p.goto("http://localhost:4755/", { waitUntil: "networkidle2" });
await sleep(12000);
const out = await p.evaluate(() => {
  const w = window.__world; w.scene.updateMatrixWorld(true); const res = [];
  w.scene.traverse((o) => {
    if (o.isMesh && /CheetahCoat|SM_Humans/.test(o.name)) {
      const pos=o.geometry.attributes.position, nor=o.geometry.attributes.normal;
      o.geometry.computeBoundingBox(); const bb=o.geometry.boundingBox;
      const zc=(bb.min.z+bb.max.z)/2;
      // collar region: top 8% height, central x
      const yc = bb.max.y - 0.08*(bb.max.y-bb.min.y);
      let fz=0,fn=0,bz=0,bn=0;
      for(let i=0;i<pos.count;i++){ if(pos.getY(i)<yc) continue; if(Math.abs(pos.getX(i))>0.08) continue; if(pos.getZ(i)>zc){fz+=nor.getZ(i);fn++;} else {bz+=nor.getZ(i);bn++;} }
      res.push({n:o.name, parentRotY:o.parent.parent.rotation.y, frontAvgNz:+(fz/fn).toFixed(2), backAvgNz:+(bz/bn).toFixed(2), zmin:+bb.min.z.toFixed(2), zmax:+bb.max.z.toFixed(2)});
    }
  });
  return res;
});
console.log(JSON.stringify(out));
await browser.close();
