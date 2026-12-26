import assert from "node:assert/strict";
import test from "node:test";
import {
  advance,
  answer,
  authorizeContinue,
  buildRound,
  endRun,
  open,
  readCard,
  resumeContinue,
  shuffleSignals,
  signCard,
  startRun,
  twistFor,
  windowFor,
} from "./signal-core.mjs";

const T0 = 1_700_000_000_000;

function pub(body) {
  const copy = { ...body };
  delete copy.token;
  return JSON.stringify(copy);
}

test("start hides the seed and the future sequence", async () => {
  const { body } = (await startRun({ holder: true, aliens: 3, wallet: "0xA11E" }, T0));
  assert.equal(body.phase, "show");
  assert.equal(body.view.modality, "glow");
  assert.equal(pub(body).includes("seed"), false);
  assert.equal(pub(body).includes("shows"), false);
  assert.equal(pub(body).includes("answers"), false);
  const state = open(body.token);
  assert.equal(body.token.includes(state.seed), false);
  assert.equal(state.shows.length, 1);
});

test("each run gets its own seed", async () => {
  const a = open((await startRun({}, T0)).body.token);
  const b = open((await startRun({}, T0)).body.token);
  assert.notEqual(a.seed, b.seed);
  assert.notEqual(a.runId, b.runId);
});

test("a tampered token is rejected", async () => {
  const token = (await startRun({}, T0)).body.token;
  assert.throws(() => open(`${token.slice(0, -4)}aaaa`));
});

test("steps are dealt one at a time and the answer board is reshuffled", async () => {
  const started = (await startRun({}, T0)).body;
  const showNames = started.layout.map((tile) => tile.name).join("");
  const answering = (await advance(started.token, T0)).body;
  assert.equal(answering.phase, "answer");
  assert.equal(answering.view, null);
  const answerNames = answering.layout.map((tile) => tile.name).join("");
  assert.equal(answering.layout.some((tile) => "signal" in tile), false);
  let differed = showNames !== answerNames;
  if (!differed) {
    differed = started.layout.some((tile, index) => tile.color !== answering.layout[index].color);
  }
  assert.equal(differed, true);
});

const NAMES = ["DRIFT", "MOSS", "HALO", "CORE"];

async function playCorrect(token, now) {
  let body = { token, phase: "show" };
  while (body.phase === "show") body = (await advance(body.token, now)).body;
  const hidden = open(body.token);
  const expected = hidden.answers[hidden.answerCursor];
  const choice = body.layout.find((tile) => tile.name === NAMES[expected]);
  return { body, choice };
}

async function stepCorrect(body, now) {
  let current = body;
  while (current.phase === "show") current = (await advance(current.token, now)).body;
  const hidden = open(current.token);
  const expected = hidden.answers[hidden.answerCursor];
  const choice = current.layout.find((tile) => tile.name === NAMES[expected]);
  return (await answer(current.token, choice.slot, now + 400)).body;
}

test("early beats are glow-only and sound arrives later with no glyph", async () => {
  assert.equal(buildRound("early", 2).shows.every((step) => step.modality === "glow"), true);
  assert.equal(buildRound("early", 4).shows.every((step) => step.modality === "glow"), true);
  let body = (await startRun({}, T0)).body;
  let now = T0;
  const jitter = [380, 520, 440, 610, 360, 490, 430, 560, 400];
  let tap = 0;
  while (body.round < 7 && body.phase !== "done") {
    while (body.phase === "show") body = (await advance(body.token, now)).body;
    const hidden = open(body.token);
    const expected = hidden.answers[hidden.answerCursor];
    const choice = body.layout.find((tile) => tile.name === NAMES[expected]);
    const latency = jitter[tap % jitter.length];
    tap += 1;
    body = (await answer(body.token, choice.slot, hidden.expectAt + latency)).body;
    now = hidden.expectAt + latency;
  }
  assert.notEqual(body.phase, "done");
  while (body.phase === "show") {
    if (body.view?.modality === "sound") break;
    body = (await advance(body.token, now)).body;
  }
  assert.equal(body.round, 7);
  assert.equal(body.view.modality, "sound");
  assert.equal(body.view.bits, undefined);
  assert.equal(typeof body.view.freq, "number");
  assert.match(body.callout || "", /Sound only/);
});

