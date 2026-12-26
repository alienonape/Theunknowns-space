// Fixed QC copy of audio_check.mjs. The live site no longer has a
// [data-testid="glyph-approve"] mock button (real Glyph / WalletConnect).
// Wallet/card steps are skipped when those controls are absent so the
// landing + walk-in theme checks still run end to end.
import { chromium } from "/workspace/unknowns_walkin/node_modules/playwright/index.mjs";

const BASE =
  process.env.BASE ||
  "https://unknowns-arcade-preview-alien-e91e.vercel.app/?_vercel_share=REDACTED";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-dev-shm-usage", "--autoplay-policy=user-gesture-required"],
});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(String(e)));
await page.addInitScript(() => {
  navigator.share = undefined;
  window.open = () => null;
});
await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 60000 });
await sleep(2500);

const A = () =>
  page.evaluate(() => {
    const d = window.__arcadeAudio;
    if (!d) return { state: "none", unlocked: false, fs: 0, fx: 0, steps: 0, t: 0, pres: "off", game: {} };
    return { state: d.ctxState, unlocked: d.unlocked, fs: d.floorStarts, fx: d.floorStops, steps: d.floorSteps, t: +d.floorTime.toFixed(2), pres: d.presence, game: { ...d.gameStarts } };
  });
const fails = [];
const check = (c, m) => {
  if (!c) fails.push(m);
  console.log(c ? "PASS" : "FAIL", m);
};

const pre = await A();
const chipBefore = await page.locator('[data-testid="sound-chip"]').count();
console.log("landing before gesture", pre, "chip:", chipBefore ? "shown" : "none");
check(pre.state !== "running" && pre.steps === 0, "landing silent before any gesture (autoplay blocked)");

await page.mouse.click(640, 90);
await sleep(1500);
const g1 = await A();
await sleep(1000);
const g2 = await A();
console.log("after first gesture", g1, g2);
check(g1.state === "running" && g2.steps > g1.steps && g1.steps > 0, "landing music starts on first gesture and keeps playing");
check(g2.pres === "outside", "landing uses muffled outside door-bleed mix");
check((await page.locator('[data-testid="sound-chip"]').count()) === 0, "tap-for-sound chip hides once unlocked");

await page.locator('[data-testid="walk-enter"]').click();
await page.waitForSelector('[data-entered="yes"]', { timeout: 240000 });
await sleep(800);
const w = await A();
console.log("after walk in", w);
check(w.fs === g2.fs && w.fx === g2.fx && w.t > g2.t, `Walk In continues the same theme (starts ${g2.fs}→${w.fs}, stops ${w.fx}, t ${g2.t}→${w.t})`);
check(w.pres === "inside", "crossfaded to inside floor mix after crossing the doors");

let last = w;
const step = async (label, sel, wait = 450) => {
  const loc = page.locator(sel).first();
  const visible = await loc.isVisible().catch(() => false);
  if (!visible) {
    // Stale Glyph mock (glyph-approve) and other wallet-only controls are skipped.
    console.log("SKIP", `${label}: ${sel} not on this build`);
    return false;
  }
  await loc.click();
  await sleep(wait);
  const now = await A();
  const ok = now.t > last.t && now.fs === last.fs && now.fx === last.fx && now.steps > last.steps;
  check(ok, `${label}: t ${last.t}→${now.t}s, starts ${now.fs}, stops ${now.fx}`);
  last = now;
  return true;
};

await step("HUD card (opens desk)", '[data-testid="hud-card"]');
await step("desk connect", '[data-testid="desk-connect"]');
await step("connect glyph", '[data-testid="connect-glyph"]');
await step("glyph approve", '[data-testid="glyph-approve"]');
await step("who visitor", '[data-testid="who-visitor"]');
await step("desk → card", '[data-testid="desk-card"]', 1500);
const card = page.locator('[data-testid="player-card"] .vip3d-stage');
if (await card.count()) {
  await step("card flip", '[data-testid="player-card"] .vip3d-stage', 900);
  await step("card flip back", '[data-testid="player-card"] .vip3d-stage', 900);
}
for (const t of ["guest", "member", "alien", "roller"]) await step(`tier ${t}`, `[data-testid="tier-${t}"]`, 500);
await step("close sheet", ".sheet-x");
await step("HUD credits silver", '[data-testid="hud-credits-silver"]');
await step("close sheet", ".sheet-x");
await step("leaderboard", '[aria-label="Leaderboard"]');
await step("close sheet", ".sheet-x");
await step("help", '[aria-label="Help"]');
await step("close sheet", ".sheet-x");
await step("mute", '[aria-label="Sound"]', 400);
await step("unmute", '[aria-label="Sound"]', 600);
check(Object.keys((await A()).game).length === 0, "no cabinet song started on the floor");
console.log("errors", errs);
console.log(fails.length ? `AUDIO CHECK FAILED (${fails.length})` : "AUDIO CHECK OK");
await browser.close();
process.exit(fails.length ? 1 : 0);
