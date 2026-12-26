process.env.GATE_MODE = "off"; // legacy mechanics under test; the play gate has its own suite (gate.test.mjs)
import assert from "node:assert/strict";
import { open as openToken } from "./signal-core.mjs";
const seedOf = (b) => openToken(b.token).seed;
import { describe, test } from "node:test";
import { dispatchSignal } from "./routes.mjs";
import { botRun } from "../../shared/arcade-bots.mjs";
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

const post = (pathname, body) => dispatchSignal({ method: "POST", pathname, query: new URLSearchParams(), body, host: "x", origin: "https://x" });

test("KV: replayed and forked arcade tokens are rejected", async () => {
  const restore = installRedis();
  try {
    const start = await post("/api/arcade/start", { game: "pilot" });
    assert.equal(start.status, 200);
    const run = botRun("pilot", seedOf(start.body), 60 * 3, { rngSeed: 2 });
    // pilot with this bot survives 3s; end it as a quit. Wait so the clock is not ahead.
    await new Promise((r) => setTimeout(r, Math.ceil((run.endTick * 1000) / 60) + 50));
    const end = await post("/api/arcade/end", { token: start.body.token, inputs: run.inputs, endTick: run.endTick });
    assert.equal(end.status, 200, JSON.stringify(end.body));
    const replay = await post("/api/arcade/end", { token: start.body.token, inputs: run.inputs, endTick: run.endTick });
    assert.equal(replay.status, 409);
  } finally {
    restore();
  }
});
