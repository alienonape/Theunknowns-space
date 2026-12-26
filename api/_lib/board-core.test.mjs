process.env.GATE_MODE = "off";
import test from "node:test";
import assert from "node:assert/strict";
import {
  _resetBoardCache,
  _setBoardCommand,
  allTimeTickets,
  applyRunToBoard,
  approveHold,
  boardLeaksWallet,
  boardRoute,
  BOARD_CACHE_MS,
  listHolds,
  publicName,
  readPublicBoard,
  recordGameScore,
  recordFloorTickets,
  persistHold,
  boardStoreRequired,
  migrateLegacyBests,
  backfillFloorFromEcon,
  maybeBackfillFloor,
  maybePublishHeldScores,
  publishHeldScores,
  rankOnLiveBoard,
  rankOnFloorTickets,
  isPrizeEligibleOnFloor,
  maybeBackfillFloorReached,
  backfillFloorReachedFromEcon,
  reachedAtFromEcon,
  compareFloorRows,
  _setEconReader,
  LEGACY_SCORE_CAPS,
} from "./board-core.mjs";
import { putJSON } from "./admin-store.mjs";
import { TICKETS_PER_PASS } from "./arcade-rules.mjs";

const W1 = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1";
const W2 = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2";
const W3 = "0xccccccccccccccccccccccccccccccccccccccc3";

