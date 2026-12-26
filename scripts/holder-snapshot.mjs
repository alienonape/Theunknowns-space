#!/usr/bin/env node
/**
 * Owner-triggered Alien on Ape holder snapshot (ApeChain 33139). Read-only RPC calls, no keys.
 *
 *   node scripts/holder-snapshot.mjs --block 12345678 --write          # the real snapshot → api/_data/holder-snapshot.json
 *   node scripts/holder-snapshot.mjs --block latest --out /tmp/s.json  # dry run somewhere else
 *   node scripts/holder-snapshot.mjs --block latest --limit 25 --out /tmp/s.json
 *
 * Reads totalSupply, tokenByIndex and ownerOf AT the given block and writes an ADDRESS -> Aliens-held map
 * (owner at that block, lowercased) plus a keccak merkle root (leaf = keccak256(abi.encodePacked(address holder,
 * uint256 count)), sorted pairs, OpenZeppelin MerkleProof compatible) so the same list can back an on-chain claim.
 * After writing, redeploy so the API picks the file up. Each address claims its count once, ever.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { keccak_256 } from "@noble/hashes/sha3";
import { ALIEN_CHAIN_ID, ALIEN_CONTRACT, APECHAIN_RPC } from "../shared/holder-config.mjs";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true]);
    return acc;
  }, []),
);
const RPC = args.rpc || APECHAIN_RPC;
const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT = resolve(here, "../api/_data/holder-snapshot.json");
if (!args.block) {
  console.error("Pass --block <number|latest>. The snapshot block is the owner's call.");
  process.exit(2);
}
if (!args.out && !args.write) {
  console.error(`Pass --write to write ${DEFAULT_OUT}, or --out <file> for a dry run.`);
  process.exit(2);
}
const OUT = args.out ? resolve(String(args.out)) : DEFAULT_OUT;

let rid = 1;
async function batch(calls, tries = 4) {
  const body = calls.map(([method, params]) => ({ jsonrpc: "2.0", id: rid++, method, params }));
  for (let t = 0; ; t += 1) {
    try {
      const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
      const data = await res.json();
      const byId = new Map((Array.isArray(data) ? data : [data]).map((d) => [d.id, d]));
      return body.map((b) => {
        const d = byId.get(b.id);
        if (!d || d.error) throw new Error(d?.error?.message || "missing result");
        return d.result;
      });
    } catch (e) {
      if (t >= tries) throw e;
      await new Promise((r) => setTimeout(r, 500 * 2 ** t));
    }
  }
}
const pad = (n) => BigInt(n).toString(16).padStart(64, "0");
const call = (data, tag) => ["eth_call", [{ to: ALIEN_CONTRACT, data }, tag]];

const [chainHex, headHex] = await batch([["eth_chainId", []], ["eth_blockNumber", []]]);
if (Number(BigInt(chainHex)) !== ALIEN_CHAIN_ID) throw new Error(`RPC is chain ${Number(BigInt(chainHex))}, expected ${ALIEN_CHAIN_ID}`);
const block = args.block === "latest" ? Number(BigInt(headHex)) : Number(args.block);
if (!Number.isInteger(block) || block <= 0 || block > Number(BigInt(headHex))) throw new Error(`Bad block ${args.block}`);
const tag = "0x" + block.toString(16);
const [[supplyHex], [blk]] = await Promise.all([batch([call("0x18160ddd", tag)]), batch([["eth_getBlockByNumber", [tag, false]]])]);
const supply = Number(BigInt(supplyHex));
const n = args.limit ? Math.min(supply, Number(args.limit)) : supply;
console.error(`ApeChain block ${block} · totalSupply ${supply} · reading ${n} tokens`);

const CHUNK = 50;
const ids = [];
for (let i = 0; i < n; i += CHUNK) {
  const res = await batch(Array.from({ length: Math.min(CHUNK, n - i) }, (_, k) => call("0x4f6ccce7" + pad(i + k), tag)));
  ids.push(...res.map((h) => Number(BigInt(h))));
}
const tokens = [];
for (let i = 0; i < ids.length; i += CHUNK) {
  const part = ids.slice(i, i + CHUNK);
  const res = await batch(part.map((id) => call("0x6352211e" + pad(id), tag)));
  res.forEach((h, k) => tokens.push([part[k], "0x" + h.slice(-40).toLowerCase()]));
  if ((i / CHUNK) % 10 === 0) console.error(`  owners ${Math.min(i + CHUNK, ids.length)}/${ids.length}`);
}
tokens.sort((a, b) => a[0] - b[0]);
if (new Set(tokens.map((t) => t[0])).size !== tokens.length) throw new Error("duplicate token ids");

const counts = new Map();
for (const [, owner] of tokens) counts.set(owner, (counts.get(owner) || 0) + 1);
counts.delete("0x0000000000000000000000000000000000000000");
const holders = Object.fromEntries([...counts.entries()].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)));
const total = Object.values(holders).reduce((t, n) => t + n, 0);

const hex = (u8) => Buffer.from(u8).toString("hex");
const leaf = ([addr, n]) => keccak_256(Buffer.from(addr.slice(2) + pad(n), "hex"));
let level = Object.entries(holders).map(leaf);
while (level.length > 1) {
  const next = [];
  for (let i = 0; i < level.length; i += 2) {
    if (i + 1 === level.length) next.push(level[i]);
    else {
      const [a, b] = Buffer.compare(Buffer.from(level[i]), Buffer.from(level[i + 1])) <= 0 ? [level[i], level[i + 1]] : [level[i + 1], level[i]];
      next.push(keccak_256(new Uint8Array([...a, ...b])));
    }
  }
  level = next;
}
const snap = {
  version: 2,
  by: "address",
  chainId: ALIEN_CHAIN_ID,
  contract: ALIEN_CONTRACT,
  block,
  blockTimestamp: Number(BigInt(blk.timestamp)),
  takenAt: new Date().toISOString(),
  totalSupply: supply,
  tokensRead: tokens.length,
  partial: n < supply,
  holderCount: Object.keys(holders).length,
  totalAliens: total,
  creditsPerAlien: 1,
  leaf: "keccak256(abi.encodePacked(address holder, uint256 count)), sorted-pair tree",
  merkleRoot: level.length ? "0x" + hex(level[0]) : null,
  holders,
};
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(snap));
console.error(`wrote ${OUT}: ${snap.holderCount} addresses holding ${total} Aliens, root ${snap.merkleRoot}${snap.partial ? " (PARTIAL, --limit)" : ""}`);
