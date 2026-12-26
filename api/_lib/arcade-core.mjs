import { createHash, createHmac, randomBytes } from "node:crypto";
import { commit, open as openSealed, openFresh, seal, signCard } from "./signal-core.mjs";
import { signMintPassShare } from "./pass-share.mjs";
import { applyRunToBoard, isPrizeEligibleOnFloor, persistHold, rankOnLiveBoard } from "./board-core.mjs";

/** Client shows a 10 s offer; the server keeps it open a little longer for the wallet confirm. */
const ARCADE_OFFER_MS = 180_000; // server-side hold; the 10 s countdown is client UX. Long enough for a real on-chain coin buy to confirm.
import { GAMES, simulate, validateInputs, TICK_HZ, runFor, ticketLine, heatLevel } from "./arcade-rules.mjs";
import { settleRun, econOf } from "./tickets-core.mjs";

function hashInputs(inputs) {
  return createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
}

/** Holder ticket bonus removed (Nov 10 2026): never approved. Tickets come only from the run itself. */
const HOLDER_BONUS = 0;

function activeMs(state, now) {
  const pausing = state.phase === "continue" && state.pausedAt ? now - state.pausedAt : 0;
  return now - state.startedAt - (state.pausedMs || 0) - pausing;
}

/** Wall clock vs simulated time. Ahead = precomputed / sped up (reject). Far behind = slowed down (flag). */
export function skewCheck(state, endTick, now) {
  const active = activeMs(state, now);
  const simMs = (endTick * 1000) / TICK_HZ;
  if (simMs > active + 1500) return "ahead";
  if (active > 15000 && simMs < active - Math.max(8000, active * 0.25)) return "behind";
  return null;
}

/** A run's issued params are short-lived: replays submitted after this are refused. */
export const RUN_TTL_MS = 2 * 60 * 60_000;
const RUN_SECRET = process.env.RUN_TOKEN_SECRET || "dev-unknowns-signal-not-for-production";

/** What the browser gets to play a run: the RNG state and difficulty params, signed with an expiry. No seed, no tiers. */
function runGrant(state) {
  const run = { ...runFor(state.game, state.seed), exp: state.startedAt + RUN_TTL_MS };
  const sig = createHmac("sha256", RUN_SECRET).update(`run:${state.runId}:${JSON.stringify(run)}`).digest("base64url");
  return { run, runSig: sig };
}

function expired(state, now) {
  return now > state.startedAt + RUN_TTL_MS;
}

function view(state, extra = {}) {
  return {
    token: seal(state),
    kind: "arcade",
    game: state.game,
    runId: state.runId,
    phase: state.phase,
    continues: state.continues.length,
    reviveTicks: state.continues,
    ...extra,
  };
}

const bad = (status, error, extra = {}) => ({ status, body: { error, ...extra } });

function parseBody(body) {
  const inputs = body?.inputs;
  const endTick = Number(body?.endTick);
  const times = body?.times;
  return { inputs, endTick, times };
}

function checkLog(state, inputs, endTick, times) {
  const v = validateInputs(state.game, inputs, endTick, { seed: state.seed, continues: state.continues || [], times });
  if (!v.ok) return { err: bad(400, `Input log rejected: ${v.reason}.`, { reason: v.reason }) };
  if (state.cpTick) {
    const prefix = inputs.filter((it) => it[0] < state.cpTick);
    if (hashInputs(prefix) !== state.cpHash) return { err: bad(409, "Input log does not match the recorded run.", { reason: "forked log" }) };
    if (endTick < state.cpTick) return { err: bad(409, "Input log does not match the recorded run.", { reason: "rewind" }) };
  }
  return { flagged: v.flagged || false };
}