test("a wrong tile spends a shield and a robotic rhythm is still flagged", async () => {
  const started = (await startRun({ wallet: "0xB07A" }, T0)).body;
  const answering = (await advance(started.token, T0)).body;
  const state = open(started.token);
  const name = NAMES[state.shows[0].signal];
  const wrong = answering.layout.find((tile) => tile.name !== name);
  const bruised = (await answer(answering.token, wrong.slot, T0 + 400)).body;
  assert.notEqual(bruised.phase, "done");
  assert.equal(bruised.lives, 2);
  assert.equal(bruised.lifeLost, true);
  assert.ok(bruised.score > 0);

  let token = (await startRun({}, T0)).body.token;
  let now = T0;
  let flagged = false;
  for (let guard = 0; guard < 30 && !flagged; guard += 1) {
    let body = open(token).phase === "show" ? (await advance(token, now)).body : null;
    if (!body) body = { token, phase: "answer", layout: open(token).publicLayout };
    while (body.phase === "show") body = (await advance(body.token, now)).body;
    if (body.phase !== "answer") break;
    const hidden = open(body.token);
    const expected = hidden.answers[hidden.answerCursor];
    const choice = body.layout.find((tile) => tile.name === NAMES[expected]);
    now += 300;
    body = (await answer(body.token, choice.slot, now)).body;
    if (body.phase === "done") {
      flagged = body.result.flagged;
      assert.equal(body.result.tickets, 0);
      assert.equal(body.result.outcome, "unstable");
      break;
    }
    token = body.token;
  }
  assert.equal(flagged, true);
});

test("sub-human latency and the dev force flag award no tickets", async () => {
  const started = (await startRun({}, T0)).body;
  const answering = (await advance(started.token, T0)).body;
  const fast = (await answer(answering.token, 0, T0 + 20)).body;
  assert.equal(fast.result.flagged, true);
  assert.equal(fast.result.tickets, 0);

  const forced = (await startRun({ forceFlag: true }, T0)).body;
  const board = (await advance(forced.token, T0)).body;
  const ended = (await answer(board.token, 0, T0 + 500)).body;
  assert.equal(ended.result.outcome, "unstable");
});

test("twists arrive one at a time and rewind stays backward", async () => {
  assert.equal(twistFor(4), "ping");
  assert.equal(twistFor(10), "echo");
  assert.equal(twistFor(12), "drift");
  assert.equal(twistFor(14), "rewind");
  const round = buildRound("seed-echo", 10);
  assert.ok(round.shows.some((step) => step.kind === "echo"));
  assert.equal(round.answers.length, round.shows.filter((step) => step.kind === "signal").length);
  const rewind = buildRound("seed-back", 14);
  const forward = rewind.shows.filter((step) => step.kind === "signal").map((step) => step.signal);
  assert.deepEqual(rewind.answers, [...forward].reverse());
});

