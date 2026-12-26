/**
 * Owner gift credits (/nimda "Gift credits"). Admin-only: every function here is called from adminDispatch AFTER
 * adminAuthResult (admin wallet session re-checked against the allowlist, or the owner CLI key).
 *
 *  - sendGift: writes credits straight onto the wallet's server ledger (ledger/<w>/in/gift:<requestId>.json, source
 *    "gift"). No claim step: the wallet never has to have visited; the balance is there the first time it connects.
 *    Idempotent per requestId (one id per confirm in the UI): a double submit / retry credits once.
 *    A second gift to the same wallet within GIFT_REPEAT_MS needs confirmRepeat (a fresh confirm), and all gifts
 *    together are capped per Pacific day (GIFT_DAILY_MAX).
 *  - reverseGift: takes a gift back with a ledger debit (reason "gift-reverse"), once, only while the balance covers it.
 *  - listGifts / giftWallet: recent gifts, and one wallet's balance + gifts.
 * Gifts touch only the credit ledger: no Mint Pass counters, tickets, caps, or claim markers.
 * Records: gifts/<wallet>/<requestId>.json, lock giftreq/<requestId>.json, reversal lock giftrev/<requestId>.json.
 */
import { keccak_256 } from "@noble/hashes/sha3";
import { getJSON, listJSON, putJSON, putOnce, delKey } from "./admin-store.mjs";
import { creditBalanceOf, ledgerCredit, ledgerDebit } from "./ledger-core.mjs";
import { GIFT_DAILY_MAX, GIFT_DEFAULT_NOTE, GIFT_MAX, GIFT_NOTE_MAX, GIFT_REPEAT_MS, GIFT_SOURCE } from "../../shared/gift-config.mjs";

const lc = (a) => String(a || "").trim().toLowerCase();
const bad = (status, error, extra = {}) => ({ status, body: { error, ...extra }, noStore: true });
const RID = /^[A-Za-z0-9_-]{8,64}$/;
const giftKey = (w, id) => `gifts/${w}/${id}.json`;
const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });
const ptDay = (ms) => dayFmt.format(new Date(ms));

function checksum(lower40) {
  const hash = Buffer.from(keccak_256(lower40)).toString("hex");
  let out = "0x";
  for (let i = 0; i < 40; i++) out += parseInt(hash[i], 16) >= 8 ? lower40[i].toUpperCase() : lower40[i];
  return out;
}

/** "0x…" → { wallet (lowercase), checksummed } or { error }. Mixed case must be a valid EIP-55 checksum. */
export function parseGiftWallet(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return { error: "Paste the winner's wallet address." };
  if (!/^0x[0-9a-fA-F]{40}$/.test(s)) return { error: "That is not a wallet address (0x + 40 hex characters)." };
  const body = s.slice(2);
  const sum = checksum(body.toLowerCase());
  const mixed = body !== body.toLowerCase() && body !== body.toUpperCase();
  if (mixed && sum !== s) return { error: "Checksum does not match: one character is probably wrong. Copy the address again." };
  if (/^0x0{40}$/i.test(s)) return { error: "That is the zero address." };
  return { wallet: lc(s), checksummed: sum };
}

export function cleanNote(raw) {
  const n = String(raw ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, GIFT_NOTE_MAX);
  return n || GIFT_DEFAULT_NOTE;
}

const view = (g) => ({ id: g.id, wallet: g.wallet, credits: g.credits, note: g.note, actor: g.actor, at: g.at, reversed: g.reversed || null });

async function allGifts() {
  return (await listJSON("gifts/")).map((r) => r.value).filter((g) => g && g.id);
}

