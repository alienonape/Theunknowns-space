/**
 * Hidden per-wallet Mint Pass cap (33) and leftover-credit transfers.
 *
 * How passes are awarded today:
 *  - Cabinet / Signal runs award tickets "toward a Mint Pass". There is no live
 *    ticket-to-pass conversion yet (econ tools modeled T tickets = 1 pass, not shipped).
 *  - The walk-in preview can grant a pass for the Signal Room ("Grant preview Mint Pass").
 *  - UnknownsGTDPass (contracts/src/UnknownsGTDPass.sol) lets the minter mintPass /
 *    batchMint, or a winner claimPass with an EIP-712 signature. It has NO per-wallet cap.
 *
 * Every grant must go through awardMintPass() so the cap is enforced. The HTTP award
 * route is preview-only. Live awarding should call this function from the claim / minter
 * signer once that path exists.
 *
 * TODO(live): enforce MAX_MINT_PASSES_PER_WALLET off-chain at the minter / claim signer.
 * Do not change or deploy the contract from this work. Add an on-chain per-wallet cap
 * only when the contract is next updated.
 *
 * The cap is never advertised in public UI. awardMintPass returns the max message only
 * when a wallet is awarded its last (33rd) pass. After that, further grants no-op; play and
 * the leaderboard still work. Leftover-credit transfer is offered only in that moment,
 * moves credits after a signed message (required on live / production), is idempotent,
 * rejects self-transfers, and is logged for admin.
 */
import { createHash } from "node:crypto";
import { CREDIT_TRANSFER_WARNING, MAX_MINT_PASSES_PER_WALLET, PASS_MAX_MESSAGE, TRANSFER_SIG_TTL_MS } from "../../shared/pass-config.mjs";
import { getJSON, listJSON, listKeys, putJSON, putOnce } from "./admin-store.mjs";
import { addCounter, addCounterCapped, hasCounter, readCounter, seedCounter } from "./run-store.mjs";
import { recoverSigner } from "./holders-core.mjs";
import { signatureRequired } from "./claims-core.mjs";

const lc = (a) => String(a || "").trim().toLowerCase();
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a || ""));
const bad = (status, error, extra = {}) => ({ status, body: { error, ...extra } });

const passSummary = (wallet) => `passes/${lc(wallet)}.json`;
const passSlot = (wallet, n) => `passes/${lc(wallet)}/n/${n}.json`;
const transferItem = (id) => `transfers/items/${id}.json`;
const transferFrom = (wallet, id) => `transfers/from/${lc(wallet)}/${id}.json`;
const transferTo = (wallet, id) => `transfers/to/${lc(wallet)}/${id}.json`;
const leftoverLock = (wallet) => `transfers/leftover/${lc(wallet)}.json`;
const sigUsed = (sig) => `transfers/sigs/${String(sig || "").replace(/^0x/, "").slice(0, 64)}.json`;

/**
 * Global cap on PLAY-WON Mint Passes (source "tickets"): 3,000 of the 3,333 supply. The other 333 are for
 * activations / collabs and are not counted here. Enforced atomically in the KV counter unknowns:count:passes-won
 * (capped Lua add at grant time, seeded once from the play-won passes already granted). Server-only, never advertised.
 */
export const PLAY_PASS_CAP = 3000;
export const PLAY_PASS_SOURCES = new Set(["tickets"]);
const WON_COUNTER = "passes-won";

