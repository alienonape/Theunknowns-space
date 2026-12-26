import puppeteer from "puppeteer-core";
const BASE = process.env.BASE || "http://127.0.0.1:4731/";
const OUT = "/workspace/unknowns_arcade_shots/walkin/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const errors = [];
async function page(vp) {
  const p = await browser.newPage();
  await p.setViewport(vp);
  p.on("pageerror", (e) => errors.push(String(e)));
  p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await p.goto(BASE, { waitUntil: "networkidle2" });
  await p.evaluate(() => localStorage.clear());
  await p.reload({ waitUntil: "networkidle2" });
  await sleep(2500);
  return p;
}
const tp = (p, x, z, yaw, pitch = 0) => p.evaluate((x, z, yaw, pitch) => { const w = window.__world; w.pos.set(x, 1.6, z); w.yaw = yaw; w.pitch = pitch; }, x, z, yaw, pitch);
const click = async (p, id) => { await p.waitForSelector(`[data-testid="${id}"]`, { timeout: 8000 }); await p.click(`[data-testid="${id}"]`); await sleep(400); };
const shot = async (p, n) => { await p.evaluate(() => { for (let i = 0; i < 3; i++) window.__world?.renderNow(); }); await p.screenshot({ path: OUT + n + ".png" }); };

const mode = process.argv[2] || "desktop";
if (mode === "desktop") {
  const p = await page({ width: 1440, height: 900 });
  await shot(p, "01_entrance");
  await click(p, "walk-enter");
  await sleep(3200);
  await shot(p, "02_doorway");
  await p.waitForSelector('[data-entered="yes"]', { timeout: 30000 });
  await shot(p, "03_floor");
  await tp(p, 2.5, -4.5, 0.35, -0.05);
  await sleep(500);
  await shot(p, "04_floor_wide");
  await tp(p, -6.6, -7.2, Math.PI / 2, -0.12); // facing stack cabinet (west)
  await sleep(600);
  await shot(p, "05_cabinet_stack");
  await tp(p, -1.8, -16.6, 0, 0.05);
  await sleep(600);
  await shot(p, "06_leaderboard_wall");
  await tp(p, 0, -12.5, 0, -0.05);
  await sleep(500);
  await shot(p, "07_gravity_flip_featured");
  await tp(p, -5.2, -3.2, Math.PI / 2, -0.1);
  await sleep(500);
  await shot(p, "08_player_desk");
  await p.keyboard.press("e");
  await sleep(500);
  await click(p, "desk-connect");
  await shot(p, "09_connect_glyph_wc");
  await click(p, "connect-wc");
  await shot(p, "10_walletconnect_qr");
  await click(p, "wc-approve");
  await click(p, "who-holder");
  await click(p, "desk-verify");
  await sleep(1200);
  await click(p, "desk-x");
  await p.type('[data-testid="x-handle"]', "alienonape");
  await shot(p, "11_x_connect");
  await click(p, "x-approve");
  await sleep(1000);
  await shot(p, "12_desk_verified");
  await click(p, "desk-card");
  await sleep(500);
  await shot(p, "13_player_card");
  await p.keyboard.press("Escape");
  await tp(p, -6.6, -7.2, Math.PI / 2, -0.12);
  await sleep(500);
  await shot(p, "14_cabinet_prompt");
  await p.keyboard.press("e");
  await sleep(400);
  await p.click('[data-testid="human-check"] button');
  await sleep(1000);
  await shot(p, "15_cabinet_insert_coin");
  await click(p, "cab-free");
  await sleep(800);
  await click(p, "arc-start");
  await sleep(1500);
  await shot(p, "16_game_running");
  await p.click('[data-testid="arc-quit"]');
  await sleep(2500);
  await shot(p, "17_game_end");
  const back = await p.$('[data-testid="arc-pick"]');
  if (back) { await back.click(); await sleep(800); }
  await shot(p, "18_back_on_floor");
  await tp(p, -1.8, -17, 0, 0.02);
  await sleep(400);
  await p.keyboard.press("e");
  await sleep(500);
  await shot(p, "19_leaderboard_panel");
  await p.keyboard.press("Escape");
  await tp(p, 7.0, -20.5, Math.PI, 0);
  await sleep(300);
  await tp(p, 7.1, -21.0, 0, 0);
  await sleep(400);
  await shot(p, "20_secret_curtain");
  await tp(p, 7.4, -23.3, 0, -0.05);
  await sleep(500);
  await shot(p, "21_signal_room");
  await tp(p, 6.6, -4.6, -Math.PI / 2, -0.05);
  await sleep(500);
  await p.keyboard.press("e");
  await sleep(600);
  await shot(p, "22_change_machine");
  console.log(await p.evaluate(() => document.querySelector('[data-testid="hud-found"]')?.textContent));
}
if (mode === "devices") {
  for (const [name, vp] of (process.argv[3] ? [] : []).concat([
    ["phone_portrait", { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }],
    ["fold_folded", { width: 344, height: 882, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }],
    ["fold_unfolded", { width: 690, height: 840, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }],
    ["phone_landscape", { width: 844, height: 390, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }],
  ]).filter(([n]) => !process.argv[3] || n === process.argv[3])) {
    const p = await page(vp);
    await shot(p, `dev_${name}_entrance`);
    await p.tap('[data-testid="walk-enter"]');
    await p.waitForSelector('[data-entered="yes"]', { timeout: 30000 });
    await tp(p, 2.5, -4.5, 0.35, -0.05);
    await sleep(400);
    await shot(p, `dev_${name}_floor`);
    await tp(p, -6.6, -7.2, Math.PI / 2, -0.12);
    await sleep(500);
    await shot(p, `dev_${name}_cabinet`);
    await p.tap('[data-testid="walk-prompt"] button');
    await sleep(500);
    await shot(p, `dev_${name}_cabinet_panel`);
    await p.tap('[data-testid="cab-connect"]');
    await sleep(300);
    await p.tap('[data-testid="connect-glyph"]');
    await sleep(300);
    await p.tap('[data-testid="glyph-approve"]');
    await sleep(300);
    await p.tap('[data-testid="who-holder"]');
    await sleep(500);
    await p.keyboard.press("Escape");
    await sleep(300);
    await p.tap('[data-testid="hud-card"]');
    await sleep(500);
    await shot(p, `dev_${name}_card`);
    await p.close();
  }
}
console.log("errors:", errors.slice(0, 10));
await browser.close();
