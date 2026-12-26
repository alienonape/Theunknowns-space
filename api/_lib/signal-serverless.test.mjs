process.env.GATE_MODE = "off"; // legacy mechanics under test; the play gate has its own suite (gate.test.mjs)
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { dispatchSignal } from "./routes.mjs";

const T0 = 1_700_000_000_000;
const NAMES = ["DRIFT", "MOSS", "HALO", "CORE"];
let seq = 0;

async function fresh() {
  seq += 1;
  return import(new URL(`./signal-core.mjs?seq=${seq}`, import.meta.url).href);
}

function installRedis() {
  const data = new Map();
  const previous = globalThis.fetch;
  const saved = {
    url: process.env.UPSTASH_REDIS_REST_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN,
    kvUrl: process.env.KV_REST_API_URL,
    kvToken: process.env.KV_REST_API_TOKEN,
    vercel: process.env.VERCEL_ENV,
  };
  const url = "https://mock.upstash.test";
  process.env.UPSTASH_REDIS_REST_URL = url;
  process.env.UPSTASH_REDIS_REST_TOKEN = "test-token";
  delete process.env.KV_REST_API_URL;
  delete process.env.KV_REST_API_TOKEN;
  delete process.env.VERCEL_ENV;
  globalThis.fetch = async (input, init) => {
    if (String(input) !== url) return previous(input, init);
    const args = JSON.parse(init.body);
    if (args[0] === "GET") {
      return Response.json({ result: data.has(args[1]) ? data.get(args[1]) : null });
    }
    if (args[0] === "EVAL") {
      const key = args[3];
      const payKey = args[4];
      const expected = String(args[5]);
      const next = String(args[6]);
      const pay = String(args[7] || "");
      const cur = data.has(key) ? data.get(key) : null;
      if (cur == null) {
        if (expected !== "0") return Response.json({ result: 0 });
      } else if (cur !== expected) {
        return Response.json({ result: 0 });
      }
      data.set(key, next);
      if (pay.startsWith("set:")) data.set(payKey, pay.slice(4));
      else if (pay === "clear") data.delete(payKey);
      return Response.json({ result: 1 });
    }
    return Response.json({ error: "unsupported" }, { status: 400 });
  };
  return () => {
    globalThis.fetch = previous;
    restoreEnv(saved);
  };
}

function restoreEnv(saved) {
  for (const [key, value] of [
    ["UPSTASH_REDIS_REST_URL", saved.url],
    ["UPSTASH_REDIS_REST_TOKEN", saved.token],
    ["KV_REST_API_URL", saved.kvUrl],
    ["KV_REST_API_TOKEN", saved.kvToken],
    ["VERCEL_ENV", saved.vercel],
  ]) {
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
}

function clearStoreEnv() {
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.KV_REST_API_URL;
  delete process.env.KV_REST_API_TOKEN;
  delete process.env.VERCEL_ENV;
}

describe("serverless run store", { concurrency: 1 }, () => {
  test("production without KV fails closed", async () => {
    clearStoreEnv();
    process.env.VERCEL_ENV = "production";
    try {
      const mod = await fresh();
      await assert.rejects(() => mod.startRun({}, T0), /KV_REST_API_URL/);
      const routed = await dispatchSignal({
        method: "POST",
        pathname: "/api/signal/start",
        query: new URLSearchParams(),
        body: {},
        host: "theunknowns.space",
        origin: "https://theunknowns.space",
      });
      assert.equal(routed.status, 503);
      assert.match(routed.body.error, /KV_REST_API_URL/);
    } finally {
      delete process.env.VERCEL_ENV;
    }
  });

  test("fresh instances without KV play through continue and keep the same beat", async () => {
    clearStoreEnv();
    const started = (await (await fresh()).startRun({}, T0)).body;
    const first = await (await fresh()).advance(started.token, T0);
    const replay = await (await fresh()).advance(started.token, T0);
    assert.equal(first.status, 200);
    assert.equal(
      first.body.layout.map((tile) => `${tile.name}:${tile.color}`).join("|"),
      replay.body.layout.map((tile) => `${tile.name}:${tile.color}`).join("|"),
    );

    let body = first.body;
    let scored = false; // score once first: a 0-point run goes straight to the result (no paid continue)
    for (let guard = 0; guard < 16 && body.phase !== "continue"; guard += 1) {
      const mod = await fresh();
      if (body.phase === "show") {
        body = (await mod.advance(body.token, T0 + guard)).body;
        continue;
      }
      const state = mod.open(body.token);
      const expected = state.answers[state.answerCursor];
      const pick = body.layout.find((tile) => (scored ? tile.name !== NAMES[expected] : tile.name === NAMES[expected]));
      scored = true;
      body = (await mod.answer(body.token, pick.slot, T0 + 400 + guard)).body;
    }
    assert.equal(body.phase, "continue");
    const paid = await (await fresh()).authorizeContinue(body.token, body.continueOffer, T0);
    const resumed = await (await fresh()).resumeContinue(paid.body.token, T0);
    assert.equal(resumed.status, 200);
    assert.equal(resumed.body.resumed, true);
    assert.equal(resumed.body.lives, 3);
    const ended = await (await fresh()).endRun(resumed.body.token, T0);
    assert.equal(ended.body.phase, "done");

    const sealed = (await fresh()).open(paid.body.token);
    const tampered = { ...sealed, bound: { ...sealed.bound, tampered: { slot: 9, outcome: "forged" } } };
    const api = await fresh();
    assert.throws(() => api.open(api.seal(tampered)));
  });

  test("fresh instances with KV finish continue and reject a rewind", async () => {
    const restore = installRedis();
    try {
      let body = (await (await fresh()).startRun({}, T0)).body;
      const startToken = body.token;
      let scored = false; // score once first: a 0-point run goes straight to the result
      for (let guard = 0; guard < 16 && body.phase !== "continue"; guard += 1) {
        const mod = await fresh();
        if (body.phase === "show") {
          body = (await mod.advance(body.token, T0 + guard)).body;
          continue;
        }
        const state = mod.open(body.token);
        const expected = state.answers[state.answerCursor];
        const pick = body.layout.find((tile) => (scored ? tile.name !== NAMES[expected] : tile.name === NAMES[expected]));
        scored = true;
        body = (await mod.answer(body.token, pick.slot, T0 + 420 + guard)).body;
      }
      assert.equal(body.phase, "continue");
      const score = body.score;
      const signals = body.signals;
      const paid = await (await fresh()).authorizeContinue(body.token, body.continueOffer, T0);
      assert.equal(paid.status, 200);
      const again = await fresh();
      await assert.rejects(() => again.resumeContinue(body.token, T0), /stale token/);
      const resumed = await (await fresh()).resumeContinue(paid.body.token, T0);
      assert.equal(resumed.status, 200);
      assert.equal(resumed.body.lives, 3);
      assert.equal(resumed.body.score, score);
      assert.equal(resumed.body.signals, signals);
      assert.equal(resumed.body.continues, 1);
      const ended = await (await fresh()).endRun(resumed.body.token, T0);
      assert.equal(ended.body.result.outcome, "played");
      assert.equal(ended.body.result.continues, 1);
      const rewinder = await fresh();
      await assert.rejects(() => rewinder.advance(startToken, T0), /stale token/);
      const replay = await fresh();
      await assert.rejects(() => replay.resumeContinue(paid.body.token, T0), /stale token/);
    } finally {
      restore();
    }
  });
});