/** Count granted passes whose source is in the set (one-time counter seeds; reads only). */
async function countPassesBy(sources) {
  const summaries = (await listKeys("passes/")).filter((k) => /^passes\/0x[0-9a-f]{40}\.json$/.test(k));
  let hits = 0;
  for (const k of summaries) {
    const wallet = k.slice("passes/".length, -".json".length);
    const count = Math.max(0, Math.floor(Number((await getJSON(k))?.count) || 0));
    for (let n = 1; n <= count; n++) { const sl = await getJSON(passSlot(wallet, n)); if (sl && sources.has(String(sl.source || ""))) hits++; }
  }
  return hits;
}
/** Count play-won passes already granted (one-time seed for the counter; reads only). */
export async function countPlayWonPasses() { return countPassesBy(PLAY_PASS_SOURCES); }
async function ensureWonCounter() {
  if (await hasCounter(WON_COUNTER)) return;
  await seedCounter(WON_COUNTER, await countPlayWonPasses()); // SET NX: a concurrent seed keeps the first value
}
/** Play-won passes so far (admin only). Seeds the counter on first read. */
export async function playPassesWon() {
  await ensureWonCounter();
  return Number(await readCounter(WON_COUNTER)) || 0;
}
/** Reserve one play-won pass under the global cap. Returns the new total, or -1 when the cap is reached. */
async function reserveWon(cap) {
  for (let i = 0; i < 3; i++) {
    const r = await addCounterCapped(WON_COUNTER, 1, cap);
    if (r !== -2) return r;
    await ensureWonCounter();
  }
  return -1; // could not seed: fail closed (tickets stay banked)
}

/**
 * Reserved Mint Passes (activations / collabs): 333 of the 3,333 supply, sent only by an admin from /nimda.
 * Counted atomically in unknowns:count:passes-reserved (capped add of the whole quantity at once), never in the
 * 3,000 play counter. Admin grants skip the hidden per-wallet play cap, are recorded with source "admin" and take
 * the next numbers from the same global pass numbering.
 */
export const RESERVED_PASS_CAP = 333;
export const ADMIN_PASS_SOURCE = "admin";
const RESERVED_COUNTER = "passes-reserved";
const sendItem = (id) => `passsends/items/${id}.json`;
const sendReq = (rid) => `passsends/req/${rid}.json`;
async function ensureReservedCounter() {
  if (await hasCounter(RESERVED_COUNTER)) return;
  await seedCounter(RESERVED_COUNTER, await countPassesBy(new Set([ADMIN_PASS_SOURCE])));
}
export async function reservedPassesSent() {
  await ensureReservedCounter();
  return Number(await readCounter(RESERVED_COUNTER)) || 0;
}
async function reserveReserved(qty, cap) {
  for (let i = 0; i < 3; i++) {
    const r = await addCounterCapped(RESERVED_COUNTER, qty, cap);
    if (r !== -2) return r;
    await ensureReservedCounter();
  }
  return -1;
}
export async function listPassSends(limit = 200) {
  const rows = (await listJSON("passsends/items/")).map((x) => x.value).filter(Boolean).sort((a, b) => (b.at || 0) - (a.at || 0));
  return rows.slice(0, Math.min(500, Math.max(1, Number(limit) || 200)));
}
/** Admin send (caller has already checked the admin session). Returns { status, body }; body.send is the record. */
export async function sendReservedPasses(actor, b = {}, { now = Date.now(), cap = RESERVED_PASS_CAP } = {}) {
  const wallet = lc(b.wallet || b.address);
  const qty = Number(b.qty);
  const note = String(b.note || "").trim().slice(0, 200);
  const rid = String(b.requestId || "");
  if (!isAddr(wallet)) return bad(400, "Enter a valid 0x wallet address.");
  if (!Number.isInteger(qty) || qty < 1 || qty > cap) return bad(400, `Quantity must be a whole number from 1 to ${cap}.`);
  if (rid && !/^[A-Za-z0-9_-]{8,64}$/.test(rid)) return bad(400, "Bad request id.");
  if (rid && !(await putOnce(sendReq(rid), { at: now, actor }))) {
    const prev = (await getJSON(sendReq(rid)))?.sendId;
    const rec = prev ? await getJSON(sendItem(prev)) : null;
    return rec ? { status: 200, body: { ok: true, idempotent: true, send: rec } } : bad(409, "That send is already being processed. Reload to see it.");
  }
  await ensurePassNumbers();
  const total = await reserveReserved(qty, cap);
  if (total < 0) {
    const sent = Number(await readCounter(RESERVED_COUNTER)) || 0;
    return bad(409, `Only ${Math.max(0, cap - sent)} reserved passes left.`, { sent, cap, remaining: Math.max(0, cap - sent) });
  }
  const nos = [];
  for (let i = 0; i < qty; i++) {
    const r = await awardMintPass(wallet, { source: ADMIN_PASS_SOURCE, now, bypassWalletCap: true });
    if (r.body?.awarded) nos.push(r.body.passNo); else break;
  }
  if (nos.length < qty) await addCounter(RESERVED_COUNTER, -(qty - nos.length)); // give back what was not granted
  const id = `${String(now).padStart(15, "0")}-${createHash("sha256").update(`${wallet}:${now}:${Math.random()}`).digest("hex").slice(0, 8)}`;
  const send = { id, wallet, qty: nos.length, requested: qty, note, actor, at: now, nos, source: ADMIN_PASS_SOURCE };
  await putJSON(sendItem(id), send);
  if (rid) await putJSON(sendReq(rid), { at: now, actor, sendId: id });
  const sent = Number(await readCounter(RESERVED_COUNTER)) || 0;
  if (!nos.length) return bad(500, "No pass could be granted. Nothing was counted. Try again.", { send });
  return { status: 200, body: { ok: true, send, sent, cap, remaining: Math.max(0, cap - sent) } };
}

