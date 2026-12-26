/** Per-wallet Mint Pass cap. Never shown in public UI copy, rules, FAQ, boards, cards, or meta. */
export const MAX_MINT_PASSES_PER_WALLET = 33;

/** Shown only in-game at the moment a wallet is awarded its last pass. Never names the cap. */
export const PASS_MAX_MESSAGE =
  "You've maxed out: this wallet holds the most Mint Passes it can. Keep playing for the leaderboard.";

/** Shown only on the leftover-credit transfer confirm, and only at that same moment. */
export const CREDIT_TRANSFER_WARNING = "Make sure this is the correct address. Credits are not refundable.";

export const TRANSFER_SIG_TTL_MS = 10 * 60_000;
