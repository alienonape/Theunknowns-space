/**
 * One off-chain claim system with several server-side allowlists. Free credits are NEVER airdropped on-chain:
 * the player connects a wallet, signs a message (required on live), and the server credits the arcade balance once
 * per address per list. Collab/activation credits are ordinary credits: they play and earn tickets like paid ones.
 *
 * Lists:
 *  - "alien-holders": holder snapshot (address -> Aliens held at the snapshot block), 1 credit per Alien. delegate.xyz
 *    v2 hot wallets can claim for their vault. "Snapshot coming soon" until a snapshot exists.
 *  - collab/activation lists: api/_data/claim-lists/<name>.json (bundled) or created in /admin / the owner CLI
 *    (stored). { name, label, enabled, perAddress, cap, addresses: { addr: credits } }. cap = total credits for the list.
 *  - "owner-grants": manual top-ups by an admin (each grant claimable once).
 * An address not on a list gets nothing from it. Claim markers live in the admin store (putOnce = once, ever).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { CREDITS_PER_ALIEN, SNAPSHOT_SOON, HOLDER_DELEGATES } from "../../shared/holder-config.mjs";
import { CLAIM_SIG_TTL_MS, GRANTS_LIST, HOLDER_LIST } from "../../shared/claims-config.mjs";
import { claimMessage, delegatedVaults, loadSnapshotAny, recoverSigner } from "./holders-core.mjs";
import { getJSON, getMany, listJSON, listKeys, putJSON, putOnce } from "./admin-store.mjs";
import { signBlob } from "./pay-core.mjs";

const lc = (a) => String(a || "").toLowerCase();
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a || ""));
const bad = (status, error, extra = {}) => ({ status, body: { error, ...extra } });
export const signatureRequired = () => process.env.PAY_MODE === "live" || process.env.VERCEL_ENV === "production";

const LIST_DIR = new URL("../_data/claim-lists/", import.meta.url);
let fileOverride; // tests
export function _setFileLists(lists) {
  fileOverride = lists;
}

function normList(l, source) {
  const addresses = {};
  for (const [a, n] of Object.entries(l.addresses || {})) if (isAddr(a) && Number(n) > 0) addresses[lc(a)] = Math.floor(Number(n));
  const total = Object.values(addresses).reduce((t, n) => t + n, 0);
  return {
    name: l.name,
    label: l.label || l.name,
    kind: "collab",
    enabled: l.enabled !== false,
    perAddress: Number(l.perAddress) || null,
    cap: Number(l.cap) > 0 ? Math.floor(Number(l.cap)) : total,
    addresses,
    total,
    source,
    createdAt: l.createdAt || null,
    createdBy: l.createdBy || null,
  };
}

function fileLists() {
  if (fileOverride !== undefined) return fileOverride.map((l) => normList(l, "file"));
  try {
    if (!existsSync(LIST_DIR)) return [];
    return readdirSync(LIST_DIR)
      .filter((f) => f.endsWith(".json"))
      .map((f) => normList(JSON.parse(readFileSync(new URL(f, LIST_DIR), "utf8")), "file"))
      .filter((l) => l.name);
  } catch {
    return [];
  }
}

/** All collab lists: bundled files, overridden by stored lists of the same name; toggles applied. */
export async function collabLists() {
  const byName = new Map(fileLists().map((l) => [l.name, l]));
  for (const { value } of await listJSON("lists/")) if (value?.name) byName.set(value.name, normList(value, "admin"));
  const toggles = (await getJSON("toggles.json")) || {};
  return [...byName.values()].map((l) => (l.name in toggles ? { ...l, enabled: !!toggles[l.name] } : l)).sort((a, b) => a.name.localeCompare(b.name));
}

export async function holderToggle() {
  const toggles = (await getJSON("toggles.json")) || {};
  return HOLDER_LIST in toggles ? !!toggles[HOLDER_LIST] : true;
}

const markKey = (list, addr) => `claims/${list}/${addr}.json`;
const sumPrefix = (list) => `claimsum/${list}/`;

/** Claimed stats from marker keys only (fast: names carry the credits). */
export async function claimedStats(list) {
  const keys = await listKeys(sumPrefix(list));
  let credits = 0;
  for (const k of keys) credits += Number(k.split("_").pop().replace(".json", "")) || 0;
  return { addresses: keys.length, credits };
}

async function isClaimed(list, addr) {
  return !!(await getJSON(markKey(list, addr)));
}

async function vaultsOf(wallet, fetchImpl) {
  try {
    return await delegatedVaults(wallet, fetchImpl);
  } catch {
    return [];
  }
}