export { MAX_MINT_PASSES_PER_WALLET, PASS_MAX_MESSAGE, CREDIT_TRANSFER_WARNING, TRANSFER_SIG_TTL_MS };

export function transferMessage({ wallet, to, credits, issuedAt }) {
  return [
    "Unknowns Arcade credit transfer",
    `From: ${lc(wallet)}`,
    `To: ${lc(to)}`,
    `Credits: ${credits}`,
    `Issued: ${issuedAt}`,
    "This signature moves leftover credits to the destination wallet. Credits are not refundable.",
  ].join("\n");
}

export function transferId({ wallet, to, credits, issuedAt }) {
  return createHash("sha256").update(`${lc(wallet)}:${lc(to)}:${credits}:${issuedAt}`).digest("hex").slice(0, 32);
}

/** Latest server-assigned Mint Pass number for this wallet (0 = none granted yet). */
export async function lastPassNo(wallet) {
  if (!isAddr(wallet)) return 0;
  const rec = await getJSON(passSummary(wallet));
  return Math.max(0, Math.floor(Number(rec?.lastNo) || 0));
}

export async function passCount(wallet) {
  if (!isAddr(wallet)) return 0;
  const rec = await getJSON(passSummary(wallet));
  const n = Math.floor(Number(rec?.count) || 0);
  return Math.max(0, n);
}

export function previewAwardAllowed() {
  return process.env.PAY_MODE !== "live" && process.env.VERCEL_ENV !== "production";
}

const BACKFILL_DONE = "passno/backfill-done.json";
const slotNoKey = (wallet, n) => `passno/slot/${lc(wallet)}/${n}.json`;
let backfillDone = false;

/**
 * One-time, idempotent: give every Mint Pass granted before pass numbers existed a global number, in grant order
 * (slot "at", then wallet, then slot index), and move the shared counter past them. dryRun only reads.
 * Numbers come from one atomic INCRBY reservation; each slot's number is claimed with putOnce, so a re-run or a
 * concurrent run never renumbers a pass (a lost race can only leave a gap, never a duplicate).
 */
