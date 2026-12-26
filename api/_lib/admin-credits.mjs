/**
 * Owner admin: read-only credit monitoring for /nimda.
 *  - creditLookup(q): one player by X handle (with or without @) or wallet → current coins (server ledger), pending
 *    owner grants (sent from "Add credits" but not claimed yet), recent grants with claimed/waiting status, recent
 *    coins received, and the linked wallet / X handle.
 *  - balancesFor(wallets): batched coins for many wallets (X-links column). One index read of ledger/ + grants/ and
 *    chunked MGETs; never one call per row.
 * Reads admin-store keys only (Upstash "unknowns:admin:" on production). Never writes, except the caller's audit row.
 */
import { getJSON, getMany, listJSON, listKeys } from "./admin-store.mjs";
import { creditBalanceOf } from "./ledger-core.mjs";
import { GRANTS_LIST } from "../../shared/claims-config.mjs";

const lc = (a) => String(a || "").trim().toLowerCase();
const isAddr = (a) => /^0x[0-9a-f]{40}$/.test(lc(a));
const HANDLE = /^[a-z0-9_]{1,15}$/;
const tail = (k) => k.split("/").pop().replace(/\.json$/, "");
const outKey = (w, n) => `ledger/${w}/out/${String(n).padStart(9, "0")}.json`;
const claimKey = (id) => `claims/${GRANTS_LIST}/${id}.json`;

/** "@Name" / "name" → { kind:"handle", handle }, "0x…" → { kind:"wallet", wallet }, else { error }. */
export function parseLookup(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return { error: "Type an X handle or a wallet address." };
  if (s.length > 64) return { error: "Too long. Type an X handle or a 0x wallet address." };
  if (/^0x/i.test(s)) return isAddr(s) ? { kind: "wallet", wallet: lc(s) } : { error: "That wallet address is not valid (0x + 40 hex characters)." };
  const h = s.replace(/^@/, "").toLowerCase();
  if (!HANDLE.test(h)) return { error: "That X handle is not valid (letters, numbers and _ only, up to 15)." };
  return { kind: "handle", handle: h };
}

/** Grants sent to a wallet with their claim status (claimed rows carry claimedAt). Newest first. */
async function grantsOf(w) {
  const grants = (await listJSON(`grants/${w}/`)).map((g) => g.value).filter(Boolean);
  const marks = new Map((grants.length ? await getMany(grants.map((g) => claimKey(g.id))) : []).map((r) => [r.key, r.value]));
  return grants
    .map((g) => {
      const m = marks.get(claimKey(g.id));
      return { id: g.id, credits: Number(g.credits) || 0, reason: String(g.reason || ""), at: Number(g.at) || 0, by: g.actor || "", claimed: !!m, claimedAt: m ? Number(m.at) || null : null, claimedCredits: m ? Number(m.credits) || 0 : 0 };
    })
    .sort((a, b) => b.at - a.at);
}

export async function creditLookup(raw) {
  const p = parseLookup(raw);
  if (p.error) return { status: 400, body: { error: p.error } };
  let wallet = p.wallet || "";
  let x = null;
  if (p.kind === "handle") {
    const hit = (await listJSON("gate/bind/x/")).find((e) => lc(e.value?.username) === p.handle);
    if (!hit) return { status: 200, body: { found: false, query: `@${p.handle}`, message: `No wallet is linked to @${p.handle}. Check the spelling or look up their wallet.` } };
    wallet = lc(hit.value.wallet);
    x = { xid: tail(hit.key), username: hit.value.username || p.handle, linkedAt: Number(hit.value.at) || null };
  } else {
    const wb = await getJSON(`gate/bind/wallet/${wallet}.json`);
    if (wb?.xid) x = { xid: String(wb.xid), username: wb.username || "", linkedAt: Number(wb.at) || null };
  }
  if (!isAddr(wallet)) return { status: 200, body: { found: false, query: String(raw).trim(), message: "That X link has no wallet." } };
  const [coins, grants, inRows] = await Promise.all([creditBalanceOf(wallet), grantsOf(wallet), listJSON(`ledger/${wallet}/in/`)]);
  const received = inRows
    .map((r) => ({ credits: Number(r.value?.credits) || 0, source: String(r.value?.source || ""), at: Number(r.value?.at) || 0 }))
    .sort((a, b) => b.at - a.at)
    .slice(0, 10);
  const pending = grants.filter((g) => !g.claimed).reduce((t, g) => t + g.credits, 0);
  if (!x && !grants.length && !inRows.length && !coins) {
    return { status: 200, body: { found: false, query: wallet, wallet, message: "No coins, credit sends or X link for this wallet yet." } };
  }
  return { status: 200, body: { found: true, query: p.kind === "handle" ? `@${p.handle}` : wallet, wallet, x, coins, pending, grants: grants.slice(0, 20), received } };
}

/** Coins (and unclaimed grant credits) for many wallets with batched reads. Returns { [wallet]: { coins, pending } }. */
export async function balancesFor(wallets) {
  const ws = [...new Set((wallets || []).map(lc).filter(isAddr))];
  const out = Object.fromEntries(ws.map((w) => [w, { coins: 0, pending: 0 }]));
  if (!ws.length) return out;
  const want = new Set(ws);
  const [ledgerKeys, grantKeys] = await Promise.all([listKeys("ledger/"), listKeys("grants/")]);
  const inKeys = [];
  const lastN = new Map();
  for (const k of ledgerKeys) {
    const m = k.match(/^ledger\/(0x[0-9a-f]{40})\/(in|out)\/(.+)\.json$/);
    if (!m || !want.has(m[1])) continue;
    if (m[2] === "in") inKeys.push(k);
    else lastN.set(m[1], Math.max(lastN.get(m[1]) || 0, Number(m[3]) || 0));
  }
  // last out row per wallet, plus the next slot (an index can lag a just-written debit)
  const outKeys = [...lastN].flatMap(([w, n]) => [outKey(w, n), outKey(w, n + 1)]);
  const myGrantKeys = grantKeys.filter((k) => want.has(k.split("/")[1]));
  const rows = new Map((await getMany([...inKeys, ...outKeys, ...myGrantKeys])).map((r) => [r.key, r.value]));
  const inSum = new Map();
  for (const k of inKeys) {
    const w = k.split("/")[1];
    inSum.set(w, (inSum.get(w) || 0) + (Number(rows.get(k)?.credits) || 0));
  }
  for (const w of ws) {
    const n = lastN.get(w) || 0;
    const last = n ? rows.get(outKey(w, n + 1)) || rows.get(outKey(w, n)) : null;
    out[w].coins = Math.max(0, (inSum.get(w) || 0) - (Number(last?.total) || 0));
  }
  const grants = myGrantKeys.map((k) => ({ w: k.split("/")[1], g: rows.get(k) })).filter((x) => x.g && x.g.id && out[x.w]);
  const marks = new Set(grants.length ? (await getMany(grants.map((x) => claimKey(x.g.id)))).map((r) => r.key) : []);
  for (const { w, g } of grants) if (!marks.has(claimKey(g.id))) out[w].pending += Number(g.credits) || 0;
  return out;
}
