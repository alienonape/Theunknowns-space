// PREVIEW ONLY pretend purchases (Nov 12 2026): impossible on production by env, PAY_MODE and hostname, server-side.
import test from "node:test";
import assert from "node:assert/strict";
import { payConfig, payVerify, pretendAllowed, signBlob } from "./pay-core.mjs";
import { dispatchSignal } from "./routes.mjs";
import { _useMemoryStore } from "./admin-store.mjs";
import { _resetMemMarks } from "./run-store.mjs";

const KEYS = ["VERCEL", "VERCEL_ENV", "PAY_MODE", "PRETEND_PAY"];
const withEnv = async (env, fn) => {
  const old = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
  try { return await fn(); } finally { for (const k of KEYS) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } }
};
const PREVIEW = { VERCEL: "1", VERCEL_ENV: "preview", PRETEND_PAY: "1" };
const W = "0x" + "1".repeat(40);
const quote = (n = 0) => signBlob("quote", { qid: "q" + Date.now() + n + Math.random(), wallet: W, asset: "ape-apechain", credits: 5, cents: 125, purpose: "credits", issuedAt: Date.now(), expiresAt: Date.now() + 60_000 });

test("pretendAllowed: only the Preview env with PRETEND_PAY=1 on a non-production host (or local dev)", async () => {
  await withEnv(PREVIEW, () => assert.equal(pretendAllowed("unknowns-arcade-preview-alien-e91e.vercel.app"), true));
  await withEnv({ ...PREVIEW, VERCEL_ENV: "production" }, () => assert.equal(pretendAllowed("unknowns-arcade-preview-alien-e91e.vercel.app"), false));
  await withEnv({ ...PREVIEW, PAY_MODE: "live" }, () => assert.equal(pretendAllowed("x.vercel.app"), false));
  for (const h of ["theunknowns.space", "www.theunknowns.space", "THEUNKNOWNS.SPACE:443"]) await withEnv(PREVIEW, () => assert.equal(pretendAllowed(h), false, h));
  await withEnv({ ...PREVIEW, PRETEND_PAY: undefined }, () => assert.equal(pretendAllowed("x.vercel.app"), false));
  await withEnv({ ...PREVIEW, PRETEND_PAY: "true" }, () => assert.equal(pretendAllowed("x.vercel.app"), false));
  await withEnv({ VERCEL: "1", VERCEL_ENV: "development", PRETEND_PAY: "1" }, () => assert.equal(pretendAllowed("x.vercel.app"), false));
  await withEnv({ VERCEL_ENV: "production", PRETEND_PAY: "1" }, () => assert.equal(pretendAllowed(""), false));
  await withEnv({}, () => assert.equal(pretendAllowed("127.0.0.1:4811"), true));
  await withEnv({}, () => assert.equal(pretendAllowed("theunknowns.space"), false));
});

test("payConfig tells the browser pretend:false on production, true only on the guarded preview", async () => {
  await withEnv({ VERCEL: "1", VERCEL_ENV: "production", PAY_MODE: "live", PRETEND_PAY: "1" }, () => assert.equal(payConfig("theunknowns.space").body.pretend, false));
  await withEnv(PREVIEW, () => assert.equal(payConfig("unknowns-arcade-preview-alien-e91e.vercel.app").body.pretend, true));
  await withEnv(PREVIEW, () => assert.equal(payConfig("theunknowns.space").body.pretend, false));
});

test("payVerify: the pretend tx credits only where allowed", async () => {
  _useMemoryStore(true);
  _resetMemMarks?.();
  await withEnv({ VERCEL: "1", VERCEL_ENV: "production", PRETEND_PAY: "1" }, async () => {
    const r = await payVerify({ quoteToken: quote(1), wallet: W, txHash: "preview" }, { host: "theunknowns.space" });
    assert.equal(r.status, 402);
    const r2 = await payVerify({ quoteToken: quote(2), wallet: W, txHash: "preview" }); // no host passed: env alone refuses
    assert.equal(r2.status, 402);
  });
  await withEnv(PREVIEW, async () => {
    assert.equal((await payVerify({ quoteToken: quote(3), wallet: W, txHash: "preview" }, { host: "theunknowns.space" })).status, 402);
    const ok = await payVerify({ quoteToken: quote(4), wallet: W, txHash: "preview" }, { host: "unknowns-arcade-preview-alien-e91e.vercel.app" });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.preview, true);
    assert.equal(ok.body.credits, 5);
  });
  await withEnv({ ...PREVIEW, PRETEND_PAY: undefined }, async () => {
    assert.equal((await payVerify({ quoteToken: quote(5), wallet: W, txHash: "preview" }, { host: "x.vercel.app" })).status, 402);
  });
});

test("routes: /api/pay/config and /api/pay/pretend-zero are closed on production", async () => {
  await withEnv({ VERCEL: "1", VERCEL_ENV: "production", PAY_MODE: "live", PRETEND_PAY: "1" }, async () => {
    const c = await dispatchSignal({ method: "GET", pathname: "/api/pay/config", query: new URLSearchParams(), body: null, host: "theunknowns.space", origin: "https://theunknowns.space", headers: {} });
    assert.equal(c.body.pretend, false);
    const z = await dispatchSignal({ method: "POST", pathname: "/api/pay/pretend-zero", query: new URLSearchParams(), body: { wallet: W }, host: "theunknowns.space", origin: "https://theunknowns.space", headers: {} });
    assert.equal(z.status, 404);
    const v = await dispatchSignal({ method: "POST", pathname: "/api/pay/pretend-zero", query: new URLSearchParams(), body: { wallet: W }, host: "unknowns-signal-preview-x.vercel.app", origin: "https://x", headers: {} });
    assert.equal(v.status, 404, "production env refuses even on a vercel.app host");
  });
  await withEnv({ ...PREVIEW }, async () => {
    const z = await dispatchSignal({ method: "POST", pathname: "/api/pay/pretend-zero", query: new URLSearchParams(), body: { wallet: W }, host: "theunknowns.space", origin: "https://theunknowns.space", headers: {} });
    assert.equal(z.status, 404, "preview env refuses on the production host");
  });
});