export async function arcadeStart(input = {}, now = Date.now()) {
  const game = String(input.game || "");
  if (!GAMES[game] || GAMES[game].hidden) return bad(400, "Pick a game.");
  const state = {
    v: 2,
    kind: "arcade",
    game,
    runId: randomBytes(6).toString("hex"),
    seed: randomBytes(16).toString("hex"),
    startedAt: now,
    pausedMs: 0,
    pausedAt: 0,
    phase: "play",
    continues: [],
    cpTick: 0,
    cpHash: "",
    offerId: null,
    offerExpires: 0,
    continuePaid: false,
    holder: Boolean(input.holder),
    paid: Boolean(input.paid),
    aliens: Math.max(0, Math.min(1000, Number(input.aliens) || 0)),
    wallet: String(input.wallet || "preview").slice(0, 80),
    bestScore: Math.max(0, Number(input.bestScore) || 0),
    epoch: 0,
    step: 0,
    prevId: "",
    prevMac: "",
    tokenId: "",
    ledger: [],
    bound: {},
  };
  let ticketsTowardPass = 0;
  if (/^0x[0-9a-fA-F]{40}$/.test(state.wallet)) {
    const e = await econOf(state.wallet, now).catch(() => ({ banked: 0, earnedAt: [] }));
    ticketsTowardPass = Math.max(0, Math.min(4, e.banked % 5));
    // ticket-line step for this run (tickets earned in the rolling 24 h at start): mid-run checks and the Continue
    // pop-up use it instead of re-reading the ledger every few seconds. Settling still reads the live ledger.
    state.k = (e.earnedAt || []).length;
  }
  await commit(state, `start:${game}`);
  return { status: 200, body: view(state, { serverNow: now, ticketsTowardPass, ...runGrant(state) }) };
}

async function openArcade(token) {
  const state = await openFresh(token);
  if (state.kind !== "arcade") throw Object.assign(new Error("not arcade"), { code: "BAD" });
  return state;
}

export async function arcadeDie(body, now = Date.now()) {
  const state = await openArcade(body?.token);
  if (state.phase !== "play") return bad(409, "This run is not in play.");
  if (expired(state, now)) return bad(410, "This run has expired.", { reason: "expired" });
  const { inputs, endTick, times } = parseBody(body);
  const log = checkLog(state, inputs, endTick, times);
  if (log.err) return log.err;
  const skew = skewCheck(state, endTick, now);
  if (skew === "ahead") return bad(409, "Run clock is ahead of the server.", { reason: "time skew" });
  const sim = simulate(state.game, state.seed, inputs, endTick, state.continues);
  if (!sim.dead || sim.tick !== endTick) return bad(409, "Server replay does not match.", { reason: "sim mismatch" });
  if (log.flagged || skew === "behind") return finish(state, sim, now, { flagged: log.flagged || "time skew" });
  // nothing to save: a run that ended with 0 points / 0 progress goes straight to the result (no paid Continue)
  if (!(Number(sim.score) > 0) && !(Number(sim.skill) > 0)) return finish(state, sim, now, {});
  state.phase = "continue";
  state.offerId = randomBytes(8).toString("hex");
  state.offerExpires = now + ARCADE_OFFER_MS;
  state.continuePaid = false;
  state.pausedAt = now;
  state.cpTick = endTick;
  state.cpHash = hashInputs(inputs);
  await commit(state, `die:${endTick}`);
  return {
    status: 200,
    body: view(state, { continueOffer: state.offerId, continueSeconds: 10, score: sim.score, skill: sim.skill, heat: await runHeat(state, sim, now), ticket: await runCrossed(state, sim, now) }),
  };
}

/** Vague 0..4 glow for the Continue pop-up (whole run vs this wallet's current line). Never the line itself. */
/** Ticket-line step: from the run state when start recorded it (no store read), else the live ledger. */
async function lineStep(state, now) {
  if (Number.isInteger(state.k) && state.k >= 0) return state.k;
  const wallet = String(state.wallet || "");
  return /^0x[0-9a-fA-F]{40}$/.test(wallet) ? (await econOf(wallet, now)).earnedAt.length : 0;
}

async function runHeat(state, sim, now) {
  try {
    const k = await lineStep(state, now);
    return heatLevel(sim.skill, ticketLine(state.game, k));
  } catch {
    return 0;
  }
}

/**
 * Mid-run ticket check (read-only, no commit): replays the log so far and answers only whether the whole run has
 * reached this wallet's current ticket line. Never returns the line, a distance, or any number.
 */
export async function arcadeCheck(body, now = Date.now()) {
  // read-only: the signed token is enough (no epoch read). A stale token simulates an older run and just answers false.
  const state = openSealed(body?.token);
  if (state.kind !== "arcade") throw Object.assign(new Error("not arcade"), { code: "BAD" });
  if (state.phase !== "play") return { status: 200, body: { ticket: false } };
  if (expired(state, now)) return bad(410, "This run has expired.", { reason: "expired" });
  const { inputs, endTick, times } = parseBody(body);
  const log = checkLog(state, inputs, endTick, times);
  if (log.err) return log.err;
  if (log.flagged) return { status: 200, body: { ticket: false } };
  if (skewCheck(state, endTick, now) === "ahead") return bad(409, "Run clock is ahead of the server.", { reason: "time skew" });
  const sim = simulate(state.game, state.seed, inputs, endTick, state.continues);
  if (sim.tick !== endTick && !sim.dead) return bad(409, "Server replay does not match.", { reason: "sim mismatch" });
  return { status: 200, body: { ticket: await runCrossed(state, sim, now) } };
}

