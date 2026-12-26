import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { assertStoreReady, casRun, readEpoch, readPayment } from "./run-store.mjs";

const SECRET = process.env.RUN_TOKEN_SECRET || "dev-unknowns-signal-not-for-production";
export const CONTINUE_MS = 10_000;

export const SIGNALS = [
  { name: "DRIFT", bits: "1000001000001000001000001", freq: 329.63 },
  { name: "MOSS", bits: "0010000100111110010000100", freq: 392 },
  { name: "HALO", bits: "0111010001100011000101110", freq: 493.88 },
  { name: "CORE", bits: "1111110001101011000111111", freq: 587.33 },
];

export const ECHO_BITS = "1000101010001000101010001";
const COLORS = ["#ff148c", "#1f9d64", "#ffd2e6", "#7dffc3", "#ffd24a", "#c9b6ff"];
const SAMPLE_SCORES = [1840, 1220, 990, 860, 640, 410];
/** Choice reaction under this is not a human tap. Fast players land around 150–250ms. */
const SUBHUMAN_MS = 90;
const NET_GRACE_MS = 400;
const CLOSE_MS = 520;
export const LIVES_MAX = 3;
const SCORE_FLOOR = 40;

function secretKey() {
  return createHmac("sha256", "unknowns-run-key").update(SECRET).digest();
}

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function b64urlDecode(text) {
  const pad = text.length % 4 === 0 ? "" : "=".repeat(4 - (text.length % 4));
  return Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/") + pad, "base64");
}

export function rand(seed, n) {
  const buf = createHmac("sha256", String(seed)).update(String(n)).digest();
  return buf.readUInt32BE(0) / 4294967296;
}

export function twistFor(round) {
  if (round >= 14) return "rewind";
  if (round >= 12) return "drift";
  if (round >= 10) return "echo";
  return "ping";
}

export function phaseLabel(round) {
  const twist = twistFor(round);
  if (twist === "rewind") return "Rewind";
  if (twist === "echo") return "Echo";
  if (twist === "drift") return "Drift";
  return "Ping";
}

export function windowFor(round) {
  if (round <= 4) return 2500;
  return Math.max(1500, 2500 - (round - 4) * 110);
}

export function roundLength(round) {
  if (round <= 4) return 1;
  if (round <= 9) return 2;
  if (round <= 13) return 3;
  return Math.min(6, 4);
}

function modalityFor(round, index, length) {
  if (round < 5) return "glow";
  if (round < 7) return index === length - 1 ? "shape" : "glow";
  if (round === 7) return index === length - 1 ? "sound" : "glow";
  if (index === length - 1) return "sound";
  if (index === 0 && round >= 8) return "shape";
  return "glow";
}

export function gradeFor(latency) {
  if (latency <= 450) return "PERFECT";
  if (latency <= 900) return "GREAT";
  return "GOOD";
}

function gradePoints(grade) {
  if (grade === "PERFECT") return 100;
  if (grade === "GREAT") return 70;
  return 45;
}

export function comboMultiplier(streak) {
  if (streak >= 10) return 3;
  if (streak >= 6) return 2;
  if (streak >= 3) return 1.5;
  return 1;
}

const TICKET_GATES = [
  { tickets: 1, signals: 6, points: 250 },
  { tickets: 2, signals: 8, points: 450 },
  { tickets: 3, signals: 10, points: 700 },
  { tickets: 4, signals: 13, points: 1000 },
  { tickets: 5, signals: 16, points: 1400 },
];

export function baseTicketsFor(correctPoints, signals) {
  let earned = 0;
  for (const gate of TICKET_GATES) {
    if (signals >= gate.signals && correctPoints >= gate.points) earned = gate.tickets;
  }
  return earned;
}

export function nextTicketGap(correctPoints, signals) {
  const earned = baseTicketsFor(correctPoints, signals);
  const next = TICKET_GATES[earned];
  if (!next) return { gap: 0, signalsGap: 0, top: true, next: null, line: "Top ticket tier." };
  const gap = Math.max(0, next.points - correctPoints);
  const signalsGap = Math.max(0, next.signals - signals);
  const line = signalsGap > 0 ? `${signalsGap} signals to +1 ticket` : `${gap} pts to +1 ticket`;
  return { gap, signalsGap, top: false, next: next.points, line };
}

