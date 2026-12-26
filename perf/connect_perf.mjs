// Wallet + X connect timing (tap -> ready). Views: Fold folded/unfolded (phone network throttle) + desktop.
import { chromium } from "/workspace/pwtest/node_modules/playwright/index.mjs";
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
const BASE = (process.env.BASE || "https://unknowns-arcade-preview-alien-e91e.vercel.app").replace(/\/$/, "");
const SHARE = process.env.SHARE ?? "REDACTED";
const RUNS = Number(process.env.RUNS || 2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", ignoreDefaultArgs: ["--disable-gpu"], args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const UA_M = "Mozilla/5.0 (Linux; Android 14; SM-F946B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Mobile Safari/537.36";
const VIEWS = {
  fold: { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: UA_M },
  foldopen: { viewport: { width: 884, height: 1004 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: UA_M.replace(" Mobile", "") },
  desktop: { viewport: { width: 1440, height: 900 } },
};
const hex = (u8) => Buffer.from(u8).toString("hex");
const key = () => { const pk = secp256k1.utils.randomPrivateKey(); return { pk, wallet: "0x" + hex(keccak_256(secp256k1.getPublicKey(pk, false).slice(1)).slice(12)) }; };
const signHex = (pk, h) => { const m = Buffer.from(h.slice(2), "hex"); const s = secp256k1.sign(keccak_256(Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${m.length}`), m])), pk); return "0x" + s.toCompactHex() + (27 + s.recovery).toString(16); };
async function ctxFor(view) {
  const ctx = await b.newContext({ ...VIEWS[view] });
  if (SHARE) { const p = await ctx.newPage(); await p.goto(`${BASE}/?_vercel_share=${SHARE}`, { waitUntil: "domcontentloaded" }); await p.close(); }
  return ctx;
}
async function throttle(page, view) {
  if (view === "desktop") return;
  const c = await page.context().newCDPSession(page);
  await c.send("Network.emulateNetworkConditions", { offline: false, latency: 120, downloadThroughput: (9 * 1024 * 1024) / 8, uploadThroughput: (3 * 1024 * 1024) / 8 });
}
async function open(page) {
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.waitForFunction(() => !!window.__setPanel, null, { timeout: 90000 });
  await sleep(5000); // user looks around / walks to the desk
}
const out = {};
const rec = (k, v) => { (out[k] ||= []).push(v); };
for (let run = 0; run < RUNS; run++) for (const view of Object.keys(VIEWS)) {
  // ---- MetaMask tap -> connected (desktop: injected wallet; phones: WalletConnect link to the MetaMask app ready)
  {
    const ctx = await ctxFor(view); const page = await ctx.newPage(); await throttle(page, view);
    const k = key();
    if (view === "desktop") {
      await page.exposeFunction("__sign", (h) => signHex(k.pk, h));
      await page.addInitScript((addr) => { window.ethereum = { isMetaMask: true, request: async ({ method, params }) => {
        if (method === "eth_requestAccounts" || method === "eth_accounts") return [addr];
        if (method === "personal_sign") return window.__sign(params[0]);
        if (method === "eth_chainId") return "0x816b";
        return null; } }; }, k.wallet);
    }
    await open(page);
    let t0 = Date.now();
    await page.evaluate(() => window.__setPanel("connect"));
    await page.waitForFunction(() => { const x = document.querySelector('[data-testid="connect-browser"]'); return x && !x.disabled; }, null, { timeout: 30000 });
    rec(`${view} connect sheet usable`, Date.now() - t0);
    t0 = Date.now();
    if (view === "desktop") {
      await page.click('[data-testid="connect-browser"]');
      await page.waitForFunction(() => !!localStorage.getItem("unknowns-play-session") && !document.querySelector('[data-testid="connect-browser"]'), null, { timeout: 30000 });
      rec(`${view} MetaMask tap -> signed in`, Date.now() - t0);
    } else {
      await page.tap('[data-testid="connect-browser"]');
      await page.waitForFunction(() => { const s = document.querySelector('[data-testid="connect-step"] .wc-open'); return s && !s.disabled && /Open MetaMask/.test(s.textContent || ""); }, null, { timeout: 60000 }).catch(() => rec(`${view} MetaMask TIMEOUT`, 1));
      rec(`${view} MetaMask tap -> MetaMask link ready`, Date.now() - t0);
    }
    await ctx.close();
  }
  // ---- X result -> shown as verified (result lands in another browser; this tab picks it up)
  {
    const ctx = await ctxFor(view); const page = await ctx.newPage(); await throttle(page, view);
    await open(page);
    const k = key();
    const n = await (await page.request.post(`${BASE}/api/gate/nonce`, { data: { wallet: k.wallet } })).json();
    const l = await (await page.request.post(`${BASE}/api/gate/login`, { data: { nonceToken: n.nonceToken, signature: signHex(k.pk, "0x" + Buffer.from(n.message).toString("hex")), turnstileToken: "XXXX.DUMMY.TOKEN.XXXX" } })).json();
    let flip = 0, meCalls = 0;
    await page.route("**/api/gate/x-status", async (route) => {
      if (!flip || Date.now() < flip) return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ state: "pending" }) });
      const r = await route.fetch(); // real server answer (expired), then patched to a verified X
      const j = await r.json().catch(() => ({}));
      const me = await (await page.request.post(`${BASE}/api/gate/me`, { data: {}, headers: { authorization: `Bearer ${l.session}` } })).json();
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...me, ...j, state: "ok", username: "perfprobe", x: { status: "verified", id: "1", username: "perfprobe" } }) });
    });
    await page.route("**/api/gate/me", async (route) => { meCalls++; const r = await route.fetch(); const j = await r.json().catch(() => ({})); if (flip && Date.now() >= flip) j.x = { status: "verified", id: "1", username: "perfprobe" }; return route.fulfill({ status: r.status(), contentType: "application/json", body: JSON.stringify(j) }); });
    await page.evaluate((s) => { localStorage.setItem("unknowns-play-session", s); localStorage.setItem("unknowns-x-pending", JSON.stringify({ state: "AAAAAAAAAAAAAAAAAAAAAAAA", exp: Date.now() + 600000 })); }, l.session);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => !!window.__setPanel, null, { timeout: 90000 });
    await sleep(3000 + Math.random() * 1000);
    flip = Date.now() + 10; const me0 = meCalls;
    await page.waitForFunction(() => /X connected as @perfprobe/.test(document.querySelector('[data-testid="x-note"]')?.textContent || ""), null, { timeout: 30000 });
    rec(`${view} X done -> verified on screen`, Date.now() - flip);
    rec(`${view} X extra gate/me calls`, meCalls - me0);
    await ctx.close();
  }
}
for (const [k, v] of Object.entries(out)) console.log(k.padEnd(44), v.join(" / "), " avg", Math.round(v.reduce((a, c) => a + c, 0) / v.length));
await b.close();
