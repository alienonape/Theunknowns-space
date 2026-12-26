import puppeteer from "puppeteer-core";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", protocolTimeout: 180000, timeout: 120000, args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const p = await b.newPage(); await p.setViewport({ width: 1024, height: 640 });
const errs=[]; p.on("pageerror", (e) => errs.push(String(e))); p.on("console", (m) => { if (m.type()==="error"||m.type()==="warn") errs.push(m.text()); });
await p.goto("http://127.0.0.1:4763/", { waitUntil: "networkidle2", timeout: 120000 });
await p.click('[data-testid="walk-enter"]'); await p.waitForSelector('[data-entered="yes"]', { timeout: 60000 });
await p.waitForFunction(() => window.__world.cabState !== "loading", { timeout: 60000 });
console.log(await p.evaluate(() => window.__world.cabState));
const shots = JSON.parse(process.argv[2]);
for (const [name, x, z, yaw, pitch] of shots) {
  await p.evaluate((x, z, yaw, pitch) => { const w = window.__world; w.pos.set(x, 1.6, z); w.yaw = yaw; w.pitch = pitch; }, x, z, yaw, pitch);
  await sleep(1200); await p.screenshot({ path: `/tmp/cs_${name}.png` });
}
console.log(errs.slice(0,5)); await b.close();