function memRedis() {
  const z = new Map();
  const kv = new Map();
  const sets = new Map();
  const log = [];
  const cmd = async (args) => {
    const [op, key] = args;
    assert.ok(!String(key || "").startsWith("mr:"), "never mr:");
    if (typeof key === "string") assert.match(key, /^unknowns(-[a-z0-9]+)?:board:/);
    log.push(args.map(String));
    if (op === "ZADD") {
      const gt = args[2] === "GT";
      const score = Number(gt ? args[3] : args[2]);
      const member = String(gt ? args[4] : args[3]);
      if (!z.has(key)) z.set(key, new Map());
      const m = z.get(key);
      const prev = m.get(member);
      if (prev === undefined || !gt || score > prev) {
        m.set(member, score);
        return 1;
      }
      return 0;
    }
    if (op === "ZREVRANGE") {
      const m = z.get(key) || new Map();
      const arr = [...m.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
      const start = Number(args[2]);
      const stop = Number(args[3]);
      const slice = arr.slice(start, stop < 0 ? undefined : stop + 1);
      return args.includes("WITHSCORES") ? slice.flatMap(([k, s]) => [k, String(s)]) : slice.map(([k]) => k);
    }
    if (op === "ZSCORE") {
      const m = z.get(key) || new Map();
      const member = String(args[2]);
      return m.has(member) ? String(m.get(member)) : null;
    }
    if (op === "ZCOUNT") {
      const parse = (b, fb) => {
        if (b === "+inf" || b === "+Inf") return { v: Infinity, inc: true };
        if (b === "-inf" || b === "-Inf") return { v: -Infinity, inc: true };
        const raw = String(b ?? "");
        if (raw.startsWith("(")) return { v: Number(raw.slice(1)), inc: false };
        const n = Number(raw);
        return { v: Number.isFinite(n) ? n : fb, inc: true };
      };
      const min = parse(args[2], -Infinity);
      const max = parse(args[3], Infinity);
      const m = z.get(key) || new Map();
      let n = 0;
      for (const score of m.values()) {
        const geMin = min.inc ? score >= min.v : score > min.v;
        const leMax = max.inc ? score <= max.v : score < max.v;
        if (geMin && leMax) n += 1;
      }
      return n;
    }
    if (op === "GET") return kv.has(key) ? kv.get(key) : null;
    if (op === "SET") {
      if (args.includes("NX") && kv.has(key)) return null;
      kv.set(key, args[2]);
      return "OK";
    }
    if (op === "DEL") {
      const had = kv.has(key) || z.has(key) || sets.has(key);
      kv.delete(key);
      z.delete(key);
      sets.delete(key);
      return had ? 1 : 0;
    }
    if (op === "MGET") return args.slice(1).map((k) => (kv.has(k) ? kv.get(k) : null));
    if (op === "SADD") {
      if (!sets.has(key)) sets.set(key, new Set());
      sets.get(key).add(args[2]);
      return 1;
    }
    if (op === "SMEMBERS") return [...(sets.get(key) || [])];
    throw new Error(`unsupported ${op}`);
  };
  return { cmd, log, z, kv, sets };
}

const ops = (log) => log.map((a) => a[0]);

test("public names prefer a verified X handle and never a full wallet", () => {
  assert.equal(publicName({ username: "justchespie", wallet: W1 }), "justchespie");
  assert.equal(publicName({ username: "@JustChespie", wallet: W1 }), "JustChespie");
  const short = publicName({ username: "", wallet: W1 });
  assert.ok(short.startsWith("0x"));
  assert.ok(short.includes("…"));
  assert.ok(short.length < 16);
  assert.equal(/0x[0-9a-f]{40}/i.test(short), false);
});

test("all-time floor tickets are banked plus converted passes", () => {
  assert.equal(allTimeTickets({ banked: 3, passAt: [1, 2] }), 3 + TICKETS_PER_PASS * 2);
  assert.equal(allTimeTickets({ banked: 0, passAt: [] }), 0);
});

test("two wallets share one global board; flagged runs and non-bests stay off; no full addresses leak", async () => {
  const redis = memRedis();
  _setBoardCommand(redis.cmd);
  _resetBoardCache();
  process.env.UNKNOWNS_KEY_NS = "unknowns-test";
  await putJSON(`gate/bind/wallet/${W1}.json`, { xid: "1", username: "alice_x", at: 1 });

  const a = await recordGameScore({ game: "stack", wallet: W1, score: 400, username: "alice_x", alien: true });
  const b = await recordGameScore({ game: "stack", wallet: W2, score: 900 });
  const again = await recordGameScore({ game: "stack", wallet: W1, score: 350, username: "alice_x" });
  const flagged = await recordGameScore({ game: "stack", wallet: W3, score: 99999, flagged: true, username: "cheater" });
  assert.equal(a.wrote, true);
  assert.equal(b.wrote, true);
  assert.equal(again.wrote, false);
  assert.equal(again.reason, "not-best");
  assert.equal(flagged.wrote, false);
  assert.equal(flagged.reason, "flagged");

  _resetBoardCache();
  const board = await readPublicBoard("stack");
  assert.equal(board.rows.length, 2);
  assert.equal(board.rows[0].name, publicName({ wallet: W2 }));
  assert.equal(board.rows[0].score, 900);
  assert.equal(board.rows[1].name, "alice_x");
  assert.equal(board.rows[1].x, true);
  assert.equal(board.rows[1].alien, true);
  assert.equal(board.rows[1].score, 400);
  assert.equal(boardLeaksWallet(board), false);

  const route = await boardRoute();
  assert.equal(route.status, 200);
  assert.match(route.cacheControl, /max-age=0/);
  assert.match(route.cacheControl, /must-revalidate/);
  assert.match(route.headers["CDN-Cache-Control"], /max-age=5/);
  assert.match(route.headers["Vercel-CDN-Cache-Control"], /stale-while-revalidate=5/);
  assert.equal(boardLeaksWallet(route.body), false);
  assert.equal(route.body.tabs.stack.length, 2);

  delete process.env.UNKNOWNS_KEY_NS;
  _setBoardCommand(null);
});

test("floor board uses server tickets and write-on-new-best", async () => {
  const redis = memRedis();
  _setBoardCommand(redis.cmd);
  _resetBoardCache();
  process.env.UNKNOWNS_KEY_NS = "unknowns-test";
  await recordFloorTickets({ wallet: W1, tickets: 2, username: "alice_x" });
  await recordFloorTickets({ wallet: W1, tickets: 2, username: "alice_x" });
  await recordFloorTickets({ wallet: W1, tickets: 5, username: "alice_x" });
  await recordFloorTickets({ wallet: W2, tickets: 3 });
  _resetBoardCache();
  const floor = await readPublicBoard("floor");
  assert.equal(floor.rows[0].name, "alice_x");
  assert.equal(floor.rows[0].score, 5);
  assert.equal(floor.rows[1].score, 3);
  delete process.env.UNKNOWNS_KEY_NS;
  _setBoardCommand(null);
});

test("top-3 holds persist in KV for prize review and the verified score is still published", async () => {
  const redis = memRedis();
  _setBoardCommand(redis.cmd);
  _resetBoardCache();
  process.env.UNKNOWNS_KEY_NS = "unknowns-test";
  const t0 = Date.now();
  const applied = await applyRunToBoard({
    game: "orbit",
    wallet: W1,
    score: 5000,
    runId: "run-hold-1",
    flagged: false,
    pendingReview: true,
    allTimeTickets: 4,
    username: "alice_x",
    alien: true,
  });
  assert.equal(applied.held, true);
  assert.equal(applied.game.wrote, true);
  const holds = await listHolds();
  assert.equal(holds.length, 1);
  assert.equal(holds[0].runId, "run-hold-1");
  assert.equal(holds[0].status, "pending");
  assert.equal(holds[0].game, "floor");
  assert.equal(holds[0].kind, "floor-tickets");
  assert.equal(holds[0].tickets, 4);
  assert.equal(holds[0].score, 4);
  assert.equal(holds[0].sourceGame, "orbit");
  _resetBoardCache();
  const orbit = await readPublicBoard("orbit");
  assert.equal(orbit.rows.length, 1);
  assert.equal(orbit.rows[0].score, 5000);
  assert.equal(orbit.rows[0].name, "alice_x");
  assert.ok(orbit.updatedAt >= t0, "a published run must bump updatedAt");
  // floor tickets still land
  const floor = await readPublicBoard("floor");
  assert.equal(floor.rows.length, 1);
  assert.equal(floor.rows[0].score, 4);

  const ok = await approveHold("run-hold-1");
  assert.equal(ok.ok, true);
  _resetBoardCache();
  const after = await readPublicBoard("orbit");
  assert.equal(after.rows.length, 1);
  assert.equal(after.rows[0].score, 5000);
  assert.equal(after.rows[0].name, "alice_x");
  delete process.env.UNKNOWNS_KEY_NS;
  _setBoardCommand(null);
});

test("5s in-memory cache avoids a second Upstash read; new-best command counts stay bounded", async () => {
  const redis = memRedis();
  _setBoardCommand(redis.cmd);
  _resetBoardCache();
  process.env.UNKNOWNS_KEY_NS = "unknowns-test";

  redis.log.length = 0;
  await recordGameScore({ game: "pilot", wallet: W1, score: 40, username: "alice_x" });
  const writeOps = ops(redis.log);
  // 1 ZADD + 1 SET player + snapshot (tabs ZREVRANGE + MGET + SET pub)
  const zadd = writeOps.filter((o) => o === "ZADD").length;
  const zrev = writeOps.filter((o) => o === "ZREVRANGE").length;
  const mget = writeOps.filter((o) => o === "MGET").length;
  const sets = writeOps.filter((o) => o === "SET").length;
  assert.equal(zadd, 1);
  assert.ok(zrev >= 1 && zrev <= 12, `unexpected ZREVRANGE ${zrev}`);
  assert.equal(mget, 1);
  assert.ok(sets >= 2 && sets <= 3, `unexpected SET ${sets}`);
  const writeCount = redis.log.length;

  redis.log.length = 0;
  const miss = await recordGameScore({ game: "pilot", wallet: W1, score: 10, username: "alice_x" });
  assert.equal(miss.wrote, false);
  assert.deepEqual(ops(redis.log), ["ZADD"]);

  redis.log.length = 0;
  _resetBoardCache();
  await readPublicBoard();
  const coldRead = redis.log.length;
  assert.ok(coldRead === 1 || ops(redis.log)[0] === "GET", `cold read ${JSON.stringify(redis.log)}`);

  redis.log.length = 0;
  await readPublicBoard();
  await readPublicBoard("pilot");
  assert.equal(redis.log.length, 0, "warm cache must not hit Upstash");
  assert.ok(BOARD_CACHE_MS >= 4_000 && BOARD_CACHE_MS <= 10_000);

  console.log(JSON.stringify({
    measure: {
      writeOnNewBest: writeCount,
      writeNotABest: 1,
      visitCold: coldRead,
      visitWarm: 0,
    },
  }));

  delete process.env.UNKNOWNS_KEY_NS;
  _setBoardCommand(null);
});

test("production and preview refuse memory-only prize holds and scores when Upstash is down", async () => {
  _setBoardCommand(null);
  _resetBoardCache();
  const prev = process.env.VERCEL_ENV;
  const prevNs = process.env.UNKNOWNS_KEY_NS;
  delete process.env.UNKNOWNS_KEY_NS;
  try {
    process.env.VERCEL_ENV = "production";
    assert.equal(boardStoreRequired(), true);
    await assert.rejects(
      () => persistHold({ game: "stack", runId: "run-mem-1", wallet: W1, score: 9000 }),
      (e) => e && e.code === "BOARD_STORE_DOWN",
    );
    await assert.rejects(
      () => recordGameScore({ game: "stack", wallet: W1, score: 400, username: "alice_x" }),
      (e) => e && e.code === "BOARD_STORE_DOWN",
    );
    await assert.rejects(
      () => applyRunToBoard({ game: "stack", wallet: W1, score: 400, runId: "run-mem-2", flagged: false, pendingReview: true, allTimeTickets: 1 }),
      (e) => e && e.code === "BOARD_STORE_DOWN",
    );
    process.env.VERCEL_ENV = "preview";
    await assert.rejects(
      () => persistHold({ game: "orbit", runId: "run-mem-3", wallet: W1, score: 50 }),
      (e) => e && e.code === "BOARD_STORE_DOWN",
    );
  } finally {
    if (prev == null) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prev;
    if (prevNs == null) delete process.env.UNKNOWNS_KEY_NS;
    else process.env.UNKNOWNS_KEY_NS = prevNs;
  }
});

test("legacy localStorage bests migrate once per wallet, honor caps, mark legacy, and are never prize-held", async () => {
  const redis = memRedis();
  _setBoardCommand(redis.cmd);
  _resetBoardCache();
  process.env.UNKNOWNS_KEY_NS = "unknowns-test";
  const first = await migrateLegacyBests({
    wallet: W1,
    username: "alice_x",
    bests: { stack: 1397, pilot: 40, runner: 100, beam: 99_999, orbit: 0 },
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.already, false);
  const accepted = Object.fromEntries(first.body.accepted.map((r) => [r.game, r]));
  assert.equal(accepted.stack.wrote, true);
  assert.equal(accepted.pilot.wrote, true);
  assert.ok(first.body.rejected.some((r) => r.game === "runner" && r.reason === "game"));
  assert.ok(first.body.rejected.some((r) => r.game === "beam" && r.reason === "cap"));
  assert.ok(first.body.rejected.some((r) => r.game === "orbit" && r.reason === "zero"));
  assert.ok(!ops(redis.log).includes("SADD") || ![...redis.sets.keys()].some((k) => k.endsWith(":board:holds")));
  _resetBoardCache();
  const board = await readPublicBoard();
  const stack = board.tabs.stack;
  assert.equal(stack[0].name, "alice_x");
  assert.equal(stack[0].score, 1397);
  assert.equal(stack[0].legacy, true);
  assert.equal(boardLeaksWallet(board), false);

  const again = await migrateLegacyBests({ wallet: W1, username: "alice_x", bests: { stack: 5000 } });
  assert.equal(again.status, 200);
  assert.equal(again.body.already, true);
  _resetBoardCache();
  assert.equal((await readPublicBoard("stack")).rows[0].score, 1397);

  // a later verified (non-legacy) new best replaces the flag
  const verified = await recordGameScore({ game: "stack", wallet: W1, score: 2000, username: "alice_x", source: "run" });
  assert.equal(verified.wrote, true);
  _resetBoardCache();
  const row = (await readPublicBoard("stack")).rows[0];
  assert.equal(row.score, 2000);
  assert.equal(row.legacy, false);
  assert.ok(LEGACY_SCORE_CAPS.stack >= 1397);
});

test("floor backfill copies real all-time tickets onto the board and is one-shot", async () => {
  const redis = memRedis();
  _setBoardCommand(redis.cmd);
  _resetBoardCache();
  process.env.UNKNOWNS_KEY_NS = "unknowns-test";
  _setEconReader(async () => [
    { wallet: W1, econ: { banked: 3, passAt: [1] }, username: "alice_x" },
    { wallet: W2, econ: { banked: 0, passAt: [] } },
    { wallet: W3, econ: { banked: 7, passAt: [] }, username: "bob_x" },
  ]);
  const first = await backfillFloorFromEcon();
  assert.equal(first.ran, true);
  assert.equal(first.considered, 2);
  assert.equal(first.wrote, 2);
  _resetBoardCache();
  const floor = (await readPublicBoard("floor")).rows;
  assert.equal(floor.length, 2);
  assert.equal(floor[0].name, "alice_x");
  assert.equal(floor[0].score, 3 + TICKETS_PER_PASS);
  assert.equal(floor[1].name, "bob_x");
  assert.equal(floor[1].score, 7);
  assert.equal(boardLeaksWallet({ tabs: { floor } }), false);
  assert.ok(redis.log.every((a) => !String(a[1] || "").startsWith("mr:")));
  assert.ok(redis.log.every((a) => /^unknowns(-[a-z0-9]+)?:board:/.test(String(a[1] || ""))));

  const again = await backfillFloorFromEcon();
  assert.equal(again.ran, false);
  assert.equal(again.reason, "already");

  const skip = await maybeBackfillFloor();
  assert.equal(skip.reason === "already" || skip.reason === "not-vercel", true);
  _setEconReader(null);
});

test("a mid-rank stack score and a prize-tier score both publish; the prize-tier run stays held for review", async () => {
  const redis = memRedis();
  _setBoardCommand(redis.cmd);
  _resetBoardCache();
  process.env.UNKNOWNS_KEY_NS = "unknowns-test";
  // 855 is this morning's live justchespie run: rank 6 vs SAMPLE_BOARDS, must appear immediately
  const mid = await applyRunToBoard({
    game: "stack",
    wallet: W1,
    score: 855,
    runId: "run-855",
    flagged: false,
    pendingReview: false,
    allTimeTickets: 2,
    username: "justchespie",
    alien: true,
  });
  assert.equal(mid.game.wrote, true);
  assert.equal(mid.held, false);
  _resetBoardCache();
  const stack = (await readPublicBoard("stack")).rows;
  assert.equal(stack.length, 1);
  assert.equal(stack[0].name, "justchespie");
  assert.equal(stack[0].score, 855);
  assert.equal(boardLeaksWallet({ tabs: { stack } }), false);

  const top = await applyRunToBoard({
    game: "stack",
    wallet: W2,
    score: 5200,
    runId: "run-5200",
    flagged: false,
    pendingReview: true,
    allTimeTickets: 1,
    username: "prize_hold",
  });
  assert.equal(top.held, true);
  assert.equal(top.game.wrote, true);
  const holds = await listHolds();
  assert.equal(holds.some((h) => h.runId === "run-5200" && h.status === "pending"), true);
  _resetBoardCache();
  const after = (await readPublicBoard("stack")).rows;
  assert.equal(after.length, 2);
  assert.equal(after[0].score, 5200);
  assert.equal(after[0].name, "prize_hold");
  assert.equal(after[1].score, 855);
  assert.equal(boardLeaksWallet({ tabs: { stack: after } }), false);
});

test("existing pending holds are published onto the public board once, without approving the prize", async () => {
  const redis = memRedis();
  _setBoardCommand(redis.cmd);
  _resetBoardCache();
  process.env.UNKNOWNS_KEY_NS = "unknowns-test";
  process.env.VERCEL_ENV = "production";
  // simulate the pre-fix path: hold only, no public row
  await persistHold({ game: "pilot", wallet: W1, score: 615, runId: "run-pilot-615", status: "pending", alien: true, username: "justchespie", at: Date.now() });
  await persistHold({ game: "orbit", wallet: W1, score: 93, runId: "run-orbit-93", status: "pending", alien: true, username: "justchespie", at: Date.now() });
  _resetBoardCache();
  assert.equal((await readPublicBoard("pilot")).rows.length, 0);

  const first = await maybePublishHeldScores({ force: true });
  assert.equal(first.ran, true);
  assert.equal(first.wrote, 2);
  _resetBoardCache();
  const pilot = (await readPublicBoard("pilot")).rows;
  const orbit = (await readPublicBoard("orbit")).rows;
  assert.equal(pilot.length, 1);
  assert.equal(pilot[0].name, "justchespie");
  assert.equal(pilot[0].score, 615);
  assert.equal(orbit.length, 1);
  assert.equal(orbit[0].score, 93);
  const holds = await listHolds();
  assert.equal(holds.every((h) => h.status === "pending"), true, "recovery must not approve a prize hold");
  assert.equal(boardLeaksWallet({ tabs: { pilot, orbit } }), false);

  const again = await maybePublishHeldScores({ force: true });
  assert.equal(again.ran, false);
  assert.equal(again.reason, "already");
  delete process.env.VERCEL_ENV;
  delete process.env.UNKNOWNS_KEY_NS;
  _setBoardCommand(null);
});

test("prize rank uses the Floor ticket board, not per-game scores", async () => {
  const redis = memRedis();
  _setBoardCommand(redis.cmd);
  _resetBoardCache();
  process.env.UNKNOWNS_KEY_NS = "unknowns-test";
  const w4 = "0xddddddddddddddddddddddddddddddddddddddd4";
  const t0 = 1_700_000_000_000;

  // empty Floor: the first real ticket total is rank 1 and prize-eligible
  assert.equal(await rankOnFloorTickets(1, W1, t0), 1);
  assert.equal(await isPrizeEligibleOnFloor({ tickets: 1, flagged: false, wallet: W1, at: t0 }), true);
  assert.equal(await isPrizeEligibleOnFloor({ tickets: 1, flagged: true, wallet: W1, at: t0 }), false);
  assert.equal(await isPrizeEligibleOnFloor({ tickets: 0, flagged: false, wallet: W1, at: t0 }), false);
  // a huge per-game score with no tickets is not prize-eligible
  assert.equal(await isPrizeEligibleOnFloor({ tickets: 0, flagged: false, wallet: W1, at: t0 }), false);
  assert.equal(await rankOnLiveBoard("pilot", 4000, W1), 1);

  await recordFloorTickets({ wallet: W1, tickets: 5, username: "alice_x", at: t0 });
  await recordFloorTickets({ wallet: W2, tickets: 4, username: "bob_x", at: t0 + 1000 });
  await recordFloorTickets({ wallet: W3, tickets: 3, username: "cara_x", at: t0 + 2000 });

  // a 4th-place ticket total is not prize-eligible
  assert.equal(await rankOnFloorTickets(2, w4, t0 + 3000), 4);
  assert.equal(await isPrizeEligibleOnFloor({ tickets: 2, flagged: false, wallet: w4, at: t0 + 3000 }), false);

  // 4 tickets ties W2 but is later, so 3rd — still prize-eligible
  assert.equal(await rankOnFloorTickets(4, w4, t0 + 3000), 3);
  assert.equal(await isPrizeEligibleOnFloor({ tickets: 4, flagged: false, wallet: w4, at: t0 + 3000 }), true);
  // 5 tickets would sit 2nd (same total as W1, later reach)
  assert.equal(await rankOnFloorTickets(5, w4, t0 + 3000), 2);
  assert.equal(await isPrizeEligibleOnFloor({ tickets: 5, flagged: false, wallet: w4, at: t0 + 3000 }), true);

  // improving your own ticket total is ranked on the new total
  assert.equal(await rankOnFloorTickets(6, W3, t0 + 4000), 1);
  assert.equal(await isPrizeEligibleOnFloor({ tickets: 6, flagged: false, wallet: W3, at: t0 + 4000 }), true);

  // a worse or equal follow-up is not a new best and is not prize-eligible
  assert.equal(await isPrizeEligibleOnFloor({ tickets: 5, flagged: false, wallet: W1, at: t0 + 5000 }), false);
  assert.equal(await isPrizeEligibleOnFloor({ tickets: 4, flagged: false, wallet: W1, at: t0 + 5000 }), false);
  assert.equal(await rankOnFloorTickets(4, W1, t0 + 5000), 1);

  // ties go to whoever reached the count first
  const w5 = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee5";
  await recordFloorTickets({ wallet: w4, tickets: 5, username: "dee_x", at: t0 + 10_000 });
  assert.equal(await rankOnFloorTickets(5, w4, t0 + 10_000), 2, "same tickets, later reach is 2nd");
  assert.equal(await isPrizeEligibleOnFloor({ tickets: 5, flagged: false, wallet: w5, at: t0 + 20_000 }), true);
  assert.equal(await rankOnFloorTickets(5, w5, t0 + 20_000), 3);
  await recordFloorTickets({ wallet: w5, tickets: 5, username: "ed_x", at: t0 + 20_000 });
  const w6 = "0x6666666666666666666666666666666666666666";
  // W1@5 t0, w4@5 later, w5@5 later still; a 4th person reaching 5 is not eligible
  assert.equal(await rankOnFloorTickets(5, w6, t0 + 30_000), 4);
  assert.equal(await isPrizeEligibleOnFloor({ tickets: 5, flagged: false, wallet: w6, at: t0 + 30_000 }), false);

  // a high per-game score does not open a prize hold
  const noHold = await applyRunToBoard({
    game: "pilot",
    wallet: w6,
    score: 875,
    runId: "run-pilot-only",
    flagged: false,
    pendingReview: false,
    allTimeTickets: 0,
    username: "score_only",
  });
  assert.equal(noHold.held, false);
  assert.equal(noHold.game.wrote, true);
  assert.equal((await listHolds()).some((h) => h.runId === "run-pilot-only"), false);

  // Floor tab displays ties by first-reached, not wallet order
  _resetBoardCache();
  const floor = (await readPublicBoard("floor")).rows;
  const names = floor.map((r) => r.name);
  assert.deepEqual(names.slice(0, 2), ["alice_x", "dee_x"]);
  assert.equal(floor[0].score, 5);
  assert.equal(floor[1].score, 5);
  assert.ok(floor[0].rank === 1 && floor[1].rank === 2);

  delete process.env.UNKNOWNS_KEY_NS;
  _setBoardCommand(null);
});

test("floor reached-at backfill uses real ticket event times and does not invent them", async () => {
  const redis = memRedis();
  _setBoardCommand(redis.cmd);
  _resetBoardCache();
  process.env.UNKNOWNS_KEY_NS = "unknowns-test";
  const tEarly = 1_700_000_000_000;
  const tLate = tEarly + 60_000;
  // write floor totals without reached-at (legacy zset only)
  await redis.cmd(["ZADD", "unknowns-test:board:floor", "GT", "5", W1]);
  await redis.cmd(["ZADD", "unknowns-test:board:floor", "GT", "5", W2]);
  await redis.cmd(["SET", "unknowns-test:board:player:" + W1, JSON.stringify({ name: "alice_x", x: true })]);
  await redis.cmd(["SET", "unknowns-test:board:player:" + W2, JSON.stringify({ name: "bob_x", x: true })]);
  _setEconReader(async () => [
    { wallet: W1, econ: { banked: 0, passAt: [tEarly], earnedAt: [tEarly - 10, tEarly] } },
    { wallet: W2, econ: { banked: 0, passAt: [tLate], earnedAt: [tLate] } },
  ]);
  assert.equal(reachedAtFromEcon({ banked: 0, passAt: [tEarly], earnedAt: [tEarly] }, 5), tEarly);
  assert.equal(reachedAtFromEcon({ banked: 2, passAt: [], earnedAt: [tEarly] }, 5), null, "mismatched totals are not used");

  const r = await maybeBackfillFloorReached({ force: true });
  assert.equal(r.ran, true);
  assert.equal(r.wrote, 2);
  _resetBoardCache();
  const floor = (await readPublicBoard("floor")).rows;
  assert.equal(floor[0].name, "alice_x");
  assert.equal(floor[1].name, "bob_x");
  assert.equal(floor[0].score, 5);
  const again = await maybeBackfillFloorReached({ force: true });
  assert.equal(again.ran, false);
  assert.equal(again.reason, "already");
  delete process.env.UNKNOWNS_KEY_NS;
  _setEconReader(null);
  _setBoardCommand(null);
});

