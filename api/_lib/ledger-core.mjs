/**
 * Server-side credit ledger. The browser never decides a balance: it only shows what this returns.
 * Store: admin-store (Vercel Blob in preview/production, memory in tests).
 *  - credits in:  ledger/<wallet>/in/<ref>.json   (idempotent per ref: one payment / claim / transfer credits once)
 *  - credits out: ledger/<wallet>/out/<seq>.json  (sequential slots written with putOnce; each row carries the
 *                 running total spent, so two concurrent debits can never both take the same slot)
 * balance = sum(in) - total(last out).
 */
import { getJSON, getMany, listJSON, listKeys, putOnce, requestMemo } from "./admin-store.mjs";

const lc = (a) => String(a || "").trim().toLowerCase();
const isAddr = (a) => /^0x[0-9a-f]{40}$/.test(lc(a));
const safeRef = (r) => String(r || "").replace(/[^A-Za-z0-9:_\-.]/g, "_").slice(0, 120);
const outKey = (w, n) => `ledger/${w}/out/${String(n).padStart(9, "0")}.json`;

async function lastOut(w) {
  const keys = await listKeys(`ledger/${w}/out/`);
  let n = keys.length ? Number(keys[keys.length - 1].match(/(\d+)\.json$/)?.[1] || 0) : 0;
  // one MGET reads the last row and probes the next slot (listing can lag behind writes); keep probing while full
  const got = new Map((await getMany(n ? [outKey(w, n), outKey(w, n + 1)] : [outKey(w, 1)])).map((x) => [x.key, x.value]));
  let row = n ? got.get(outKey(w, n)) || null : null;
  let next = got.get(outKey(w, n + 1)) || null;
  while (next) {
    n += 1;
    row = next;
    next = await getJSON(outKey(w, n + 1));
  }
  return { n, total: Number(row?.total) || 0 };
}

async function totalIn(w) {
  const rows = await listJSON(`ledger/${w}/in/`);
  // owner gifts seen in this same read (no extra store call): gateStatus shows a one-time "gift credits" toast
  requestMemo()?.set(`gifts:${w}`, rows.filter((r) => r.value?.source === "gift").map((r) => ({ id: String(r.value.ref || "").replace(/^gift:/, ""), credits: Number(r.value.credits) || 0, at: Number(r.value.at) || 0 })));
  return rows.reduce((t, r) => t + (Number(r.value?.credits) || 0), 0);
}

/** Owner gift rows read by creditBalanceOf in this request (null if not read here). */
export function giftsSeenInRequest(wallet) {
  return requestMemo()?.get(`gifts:${lc(wallet)}`) || null;
}

export async function creditBalanceOf(wallet) {
  const w = lc(wallet);
  if (!isAddr(w)) return 0;
  const [inn, out] = await Promise.all([totalIn(w), lastOut(w)]);
  // same request may debit right after a status read (start a run): reuse these reads for the first debit attempt
  requestMemo()?.set(`ledger:${w}`, { inn, out });
  return Math.max(0, inn - out.total);
}

/** Add credits once per ref. Returns { ok, idempotent, balance }. */
export async function ledgerCredit(wallet, credits, { ref, source = "unknown", now = Date.now() } = {}) {
  const w = lc(wallet);
  const n = Math.floor(Number(credits));
  if (!isAddr(w) || !Number.isFinite(n) || n < 1 || !ref) return { ok: false, error: "Bad ledger credit." };
  requestMemo()?.delete(`ledger:${w}`);
  const created = await putOnce(`ledger/${w}/in/${safeRef(ref)}.json`, { credits: n, source, ref, at: now });
  return { ok: true, idempotent: !created, balance: await creditBalanceOf(w) };
}

/** Spend credits if the balance covers it. Returns { ok, balance } or { ok:false, error, balance }. */
export async function ledgerDebit(wallet, credits, { ref, reason = "play", now = Date.now() } = {}) {
  const w = lc(wallet);
  const n = Math.floor(Number(credits));
  if (!isAddr(w) || !Number.isFinite(n) || n < 1) return { ok: false, error: "Bad ledger debit.", balance: 0 };
  const memo = requestMemo();
  for (let i = 0; i < 6; i++) {
    // first try may use this request's own fresh status read; the putOnce on the next slot still guards every race,
    // and a stale read can only under-count credits (a refusal), never over-spend
    const pre = i === 0 ? memo?.get(`ledger:${w}`) : null;
    memo?.delete(`ledger:${w}`);
    const [inn, out] = pre ? [pre.inn, pre.out] : await Promise.all([totalIn(w), lastOut(w)]);
    const bal = inn - out.total;
    if (bal < n) return { ok: false, error: "No credits on your card. Insert coin first.", balance: Math.max(0, bal) };
    if (await putOnce(outKey(w, out.n + 1), { credits: n, total: out.total + n, reason, ref: ref || null, at: now })) {
      return { ok: true, balance: bal - n };
    }
  }
  return { ok: false, error: "Busy. Try again.", balance: await creditBalanceOf(w) };
}

/** Move credits between wallets (leftover transfer). Debit first, then credit; both rows carry the same ref. */
export async function ledgerMove(from, to, credits, { ref, now = Date.now() } = {}) {
  const d = await ledgerDebit(from, credits, { ref: `xfer:${ref}`, reason: "transfer-out", now });
  if (!d.ok) return d;
  await ledgerCredit(to, credits, { ref: `xfer:${ref}`, source: `transfer-from:${lc(from)}`, now });
  return { ok: true, balance: d.balance };
}