export async function backfillPassNumbers({ dryRun = true, now = Date.now() } = {}) {
  const summaries = (await listKeys("passes/")).filter((k) => /^passes\/0x[0-9a-f]{40}\.json$/.test(k));
  const slots = [];
  let numbered = 0;
  for (const k of summaries) {
    const wallet = k.slice("passes/".length, -".json".length);
    const rec = await getJSON(k);
    const count = Math.max(0, Math.floor(Number(rec?.count) || 0));
    for (let n = 1; n <= count; n++) {
      const s = await getJSON(passSlot(wallet, n));
      if (!s) continue;
      if (Number(s.no) > 0) { numbered++; continue; }
      const claimed = await getJSON(slotNoKey(wallet, n));
      if (claimed?.no) { slots.push({ wallet, n, at: Number(s.at) || 0, no: claimed.no, s }); continue; }
      slots.push({ wallet, n, at: Number(s.at) || Number(rec?.at) || 0, s });
    }
  }
  slots.sort((a, b) => a.at - b.at || (a.wallet < b.wallet ? -1 : a.wallet > b.wallet ? 1 : 0) || a.n - b.n);
  const todo = slots.filter((x) => !x.no);
  const report = { dryRun, wallets: summaries.length, alreadyNumbered: numbered, toNumber: todo.length, resumed: slots.length - todo.length };
  if (dryRun) {
    const counter = Number(await readCounter("mintpass-no")) || 0;
    return { ...report, counterNow: counter, wouldAssign: todo.length ? [counter + 1, counter + todo.length] : null };
  }
  let first = 0, last = 0;
  if (todo.length) {
    last = await addCounter("mintpass-no", todo.length);
    first = last - todo.length + 1;
    todo.forEach((x, i) => { x.want = first + i; });
  }
  const touched = new Set();
  for (const x of slots) {
    let no = x.no;
    if (!no) {
      if (await putOnce(slotNoKey(x.wallet, x.n), { no: x.want, at: now })) no = x.want;
      else no = (await getJSON(slotNoKey(x.wallet, x.n)))?.no;
    }
    if (!no) continue;
    await putJSON(passSlot(x.wallet, x.n), { ...x.s, no });
    touched.add(x.wallet);
  }
  for (const w of touched) {
    const rec = (await getJSON(passSummary(w))) || {};
    const nos = [];
    for (let n = 1; n <= (Number(rec.count) || 0); n++) { const s = await getJSON(passSlot(w, n)); if (Number(s?.no) > 0) nos.push(Number(s.no)); }
    nos.sort((a, b) => a - b);
    // re-read the summary right before writing so a pass awarded meanwhile is not lost
    const cur = (await getJSON(passSummary(w))) || rec;
    await putJSON(passSummary(w), { ...cur, lastNo: Math.max(Number(cur.lastNo) || 0, nos[nos.length - 1] || 0), nos: [...new Set([...(Array.isArray(cur.nos) ? cur.nos : []), ...nos])].sort((a, b) => a - b).slice(-20) });
  }
  const done = { at: now, numbered: todo.length, range: todo.length ? [first, last] : null, wallets: touched.size };
  await putJSON(BACKFILL_DONE, done);
  backfillDone = true;
  return { ...report, applied: done };
}

/** Award path guard: number the old passes before the first new number is handed out (no-op once done). */
async function ensurePassNumbers() {
  if (backfillDone) return;
  if (await getJSON(BACKFILL_DONE)) { backfillDone = true; return; }
  await backfillPassNumbers({ dryRun: false });
}

/**
 * Award one Mint Pass to a wallet, or no-op if already at the cap.
 * Concurrent awards to the same slot: putOnce on the next index wins.
 */
export async function awardMintPass(wallet, { source = "preview", now = Date.now(), playCap = PLAY_PASS_CAP, bypassWalletCap = false } = {}) {
  const addr = lc(wallet);
  if (!isAddr(addr)) return bad(400, "Connect a wallet first.");
  await ensurePassNumbers(); // before any new slot exists, so the backfill only sees pre-numbering passes
  for (let i = 0; i < (bypassWalletCap ? 8 : 3); i++) {
    const count = await passCount(addr);
    if (!bypassWalletCap && count >= MAX_MINT_PASSES_PER_WALLET) {
      return { status: 200, body: { awarded: false, alreadyMaxed: true, justMaxed: false, mintPasses: count } };
    }
    const next = count + 1;
    const play = PLAY_PASS_SOURCES.has(String(source));
    if (play && (await reserveWon(playCap)) < 0) {
      // global play cap reached: no pass, tickets stay banked (like the per-wallet cap); nothing advertised
      return { status: 200, body: { awarded: false, alreadyMaxed: false, playCapped: true, justMaxed: false, mintPasses: count } };
    }
    if (!(await putOnce(passSlot(addr, next), { wallet: addr, n: next, source, at: now }))) {
      if (play) await addCounter(WON_COUNTER, -1); // lost the slot race: give the reservation back
      continue;
    }
    // global, server-assigned pass number: atomic counter, counts up across every wallet (#0001, #0002, …)
    const passNo = await addCounter("mintpass-no", 1);
    await putJSON(passSlot(addr, next), { wallet: addr, n: next, no: passNo, source, at: now });
    const prev = (await getJSON(passSummary(addr))) || {};
    await putJSON(passSummary(addr), { wallet: addr, count: next, lastNo: passNo, nos: [...(Array.isArray(prev.nos) ? prev.nos : []), passNo].slice(-20), source, at: now });
    const justMaxed = !bypassWalletCap && next === MAX_MINT_PASSES_PER_WALLET;
    return {
      status: 200,
      body: {
        awarded: true,
        alreadyMaxed: false,
        justMaxed,
        mintPasses: next,
        passNo,
        ...(justMaxed ? { message: PASS_MAX_MESSAGE } : {}),
      },
    };
  }
  const count = await passCount(addr);
  return { status: 200, body: { awarded: false, alreadyMaxed: count >= MAX_MINT_PASSES_PER_WALLET, justMaxed: false, mintPasses: count } };
}

