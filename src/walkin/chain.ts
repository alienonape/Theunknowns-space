/** Read-only ApeChain checks for Alien on Ape ownership + delegate.xyz v2. No signing, no transactions. */
export const APECHAIN_RPC = "https://rpc.apechain.com/http";
export const ALIEN_CONTRACT = "0xf32af230cb32db30e81dcc8fc88b88dbe989cae6";
export const DELEGATE_V2 = "0x00000000000000447e69651d841bd8d104bed493";

let rid = 1;
async function rpc(method: string, params: unknown[]): Promise<string> {
  const res = await fetch(APECHAIN_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: rid++, method, params }),
  });
  const data = await res.json();
  if (data.error) throw new Error(data.error.message || "RPC error");
  return data.result as string;
}
const pad = (hex: string) => hex.replace(/^0x/, "").toLowerCase().padStart(64, "0");
const call = (to: string, data: string) => rpc("eth_call", [{ to, data }, "latest"]);

export function isAddress(a: string) {
  return /^0x[0-9a-fA-F]{40}$/.test(a.trim());
}

export async function blockNumber(): Promise<number> {
  return parseInt(await rpc("eth_blockNumber", []), 16);
}

/** Every Alien the wallet owns (no per-wallet cap), read 25 at a time. */
async function ownedIds(owner: string): Promise<{ count: number; ids: number[] }> {
  const count = parseInt(await call(ALIEN_CONTRACT, "0x70a08231" + pad(owner)), 16) || 0;
  const ids: number[] = [];
  for (let i = 0; i < count; i += 25) {
    const part = await Promise.all(
      Array.from({ length: Math.min(25, count - i) }, (_, k) => call(ALIEN_CONTRACT, "0x2f745c59" + pad(owner) + pad((i + k).toString(16))).then((h) => parseInt(h, 16))),
    );
    ids.push(...part);
  }
  return { count, ids };
}

/** Vaults that delegated to `hot` for all, for the Alien contract, or for a specific Alien token. */
async function delegatedVaults(hot: string): Promise<string[]> {
  const raw = (await call(DELEGATE_V2, "0x42f87c25" + pad(hot))).replace(/^0x/, "");
  if (raw.length < 128) return [];
  const word = (i: number) => raw.slice(i * 64, i * 64 + 64);
  const len = parseInt(word(1), 16);
  const out = new Set<string>();
  for (let k = 0; k < Math.min(len, 200); k += 1) {
    const b = 2 + k * 7; // type, to, from, rights, contract, tokenId, amount
    const type = parseInt(word(b), 16);
    const from = "0x" + word(b + 2).slice(24);
    const contract = "0x" + word(b + 4).slice(24);
    if (type === 1 || ((type === 2 || type === 3) && contract.toLowerCase() === ALIEN_CONTRACT)) out.add(from.toLowerCase());
  }
  return [...out];
}

export type AlienCheck = { address: string; direct: number[]; delegated: { vault: string; ids: number[] }[]; total: number; block: number };

export async function checkAliens(address: string): Promise<AlienCheck> {
  const a = address.trim().toLowerCase();
  const [block, mine, vaults] = await Promise.all([blockNumber(), ownedIds(a), delegatedVaults(a).catch(() => [])]);
  const delegated = (await Promise.all(vaults.map(async (v) => ({ vault: v, ids: (await ownedIds(v)).ids })))).filter((d) => d.ids.length);
  const all = new Set<number>([...mine.ids, ...delegated.flatMap((d) => d.ids)]);
  return { address: a, direct: mine.ids, delegated, total: all.size, block };
}
