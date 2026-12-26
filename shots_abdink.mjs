import puppeteer from "puppeteer-core";
import fs from "fs";
const BASE = process.argv[2] || "http://127.0.0.1:4763/";
const OUT = process.argv[3] || "/workspace/unknowns_arcade_shots/abdink_traits_20261213/"; fs.mkdirSync(OUT, { recursive: true });
const VW = Number(process.argv[4] || 1280), VH = Number(process.argv[5] || 720);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--force-dark-mode"] });
const errors = [], bad = [];
const p = await browser.newPage();
await p.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
await p.setViewport({ width: VW, height: VH });
p.on("pageerror", (e) => errors.push("page " + String(e)));
p.on("console", (m) => { if (m.type() === "error" || /\[ink\]|bloom off/.test(m.text())) errors.push("cons " + m.text()); });
p.on("response", (r) => { if (r.status() >= 400) bad.push(r.status() + " " + r.url()); });
p.on("requestfailed", (r) => bad.push("FAIL " + r.url() + " " + (r.failure()?.errorText || "")));
await p.goto(BASE, { waitUntil: "networkidle2", timeout: 120000 });
await p.evaluate(() => localStorage.clear());
await p.reload({ waitUntil: "networkidle2", timeout: 120000 });
for (let i = 0; i < 160; i++) { if (await p.evaluate(() => window.__world?.avatar === "ready")) break; await sleep(500); }
console.log("avatar", await p.evaluate(() => window.__world?.avatar));
await p.evaluate(() => { [...document.querySelectorAll("button")].find((x) => /Skip the doorway/.test(x.textContent || ""))?.click(); });
await sleep(800);
await p.evaluate(() => { const w = window.__world; w.pos.x = -29.1; w.pos.z = -1.2; w.yaw = 0; w.vel.set(0,0,0); w.player.root.position.set(-29.1, 0, -1.2); });
await p.evaluate(() => window.__openShop("ink")); await sleep(1500);
await p.evaluate(() => { [...document.querySelectorAll(".sh-as button")].find((b) => b.textContent.includes("#66"))?.click(); });
for (let i = 0; i < 100; i++) { if (await p.evaluate(() => window.__world.alienId === 66 && !window.__world.swapping)) break; await sleep(500); }
for (let i = 0; i < 60; i++) { if (await p.evaluate(() => !!window.__world.ink?.root && !document.querySelector('[data-testid="ink-pay"]').disabled)) break; await sleep(500); }
const shot = async (name, n = 3) => { await p.evaluate((n) => { const w = window.__world; for (let i = 0; i < n; i++) w.renderNow(); }, n); await p.screenshot({ path: OUT + name + ".png" }); };
await p.evaluate(() => { const w = window.__world; w.running = false; cancelAnimationFrame(w.raf); for (let i = 0; i < 120; i++) w.step(1 / 60); });
console.log("try-on slots", await p.evaluate(() => [...window.__world.ink.slots.entries()].map(([k, v]) => k + "=" + v.piece.logo + "/" + v.piece.finish).join(",")));
await shot("0_shop_tryon");
const claim = await p.$('[data-testid="ink-claim"]'); console.log("claim btn", !!claim); await claim.click();
for (let i = 0; i < 60; i++) { if (await p.evaluate(() => !!window.__world.inkJob)) break; await sleep(250); }
const adv = (phase, maxSec) => p.evaluate((phase, maxSec) => { const w = window.__world; let n = 0; while (w.inkJob && w.inkJob.phase !== phase && n < maxSec * 60) { w.step(1 / 60); n++; } return [w.inkJob?.phase, n]; }, phase, maxSec);
const dt = (sec) => p.evaluate((sec) => { const w = window.__world; for (let i = 0; i < sec * 60; i++) w.step(1 / 60); return w.inkJob?.phase; }, sec);
console.log("job", await adv("sit", 6)); await dt(0.5); await shot("1_sit");
console.log(await adv("stencil", 3)); await dt(0.5); await shot("2_stencil");
console.log(await adv("ink", 3)); await dt(1.0); await shot("3_ink_mid");
console.log(await adv("wipe", 8)); await dt(0.5); await shot("4_wipe");
console.log(await adv("sweep", 3)); await dt(0.8); await shot("5_sweep");
console.log(await adv("done", 6)); await sleep(400); await shot("6_after", 4);
console.log("busy after", await p.evaluate(() => window.__world.inkBusy));
const slotsNow = () => p.evaluate(() => [...window.__world.ink.slots.entries()].map(([k, v]) => k + "=" + v.piece.logo + "/" + v.piece.finish + (v.mesh.parent ? "" : "!detached")).sort().join(","));
console.log("after claim", await slotsNow());
// independent face slot: ApeCoin Plasma Pink on the face, chest keeps the OG BTC
const clickT = async (id) => { await p.evaluate((id) => document.querySelector('[data-testid="' + id + '"]').click(), id); await sleep(300); };
await p.evaluate(() => { window.__world.running = true; window.__world.start?.(); });
await clickT("ink-slot-face"); await clickT("ink-logo-ape"); await clickT("ink-finish-plasma_pink");
for (let i = 0; i < 60; i++) { if (await p.evaluate(() => !document.querySelector('[data-testid="ink-pay"]').disabled)) break; await sleep(500); }
console.log("face pay label", await p.evaluate(() => document.querySelector('[data-testid="ink-pay"]').textContent), "| receipt", await p.evaluate(() => document.querySelector('[data-testid="ink-receipt"] ul')?.textContent));
await clickT("ink-pay");
for (let i = 0; i < 60; i++) { if (await p.evaluate(() => !!window.__world.inkJob)) break; await sleep(250); }
await p.evaluate(() => { const w = window.__world; w.running = false; cancelAnimationFrame(w.raf); });
console.log("face job slots", await p.evaluate(() => window.__world.inkJob ? "on" : "none"));
console.log(await adv("ink", 8)); await dt(1.0); await shot("5b_face_inking");
console.log(await adv("done", 12)); await shot("5c_face_done", 4);
console.log("mixed", await slotsNow());
// chest-only: laser off the face
await clickT("ink-remove-face"); await sleep(1500);
console.log("chest only", await slotsNow());
// face-only: put face back via API and clear chest
await p.evaluate(async () => { const w = window.__world; await w.ink.set("chest", null); await w.ink.set("face", { logo: "eth", finish: "bio_cyan" }); });
console.log("face only", await slotsNow());
// all 20 traits on the live Alien
const res = await p.evaluate(async () => {
  const w = window.__world, out = [];
  for (const l of ["btc", "eth", "xrp", "ape"]) for (const f of ["og", "slime_glow", "liquid_chrome", "bio_cyan", "plasma_pink"]) {
    const ok = (await w.ink.set("chest", { logo: l, finish: f })) && (await w.ink.set("face", { logo: l, finish: f }));
    const s = [...w.ink.slots.values()].map((x) => x.mat.type + ":" + x.mat.emissiveIntensity.toFixed(1) + ":m" + x.mat.metalness.toFixed(1) + (x.mat.envMap ? "env" : ""));
    out.push(l + "/" + f + " " + ok + " " + w.ink.slots.size + " " + s.join("|"));
  }
  return out;
});
console.log(res.join("\n"));
const look = async (l, f, uv, name) => {
  await p.evaluate(async (l, f, uv) => { const w = window.__world; await w.ink.set("chest", { logo: l, finish: f }); await w.ink.set("face", { logo: l, finish: f }); w.setBlacklight(uv); for (let i = 0; i < 90; i++) { w.step(1 / 60); w.draw(1 / 30); } }, l, f, uv);
  await shot(name, 2);
};
await look("btc", "bio_cyan", false, "7_btc_cyan_parlor");
await look("btc", "bio_cyan", true, "8_btc_cyan_uv");
await look("eth", "liquid_chrome", false, "9_eth_chrome_parlor");
await look("ape", "slime_glow", true, "10_ape_slime_uv");
await look("xrp", "plasma_pink", true, "11_xrp_pink_uv");
await look("xrp", "og", false, "12_xrp_og_parlor");
console.log("BAD", bad.length, JSON.stringify([...new Set(bad)].slice(0, 20)));
console.log("ERRORS", errors.length, JSON.stringify([...new Set(errors)].slice(0, 12)));
await browser.close();
