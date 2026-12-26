import { test } from "node:test";
import assert from "node:assert/strict";
import { GATE } from "../../shared/gate-config.mjs";
import { rateLimit } from "./ratelimit.mjs";

test("credit-bounded actions are limited in instance memory: still 429 after the wallet max", async () => {
  delete process.env.RATE_LIMITS;
  const now = 1_800_000_000_000;
  for (const action of ["quote", "start", "score", "continue", "pay", "check"]) {
    const [max] = GATE.rateLimits[action].wallet;
    const who = { wallet: `0x${action.padEnd(40, "0").replace(/[^0-9a-f]/g, "1").slice(0, 40)}` };
    for (let i = 0; i < max; i += 1) assert.equal(await rateLimit(action, who, now), null, `${action} #${i + 1}`);
    const r = await rateLimit(action, who, now);
    assert.equal(r?.status, 429, action);
    // a new window starts fresh
    assert.equal(await rateLimit(action, who, now + GATE.rateLimits[action].wallet[1] * 1000 + 1), null, action);
  }
});
