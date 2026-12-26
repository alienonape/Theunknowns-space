// PREVIEW ONLY "Pretend player" (Nov 12 2026): one-tap test player, 404 on production, never on boards or prize holds.
import test from "node:test";
import assert from "node:assert/strict";
import { dispatchSignal } from "./routes.mjs";
import { _useMemoryStore, putJSON } from "./admin-store.mjs";
import { _resetMemMarks } from "./run-store.mjs";
import { _setBoardCommand, persistHold, recordGameScore } from "./board-core.mjs";
import { isTestPlayer, testKey } from "./test-player.mjs";
import { creditBalanceOf } from "./ledger-core.mjs";

const KEYS = ["VERCEL", "VERCEL_ENV", "PAY_MODE", "PRETEND_PAY"];
const withEnv = async (env, fn) => {
  const old = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
  try { return await fn(); } finally { for (const k of KEYS) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } }
};
const PREVIEW = { VERCEL: "1", VERCEL_ENV: "preview", PRETEND_PAY: "1" };
const PH = "unknowns-arcade-preview-alien-e91e.vercel.app";
const call = (pathname, host, body = {}, headers = {}) => dispatchSignal({ method: "POST", pathname, query: new URLSearchParams(), body, host, origin: `https://${host}`, headers });

test("pretend session route 404s on production env, live pay mode, theunknowns.space, or without PRETEND_PAY", async () => {
  _useMemoryStore(true); _resetMemMarks?.();
  await withEnv({ VERCEL: "1", VERCEL_ENV: "production", PAY_MODE: "live", PRETEND_PAY: "1" }, async () => assert.equal((await call("/api/gate/pretend", "theunknowns.space")).status, 404));
  await withEnv({ VERCEL: "1", VERCEL_ENV: "production" }, async () => assert.equal((await call("/api/gate/pretend", PH)).status, 404));
  await withEnv({ ...PREVIEW, PAY_MODE: "live" }, async () => assert.equal((await call("/api/gate/pretend", PH)).status, 404));
  await withEnv(PREVIEW, async () => assert.equal((await call("/api/gate/pretend", "www.theunknowns.space")).status, 404));
  await withEnv({ ...PREVIEW, PRETEND_PAY: undefined }, async () => assert.equal((await call("/api/gate/pretend", PH)).status, 404));
  // rewritten path too
  await withEnv({ VERCEL: "1", VERCEL_ENV: "production" }, async () => assert.equal((await call("/api/arcade/gate-pretend", "theunknowns.space")).status, 404));
});

test("preview: one tap gives a playable test player (fake wallet + fake X, marked test, seed coins)", async () => {
  _useMemoryStore(true); _resetMemMarks?.();
  await withEnv(PREVIEW, async () => {
    const r = await call("/api/gate/pretend", PH, {}, { "x-forwarded-for": "10.9.9.1" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.wallet, /^0x7e57[0-9a-f]{36}$/);
    assert.ok(r.body.session);
    assert.equal(r.body.test, true);
    assert.equal(r.body.canPlay, true, JSON.stringify(r.body.blockers));
    assert.equal(r.body.x.status, "verified");
    assert.match(r.body.x.username, /^pretend_/);
    assert.equal(await creditBalanceOf(r.body.wallet), 3);
    assert.equal(await isTestPlayer(r.body.wallet), true);
    const me = await dispatchSignal({ method: "POST", pathname: "/api/gate/me", query: new URLSearchParams(), body: {}, host: PH, origin: `https://${PH}`, headers: { authorization: `Bearer ${r.body.session}` } });
    assert.equal(me.status, 200);
    assert.equal(me.body.canPlay, true);
  });
});

test("test players never reach a board or a prize hold; the marker means nothing on production", async () => {
  _useMemoryStore(true); _resetMemMarks?.();
  const calls = [];
  _setBoardCommand(async (c) => { calls.push(c); return 1; });
  try {
    const w = "0x7e57" + "a".repeat(36);
    await putJSON(testKey(w), { test: true, username: "pretend_aaaa", at: 1 });
    await withEnv(PREVIEW, async () => {
      assert.equal((await recordGameScore({ game: "floor", wallet: w, score: 99 })).reason, "test-player");
      assert.equal((await persistHold({ runId: "r1", game: "floor", wallet: w, score: 9, tickets: 9 })).reason, "test-player");
      assert.equal(calls.length, 0);
    });
    await withEnv({ VERCEL: "1", VERCEL_ENV: "production", PAY_MODE: "live" }, async () => assert.equal(await isTestPlayer(w), false));
    // a real-looking wallet without the marker is never a test player
    await withEnv(PREVIEW, async () => assert.equal(await isTestPlayer("0x7e57" + "b".repeat(36)), false));
  } finally { _setBoardCommand(null); }
});

// Bug Nov 12 2026 6:50 PM PT: a pretend player's ticket run that ranked top 3 on the preview Floor made /api/arcade/end
// answer 400 ("Signal unstable"): persistHold refused the test player and applyRunToBoard treated that as a store outage.
test("pretend player's prize-eligible ticket run settles cleanly (no hold, no board, no error)", async () => {
  _useMemoryStore(true); _resetMemMarks?.();
  const calls = [];
  _setBoardCommand(async (c) => { calls.push(c); return c[0] === "ZSCORE" ? null : c[0] === "ZREVRANGE" || c[0] === "ZRANGE" ? [] : 1; });
  try {
    const w = "0x7e57" + "c".repeat(36);
    await putJSON(testKey(w), { test: true, username: "pretend_cccc", at: 1 });
    await withEnv(PREVIEW, async () => {
      const { applyRunToBoard, isPrizeEligibleOnFloor } = await import("./board-core.mjs");
      assert.equal(await isPrizeEligibleOnFloor({ tickets: 5, earned: 1, wallet: w }), false);
      const writes = await applyRunToBoard({ game: "stack", wallet: w, score: 1265, runId: "r5", flagged: false, pendingReview: true, allTimeTickets: 5, alien: false, username: "pretend_cccc" });
      assert.equal(writes.held, false);
      assert.equal(writes.game.wrote, false);
      assert.equal(writes.floor.wrote, false);
      assert.ok(!calls.some((c) => ["ZADD", "SET", "SADD"].includes(c[0])), JSON.stringify(calls));
    });
  } finally { _setBoardCommand(null); }
});
