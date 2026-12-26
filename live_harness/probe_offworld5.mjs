import puppeteer from "puppeteer-core";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const p = await browser.newPage();
await p.goto("http://localhost:4755/", { waitUntil: "networkidle2" });
await sleep(12000);
console.log(JSON.stringify(await p.evaluate(() => { const r=[]; window.__world.scene.traverse(o=>{ if(o.isMesh && o.geometry?.attributes?.position?.count> 0 && /sphere/i.test(o.name+' '+(o.parent?.name||''))) r.push([o.name,o.visible,o.parent?.name]); }); return r; })));
await browser.close();
