import puppeteer from "puppeteer-core";
const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox","--use-angle=swiftshader","--enable-unsafe-swiftshader","--ignore-gpu-blocklist","--force-dark-mode"] });
const bad = [], errs = [];
for (const q of ["", "&bench=16"]) {
  const p = await b.newPage(); await p.setViewport({width:1440,height:810});
  p.on("response", r => { if (r.status() >= 400) bad.push(r.status()+" "+r.url().replace(/_vercel_share=[^&]*/,"X")); });
  p.on("pageerror", e => errs.push("page "+e));
  p.on("console", m => { if (m.type()==="error") errs.push("cons "+m.text()+" "+(m.location()?.url||"").replace(/_vercel_share=[^&]*/,"X")); });
  p.on("requestfailed", r => errs.push("fail "+r.url().slice(0,100)));
  await p.goto(process.env.LIVE + q, { waitUntil: "networkidle2", timeout: 90000 });
  await new Promise(r=>setTimeout(r,8000));
  if (q) console.log("bench16", JSON.stringify(await p.evaluate(() => ({ players: window.__world.stats.players, bots: window.__world.crowd?.bots.length }))));
  await p.screenshot({ path: "/workspace/unknowns_arcade_shots/env_preview_20261212/live_probe"+(q?"_bench16":"_load")+".png" });
  await p.close();
}
console.log("BAD", JSON.stringify(bad)); console.log("ERRS", JSON.stringify(errs));
await b.close();