/** Every claim this wallet could make, per list (claimed or not). Independent reads run together; claim markers in one batch. */
async function entriesFor(wallet, { fetchImpl = fetch } = {}) {
  const out = [];
  const [snap, holderOn, vaults, lists, grantRows] = await Promise.all([
    loadSnapshotAny(),
    holderToggle(),
    HOLDER_DELEGATES ? vaultsOf(wallet, fetchImpl) : Promise.resolve([]),
    collabLists(),
    listJSON(`grants/${wallet}/`),
  ]);
  const holder = { list: HOLDER_LIST, label: "Holder credits", kind: "holders", ready: !!snap, enabled: holderOn, items: [] };
  if (snap) {
    holder.block = snap.block;
    holder.totalAliens = snap.total;
    holder.holders = snap.counts.size;
    holder.cap = snap.total;
    const own = snap.counts.get(wallet) || 0;
    if (own) holder.items.push({ address: wallet, credits: own * CREDITS_PER_ALIEN, count: own, via: "owner" });
    for (const v of vaults) {
      const n = snap.counts.get(v) || 0;
      if (n && v !== wallet) holder.items.push({ address: v, credits: n * CREDITS_PER_ALIEN, count: n, via: "delegate" });
    }
  }
  out.push(holder);
  for (const l of lists) {
    const n = l.addresses[wallet] || 0;
    out.push({ list: l.name, label: l.label, kind: "collab", ready: true, enabled: l.enabled, cap: l.cap, items: n ? [{ address: wallet, credits: n, via: "owner" }] : [] });
  }
  const grants = grantRows.map((g) => g.value);
  if (grants.length) out.push({ list: GRANTS_LIST, label: "Owner grant", kind: "grants", ready: true, enabled: true, items: grants.map((g) => ({ address: wallet, credits: g.credits, grantId: g.id, reason: g.reason, via: "grant" })) });
  const keyOf = (e, it) => (it.grantId ? `claims/${GRANTS_LIST}/${it.grantId}.json` : markKey(e.list, it.address));
  const keys = out.flatMap((e) => e.items.map((it) => keyOf(e, it)));
  const have = new Set(keys.length ? (await getMany(keys)).map((r) => r.key) : []);
  for (const e of out) for (const it of e.items) it.claimed = have.has(keyOf(e, it));
  return out;
}

const plural = (n) => `${n} credit${n === 1 ? "" : "s"}`;

export async function claimsStatus(input = {}, { fetchImpl = fetch } = {}) {
  const wallet = lc(input.wallet);
  if (!isAddr(wallet)) return bad(400, "Connect a wallet first.");
  const entries = await entriesFor(wallet, { fetchImpl });
  const lists = [];
  for (const e of entries) {
    if (e.kind === "collab" && !e.items.length) continue; // only show collab lists this wallet is on
    const available = e.enabled ? e.items.filter((i) => !i.claimed).reduce((t, i) => t + i.credits, 0) : 0;
    const onList = e.items.reduce((t, i) => t + i.credits, 0);
    let message;
    if (e.kind === "holders" && !e.ready) message = SNAPSHOT_SOON;
    else if (!e.enabled) message = `${e.label}: paused`;
    else if (!e.items.length) message = e.kind === "holders" ? "This wallet is not in the snapshot: 0 holder credits" : `${e.label}: not on this list`;
    else if (available) message = e.kind === "holders" ? `${plural(available)} for this wallet from the snapshot` : `${e.label}: ${available}`;
    else message = `${e.label}: already claimed`;
    lists.push({ list: e.list, label: e.label, kind: e.kind, ready: e.ready, enabled: e.enabled, available, onList, message, items: e.items, block: e.block, totalAliens: e.totalAliens, holders: e.holders });
  }
  return { status: 200, body: { wallet, signatureRequired: signatureRequired(), lists, available: lists.reduce((t, l) => t + l.available, 0) } };
}

export function claimSignMessage(input = {}, { now = Date.now() } = {}) {
  const wallet = lc(input.wallet);
  if (!isAddr(wallet)) return bad(400, "Connect a wallet first.");
  return { status: 200, body: { message: claimMessage(wallet, input.list || "all", now), issuedAt: now } };
}

async function checkSignature(wallet, input, now, sessionWallet = "") {
  const has = !!input.signature;
  // a live wallet-signed session (SIWE + nonce, checked by the route) for this exact wallet already proves ownership
  if (!has && sessionWallet && lc(sessionWallet) === wallet) return null;
  if (!has && !signatureRequired()) return null;
  const issuedAt = Number(input.issuedAt);
  if (!issuedAt || Math.abs(now - issuedAt) > CLAIM_SIG_TTL_MS) return bad(400, "Sign the claim message again.");
  const signer = recoverSigner(claimMessage(wallet, input.list || "all", issuedAt), input.signature);
  if (lc(signer) !== wallet) return bad(403, "Signature does not match this wallet.");
  if (!(await putOnce(`sigs/${String(input.signature).slice(2, 66)}.json`, { wallet, at: now }))) return bad(409, "That signature was already used. Sign again.");
  return null;
}

