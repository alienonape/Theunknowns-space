/**
 * Holder credits, BY WALLET ADDRESS. The owner runs scripts/holder-snapshot.mjs at a chosen block, which
 * writes api/_data/holder-snapshot.json: { holders: { "<owner address lowercased>": <Aliens held at that block> } }.
 * Until that file exists every endpoint answers "snapshot coming soon".
 * Each snapshot address can claim its count once, ever (the key is the address, not a token id).
 * Aliens bought or moved after the snapshot give nothing; an address not in the snapshot gets 0.
 * Total is the sum of counts, so at most 3,333. delegate.xyz v2 hot wallets can claim for their vault addresses.
 */
import { existsSync, readFileSync } from "node:fs";
import { keccak_256 } from "@noble/hashes/sha3";
import { secp256k1 } from "@noble/curves/secp256k1";
import { ALIEN_CONTRACT, APECHAIN_RPC, CREDITS_PER_ALIEN, DELEGATE_V2, SNAPSHOT_SOON } from "../../shared/holder-config.mjs";
import { getJSON } from "./admin-store.mjs";

const SNAP_URL = new URL("../_data/holder-snapshot.json", import.meta.url);
let snapCache = null;
let snapOverride; // tests

export function _setSnapshot(s) {
  snapOverride = s;
  snapCache = null;
}

/** Snapshot uploaded through /admin (stored) wins over the bundled file. */
let anyCache = null; // { at, value }: the stored snapshot is large and rarely changes, so each instance keeps it a minute
const ANY_TTL_MS = 60_000;
export function _clearSnapshotCache() { anyCache = null; }
export async function loadSnapshotAny() {
  if (snapOverride !== undefined) return snapOverride ? index(snapOverride) : null;
  if (anyCache && Date.now() - anyCache.at < ANY_TTL_MS) return anyCache.value;
  let value = null;
  try {
    const up = await getJSON("snapshot/holder-snapshot.json");
    if (up) value = { ...index(up), source: "admin-upload" };
  } catch {}
  if (!value) { const f = loadSnapshot(); value = f ? { ...f, source: "file" } : null; }
  anyCache = { at: Date.now(), value };
  return value;
}

export function indexSnapshot(s) {
  return index(s);
}

export function loadSnapshot() {
  if (snapOverride !== undefined) return snapOverride ? index(snapOverride) : null;
  if (snapCache) return snapCache;
  try {
    if (!existsSync(SNAP_URL)) return null;
    snapCache = index(JSON.parse(readFileSync(SNAP_URL, "utf8")));
    return snapCache;
  } catch {
    return null;
  }
}

function index(s) {
  if (!s || !s.block) return null;
  const counts = new Map();
  if (s.holders && typeof s.holders === "object") {
    for (const [addr, n] of Object.entries(s.holders)) if (Number(n) > 0) counts.set(String(addr).toLowerCase(), Math.floor(Number(n)));
  } else return null;
  let total = 0;
  for (const n of counts.values()) total += n;
  return { ...s, counts, total };
}

const lc = (a) => String(a || "").toLowerCase();
const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a || ""));

async function rpc(method, params, fetchImpl) {
  const res = await fetchImpl(APECHAIN_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json();
  if (data.error) throw new Error(data.error.message || "rpc error");
  return data.result;
}

/** Vaults that delegated to `hot` (all rights, this contract, or a token of this contract) on delegate.xyz v2. */
export async function delegatedVaults(hot, fetchImpl = fetch) {
  const pad = (h) => h.replace(/^0x/, "").toLowerCase().padStart(64, "0");
  const raw = String(await rpc("eth_call", [{ to: DELEGATE_V2, data: "0x42f87c25" + pad(hot) }, "latest"], fetchImpl)).replace(/^0x/, "");
  if (raw.length < 128) return [];
  const word = (i) => raw.slice(i * 64, i * 64 + 64);
  const len = parseInt(word(1), 16);
  const out = new Set();
  for (let k = 0; k < Math.min(len, 200); k += 1) {
    const b = 2 + k * 7;
    const type = parseInt(word(b), 16);
    const from = "0x" + word(b + 2).slice(24);
    const contract = "0x" + word(b + 4).slice(24);
    if (type === 1 || ((type === 2 || type === 3) && contract.toLowerCase() === ALIEN_CONTRACT)) out.add(from.toLowerCase());
  }
  return [...out];
}

/** The message a wallet signs to claim free credits (off-chain; nothing is sent on-chain). */
export function claimMessage(wallet, list, issuedAt) {
  return `Unknowns Arcade free credits claim\nWallet: ${lc(wallet)}\nList: ${list || "all"}\nIssued: ${issuedAt}\nThis signature costs nothing and sends no transaction.`;
}

/** EIP-191 personal_sign recovery. */
export function recoverSigner(message, signature) {
  const sig = String(signature || "").replace(/^0x/, "");
  if (sig.length !== 130) return null;
  const msg = new TextEncoder().encode(message);
  const prefix = new TextEncoder().encode(`\x19Ethereum Signed Message:\n${msg.length}`);
  const hash = keccak_256(new Uint8Array([...prefix, ...msg]));
  let v = parseInt(sig.slice(128, 130), 16);
  if (v >= 27) v -= 27;
  try {
    const s = secp256k1.Signature.fromCompact(sig.slice(0, 128)).addRecoveryBit(v);
    const pub = s.recoverPublicKey(hash).toRawBytes(false).slice(1);
    return "0x" + Buffer.from(keccak_256(pub).slice(12)).toString("hex");
  } catch {
    return null;
  }
}


export { holderStatus, holderClaim } from "./claims-core.mjs";