async function runCrossed(state, sim, now) {
  try {
    const k = await lineStep(state, now);
    return (Number(sim.skill) || 0) >= ticketLine(state.game, k);
  } catch {
    return false;
  }
}

export async function arcadeContinuePay(body, now = Date.now(), { sessionWallet = "" } = {}) {
  const state = await openArcade(body?.token);
  if (state.phase !== "continue") return bad(403, "This run cannot continue.");
  if (!body?.offerId || body.offerId !== state.offerId || state.continuePaid) return bad(400, "That continue offer is not valid.");
  if (now > state.offerExpires) return bad(410, "Continue window closed.");
  // a continue is a $0.25 play: 1 credit from the server ledger (signed-in wallet), or a verified unused receipt
  let balance = null;
  if (body?.useCredit) {
    if (!sessionWallet || sessionWallet !== String(state.wallet).toLowerCase()) return bad(403, "Sign in with the wallet that started this run.");
    const { ledgerDebit } = await import("./ledger-core.mjs");
    const { putOnce, delKey } = await import("./admin-store.mjs");
    // one coin per offer, even without KV: a double tap / resend of the same offer can't debit twice
    if (!(await putOnce(`contpay/${state.runId}-${state.offerId}.json`, { at: now }))) return bad(409, "This Continue is already paid.", { reason: "already-paid" });
    const d = await ledgerDebit(sessionWallet, 1, { ref: `continue:${state.runId}:${state.offerId}`, reason: "continue" });
    if (!d.ok) {
      await delKey(`contpay/${state.runId}-${state.offerId}.json`).catch(() => {}); // no coin: the offer can be paid after a quick buy
      return bad(402, d.error, { credits: d.balance, reason: "credits" });
    }
    balance = d.balance;
  } else {
    const { redeemReceipt } = await import("./pay-core.mjs");
    const paid = await redeemReceipt(body?.receiptToken, { wallet: state.wallet, minCredits: 1 });
    if (!paid.ok) return bad(402, paid.error);
  }
  state.continuePaid = true;
  await commit(state, `pay:${state.offerId}`);
  return { status: 200, body: view(state, { paid: true, ...(balance == null ? {} : { credits: balance }) }) };
}

export async function arcadeContinue(body, now = Date.now()) {
  const state = await openArcade(body?.token);
  if (state.phase !== "continue") return bad(403, "This run cannot continue.");
  if (!state.continuePaid) return bad(402, "Continue needs a paid play.");
  const { readPayment } = await import("./run-store.mjs");
  const { assertStoreReady } = await import("./run-store.mjs");
  if (assertStoreReady() === "kv" && (await readPayment(state.runId)) !== state.offerId) return bad(402, "Continue needs a paid play.");
  if (now > state.offerExpires + 2000) return bad(410, "Continue window closed.");
  state.continues = [...state.continues, state.cpTick];
  state.pausedMs += now - state.pausedAt;
  state.pausedAt = 0;
  state.phase = "play";
  state.offerId = null;
  state.continuePaid = false;
  await commit(state, "resume");
  return { status: 200, body: view(state, { resumed: true, reviveTick: state.cpTick }) };
}

export async function arcadeEnd(body, now = Date.now()) {
  const state = await openArcade(body?.token);
  if (state.phase === "done") return bad(409, "That run is already over.");
  if (expired(state, now)) return bad(410, "This run has expired.", { reason: "expired" });
  const { inputs, endTick, times } = parseBody(body);
  if (state.phase === "continue" && endTick !== state.cpTick) return bad(409, "Input log does not match the recorded run.", { reason: "rewind" });
  const log = checkLog(state, inputs, endTick, times);
  if (log.err) return log.err;
  const skew = skewCheck(state, endTick, now);
  if (skew === "ahead") return bad(409, "Run clock is ahead of the server.", { reason: "time skew" });
  const sim = simulate(state.game, state.seed, inputs, endTick, state.continues);
  if (body?.claimedScore !== undefined && Number(body.claimedScore) !== sim.score) {
    return bad(409, "Score does not match the server replay.", { reason: "score mismatch", serverScore: sim.score });
  }
  return finish(state, sim, now, { flagged: log.flagged || (skew === "behind" ? "time skew" : false) });
}

