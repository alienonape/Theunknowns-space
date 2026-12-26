import puppeteer from "puppeteer-core";
const BASE = process.env.BASE || "http://127.0.0.1:4751/";
const OUT = "/workspace/unknowns_arcade_shots/walkin/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required"] });
const errors = []; const reqs = [];
const p = await browser.newPage();
await p.setViewport({ width: 1440, height: 900 });
p.on("pageerror", (e) => errors.push(String(e)));
p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
p.on("request", (r) => reqs.push(r.url()));
await p.goto(BASE, { waitUntil: "networkidle2" });
await p.evaluate(() => localStorage.clear());
await p.reload({ waitUntil: "networkidle2" });
await sleep(2000);
await p.click('[data-testid="walk-enter"]');
await p.waitForSelector('[data-entered="yes"]', { timeout: 30000 });
await sleep(2500);
const tp = (x, z, yaw, pitch = 0) => p.evaluate((x, z, yaw, pitch) => { const w = window.__world; w.pos.set(x, 1.6, z); w.yaw = yaw; w.pitch = pitch; }, x, z, yaw, pitch);
const shot = async (n) => { await p.evaluate(() => { for (let i = 0; i < 2; i++) window.__world?.renderNow(); }); await p.screenshot({ path: OUT + n + ".png" }); };
const click = async (id) => { await p.waitForSelector(`[data-testid="${id}"]`, { timeout: 8000 }); await p.click(`[data-testid="${id}"]`); await sleep(400); };
const probe = () => p.evaluate(() => window.__world.wanderers.bodies.map(b => [b.name, b.root.position.x.toFixed(2), b.root.position.z.toFixed(2), b.poseI, b.body.position.y.toFixed(3), b.body.rotation.y.toFixed(2)]));
const S = process.argv[2] || "floor";
if (S === "floor") {
  await tp(0, -0.8, 0, -0.08); await sleep(800); await shot("49_floor_3d_unknowns_wide");
  console.log("A", JSON.stringify(await probe()));
  await tp(0, -9.5, 0, -0.06); await sleep(800); await shot("50_back_floor_3d_unknowns");
  await tp(-1.6, -1.4, 0.75, -0.2); await sleep(600); await shot("51_3d_unknown1_gold_frameA");
  await sleep(1300); await shot("52_3d_unknown1_gold_frameB");
  await tp(1.8, -1.2, -0.85, -0.2); await sleep(600); await shot("53_3d_cyan_pink_frameA");
  await sleep(1300); await shot("54_3d_cyan_pink_frameB");
  console.log("B", JSON.stringify(await probe()));
}
if (S === "coin") {
  await tp(-5.2, -3.2, Math.PI / 2, -0.1); await sleep(500);
  await p.keyboard.press("e"); await sleep(500);
  await click("desk-connect"); await click("connect-wc"); await click("wc-approve");
  await sleep(600);
  const who = await p.$('[data-testid="who-holder"]'); if (who) { await who.click(); await sleep(800); }
  await p.keyboard.press("Escape"); await sleep(400);
  await tp(-6.6, -7.2, Math.PI / 2, -0.12); await sleep(700);
  await shot("55_cabinet_attract_insert_coin");
  await p.keyboard.press("e"); await sleep(500);
  const hc = await p.$('[data-testid="human-check"] button'); if (hc) { await hc.click(); await sleep(1000); }
  await shot("56_cabinet_use_credit");
  await p.evaluate(() => { window.__fxHold = true; });
  await p.click('[data-testid="cab-token"]');
  await sleep(60);
  const at = async (ms, name) => { await p.evaluate((ms) => document.getAnimations().forEach((a) => { a.pause(); a.currentTime = ms; }), ms); await sleep(80); await p.screenshot({ path: OUT + name + ".png" }); };
  await at(200, "57_coin_insert_drop");
  await at(470, "58_coin_insert_edge_on");
  await at(700, "59_coin_insert_into_slot");
  await at(1050, "60_coin_insert_credit_accepted");
  await at(1600, "61_coin_insert_game_on");
}
if (S === "change") {
  await tp(6.6, -4.6, -Math.PI / 2, -0.05); await sleep(500);
  await p.keyboard.press("e"); await sleep(800);
  const el = await p.$(".change .coin-pair");
  if (el) { await el.screenshot({ path: OUT + "68_change_locked_gif_frameA.png" }); await sleep(900); await el.screenshot({ path: OUT + "69_change_locked_gif_frameB.png" }); await sleep(900); await el.screenshot({ path: OUT + "70_change_locked_gif_frameC.png" }); }
  await p.screenshot({ path: OUT + "71_change_machine_panel.png" });
  const conn = await p.$('[data-testid="buy-gold"]');
  if (!conn) {
    // need a wallet first
    const b = await p.$('.change .btn'); if (b) { await b.click(); await sleep(500); }
    await click("connect-wc"); await click("wc-approve"); await sleep(600);
    const who = await p.$('[data-testid="who-holder"]'); if (who) { await who.click(); await sleep(800); }
  }
  await p.waitForSelector('[data-testid="buy-gold"]', { timeout: 8000 }).catch(() => null);
  await click("buy-gold"); await sleep(500);
  await p.screenshot({ path: OUT + "72_checkout_gold_token.png" });
  await p.evaluate(() => { window.__fxHold = true; });
  await click("pay-confirm"); await sleep(1300);
  const at = async (ms, name) => { await p.evaluate((ms) => document.getAnimations().forEach((a) => { a.pause(); a.currentTime = ms; }), ms); await sleep(80); await p.screenshot({ path: OUT + name + ".png" }); };
  await at(250, "73_dispense_tokens_falling");
  await at(1100, "74_dispense_tokens_tray"); await sleep(1000); await at(1100, "74b_dispense_tokens_tray"); await sleep(1300); await at(1200, "74c_dispense_tokens_tray");
}
if (S === "card") {
  await p.evaluate(() => { const L = JSON.parse(localStorage.getItem("unknowns.walkin.v1") || "{}"); });
  await click("hud-card"); await sleep(600);
  await p.screenshot({ path: OUT + "62_vip_card_guest_desk.png" });
  await p.keyboard.press("Escape"); await sleep(300);
  await tp(-5.2, -3.2, Math.PI / 2, -0.1); await sleep(500);
  await p.keyboard.press("e"); await sleep(500);
  await click("desk-connect"); await click("connect-wc"); await click("wc-approve");
  await sleep(600);
  const who = await p.$('[data-testid="who-holder"]'); if (who) { await who.click(); await sleep(800); }
  await p.keyboard.press("Escape"); await sleep(400);
  await click("hud-card"); await sleep(700);
  for (const t of ["guest", "member", "alien", "roller"]) {
    await click("tier-" + t); await sleep(500);
    const el = await p.$(".card-wrap");
    await el.screenshot({ path: OUT + `63_vip_card_${t}.png` });
  }
  await p.screenshot({ path: OUT + "67_vip_card_full_sheet.png" });
}
if (S === "ufo") {
  await p.evaluate(() => window.__world.backyard.ufos.forEach((u) => { u.cool = 0; }));
  await tp(-7.4, -18.8, 0, 0.12); await sleep(2500); await shot("75_back_window_ufos_left");
  await sleep(2500); await shot("76_back_window_probe_beam");
  await sleep(2500); await shot("77_back_window_cow_beamed_up");
  await tp(3.85, -19.0, 0, 0.12); await sleep(1500); await shot("78_back_window_right");
  await tp(0, -12.5, 0, 0.02); await sleep(800); await shot("79_back_floor_focus_windows_side");
  console.log("ufo", JSON.stringify(await p.evaluate(() => window.__world.backyard.ufos.map((u) => [u.state, u.g.position.x.toFixed(1), u.g.position.y.toFixed(1), u.g.position.z.toFixed(1)]))));
  console.log("cows", JSON.stringify(await p.evaluate(() => window.__world.backyard.cows.map((c) => c.state))));
}
if (S === "prizes") {
  await tp(5.6, -16.6, -Math.PI / 2, 0.08); await sleep(900); await shot("80_prize_case_wall");
  await tp(7.4, -16.6, -Math.PI / 2, 0.1); await sleep(600); await shot("81_prize_case_close");
  await p.keyboard.press("e"); await sleep(700);
  await p.screenshot({ path: OUT + "82_prize_panel_test_cash.png" });
  await p.keyboard.press("Escape"); await sleep(300);
  await click("hud-card").catch(() => null);
}
console.log("GLB:", [...new Set(reqs.filter(u => /\.glb/i.test(u)).map(u => u.split("/").pop()))].length, reqs.filter(u => /chesp|aoa_3314/i.test(u)));
console.log("errors:", errors.slice(0, 8));
await browser.close();
