// Play gate e2e: real SIWE signature (injected EIP-1193 wallet signing with a throwaway key), Turnstile test keys,
// server-side credits, and the 4-option Insert coin panel.
import puppeteer from "puppeteer-core";
import { keccak_256 } from "@noble/hashes/sha3";
import { secp256k1 } from "@noble/curves/secp256k1";
const URL = process.argv[2] || "http://127.0.0.1:4761/";
const OUT = process.env.OUT || "/workspace/unknowns_arcade_shots/gate";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEY = secp256k1.utils.randomPrivateKey();
const ADDR = "0x" + Buffer.from(keccak_256(secp256k1.getPublicKey(KEY, false).slice(1)).slice(12)).toString("hex");
const sign = (hexMsg) => {
  const msg = Buffer.from(hexMsg.slice(2), "hex");
  const hash = keccak_256(Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${msg.length}`), msg]));
  const s = secp256k1.sign(hash, KEY);
  return "0x" + s.toCompactHex() + (27 + s.recovery).toString(16);
};
const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const p = await b.newPage();
const extra = process.env.SHARE ? { "x-vercel-protection-bypass": "" } : {};
await p.setViewport({ width: 430, height: 900, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const errs = [];
p.on("pageerror", (e) => errs.push("pageerror " + String(e)));
const ok = (name, cond, x = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${name} ${x}`); if (!cond) process.exitCode = 1; };
const text = (sel) => p.$eval(sel, (e) => e.textContent || "").catch(() => "");
await p.exposeFunction("__nodeSign", (h) => sign(h));
await p.evaluateOnNewDocument((addr) => {
  window.ethereum = { isMetaMask: true, request: async ({ method, params }) => {
    if (method === "eth_requestAccounts" || method === "eth_accounts") return [addr];
    if (method === "personal_sign") return window.__nodeSign(params[0]);
    if (method === "eth_chainId") return "0x816b";
    if (method === "wallet_switchEthereumChain" || method === "wallet_addEthereumChain" || method === "wallet_requestPermissions") return null;
    return null;
  } };
}, ADDR);
await p.goto(URL, { waitUntil: "networkidle2" });
await p.evaluate(() => localStorage.clear());
await p.reload({ waitUntil: "networkidle2" });
await sleep(1500);
await p.click('[data-testid="walk-enter"]');
await p.waitForSelector('[data-entered="yes"]', { timeout: 40000 });
const tp = (x, z, yaw) => p.evaluate((x, z, yaw) => { const w = window.__world; w.pos.set(x, 1.6, z); w.yaw = yaw; w.pitch = 0; }, x, z, yaw);
// 1. server refuses an unsigned start
const r0 = await p.evaluate(async () => (await fetch("/api/arcade/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ game: "stack", wallet: "0x" + "1".repeat(40) }) })).status);
ok("start without a session is refused", r0 === 401, String(r0));
await tp(-6.6, -7.2, Math.PI / 2); await sleep(1500);
await p.keyboard.press("e"); await sleep(600);
await p.click('[data-testid="cab-connect"]'); await sleep(500);
await p.screenshot({ path: `${OUT}/01_connect_turnstile.png` });
await p.waitForFunction(() => !document.querySelector('[data-testid="connect-browser"]')?.disabled, { timeout: 30000 });
ok("turnstile (test key) unlocks the wallet buttons", true);
await p.click('[data-testid="connect-browser"]');
await p.waitForFunction(() => !!localStorage.getItem("unknowns-play-session"), { timeout: 20000 }).catch(() => {});
await sleep(1200);
await p.click(".sheet-x").catch(() => {}); await sleep(400);
await tp(-5.4, -3.2, Math.PI / 2); await sleep(1200);
await p.keyboard.press("e"); await sleep(1800);
await p.screenshot({ path: `${OUT}/02_desk_after_sign_in.png` });
ok("signed in with a real signature", (await text('[data-testid="desk-wallet"]')).includes("signed in"), await text('[data-testid="desk-wallet"]'));
const cfg = await p.evaluate(async () => (await (await fetch("/api/gate/config")).json()));
if (cfg.xBypass) {
  ok("X shows preview bypass, not verified", !!(await p.$('[data-testid="desk-x-bypass"]')));
  ok("desk says can play", !!(await p.$('[data-testid="desk-can-play"]')));
} else if (cfg.xConfigured) {
  ok("X is required (no preview bypass)", !!(await p.$('[data-testid="desk-x"]')) && !(await p.$('[data-testid="desk-x-bypass"]')));
  ok("desk waits on X before play", !(await p.$('[data-testid="desk-can-play"]')));
} else {
  ok("X unconfigured is not faked as verified", !(await p.$('[data-testid="desk-x-verified"]')));
}
const sess = await p.evaluate(() => localStorage.getItem("unknowns-play-session") || "");
ok("session stored", sess.length > 40);
await p.click(".sheet-x"); await sleep(400);
// 2. cabinet → Insert coin
await tp(-6.6, -7.2, Math.PI / 2); await sleep(900);
await p.keyboard.press("e"); await sleep(900);
ok("cabinet not blocked", !(await p.$('[data-testid="cab-blocked"]')));
await p.click('[data-testid="cab-pay"]');
await p.waitForFunction(() => /APE/.test(document.querySelector('[data-testid="pay-amount"]')?.textContent || ""), { timeout: 20000 });
await sleep(500);
const chips = await p.$$eval(".pay-chains button", (els) => els.map((e) => e.textContent.replace(/\s+/g, " ").trim()));
ok("exactly 4 pay options", chips.length === 4, JSON.stringify(chips));
ok("chip labels", JSON.stringify(chips) === JSON.stringify(["APE · APECHAIN", "ETH · ETHEREUM soon", "ETH · ROBINHOOD CHAIN soon", "ETH · BASE soon"]), JSON.stringify(chips));
const body = await p.evaluate(() => document.body.innerText);
ok("no USDC/USDT", !/USDC|USDT/.test(body));
ok("$0.25 / play shown", (await text('[data-testid="pay-usd"]')).includes("$0.25 / play"), await text('[data-testid="pay-usd"]'));
const panel = await p.$(".walk-sheet.pay");
await (panel || p).screenshot({ path: `${OUT}/03_insert_coin_panel.png` });
await p.screenshot({ path: `${OUT}/03b_insert_coin_full.png` });
// 3. preview payment credits the server ledger, play spends it on the server
await p.click('[data-testid="pay-confirm"]');
await sleep(3000);
const mid = await p.evaluate(async () => (await (await fetch("/api/gate/me", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json()).credits);
ok("preview purchase landed on the server ledger", mid === 1, String(mid));
await p.mouse.click(215, 634); await sleep(2500);
const me = await p.evaluate(async () => (await (await fetch("/api/gate/me", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json()));
ok("server ledger after buy + start = 0 credits", me.credits === 0, JSON.stringify({ credits: me.credits, canPlay: me.canPlay }));
await p.screenshot({ path: `${OUT}/04_after_pay_playing.png` });
ok("no page errors", errs.length === 0, errs.join(" | ").slice(0, 400));
await b.close();
