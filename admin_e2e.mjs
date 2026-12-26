// Headless /admin check. Uses a TEST key injected as a browser wallet (the real keymaster wallet can't sign here).
// Local run: server started with ADMIN_WALLETS=<test address>. Deployed run (DEPLOYED=1): only checks 403 + render.
import puppeteer from "puppeteer-core";
import { readFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";

const BASE = (process.argv[2] || "http://127.0.0.1:4751").replace(/\/$/, "");
const SHARE = process.argv[3] || "";
const DEPLOYED = !!process.env.DEPLOYED;
const OUT = "/workspace/unknowns_arcade_shots/admin" + (DEPLOYED ? "_deployed" : "");
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (name, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${name} ${extra}`); if (!cond) process.exitCode = 1; };

const mk = (privHex) => {
  const priv = privHex ? Buffer.from(privHex, "hex") : secp256k1.utils.randomPrivateKey();
  const address = "0x" + Buffer.from(keccak_256(secp256k1.getPublicKey(priv, false).slice(1)).slice(12)).toString("hex");
  const sign = (hexMsg) => {
    const m = Buffer.from(hexMsg.slice(2), "hex");
    const h = keccak_256(new Uint8Array([...new TextEncoder().encode(`\x19Ethereum Signed Message:\n${m.length}`), ...m]));
    const s = secp256k1.sign(h, priv);
    return "0x" + s.toCompactHex() + (27 + s.recovery).toString(16);
  };
  return { address, sign };
};
const admin = mk(DEPLOYED ? null : JSON.parse(readFileSync("/tmp/admin_testkey.json", "utf8")).priv);
const stranger = mk();

const b = await puppeteer.launch({ executablePath: "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox"] });
const errs = [];
async function pageWith(w, viewport) {
  const p = await b.newPage();
  await p.setViewport(viewport);
  p.on("pageerror", (e) => errs.push(String(e)));
  p.on("console", (m) => { if (m.type() === "error" && !/403|401/.test(m.text())) errs.push(m.text()); });
  await p.exposeFunction("__testSign", (hex) => w.sign(hex));
  await p.evaluateOnNewDocument((addr) => {
    window.ethereum = { request: async ({ method, params }) => {
      if (method === "eth_requestAccounts" || method === "eth_accounts") return [addr];
      if (method === "personal_sign") return window.__testSign(params[0]);
      throw new Error("unsupported " + method);
    } };
  }, w.address);
  if (SHARE) await p.goto(SHARE, { waitUntil: "domcontentloaded" });
  return p;
}
const desktop = { width: 1280, height: 900 };
const mobile = { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const txt = (p, sel) => p.$eval(sel, (e) => e.textContent || "").catch(() => "");

// 1. API without a session: 403
const pa = await pageWith(stranger, desktop);
await pa.goto(BASE + "/admin", { waitUntil: "networkidle2" });
const apiNoAuth = await pa.evaluate(async () => (await fetch("/api/admin/lists")).status);
ok("admin API without session → 403", apiNoAuth === 403, String(apiNoAuth));
const forged = await pa.evaluate(async () => (await fetch("/api/admin/topup", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer eyJ.fake" }, body: JSON.stringify({ address: "0x" + "1".repeat(40), credits: 5, reason: "x" }) })).status);
ok("forged session → 403", forged === 403, String(forged));
// 2. non-admin wallet signs → 403, stays on login
const html = await pa.content();
ok("no editor.alienonape.com link", !html.includes("editor.alienonape.com"));
ok("login offers Glyph + WalletConnect", !!(await pa.$('[data-testid="login-glyph"]')) && !!(await pa.$('[data-testid="login-wc"]')));
let loginStatus = 0;
pa.on("response", (r) => { if (r.url().includes("/api/admin/login")) loginStatus = r.status(); });
await pa.click('[data-testid="login-browser"]');
await pa.waitForSelector('[data-testid="admin-error"]', { timeout: 15000 });
ok("non-admin wallet login → 403", loginStatus === 403, `${loginStatus} "${await txt(pa, '[data-testid="admin-error"]')}"`);
ok("non-admin sees no dashboard", !(await pa.$('[data-testid="admin-lists"]')));
await pa.screenshot({ path: `${OUT}/01_nonadmin_denied.png` });

// mobile render of the login page
const pm = await pageWith(stranger, mobile);
await pm.goto(BASE + "/admin", { waitUntil: "networkidle2" });
const overflowLogin = await pm.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
ok("mobile login renders without horizontal overflow", overflowLogin <= 1 && !!(await pm.$('[data-testid="login-glyph"]')), `overflow=${overflowLogin}`);
await pm.screenshot({ path: `${OUT}/02_mobile_login.png` });

if (!DEPLOYED) {
  // 3. admin (test key in ADMIN_WALLETS) gets in
  const p = await pageWith(admin, desktop);
  await p.goto(BASE + "/admin", { waitUntil: "networkidle2" });
  await p.click('[data-testid="login-browser"]');
  await p.waitForSelector('[data-testid="admin-lists"]', { timeout: 15000 });
  ok("admin test wallet signs in", (await txt(p, '[data-testid="admin-actor"]')).startsWith(admin.address.slice(0, 6)));
  // create a collab list in the form
  const A1 = "0x" + "a1".repeat(20), A2 = "0x" + "a2".repeat(20);
  await p.type('[data-testid="list-name"]', "xyz-collab");
  await p.$eval('[data-testid="list-cap"]', (e) => (e.value = ""));
  await p.type('[data-testid="list-cap"]', "250");
  await p.type('[data-testid="list-csv"]', `${A1}\n${A2},7\nbad-line`);
  await p.click('[data-testid="list-save"]');
  await p.waitForFunction(() => /Saved xyz-collab/.test(document.querySelector('[data-testid="admin-note"]')?.textContent || ""), { timeout: 10000 });
  ok("collab list saved", (await txt(p, '[data-testid="admin-note"]')).includes("2 addresses, 12 credits, cap 250, 1 lines rejected"), await txt(p, '[data-testid="admin-note"]'));
  // top-up in the form
  await p.type('[data-testid="topup-address"]', A1);
  await p.type('[data-testid="topup-reason"]', "headless test");
  await p.click('[data-testid="topup-save"]');
  await p.waitForFunction(() => /Granted/.test(document.querySelector('[data-testid="admin-note"]')?.textContent || ""), { timeout: 10000 });
  // CLI top-up (assistant-cli) to the preview holder wallet
  const cli = execFileSync("node", ["scripts/admin.mjs", "topup", "--address", "0xA11E000000000000000000000000000000003339", "--credits", "3", "--reason", "cli backup test", "--url", BASE], { encoding: "utf8" });
  ok("CLI top-up ok", /"actor": "assistant-cli"/.test(cli));
  await p.reload({ waitUntil: "networkidle2" });
  await p.waitForSelector('[data-testid="admin-audit"]');
  await sleep(800);
  const audit = await txt(p, '[data-testid="admin-audit"]');
  ok("audit shows wallet login, list-create, topup", /login/.test(audit) && /list-create/.test(audit) && /topup.*headless test/.test(audit), "");
  ok("audit shows assistant-cli top-up", /assistant-cli\s*topup.*cli backup test/.test(audit));
  const lists = await txt(p, '[data-testid="admin-lists"]');
  ok("stats table lists holder (coming soon), xyz-collab, grants", /snapshot coming soon/.test(lists) && /xyz-collab/.test(lists) && /Owner grants/.test(lists));
  const seen = [];
  for (let i = 0; i < 2; i += 1) {
    const was = await p.$eval('[data-testid="toggle-xyz-collab"]', (e) => e.checked);
    await p.click('[data-testid="toggle-xyz-collab"]');
    await p.waitForFunction((w) => document.querySelector('[data-testid="toggle-xyz-collab"]')?.checked === w, { timeout: 10000 }, !was);
    seen.push(await txt(p, '[data-testid="admin-note"]'));
  }
  ok("toggle list off and on (server state reflected)", seen.some((t) => /turned off/.test(t)) && seen.some((t) => /turned on/.test(t)), seen.join(" | "));
  await sleep(1200);
  await p.screenshot({ path: `${OUT}/03_admin_dashboard.png`, fullPage: true });
  // mobile dashboard
  const p2 = await pageWith(admin, mobile);
  await p2.goto(BASE + "/admin", { waitUntil: "networkidle2" });
  await p2.click('[data-testid="login-browser"]');
  await p2.waitForSelector('[data-testid="admin-lists"]', { timeout: 15000 });
  await sleep(800);
  const ov = await p2.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  ok("mobile dashboard: no page-level horizontal overflow (tables scroll inside)", ov <= 1, `overflow=${ov}`);
  await p2.screenshot({ path: `${OUT}/04_mobile_dashboard.png`, fullPage: true });
}
console.log("errors", errs);
ok("no page errors", errs.length === 0);
await b.close();