async function transfersFor(prefix) {
  return (await listJSON(prefix)).map((x) => x.value).filter(Boolean).sort((a, b) => a.at - b.at);
}

export async function creditBalance(wallet) {
  const addr = lc(wallet);
  if (!isAddr(addr)) return 0;
  const [incoming, outgoing] = await Promise.all([transfersFor(`transfers/to/${addr}/`), transfersFor(`transfers/from/${addr}/`)]);
  const inSum = incoming.reduce((t, x) => t + (Number(x.credits) || 0), 0);
  const outSum = outgoing.reduce((t, x) => t + (Number(x.credits) || 0), 0);
  return inSum - outSum;
}

export async function walletLedger(wallet) {
  const addr = lc(wallet);
  if (!isAddr(addr)) return { mintPasses: 0, incoming: [], outgoing: [], leftoverTransferred: false, creditDelta: 0 };
  const [mintPasses, incoming, outgoing, leftover, passNo] = await Promise.all([
    passCount(addr),
    transfersFor(`transfers/to/${addr}/`),
    transfersFor(`transfers/from/${addr}/`),
    getJSON(leftoverLock(addr)),
    lastPassNo(addr),
  ]);
  const creditDelta = incoming.reduce((t, x) => t + (Number(x.credits) || 0), 0) - outgoing.reduce((t, x) => t + (Number(x.credits) || 0), 0);
  return { mintPasses, passNo, incoming, outgoing, leftoverTransferred: !!leftover, creditDelta };
}

export async function passesStatus(input = {}) {
  const wallet = lc(input.wallet);
  if (!isAddr(wallet)) return bad(400, "Connect a wallet first.");
  const ledger = await walletLedger(wallet);
  return {
    status: 200,
    body: {
      wallet,
      mintPasses: ledger.mintPasses,
      passNo: ledger.passNo,
      incoming: ledger.incoming,
      outgoing: ledger.outgoing,
      leftoverTransferred: ledger.leftoverTransferred,
      signatureRequired: signatureRequired(),
    },
  };
}

export function transferSignMessage(input = {}, { now = Date.now() } = {}) {
  const wallet = lc(input.wallet);
  const to = lc(input.to);
  const credits = Math.floor(Number(input.credits));
  if (!isAddr(wallet)) return bad(400, "Connect a wallet first.");
  if (!isAddr(to)) return bad(400, "Enter a valid 0x address.");
  if (to === wallet) return bad(400, "You cannot transfer credits to the same wallet.");
  if (!Number.isFinite(credits) || credits < 1) return bad(400, "Enter the leftover credit amount.");
  return { status: 200, body: { message: transferMessage({ wallet, to, credits, issuedAt: now }), issuedAt: now, warning: CREDIT_TRANSFER_WARNING } };
}