test("a fast human rhythm is not flagged and a late correct tap is CLOSE", async () => {
  const human = [180, 210, 160, 240, 190, 220];
  let body = (await startRun({}, T0)).body;
  let now = T0;
  for (const latency of human) {
    while (body.phase === "show") body = (await advance(body.token, now)).body;
    const hidden = open(body.token);
    const expected = hidden.answers[hidden.answerCursor];
    const choice = body.layout.find((tile) => tile.name === NAMES[expected]);
    const opened = hidden.expectAt;
    body = (await answer(body.token, choice.slot, opened + latency)).body;
    assert.notEqual(body.phase, "done");
    assert.notEqual(body.result?.flagged, true);
    now = opened + latency;
  }
  assert.ok(body.score > 40);
  assert.equal(body.grade === "PERFECT" || body.grade === "GREAT" || body.grade === "GOOD", true);

  const started = (await startRun({}, T0)).body;
  const board = (await advance(started.token, T0)).body;
  const hidden = open(board.token);
  const expected = hidden.answers[0];
  const choice = board.layout.find((tile) => tile.name === NAMES[expected]);
  const late = (await answer(board.token, choice.slot, T0 + board.windowMs + 500)).body;
  assert.equal(late.close, true);
  assert.equal(late.grade, "CLOSE");
  assert.equal(late.lives, 3);
  assert.ok(late.score > 40);
});

test("signed cards reject forged scores", async () => {
  const card = { runId: "abc", score: 100, tickets: 1, outcome: "win" };
  const id = signCard(card);
  assert.equal(readCard(id).score, 100);
  const [payload] = id.split(".");
  assert.equal(readCard(`${payload}.aaaa`), null);
  const forged = signCard({ ...card, score: 9999 });
  assert.notEqual(forged, id);
  assert.equal(readCard(forged).score, 9999);
});

test("the opening window is 2.5s and later rounds tighten", async () => {
  assert.equal(windowFor(1), 2500);
  assert.equal(windowFor(4), 2500);
  assert.ok(windowFor(8) < windowFor(4));
  assert.ok(windowFor(14) >= 1500);
});

test("three missed shields offer a paid continue, and ending stays above zero", async () => {
  let body = (await startRun({}, T0)).body;
  body = (await advance(body.token, T0)).body;
  // score once first: a run that ends at 0 points goes straight to the result (no paid continue)
  while (body.phase === "show") body = (await advance(body.token, T0)).body;
  {
    const hidden = open(body.token);
    const right = body.layout.find((tile) => tile.name === NAMES[hidden.answers[hidden.answerCursor]]);
    body = (await answer(body.token, right.slot, T0 + 400)).body;
  }
  for (let i = 0; i < 3; i += 1) {
    while (body.phase === "show") body = (await advance(body.token, T0)).body;
    const hidden = open(body.token);
    const expected = hidden.answers[hidden.answerCursor];
    const wrong = body.layout.find((tile) => tile.name !== NAMES[expected]);
    body = (await answer(body.token, wrong.slot, T0 + 400)).body;
  }
  assert.equal(body.phase, "continue");
  assert.equal(body.lives, 0);
  const unpaid = (await resumeContinue(body.token, T0));
  assert.equal(unpaid.status, 402);
  const forged = (await authorizeContinue(body.token, "forged-offer", T0));
  assert.equal(forged.status, 400);
  const before = body.score;
  const paid = (await authorizeContinue(body.token, body.continueOffer, T0));
  assert.equal(paid.status, 200);
  assert.equal((await resumeContinue(body.token, T0)).status, 402);
  const resumed = (await resumeContinue(paid.body.token, T0));
  assert.equal(resumed.status, 200);
  assert.equal(resumed.body.phase, "show");
  assert.equal(resumed.body.lives, 3);
  assert.equal(resumed.body.score, before);
  assert.equal(resumed.body.signals, 1);
  assert.equal(resumed.body.continues, 1);
  const ended = (await endRun(resumed.body.token, T0)).body;
  assert.equal(ended.phase, "done");
  assert.ok(ended.result.score > 0);
  assert.equal(ended.result.tickets, 0);
  assert.equal(ended.result.outcome, "played");
  assert.equal(ended.result.continues, 1);
});