export async function sendGift(actor, body = {}, { now = Date.now() } = {}) {
  const p = parseGiftWallet(body.wallet);
  if (p.error) return bad(400, p.error);
  const w = p.wallet;
  const credits = Number(body.credits);
  if (!Number.isInteger(credits) || credits < 1 || credits > GIFT_MAX) return bad(400, `Credits must be a whole number from 1 to ${GIFT_MAX}.`);
  const rid = String(body.requestId || "");
  if (!RID.test(rid)) return bad(400, "Missing request id. Reload the page and try again.");
  const note = cleanNote(body.note);

  // same request again (double tap, retry after a timeout): never a second credit
  const prior = await getJSON(`giftreq/${rid}.json`);
  if (prior) {
    if (prior.wallet !== w || prior.credits !== credits) return bad(409, "This request id was already used for a different gift. Start a new gift.");
    const rec = await getJSON(giftKey(w, rid));
    if (rec) return { status: 200, body: { ok: true, idempotent: true, gift: view(rec), balance: await creditBalanceOf(w) }, noStore: true };
    // lock without a record = an earlier attempt stopped half way: finish it (the ledger write is idempotent per ref)
  } else {
    const all = await allGifts();
    if (!body.confirmRepeat) {
      const recent = all.filter((g) => g.wallet === w && !g.reversed && now - g.at < GIFT_REPEAT_MS).sort((a, b) => b.at - a.at)[0];
      if (recent) return bad(409, `You already gifted ${recent.credits} credits to this wallet ${Math.max(1, Math.round((now - recent.at) / 60000))} min ago.`, { reason: "recent-gift", recent: view(recent) });
    }
    const today = ptDay(now);
    const used = all.filter((g) => !g.reversed && ptDay(g.at) === today).reduce((t, g) => t + (Number(g.credits) || 0), 0);
    if (used + credits > GIFT_DAILY_MAX) return bad(429, `Daily gift limit reached (${GIFT_DAILY_MAX} credits per day, ${used} used today).`, { reason: "daily-cap" });
    if (!(await putOnce(`giftreq/${rid}.json`, { wallet: w, credits, at: now }))) {
      const again = await getJSON(`giftreq/${rid}.json`);
      if (!again || again.wallet !== w || again.credits !== credits) return bad(409, "This request id was already used for a different gift. Start a new gift.");
    }
  }

  const c = await ledgerCredit(w, credits, { ref: `gift:${rid}`, source: GIFT_SOURCE, now });
  if (!c.ok) return bad(500, "Could not write the credits. Nothing was sent; try again.");
  const existing = await getJSON(giftKey(w, rid));
  const rec = existing || { id: rid, wallet: w, credits, note, actor, at: now };
  if (!existing) await putJSON(giftKey(w, rid), rec);
  return { status: 200, body: { ok: true, idempotent: !!existing || c.idempotent, gift: view(rec), balance: c.balance, checksummed: p.checksummed }, noStore: true };
}

export async function reverseGift(actor, body = {}, { now = Date.now() } = {}) {
  const p = parseGiftWallet(body.wallet);
  if (p.error) return bad(400, p.error);
  const id = String(body.id || "");
  if (!RID.test(id)) return bad(400, "Bad gift id.");
  const rec = await getJSON(giftKey(p.wallet, id));
  if (!rec) return bad(404, "No such gift.");
  if (rec.reversed) return { status: 200, body: { ok: true, idempotent: true, gift: view(rec), balance: await creditBalanceOf(p.wallet) }, noStore: true };
  if (!(await putOnce(`giftrev/${id}.json`, { at: now, actor }))) return bad(409, "This gift is already being reversed.");
  const d = await ledgerDebit(p.wallet, rec.credits, { ref: `gift-reverse:${id}`, reason: "gift-reverse", now });
  if (!d.ok) {
    await delKey(`giftrev/${id}.json`).catch(() => {});
    return bad(409, `Can't take it back: the wallet only has ${d.balance} credits left (already played).`, { balance: d.balance });
  }
  const out = { ...rec, reversed: { at: now, actor } };
  await putJSON(giftKey(p.wallet, id), out);
  return { status: 200, body: { ok: true, gift: view(out), balance: d.balance }, noStore: true };
}

export async function listGifts({ limit = 100 } = {}) {
  const all = (await allGifts()).sort((a, b) => b.at - a.at);
  return { status: 200, body: { gifts: all.slice(0, Math.min(500, limit)).map(view), total: all.length }, noStore: true };
}

export async function giftWallet(raw) {
  const p = parseGiftWallet(raw);
  if (p.error) return bad(400, p.error);
  const [balance, rows, bind] = await Promise.all([creditBalanceOf(p.wallet), listJSON(`gifts/${p.wallet}/`), getJSON(`gate/bind/wallet/${p.wallet}.json`)]);
  const gifts = rows.map((r) => r.value).filter(Boolean).sort((a, b) => b.at - a.at).map(view);
  return { status: 200, body: { wallet: p.wallet, checksummed: p.checksummed, balance, gifts, x: bind?.username ? `@${bind.username}` : null, giftedTotal: gifts.filter((g) => !g.reversed).reduce((t, g) => t + g.credits, 0) }, noStore: true };
}

