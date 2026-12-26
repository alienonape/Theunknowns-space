/* Instant Continue (Nov 11 2026): one tap spends 1 coin from the server ledger; a double tap pays once; 0 coins → 402
   "credits" (client opens quick buy) and the same offer can be paid after the buy. The die response carries only a coarse
   0..3 heat level, never the line. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { open as openToken } from "./signal-core.mjs";
import { arcadeStart, arcadeDie, arcadeContinuePay, arcadeContinue } from "./arcade-core.mjs";
import { anyRun } from "../../shared/skill-bots.mjs";
import { _useMemoryStore } from "./admin-store.mjs";
import { _resetMemMarks } from "./run-store.mjs";
import { creditBalanceOf, ledgerCredit } from "./ledger-core.mjs";

const T0 = 1_700_000_000_000;
const ms = (tick) => Math.ceil((tick * 1000) / 60);
let n = 0;
const wallet = () => "0x" + (++n).toString(16).padStart(4, "0") + "c".repeat(36);

async function dieOnce(game, w) {
  const s = await arcadeStart({ game, wallet: w, paid: true }, T0);
  const run = anyRun(game, openToken(s.body.token).seed, "strong", 3, { maxTicks: 60 * 600, continues: 1 });
  const d = run.deaths[0];
  const pre = run.inputs.filter((it) => it[0] < d);
  const die = await arcadeDie({ token: s.body.token, inputs: pre, endTick: d }, T0 + ms(d) + 150);
  assert.equal(die.status, 200, JSON.stringify(die.body));
  return { die, d };
}

test("instant Continue: 1 coin per tap, double tap pays once, coarse heat only", async () => {
  _resetMemMarks();
  _useMemoryStore(true);
  const w = wallet();
  await ledgerCredit(w, 1, { ref: "pay:coin1" });
  const { die, d } = await dieOnce("stack", w);
  assert.ok([0, 1, 2, 3].includes(die.body.heat), `heat ${die.body.heat}`);
  for (const k of ["line", "tiers", "nextTier", "target"]) assert.equal(die.body[k], undefined);
  const at = T0 + ms(d) + 600;
  const body = { token: die.body.token, offerId: die.body.continueOffer, useCredit: true };
  const [a, b] = await Promise.all([arcadeContinuePay(body, at, { sessionWallet: w }), arcadeContinuePay(body, at, { sessionWallet: w })]);
  const ok = [a, b].filter((r) => r.status === 200);
  assert.equal(ok.length, 1, `${a.status}/${b.status}`);
  assert.equal(ok[0].body.credits, 0);
  assert.equal(await creditBalanceOf(w), 0);
  const res = await arcadeContinue({ token: ok[0].body.token }, at + 200);
  assert.equal(res.status, 200);
});

test("instant Continue with 0 coins: 402 credits, then the same offer pays after a quick buy", async () => {
  _resetMemMarks();
  _useMemoryStore(true);
  const w = wallet();
  const { die, d } = await dieOnce("pilot", w);
  const at = T0 + ms(d) + 600;
  const body = { token: die.body.token, offerId: die.body.continueOffer, useCredit: true };
  const broke = await arcadeContinuePay(body, at, { sessionWallet: w });
  assert.equal(broke.status, 402);
  assert.equal(broke.body.reason, "credits");
  await ledgerCredit(w, 1, { ref: "pay:quickbuy" });
  const paid = await arcadeContinuePay(body, at + 3000, { sessionWallet: w });
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  assert.equal(await creditBalanceOf(w), 0);
  // someone else's session can't spend this run's Continue
  const other = await arcadeContinuePay(body, at + 3000, { sessionWallet: wallet() });
  assert.equal(other.status, 403);
});