test("random human taps earn about zero tickets and a skilled run still tiers", async () => {
  function mulberry32(seed) {
    let a = seed;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  let zeros = 0;
  const runs = 1000;
  for (let i = 0; i < runs; i += 1) {
    const rng = mulberry32(1000 + i);
    let body = (await startRun({ holder: true, aliens: 10 }, 1_800_000_000_000 + i)).body;
    let guard = 0;
    while (body.phase !== "done" && guard < 400) {
      guard += 1;
      if (body.phase === "continue") {
        body = (await endRun(body.token, 1_800_000_000_000 + i)).body;
        continue;
      }
      const hidden = open(body.token);
      if (body.phase === "show") {
        body = (await advance(body.token, hidden.expectAt)).body;
        continue;
      }
      const latency = 350 + Math.floor(rng() * 451);
      const slot = Math.floor(rng() * body.layout.length);
      body = (await answer(body.token, slot, hidden.expectAt + latency)).body;
    }
    assert.equal(body.phase, "done");
    if (body.result.tickets === 0) zeros += 1;
  }
  assert.ok(zeros >= 990, `expected >= 990 zero-ticket runs, got ${zeros}`);

  let skilled = (await startRun({ holder: true, aliens: 3 }, T0)).body;
  let taps = 0;
  while (skilled.phase !== "done" && taps < 10) {
    while (skilled.phase === "show") skilled = (await advance(skilled.token, open(skilled.token).expectAt)).body;
    const hidden = open(skilled.token);
    const expected = hidden.answers[hidden.answerCursor];
    const choice = skilled.layout.find((tile) => tile.name === NAMES[expected]);
    const latency = 320 + (taps % 5) * 45;
    skilled = (await answer(skilled.token, choice.slot, hidden.expectAt + latency)).body;
    taps += 1;
  }
  assert.ok((skilled.signals || 0) >= 8, `skilled signals ${skilled.signals}`);
  for (let miss = 0; miss < 3 && skilled.phase !== "done" && skilled.phase !== "continue"; miss += 1) {
    while (skilled.phase === "show") skilled = (await advance(skilled.token, open(skilled.token).expectAt)).body;
    const hidden = open(skilled.token);
    const expected = hidden.answers[hidden.answerCursor];
    const wrong = skilled.layout.find((tile) => tile.name !== NAMES[expected]);
    skilled = (await answer(skilled.token, wrong.slot, hidden.expectAt + 500)).body;
  }
  if (skilled.phase === "continue") skilled = (await endRun(skilled.token, T0)).body;
  assert.equal(skilled.phase, "done");
  assert.ok(skilled.result.tickets >= 1, `skilled tickets ${skilled.result.tickets}`);
  assert.equal(skilled.result.outcome, "played");

  const started = (await startRun({}, T0)).body;
  const board = (await advance(started.token, T0)).body;
  const hidden = open(board.token);
  const expected = hidden.answers[0];
  const wrong = board.layout.find((tile) => tile.name !== NAMES[expected]);
  const lateWrong = (await answer(board.token, wrong.slot, T0 + board.windowMs + 500)).body;
  assert.notEqual(lateWrong.grade, "CLOSE");
  assert.equal(lateWrong.lifeLost, true);
  assert.equal(lateWrong.signals || 0, 0);
});

let tapN = 0;
async function playPerfect(body, now) {
  while (body.phase === "show") body = (await advance(body.token, now)).body;
  const hidden = open(body.token);
  const expected = hidden.answers[hidden.answerCursor];
  const choice = body.layout.find((tile) => tile.name === NAMES[expected]);
  tapN += 1;
  const latency = 180 + (tapN % 5) * 37;
  return (await answer(body.token, choice.slot, hidden.expectAt + latency)).body;
}

test("golden beats add bonus points only when the tile is correct", async () => {
  let body = (await startRun({}, T0)).body;
  let goldenHit = null;
  for (let i = 0; i < 6 && !goldenHit && body.phase !== "done"; i += 1) {
    body = (await playPerfect(body, T0 + i * 1000));
    if (body.golden) goldenHit = body;
  }
  assert.ok(goldenHit);
  assert.equal(goldenHit.pointsAdded, 150 + 80);
  assert.equal(goldenHit.grade, "PERFECT");

  let miss = (await startRun({}, T0 + 50)).body;
  for (let i = 0; i < 3; i += 1) miss = (await playPerfect(miss, T0 + 50));
  while (miss.phase === "show") miss = (await advance(miss.token, T0 + 50)).body;
  const hidden = open(miss.token);
  const expected = hidden.answers[hidden.answerCursor];
  const wrong = miss.layout.find((tile) => tile.name !== NAMES[expected]);
  const before = miss.signals;
  const missed = (await answer(miss.token, wrong.slot, hidden.expectAt + 220)).body;
  assert.equal(missed.lifeLost, true);
  assert.equal(missed.signals, before);
  assert.notEqual(missed.grade, "PERFECT");
});

test("SIGNAL SURGE doubles four beats once combo hits 10", async () => {
  let body = (await startRun({}, T0)).body;
  const doubled = [];
  for (let i = 0; i < 16 && doubled.length < 4 && body.phase !== "done" && body.phase !== "continue"; i += 1) {
    body = (await playPerfect(body, T0 + i * 1000));
    if (body.fever) doubled.push(body.pointsAdded);
  }
  assert.equal(doubled.length, 4);
  assert.equal(doubled[0], 600);
  assert.ok(doubled.every((points) => points >= 600));
  body = (await playPerfect(body, T0 + 20_000));
  assert.equal(body.fever, false);
  assert.ok([300, 360, 380].includes(body.pointsAdded), `post-surge points ${body.pointsAdded}`);
});

test("a transmission wave scores only on a correct decode and the mission bonus skips tickets", async () => {
  let body = (await startRun({}, T0)).body;
  let transmission = null;
  for (let i = 0; i < 8 && body.phase !== "done"; i += 1) {
    while (body.phase === "show") {
      if (body.view?.transmission) transmission = body.view;
      body = (await advance(body.token, T0)).body;
    }
    body = (await playPerfect({ ...body, phase: "answer" }, T0 + i * 1000));
    if (body.transmission) break;
  }
  assert.equal(transmission?.transmission, true);
  assert.equal(body.transmission, true);
  assert.equal(body.pointsAdded, 150 + 60);
  const finished = (await endRun(body.token, T0)).body;
  assert.equal(finished.result.missionBonus, 50);
  assert.equal(finished.result.perfects, 5);
  assert.equal(finished.result.tickets, 0);
  assert.equal(finished.result.signals, 5);
});

test("a flagged run cannot continue", async () => {
  const started = (await startRun({ forceFlag: true }, T0)).body;
  const board = (await advance(started.token, T0)).body;
  const flagged = (await answer(board.token, 0, T0 + 200)).body;
  assert.equal(flagged.phase, "done");
  assert.equal(flagged.result.outcome, "unstable");
  assert.equal(flagged.result.tickets, 0);
  assert.equal((await resumeContinue(board.token, T0)).status, 403);
});

test("shuffles move glyphs between show and answer", async () => {
  const seed = "layout-seed";
  const show = shuffleSignals(seed, 3, "show").map((tile) => tile.name).join("-");
  const answerLayout = shuffleSignals(seed, 3, "answer").map((tile) => tile.name).join("-");
  assert.notEqual(show, answerLayout);
});

test("a run that ends at 0 points never offers a paid continue", async () => {
  let body = (await startRun({}, T0)).body;
  body = (await advance(body.token, T0)).body;
  for (let i = 0; i < 3; i += 1) {
    while (body.phase === "show") body = (await advance(body.token, T0)).body;
    const hidden = open(body.token);
    const wrong = body.layout.find((tile) => tile.name !== NAMES[hidden.answers[hidden.answerCursor]]);
    body = (await answer(body.token, wrong.slot, T0 + 400)).body;
  }
  assert.equal(body.phase, "done");
  assert.equal(body.continueOffer, undefined);
});
