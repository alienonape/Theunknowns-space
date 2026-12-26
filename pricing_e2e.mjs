import puppeteer from "puppeteer-core";
const URL = process.argv[2] || "http://127.0.0.1:4751/";
const OUT = "/workspace/unknowns_arcade_shots/pricing";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const p = await b.newPage();
await p.setViewport({ width: 430, height: 900, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const errs = [];
const fails = [];
p.on("pageerror", (e) => errs.push("pageerror " + String(e)));
p.on("console", (m) => { if (m.type() === "error") errs.push("console " + m.text()); });
p.on("response", (r) => { if (r.status() >= 400 && r.url().includes("/api/")) fails.push(`${r.status()} ${r.url()}`); });
const ok = (name, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`); if (!cond) process.exitCode = 1; };
const text = (sel) => p.$eval(sel, (e) => e.textContent || "").catch(() => "");
await p.goto(URL, { waitUntil: "networkidle2" });
await p.evaluate(() => localStorage.clear());
await p.reload({ waitUntil: "networkidle2" });
await sleep(1500);
await p.click('[data-testid="walk-enter"]');
await p.waitForSelector('[data-entered="yes"]', { timeout: 40000 });
const tp = (x, z, yaw) => p.evaluate((x, z, yaw) => { const w = window.__world; w.pos.set(x, 1.6, z); w.yaw = yaw; w.pitch = 0; }, x, z, yaw);
await tp(-6.6, -7.2, Math.PI / 2); await sleep(1500);
await p.keyboard.press("e"); await sleep(600);
await p.click('[data-testid="cab-connect"]'); await sleep(300);
await p.click('[data-testid="connect-glyph"]'); await sleep(300);
await p.click('[data-testid="glyph-approve"]'); await sleep(300);
await p.click('[data-testid="who-holder"]'); await sleep(800);
const credits0 = parseInt(await text('[data-testid="hud-credits"]'), 10);
ok("no welcome credits on connect", credits0 === 0, `HUD credits=${credits0}`);
const bodyTxt = await p.evaluate(() => document.body.innerText);
ok("no welcome copy", !/welcome credit/i.test(bodyTxt));
// desk: holder credits coming soon
await p.click(".sheet-x"); await sleep(400);
await tp(-5.4, -3.2, Math.PI / 2); await sleep(1200);
await p.keyboard.press("e"); await sleep(1500);
await p.screenshot({ path: `${OUT}/01_desk_holder_credits.png` });
ok("holder credits: coming soon", (await text('[data-testid="holder-soon"]')).includes("Holder credits: snapshot coming soon"), await text('[data-testid="holder-soon"]'));
if (process.env.EXPECT_GRANT) {
  const row = await text('[data-testid="claim-owner-grants"]');
  ok("desk shows owner grant claim", row.includes(`Owner grant: ${process.env.EXPECT_GRANT}`), row);
  await p.click('[data-testid="claim-btn-owner-grants"]'); await sleep(1500);
  const after = await p.evaluate(() => document.querySelector('[data-testid="holder-credits"]')?.textContent || "");
  ok("grant claimed onto card", after.includes(`+${process.env.EXPECT_GRANT} credit`), after.slice(0, 160));
  const hud = parseInt(await text('[data-testid="hud-credits"]'), 10);
  ok("HUD credits include the grant", hud === Number(process.env.EXPECT_GRANT), `HUD=${hud}`);
  await p.screenshot({ path: `${OUT}/01b_desk_grant_claimed.png` });
}
await p.click(".sheet-x"); await sleep(400);
// cabinet: no free play button, $0.25 insert coin
await tp(-6.6, -7.2, Math.PI / 2); await sleep(800);
await p.keyboard.press("e"); await sleep(600);
ok("no Alien free-play button", !(await p.$('[data-testid="cab-free"]')));
await p.click('[data-testid="human-check"] button'); await sleep(1100);
const payBtn = await text('[data-testid="cab-pay"]');
ok("cabinet shows $0.25 / play", payBtn.includes("$0.25 / play"), payBtn);
await p.click('[data-testid="cab-pay"]');
await p.waitForFunction(() => /APE/.test(document.querySelector('[data-testid="pay-amount"]')?.textContent || ""), { timeout: 15000 });
const amt = await text('[data-testid="pay-amount"]');
const rate = await text('[data-testid="pay-rate"]');
const lock = await text('[data-testid="pay-lock"]');
ok("pay sheet shows $0.25 / play", (await text('[data-testid="pay-usd"]')).includes("$0.25 / play"));
const ape = parseFloat(amt);
const px = parseFloat(rate.split("$")[1]);
ok("token amount ≈ $0.25", Math.abs(ape * px - 0.25) < 0.001, `${amt} @ ${rate}`);
ok("quote locked ~2:00", /^[12]:\d\d left/.test(lock), lock);
ok("pay-to is new treasury", (await text('[data-testid="pay-to"]')).includes("0xf563"), await text('[data-testid="pay-to"]'));
ok("other EVM tokens listed as soon", !!(await p.$('[data-testid="pay-asset-eth-base"][disabled]')));
await p.screenshot({ path: `${OUT}/02_pay_sheet_quote.png` });
await p.click('[data-testid="pay-confirm"]');
await p.waitForFunction(() => document.querySelector('[data-testid="arcade"]'), { timeout: 15000 });
await sleep(800);
await p.screenshot({ path: `${OUT}/03_paid_play_started.png` });
ok("paid play started", !!(await p.$('[data-testid="arc-start"]')));
// play idle until the run dies to reach the paid continue
await p.click('[data-testid="arc-start"]');
let phase = "";
for (let i = 0; i < 60; i += 1) {
  await sleep(1000);
  phase = await p.evaluate(() => document.querySelector('[data-testid="arcade"]')?.getAttribute("data-phase") || "");
  if (phase === "continue" || phase === "results") break;
}
console.log("phase after idle", phase);
if (phase === "continue") {
  const btn = await text('[data-testid="arc-continue-btn"]');
  ok("continue shows $0.25", btn.includes("$0.25"), btn);
  await p.click('[data-testid="arc-continue-btn"]');
  await p.waitForFunction(() => /APE at \$/.test(document.querySelector('[data-testid="arc-pay-amount"]')?.textContent || ""), { timeout: 15000 });
  console.log("continue quote:", await text('[data-testid="arc-pay-amount"]'));
  await p.screenshot({ path: `${OUT}/04_continue_quote.png` });
  await p.click('[data-testid="arc-pay-confirm"]');
  await sleep(2500);
  phase = await p.evaluate(() => document.querySelector('[data-testid="arcade"]')?.getAttribute("data-phase") || "");
  ok("paid continue resumed the run", phase === "play", phase);
}
for (let i = 0; i < 3 && (await p.$('[data-testid="arcade"]')); i += 1) {
  await p.click('[data-testid="arc-quit"]').catch(() => {});
  await sleep(1500);
  const end = await p.$('[data-testid="arc-end"]');
  if (end) await end.click().catch(() => {});
  await sleep(1500);
  const back = await p.$('[data-testid="arc-back"]');
  if (back) await back.click().catch(() => {});
  await sleep(1000);
}
console.log("arcade still open:", !!(await p.$('[data-testid="arcade"]')));
await p.screenshot({ path: `${OUT}/04b_after_quit.png` });
// change machine: gold $1 = 4 credits
await p.evaluate(() => { const w = window.__world; w.pos.set(7.0, 1.6, -4.6); w.yaw = -Math.PI / 2; w.pitch = 0; });
await sleep(1200);
console.log("near:", await p.evaluate(() => JSON.stringify(window.__world.near)));
await p.keyboard.press("e"); await sleep(700);
if (await p.$('[data-testid="buy-gold"]')) {
  const g = await text('[data-testid="buy-gold"]');
  ok("gold button has no 3.33", !g.includes("3.33"), g);
  const cBefore = parseInt(await text('[data-testid="hud-credits"]'), 10) || 0;
  await p.click('[data-testid="buy-gold"]');
  await p.waitForFunction(() => /APE/.test(document.querySelector('[data-testid="pay-amount"]')?.textContent || ""), { timeout: 15000 });
  console.log("gold quote:", await text('[data-testid="pay-amount"]'), "|", await text('[data-testid="pay-rate"]'));
  await p.screenshot({ path: `${OUT}/05_gold_quote.png` });
  await p.click('[data-testid="pay-confirm"]');
  await sleep(3500);
  const c = parseInt(await text('[data-testid="hud-credits"]'), 10);
  ok("gold purchase adds 4 credits", c === cBefore + 4, `credits=${cBefore}→${c}`);
} else console.log("WARN change machine not reached");
const all = await p.evaluate(() => document.body.innerText);
ok("no 3.33 APE anywhere visible", !all.includes("3.33"));
// player card
await p.click('[data-testid="hud-card"]').catch(() => {});
await sleep(2500);
await p.screenshot({ path: `${OUT}/06_player_card.png` });
const meta = await text('[data-testid="card-meta"]');
ok("card meta has no House credits", !meta.includes("House"), meta);
console.log("api failures", fails);
console.log("errors", errs);
ok("no console errors", errs.length === 0);
await b.close();
