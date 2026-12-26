/** Off-chain free-credit claims. Credits are NEVER airdropped on-chain: a wallet signs, the server credits its arcade balance. */
export const HOLDER_LIST = "alien-holders";
export const GRANTS_LIST = "owner-grants";
export const RESERVED_LISTS = [HOLDER_LIST, GRANTS_LIST, "all"];
export const MAX_CREDITS_PER_ADDRESS = 10000;
export const MAX_LIST_ADDRESSES = 20000;
export const CLAIM_SIG_TTL_MS = 10 * 60_000;
export const slugList = (s) =>
  String(s || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