function baseTickets(correctPoints, signals) {
  return baseTicketsFor(correctPoints, signals ?? 0);
}

/** Holder ticket bonus removed (Nov 10 2026): never approved. */
function holderBonus() {
  return 0;
}

export function rankFor(score) {
  return SAMPLE_SCORES.filter((value) => value > score).length + 1;
}

export function shuffleSignals(seed, round, salt) {
  const idx = [0, 1, 2, 3];
  for (let i = idx.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand(seed, `${salt}:${round}:${i}`) * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  return idx.map((signal, slot) => ({
    slot,
    signal,
    name: SIGNALS[signal].name,
    bits: SIGNALS[signal].bits,
    freq: SIGNALS[signal].freq,
    color: COLORS[Math.floor(rand(seed, `${salt}:c:${round}:${slot}`) * COLORS.length)],
  }));
}

export function buildRound(seed, round) {
  const length = roundLength(round);
  const forward = [];
  for (let i = 0; i < length; i += 1) {
    forward.push(Math.floor(rand(seed, round * 100 + i) * SIGNALS.length));
  }
  const shows = [];
  for (let i = 0; i < length; i += 1) {
    const modality = modalityFor(round, i, length);
    shows.push({ kind: "signal", signal: forward[i], modality });
  }
  if (round >= 10) {
    const at = Math.min(shows.length, 1 + Math.floor(rand(seed, 900 + round) * shows.length));
    shows.splice(at, 0, { kind: "echo" });
  }
  if ([4, 6, 9, 11].includes(round)) {
    const last = [...shows].reverse().find((step) => step.kind === "signal");
    if (last) last.golden = true;
  }
  const answers = twistFor(round) === "rewind" ? [...forward].reverse() : forward.slice();
  if ([4, 8, 12, 16].includes(round)) {
    const signal = Math.floor(rand(seed, `tx:${round}`) * SIGNALS.length);
    shows.push({ kind: "signal", signal, modality: "glow", transmission: true });
    answers.push(signal);
  }
  return { shows, answers, showCursor: 0, answerCursor: 0 };
}

function robotic(latencies) {
  if (latencies.length < 6) return false;
  const mean = latencies.reduce((sum, value) => sum + value, 0) / latencies.length;
  const variance = latencies.reduce((sum, value) => sum + (value - mean) ** 2, 0) / latencies.length;
  return Math.sqrt(variance) < 12 && mean < 450;
}

function hmacHex(value) {
  return createHmac("sha256", SECRET).update(String(value)).digest("hex");
}

function chainMac(state) {
  return hmacHex(JSON.stringify({
    runId: state.runId,
    step: state.step || 0,
    prevId: state.prevId || "",
    prevMac: state.prevMac || "",
    ledger: state.ledger || [],
    bound: state.bound || {},
  }));
}

function assertChain(state) {
  if (!state?.tokenId || state.tokenId !== chainMac(state)) throw new Error("bad chain");
  if ((state.prevMac || "") !== hmacHex(state.prevId || "genesis")) throw new Error("bad chain");
}

function stale() {
  const err = new Error("stale token");
  err.code = "STALE";
  return err;
}

function boundError() {
  const err = new Error("answer already bound");
  err.code = "BOUND";
  return err;
}

function bindAnswer(state, slot, outcome) {
  const key = `s${state.step || 0}`;
  const prior = state.bound?.[key];
  if (prior) throw boundError();
  state.bound = { ...(state.bound || {}), [key]: { slot: Number(slot), outcome } };
}

export async function commit(state, action = "step") {
  const mode = assertStoreReady();
  const expected = Number(state.epoch) || 0;
  const next = expected + 1;
  let pay = "";
  if (typeof action === "string" && action.startsWith("pay:")) pay = `set:${action.slice(4)}`;
  if (action === "resume") pay = "clear";
  if (mode === "kv") {
    const ok = await casRun(state.runId, expected, next, pay);
    if (!ok) throw stale();
  }
  const prevTokenId = state.tokenId || "";
  state.epoch = next;
  state.step = next;
  state.prevId = prevTokenId;
  state.prevMac = hmacHex(prevTokenId || "genesis");
  state.ledger = [...(state.ledger || []), { step: next, action }];
  state.tokenId = chainMac(state);
}

export async function openFresh(token) {
  const state = open(token);
  assertChain(state);
  const mode = assertStoreReady();
  if (mode === "kv") {
    const current = await readEpoch(state.runId);
    if (current !== Number(state.epoch)) throw stale();
  }
  return state;
}

export function seal(state) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secretKey(), iv);
  const enc = Buffer.concat([cipher.update(JSON.stringify(state), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const body = Buffer.concat([iv, tag, enc]);
  const mac = createHmac("sha256", SECRET).update(body).digest();
  return `${b64url(body)}.${b64url(mac)}`;
}

export function open(token) {
  const [bodyPart, macPart] = String(token || "").split(".");
  if (!bodyPart || !macPart) throw new Error("bad token");
  const body = b64urlDecode(bodyPart);
  const mac = b64urlDecode(macPart);
  const expect = createHmac("sha256", SECRET).update(body).digest();
  if (mac.length !== expect.length || !timingSafeEqual(mac, expect)) throw new Error("bad mac");
  const iv = body.subarray(0, 12);
  const tag = body.subarray(12, 28);
  const enc = body.subarray(28);
  const decipher = createDecipheriv("aes-256-gcm", secretKey(), iv);
  decipher.setAuthTag(tag);
  const json = Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
  const state = JSON.parse(json);
  if (state && typeof state === "object" && state.runId && state.tokenId) assertChain(state);
  return state;
}

function showCallout(state, step) {
  if (step?.transmission && !state.seenTransmission) {
    state.seenTransmission = true;
    return "Transmission. Last glyph of this phase. It still has to be right.";
  }
  if (step?.kind === "echo" && !state.seenEcho) {
    state.seenEcho = true;
    return "Echo. Let the cracked flash pass.";
  }
  if (step?.modality === "shape" && !state.seenShape) {
    state.seenShape = true;
    return "Shape only. No tone. Trust the picture.";
  }
  if (step?.modality === "sound" && !state.seenSound) {
    state.seenSound = true;
    return "Sound only. No picture. Trust the tone.";
  }
  if (state.round === 12 && state.showCursor === 0 && !state.seenDrift) {
    state.seenDrift = true;
    return "Drift. The tiles wander. Follow the glyph.";
  }
  if (state.round === 14 && state.showCursor === 0 && !state.seenRewind) {
    state.seenRewind = true;
    return "Rewind. Answer these beats backward.";
  }
  return null;
}

function presentShow(state) {
  const step = state.shows[state.showCursor];
  const early = state.round <= 4;
  if (!step || step.kind === "echo") {
    return { modality: "echo", bits: ECHO_BITS, name: "ECHO", durationMs: 640, callout: showCallout(state, step) };
  }
  const sig = SIGNALS[step.signal];
  let callout = showCallout(state, step);
  if (step.golden && !state.seenGolden) {
    state.seenGolden = true;
    callout = "Golden signal. Bonus points, still has to be right.";
  }
  const transmission = Boolean(step.transmission);
  if (step.modality === "sound") {
    return { modality: "sound", freq: sig.freq, durationMs: early ? 800 : 640, callout, golden: Boolean(step.golden), transmission };
  }
  if (step.modality === "shape") {
    return {
      modality: "shape",
      bits: sig.bits,
      name: sig.name,
      durationMs: early ? 800 : 680,
      callout,
      golden: Boolean(step.golden),
      transmission,
    };
  }
  return {
    modality: "glow",
    bits: sig.bits,
    name: sig.name,
    freq: sig.freq,
    color: step.golden ? "#ffd24a" : transmission ? "#c9b6ff" : COLORS[Math.floor(rand(state.seed, `glow:${state.round}:${state.showCursor}`) * COLORS.length)],
    durationMs: early ? 780 : 560,
    callout,
    golden: Boolean(step.golden),
    transmission,
  };
}

function stripLayout(layout) {
  return (layout || []).map((tile) => ({
    slot: tile.slot,
    name: tile.name,
    bits: tile.bits,
    freq: tile.freq,
    color: tile.color,
  }));
}

function scoreOf(state) {
  return SCORE_FLOOR + state.points;
}

export function signCard(card) {
  const payload = b64url(Buffer.from(JSON.stringify(card)));
  const sig = b64url(createHmac("sha256", SECRET).update(payload).digest());
  return `${payload}.${sig}`;
}

export function readCard(id) {
  const parts = String(id || "").split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expect = b64url(createHmac("sha256", SECRET).update(payload).digest());
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    return JSON.parse(b64urlDecode(payload).toString("utf8"));
  } catch {
    return null;
  }
}

function view(state, extra = {}) {
  const twist = twistFor(state.phase === "done" ? Math.max(1, state.round) : state.round);
  const shown = state.phase === "show" ? presentShow(state) : null;
  return {
    token: seal(state),
    phase: state.phase,
    round: state.round,
    twist,
    reverse: twist === "rewind" && state.phase === "answer",
    length: state.answers.length,
    windowMs: state.windowMs,
    score: scoreOf(state),
    streak: state.streak,
    bestStreak: state.bestStreak,
    continues: state.continues || 0,
    lives: state.lives,
    livesMax: LIVES_MAX,
    signals: state.signals,
    fever: (state.feverBeats || 0) > 0,
    perfects: state.perfects || 0,
    layout: stripLayout(state.publicLayout),
    view: shown,
    callout: shown?.callout || extra.callout || null,
    remaining: state.phase === "answer" ? state.answers.length - state.answerCursor : 0,
    ...extra,
  };
}

function blankRound(seed, round) {
  return { ...buildRound(seed, round), publicLayout: shuffleSignals(seed, round, "show"), phase: "show" };
}

export async function startRun(input = {}, now = Date.now()) {
  const seed = randomBytes(16).toString("hex");
  const runId = randomBytes(6).toString("hex");
  const state = {
    v: 1,
    runId,
    seed,
    round: 1,
    ...blankRound(seed, 1),
    expectAt: now,
    windowMs: windowFor(1),
    latencies: [],
    streak: 0,
    bestStreak: 0,
    roundsCleared: 0,
    points: 0,
    correctPoints: 0,
    signals: 0,
    lives: LIVES_MAX,
    seenShape: false,
    seenSound: false,
    seenEcho: false,
    seenDrift: false,
    seenRewind: false,
    seenGolden: false,
    seenTransmission: false,
    feverBeats: 0,
    perfects: 0,
    flagged: false,
    forceFlag: Boolean(input.forceFlag),
    bestScore: Math.max(0, Number(input.bestScore) || 0),
    holder: Boolean(input.holder),
    aliens: Math.max(0, Number(input.aliens) || 0),
    wallet: String(input.wallet || "preview").slice(0, 80),
    ticketsToday: Math.max(0, Number(input.ticketsToday) || 0),
    continues: 0,
    offerId: null,
    offerExpires: 0,
    continuePaid: false,
    epoch: 0,
    step: 0,
    prevId: "",
    prevMac: "",
    tokenId: "",
    ledger: [],
    bound: {},
  };
  await commit(state, "start");
  return { status: 200, body: view(state) };
}

export async function advance(token, now = Date.now()) {
  const state = await openFresh(token);
  if (state.phase !== "show") return { status: 409, body: { error: "The signal is not showing." } };
  state.showCursor += 1;
  if (state.showCursor < state.shows.length) {
    await commit(state, `show:${state.round}:${state.showCursor}`);
    return { status: 200, body: view(state) };
  }
  state.phase = "answer";
  state.answerCursor = 0;
  state.publicLayout = shuffleSignals(state.seed, state.round, "answer");
  state.expectAt = now;
  state.windowMs = windowFor(state.round);
  await commit(state, `arm:${state.round}`);
  return { status: 200, body: view(state) };
}

async function finish(state, info, now) {
  state.phase = "done";
  const flagged = Boolean(state.flagged || info.unstable);
  state.flagged = flagged;
  const missionBonus = !state.flagged && !info.unstable && (state.perfects || 0) >= 5 ? 50 : 0;
  if (missionBonus) state.points += missionBonus;
  const score = scoreOf(state);
  const clearedCourse = Boolean(info.clearedCourse) && state.lives > 0;
  const base = flagged ? 0 : baseTickets(state.correctPoints, state.signals);
  const bonus = flagged ? 0 : holderBonus(base, state.holder, state.aliens);
  const raw = base + bonus;
  const awarded = raw;
  const reached = Math.max(1, state.roundsCleared || state.round);
  const gap = nextTicketGap(state.correctPoints, state.signals);
  const card = {
    runId: state.runId,
    score,
    rounds: state.roundsCleared,
    signals: state.signals,
    bestStreak: state.bestStreak,
    phase: phaseLabel(reached),
    tickets: awarded,
    continues: state.continues || 0,
    outcome: flagged ? "unstable" : clearedCourse ? "win" : "played",
    wallet: state.wallet,
    holder: state.holder,
    aliens: state.aliens,
    rank: rankFor(score),
    date: new Date(now).toISOString().slice(0, 10),
  };
  const shareId = signCard(card);
  await commit(state, "finish");
  return {
    status: 200,
    body: {
      phase: "done",
      result: {
        ...card,
        timing: state.points,
        baseTickets: base,
        holderBonus: bonus,
        awarded,
        capped: false,
        flagged,
        nearMiss: Boolean(info.nearMiss) && !flagged,
        newBest: !flagged && score > state.bestScore,
        previousBest: state.bestScore,
        nextGap: gap.gap,
        signalsGap: gap.signalsGap,
        nextTier: gap.next,
        topTier: gap.top,
        tierLine: gap.line,
        lives: state.lives,
        canContinue: false,
        perfects: state.perfects || 0,
        missionBonus,
        shareId,
      },
    },
  };
}

async function afterBeat(state, now, feedback, action) {
  state.answerCursor += 1;
  if (state.answerCursor < state.answers.length) {
    state.phase = "answer";
    state.publicLayout = shuffleSignals(state.seed, state.round, `answer:${state.answerCursor}`);
    state.expectAt = now;
    state.windowMs = windowFor(state.round);
    await commit(state, action);
    return { status: 200, body: { ...view(state), ...feedback } };
  }
  state.roundsCleared += 1;
  if (state.round >= 16) return finish(state, { clearedCourse: true }, now);
  state.round += 1;
  Object.assign(state, buildRound(state.seed, state.round));
  state.phase = "show";
  state.publicLayout = shuffleSignals(state.seed, state.round, "show");
  state.windowMs = windowFor(state.round);
  await commit(state, action);
  return { status: 200, body: { ...view(state), ...feedback, cleared: true } };
}

async function miss(state, now, action = "miss") {
  state.lives -= 1;
  state.streak = 0;
  if (state.lives <= 0) {
    if (state.flagged) return finish(state, { unstable: true }, now);
    if (!(Number(state.points) > 0) && !(Number(state.roundsCleared) > 0)) return finish(state, {}, now);
    state.phase = "continue";
    state.offerId = randomBytes(8).toString("hex");
    state.offerExpires = now + CONTINUE_MS;
    state.continuePaid = false;
    await commit(state, action);
    return {
      status: 200,
      body: {
        ...view(state),
        lifeLost: true,
        continueOffer: state.offerId,
        continueSeconds: 10,
        callout: "Shields empty. Continue this run, or start a new one.",
      },
    };
  }
  state.phase = "show";
  state.showCursor = Math.max(0, state.shows.findIndex((step, index) => step.kind === "signal" && signalOrdinal(state, index) === state.answerCursor));
  if (state.showCursor < 0) state.showCursor = 0;
  state.publicLayout = shuffleSignals(state.seed, state.round, `retry:${state.answerCursor}:${state.lives}`);
  await commit(state, action);
  return {
    status: 200,
    body: { ...view(state), lifeLost: true, callout: "Shield down. Same beat, new places." },
  };
}

function signalOrdinal(state, showIndex) {
  let n = -1;
  for (let i = 0; i <= showIndex; i += 1) {
    if (state.shows[i].kind === "signal") n += 1;
  }
  return n;
}

function bank(state, amount, { countsForTicket }) {
  const before = baseTickets(state.correctPoints, state.signals);
  state.points += amount;
  if (countsForTicket) state.correctPoints += amount;
  const after = baseTickets(state.correctPoints, state.signals);
  return after > before ? after : 0;
}

export async function authorizeContinue(token, offerId, now = Date.now()) {
  const state = await openFresh(token);
  if (state.flagged || state.phase !== "continue") {
    return { status: 403, body: { error: "This run cannot continue." } };
  }
  if (!offerId || state.offerId !== offerId || state.continuePaid) {
    return { status: 400, body: { error: "That continue offer is not valid." } };
  }
  if (now > state.offerExpires) return { status: 410, body: { error: "Continue window closed." } };
  state.continuePaid = true;
  await commit(state, `pay:${state.offerId}`);
  return { status: 200, body: { ...view(state), paid: true, continueOffer: state.offerId } };
}

export async function resumeContinue(token, now = Date.now()) {
  const state = await openFresh(token);
  if (state.flagged || state.phase !== "continue") {
    return { status: 403, body: { error: "This run cannot continue." } };
  }
  if (!state.continuePaid) return { status: 402, body: { error: "Continue needs a paid play." } };
  if (assertStoreReady() === "kv") {
    const paidOffer = await readPayment(state.runId);
    if (paidOffer !== state.offerId) return { status: 402, body: { error: "Continue needs a paid play." } };
  }
  if (now > state.offerExpires) return { status: 410, body: { error: "Continue window closed." } };
  state.lives = LIVES_MAX;
  state.continues += 1;
  state.continuePaid = false;
  state.offerId = null;
  state.phase = "show";
  state.showCursor = Math.max(
    0,
    state.shows.findIndex((step, index) => step.kind === "signal" && signalOrdinal(state, index) === state.answerCursor),
  );
  state.publicLayout = shuffleSignals(state.seed, state.round, `continue:${state.continues}`);
  await commit(state, "resume");
  return { status: 200, body: { ...view(state), resumed: true } };
}

export async function endRun(token, now = Date.now()) {
  const state = await openFresh(token);
  if (state.phase === "done") return { status: 409, body: { error: "That run is already over." } };
  return finish(state, {}, now);
}

export async function answer(token, slot, now = Date.now()) {
  const state = await openFresh(token);
  if (state.phase !== "answer") return { status: 409, body: { error: "The board is not yours yet." } };
  const latency = now - state.expectAt;
  const index = Number(slot);
  if (state.forceFlag || latency < SUBHUMAN_MS) {
    state.latencies.push(Math.max(0, latency));
    state.flagged = true;
    bindAnswer(state, index, "flag");
    return finish(state, { unstable: true }, now);
  }
  const tile = state.publicLayout[index];
  const expected = state.answers[state.answerCursor];
  const late = latency > state.windowMs + NET_GRACE_MS;
  const correctTile = Boolean(tile) && tile.signal === expected;

  if (late && correctTile && latency <= state.windowMs + NET_GRACE_MS + CLOSE_MS) {
    const toast = bank(state, 30, { countsForTicket: false });
    bindAnswer(state, index, "CLOSE");
    return afterBeat(state, now, { hit: true, close: true, grade: "CLOSE", pointsAdded: 30, ticketToast: toast }, `close:${state.round}:${state.answerCursor}:${index}`);
  }
  if (late || !tile) {
    bindAnswer(state, index, "miss");
    return miss(state, now, `miss:${state.round}:${state.answerCursor}:${index}`);
  }
  if (!correctTile) {
    bindAnswer(state, index, "miss");
    return miss(state, now, `miss:${state.round}:${state.answerCursor}:${index}`);
  }

  state.latencies.push(latency);
  if (robotic(state.latencies)) {
    state.flagged = true;
    bindAnswer(state, index, "flag");
    return finish(state, { unstable: true }, now);
  }
  const grade = gradeFor(latency);
  state.streak += 1;
  state.bestStreak = Math.max(state.bestStreak, state.streak);
  state.signals += 1;
  if (grade === "PERFECT") state.perfects = (state.perfects || 0) + 1;
  if (state.streak === 10) state.feverBeats = 4;
  let gained = Math.round(gradePoints(grade) * comboMultiplier(state.streak));
  const fever = state.feverBeats > 0;
  if (fever) {
    gained *= 2;
    state.feverBeats -= 1;
  }
  const step = currentStep(state);
  if (step?.golden) gained += 80;
  if (step?.transmission) gained += 60;
  const toast = bank(state, gained, { countsForTicket: true });
  const milestone = [5, 10, 15].includes(state.signals) ? state.signals : 0;
  bindAnswer(state, index, `${grade}:${gained}`);
  return afterBeat(state, now, {
    hit: true,
    grade,
    pointsAdded: gained,
    ticketToast: toast,
    milestone,
    fever,
    golden: Boolean(step?.golden),
    transmission: Boolean(step?.transmission),
  }, `hit:${state.round}:${state.answerCursor}:${index}:${grade}:${gained}`);
}

function currentStep(state) {
  let ordinal = -1;
  for (const step of state.shows) {
    if (step.kind !== "signal") continue;
    ordinal += 1;
    if (ordinal === state.answerCursor) return step;
  }
  return null;
}