/** Claim one list (input.list) or every available list ("all"). */
export async function claimsClaim(input = {}, { fetchImpl = fetch, now = Date.now(), sessionWallet = "" } = {}) {
  const wallet = lc(input.wallet);
  if (!isAddr(wallet)) return bad(400, "Connect a wallet first.");
  const sigErr = await checkSignature(wallet, input, now, sessionWallet);
  if (sigErr) return sigErr;
  const want = input.list && input.list !== "all" ? String(input.list) : null;
  const entries = (await entriesFor(wallet, { fetchImpl })).filter((e) => !want || e.list === want);
  if (want && !entries.length) return bad(404, "No such list.");
  const holder = entries.find((e) => e.list === HOLDER_LIST);
  if (want === HOLDER_LIST && holder && !holder.ready) return bad(409, SNAPSHOT_SOON, { ready: false });
  const granted = [];
  const already = [];
  const capped = [];
  const notOn = entries.filter((e) => !e.items.length).map((e) => e.list);
  // plan every write first (cap per list read once), then write them together; putOnce keeps each claim once, ever
  const plan = [];
  for (const e of entries) {
    if (!e.items.length) continue;
    if (!e.enabled) {
      capped.push({ list: e.list, reason: "paused" });
      continue;
    }
    const open = e.items.filter((it) => {
      if (it.claimed) already.push({ list: e.list, address: it.address });
      return !it.claimed;
    });
    if (!open.length) continue;
    let left = e.cap ? Math.max(0, e.cap - (await claimedStats(e.list)).credits) : Infinity;
    for (const it of open) {
      const credits = Math.min(it.credits, left);
      if (credits <= 0) {
        capped.push({ list: e.list, address: it.address, reason: "cap reached" });
        continue;
      }
      left -= credits;
      plan.push({ e, it, credits });
    }
  }
  const results = await Promise.all(plan.map(async ({ e, it, credits }) => {
    const key = it.grantId ? `claims/${GRANTS_LIST}/${it.grantId}.json` : markKey(e.list, it.address);
    if (!(await putOnce(key, { wallet, address: it.address, credits, at: now, via: it.via }))) return { e, it, credits, ok: false };
    await putJSON(`${sumPrefix(e.list)}${it.grantId || it.address}_${credits}.json`, { at: now });
    return { e, it, credits, ok: true };
  }));
  for (const { e, it, credits, ok } of results) {
    if (!ok) already.push({ list: e.list, address: it.address });
    else granted.push({ list: e.list, label: e.label, address: it.address, credits, count: it.count, via: it.via });
  }
  const credits = granted.reduce((t, g) => t + g.credits, 0);
  if (!credits && !already.length && !capped.length) return bad(404, want === HOLDER_LIST ? "This wallet is not in the snapshot: 0 holder credits." : "This wallet is not on any claim list.", { notOn });
  const receipt = { rid: `cl-${wallet.slice(2, 10)}-${now}-${Math.random().toString(36).slice(2, 8)}`, wallet, credits, lists: granted.map((g) => g.list), purpose: "claim", at: now };
  return { status: 200, body: { credits, granted, already, capped, notOn, receipt, receiptToken: signBlob("receipt", receipt) } };
}

/* ---------- compatibility: /api/holders/* = the alien-holders list only ---------- */
export async function holderStatus(input = {}, { fetchImpl = fetch } = {}) {
  const snap = await loadSnapshotAny();
  if (!snap) return { status: 200, body: { ready: false, message: SNAPSHOT_SOON, creditsPerAlien: CREDITS_PER_ALIEN } };
  const base = { ready: true, block: snap.block, takenAt: snap.takenAt, totalAliens: snap.total, holders: snap.counts.size, merkleRoot: snap.merkleRoot || null, creditsPerAlien: CREDITS_PER_ALIEN };
  const wallet = lc(input.wallet);
  if (!isAddr(wallet)) return { status: 200, body: base };
  const st = await claimsStatus({ wallet }, { fetchImpl });
  const h = st.body.lists.find((l) => l.list === HOLDER_LIST);
  return { status: 200, body: { ...base, wallet, addresses: h.items, snapshotCredits: h.onList, claimable: h.available, message: h.message.replace(/^Holder credits: already claimed$/, "Holder credits for this wallet already claimed") } };
}

export async function holderClaim(input = {}, opts = {}) {
  const r = await claimsClaim({ ...input, list: HOLDER_LIST }, opts);
  if (r.status !== 200) return r;
  return { status: 200, body: { ...r.body, granted: r.body.granted.map((g) => ({ address: g.address, count: g.count, via: g.via })), alreadyClaimed: r.body.already.map((a) => a.address) } };
}
