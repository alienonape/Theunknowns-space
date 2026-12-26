process.env.GATE_MODE = "off";
import { test } from "node:test";
import assert from "node:assert/strict";
import { _useMemoryStore, putJSON } from "./admin-store.mjs";
import { _resetMemMarks } from "./run-store.mjs";
import { ledgerCredit, ledgerDebit } from "./ledger-core.mjs";
import { _resetPassNoBackfill, awardMintPass } from "./passes-core.mjs";
import { adminStats, countTickets, ptDay, _resetStatsCache } from "./stats-core.mjs";

const W = "0x" + "1".repeat(40), V = "0x" + "2".repeat(40);
const H1 = "0x" + "a".repeat(64), H2 = "0x" + "b".repeat(64), H3 = "0x" + "c".repeat(64);
const NOW = Date.UTC(2026, 10, 11, 23, 0, 0); // Nov 11 3 PM PT

test("admin stats come only from stored records; nothing invented", async () => {
  _useMemoryStore(true); _resetMemMarks(); _resetPassNoBackfill(); _resetStatsCache();
  // two verified payments: an old row (credits from the ledger) and a new row (credits + native amount on the row)
  await putJSON(`paytx/4663/${H1}.json`, { wallet: W, qid: "q1", purpose: "credits", asset: "eth-robinhood", at: NOW - 86_400_000 });
  await ledgerCredit(W, 4, { ref: `pay:4663:${H1}`, source: "purchase", now: NOW - 86_400_000 });
  await putJSON(`paytx/33139/${H2}.json`, { wallet: V, qid: "q2", purpose: "credits", asset: "ape-apechain", at: NOW, credits: 10, cents: 250, paidWei: "5000000000000000000" });
  await ledgerCredit(V, 10, { ref: `pay:33139:${H2}`, source: "purchase", now: NOW });
  // a lock row whose credit never landed: reported as unpriced, not guessed
  await putJSON(`paytx/1/${H3}.json`, { wallet: V, qid: "q3", purpose: "credits", asset: "eth-ethereum", at: NOW });
  // free credits: holder claim + top-up claim; one top-up issued
  await putJSON(`claims/alien-holders/${W}.json`, { wallet: W, address: W, credits: 3, at: NOW });
  await ledgerCredit(W, 3, { ref: "claim:r1", source: "claim", now: NOW });
  await putJSON(`claims/owner-grants/g1.json`, { wallet: V, address: V, credits: 2, at: NOW });
  await putJSON(`grants/${V}/g1.json`, { id: "g1", address: V, credits: 2, reason: "test", actor: "x", at: NOW });
  // plays: 3 starts, one refunded; 1 continue
  for (const r of ["a", "b", "c"]) await ledgerDebit(W, 1, { ref: `s:${r}`, reason: "play:stack", now: NOW });
  await ledgerCredit(W, 1, { ref: "refund:s:c", source: "refund", now: NOW });
  await ledgerDebit(W, 1, { ref: "cont:1", reason: "continue", now: NOW });
  // tickets: 2 banked + one Mint Pass from tickets (= 5)
  await putJSON(`econ/wallet/${W}.json`, { earnedAt: [], dry: 0, banked: 2, passAt: [] });
  await awardMintPass(W, { source: "tickets", now: NOW });
  await countTickets(3, NOW);

  const s = await adminStats({ now: NOW, fresh: true });
  assert.equal(s.revenue.payments, 2);
  assert.equal(s.revenue.credits, 14);
  assert.equal(s.revenue.usd, 3.5);
  assert.equal(s.revenue.unpricedPayments, 1);
  const ape = s.revenue.byAsset.find((a) => a.id === "ape-apechain");
  assert.deepEqual([ape.payments, ape.usd, ape.native], [1, 2.5, 5]);
  const rh = s.revenue.byAsset.find((a) => a.id === "eth-robinhood");
  assert.deepEqual([rh.payments, rh.usd, rh.native], [1, 1, null], "old rows have no native amount: shown as unknown, not 0");
  assert.equal(s.profit.available, false);
  assert.equal(s.credits.coinsBought, 14);
  assert.deepEqual(s.credits.freeByKind, { holders: 3, collab: 0, topups: 2, gifts: 0 });
  assert.deepEqual(s.credits.topupsIssued, { count: 1, credits: 2 });
  assert.equal(s.credits.spentOnPlays, 2);
  assert.equal(s.credits.paidRuns, 2);
  assert.equal(s.credits.continues, 1);
  assert.equal(s.tickets.allTime, 7);
  assert.equal(s.passes.granted, 1);
  assert.equal(s.passes.latestNo, 1);
  const today = s.daily.find((d) => d.day === ptDay(NOW));
  assert.equal(today.usd, 2.5);
  assert.equal(today.coinsBought, 10);
  assert.equal(today.freeCredits, 5);
  assert.equal(today.plays, 2);
  assert.equal(today.tickets, 3);
  assert.equal(today.passes, 1);
  const yday = s.daily.find((d) => d.day === ptDay(NOW - 86_400_000));
  assert.equal(yday.usd, 1);
  assert.equal(yday.tickets, null, "before the ticket counter started: unknown, not 0");
  assert.equal(s.daily.length, 7);
});
