/* Regression: paid Continue in every game always runs on a fresh single-use quote.
   Two Continues in one run each get their own quote; a spent quote stays refused (anti-replay), and a double-submitted
   verify of one quote pays exactly once. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { arcadeStart, arcadeDie, arcadeContinuePay, arcadeContinue } from "./arcade-core.mjs";
import { open as openToken } from "./signal-core.mjs";
import { payQuote, payVerify } from "./pay-core.mjs";
import { PLAY_IDS } from "./arcade-rules.mjs";
import { anyRun } from "../../shared/skill-bots.mjs";
import { _resetMemMarks } from "./run-store.mjs";
import { _useMemoryStore } from "./admin-store.mjs";

const W = "0xa11e000000000000000000000000000000003339";
const T0 = 1_700_000_000_000;
const ms = (tick) => Math.ceil((tick * 1000) / 60);
const json = (o) => ({ json: async () => o });
const prices = async (url) => {
  const u = String(url);
  if (u.includes("coinbase")) return json({ data: { amount: "0.1" } });
  if (u.includes("coingecko")) return json({ apecoin: { usd: 0.1005 }, "usd-coin": { usd: 1 } });
  if (u.includes("kraken")) return json({ result: { APEUSD: { c: ["0.0998", "1"] } } });
  throw new Error("offline");
};
const quote = async (now) => {
  const q = await payQuote({ asset: "ape-apechain", credits: 1, wallet: W, purpose: "continue" }, { now, fetchImpl: prices });
  assert.equal(q.status, 200, JSON.stringify(q.body));
  return q.body.quoteToken;
};

for (const game of PLAY_IDS) {
  test(`${game}: two paid Continues in one run each use a fresh quote; spent quote refused; double tap pays once`, async () => {
    _resetMemMarks();
    _useMemoryStore(true);
    const s = await arcadeStart({ game, holder: true, aliens: 3, wallet: W }, T0);
    assert.equal(s.status, 200);
    const seed = openToken(s.body.token).seed;
    const run = anyRun(game, seed, "strong", 7, { maxTicks: 60 * 900, continues: 2 });
    assert.ok(run.deaths.length >= 2, "bot died twice");
    let token = s.body.token;
    let pause = 0;
    let firstQuote = "";
    for (const [i, d] of run.deaths.slice(0, 2).entries()) {
      const pre = run.inputs.filter((it) => it[0] < d);
      const tDie = T0 + ms(d) + pause + 150;
      const die = await arcadeDie({ token, inputs: pre, endTick: d }, tDie);
      assert.equal(die.status, 200, JSON.stringify(die.body));
      assert.equal(die.body.phase, "continue");
      const qt = await quote(tDie + 200);
      if (i === 0) firstQuote = qt;
      else {
        // re-using the quote spent on Continue #1 must stay refused (single use)
        const replay = await payVerify({ quoteToken: firstQuote, wallet: W, txHash: "preview" }, { now: tDie + 250 });
        assert.equal(replay.status, 409);
      }
      // double tap: the same quote sent twice at once pays exactly once
      const [a, b] = await Promise.all([
        payVerify({ quoteToken: qt, wallet: W, txHash: "preview" }, { now: tDie + 300 }),
        payVerify({ quoteToken: qt, wallet: W, txHash: "preview" }, { now: tDie + 300 }),
      ]);
      const oks = [a, b].filter((r) => r.status === 200);
      assert.equal(oks.length, 1, `exactly one verify succeeds (${a.status}/${b.status})`);
      const paid = await arcadeContinuePay({ token: die.body.token, offerId: die.body.continueOffer, receiptToken: oks[0].body.receiptToken }, tDie + 500);
      assert.equal(paid.status, 200, JSON.stringify(paid.body));
      pause += 1000;
      const resumed = await arcadeContinue({ token: paid.body.token }, T0 + ms(d) + pause);
      assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
      token = resumed.body.token;
    }
  });
}