export async function transferCredits(input = {}, { now = Date.now() } = {}) {
  const wallet = lc(input.wallet);
  const to = lc(input.to);
  const credits = Math.floor(Number(input.credits));
  if (!isAddr(wallet)) return bad(400, "Connect a wallet first.");
  if (!isAddr(to)) return bad(400, "Enter a valid 0x address.");
  if (to === wallet) return bad(400, "You cannot transfer credits to the same wallet.");
  if (!Number.isFinite(credits) || credits < 1 || credits > 10000) return bad(400, "Enter the leftover credit amount.");

  const count = await passCount(wallet);
  if (count < MAX_MINT_PASSES_PER_WALLET) return bad(403, "Not available.");

  const issuedAt = Number(input.issuedAt);
  const hasSig = !!input.signature;
  if (!hasSig && signatureRequired()) return bad(400, "Sign the transfer message with this wallet.");
  if (hasSig) {
    if (!issuedAt || Math.abs(now - issuedAt) > TRANSFER_SIG_TTL_MS) return bad(400, "Sign the transfer message again.");
    const signer = recoverSigner(transferMessage({ wallet, to, credits, issuedAt }), input.signature);
    if (lc(signer) !== wallet) return bad(403, "Signature does not match this wallet.");
  } else if (!issuedAt) {
    // Preview path without a provider: bind the leftover lock to this request time.
    input = { ...input, issuedAt: now };
  }

  const issued = Number(input.issuedAt) || now;
  const id = transferId({ wallet, to, credits, issuedAt: issued });

  const existing = await getJSON(transferItem(id));
  if (existing) return { status: 200, body: { ok: true, idempotent: true, transfer: existing } };

  if (hasSig) {
    if (!(await putOnce(sigUsed(input.signature), { wallet, id, at: now }))) {
      const again = await getJSON(transferItem(id));
      if (again) return { status: 200, body: { ok: true, idempotent: true, transfer: again } };
      return bad(409, "That signature was already used. Sign again.");
    }
  }

  const record = { id, from: wallet, to, credits, at: now, issuedAt: issued, source: hasSig ? "signed" : "preview" };
  if (!(await putOnce(leftoverLock(wallet), { id, at: now }))) {
    const lock = await getJSON(leftoverLock(wallet));
    if (lock?.id === id) {
      const again = await getJSON(transferItem(id));
      if (again) return { status: 200, body: { ok: true, idempotent: true, transfer: again } };
    }
    return bad(409, "Leftover credits were already transferred.");
  }
  // move the credits on the server ledger (fails closed if the balance does not cover it)
  {
    const { ledgerMove } = await import("./ledger-core.mjs");
    const { gateOn } = await import("./gate-core.mjs");
    if (gateOn()) {
      const mv = await ledgerMove(wallet, to, credits, { ref: id, now });
      if (!mv.ok) {
        const { delKey } = await import("./admin-store.mjs");
        await delKey(leftoverLock(wallet));
        return bad(402, mv.error === "No credits on your card. Insert coin first." ? "Not enough credits for that transfer." : mv.error);
      }
    }
  }
  if (!(await putOnce(transferItem(id), record))) {
    const again = await getJSON(transferItem(id));
    return { status: 200, body: { ok: true, idempotent: true, transfer: again || record } };
  }
  await Promise.all([putJSON(transferFrom(wallet, id), record), putJSON(transferTo(to, id), record)]);
  return { status: 200, body: { ok: true, idempotent: false, transfer: record } };
}

export async function listTransfers({ limit = 200 } = {}) {
  const rows = (await listJSON("transfers/items/")).map((x) => x.value).filter(Boolean).sort((a, b) => (b.at || 0) - (a.at || 0));
  return rows.slice(0, Math.min(500, Math.max(1, Number(limit) || 200)));
}

export async function awardRoute(body = {}, now = Date.now()) {
  if (!previewAwardAllowed()) return bad(403, "Not available.");
  return awardMintPass(body?.wallet, { source: body?.source || "preview", now });
}

export async function adminTransfers(query) {
  const limit = Number(query?.get?.("limit")) || 200;
  return { status: 200, body: { transfers: await listTransfers({ limit }) } };
}

/** tests only */
export function _resetPassNoBackfill() {
  backfillDone = false;
}