/** Floor top-3 ticket placements sit here until they pass review. Never auto-paid. Flagged runs never enter. Per-game scores do not. */
export const pendingPrizes = [];
async function holdPrize(state, settled, now) {
  const { isTestPlayer } = await import("./test-player.mjs");
  if (await isTestPlayer(state.wallet)) return; // preview pretend players never hold a prize
  const tickets = Math.floor(Number(settled?.allTime) || 0);
  const row = {
    game: "floor",
    kind: "floor-tickets",
    runId: state.runId,
    wallet: state.wallet,
    score: tickets,
    tickets,
    sourceGame: state.game,
    at: now,
    status: "pending",
    alien: !!state.holder,
  };
  pendingPrizes.push(row);
  await persistHold(row);
}

async function finish(state, sim, now, { flagged }) {
  state.phase = "done";
  const game = GAMES[state.game];
  const settled = await settleRun({ wallet: state.wallet, game: state.game, sim, flagged, paid: !!state.paid, continues: (state.continues || []).length, now });
  const base = settled.tickets;
  const bonus = HOLDER_BONUS;
  const rank = await rankOnLiveBoard(state.game, sim.score, state.wallet);
  const pendingReview = await isPrizeEligibleOnFloor({ tickets: settled.allTime || 0, earned: settled.tickets || 0, flagged, wallet: state.wallet, at: now });
  if (pendingReview) await holdPrize(state, settled, now);
  const card = {
    kind: "arcade",
    game: state.game,
    gameName: game.name,
    runId: state.runId,
    score: sim.score,
    skill: sim.skill,
    skillLabel: game.skillLabel,
    continues: state.continues.length,
    tickets: base + bonus,
    bestCombo: sim.bestCombo,
    closes: sim.closes,
    outcome: flagged ? "unstable" : "played",
    wallet: state.wallet,
    holder: state.holder,
    aliens: state.aliens,
    rank,
    date: new Date(now).toISOString().slice(0, 10),
  };
  const shareId = signCard(card);
  const passShareId = settled.passAwarded && settled.passNo > 0 ? signMintPassShare(settled.passNo, now) : "";
  // tickets -> Mint Passes go through awardMintPass() (tickets-core.mjs), so the hidden per-wallet cap is enforced
  await applyRunToBoard({
    game: state.game,
    wallet: state.wallet,
    score: sim.score,
    runId: state.runId,
    flagged: Boolean(flagged),
    pendingReview,
    allTimeTickets: settled.allTime || 0,
    alien: !!state.holder,
  });
  await commit(state, "finish");
  return {
    status: 200,
    body: {
      phase: "done",
      kind: "arcade",
      result: {
        ...card,
        baseTickets: base,
        ticketsTowardPass: settled.banked,
        mintPassAwarded: settled.passAwarded,
        mintPassNo: settled.passNo || 0,
        passShareId,
        // a streak ticket (dry-play pity) gets the lucky pop-up; never labelled or explained to the player
        lucky: Boolean(settled.pity),
        holderBonus: bonus,
        flagged: Boolean(flagged),
        flagReason: flagged || null,
        pendingReview,
        // thresholds stay on the server: the result says what was earned, never where the next line is
        nextTier: null,
        tierLine: flagged
          ? "Inputs looked automated. This run earns no tickets."
          : pendingReview
            ? `${base ? `${base} ticket${base === 1 ? "" : "s"} from the server replay. ` : ""}A top-3 ticket total on the Floor board is held for review. Cash prizes are paid after the mint sells out.`
            : settled.passAwarded
              ? "Ticket earned. 5 tickets = 1 Mint Pass: a Mint Pass is on your card."
              : base && settled.banked >= 5
                ? "Ticket saved. A new feature is unlocking soon: your tickets are kept for it."
              : base
                ? `1 ticket from the server replay.${settled.banked ? ` ${settled.banked}/5 toward a Mint Pass.` : ""}`
                : "No ticket this run. Every life adds up, so keep your run alive next time.",
        newBest: !flagged && sim.score > state.bestScore,
        shareId,
      },
    },
  };
}
