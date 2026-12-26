/**
 * Owner admin (/admin). Allowlist is server config: these wallets, plus any in the ADMIN_WALLETS env (comma-separated).
 * Keymaster: 0xf563fac20FE0f85E573fEFEe0013d5a2062A41d3. NEVER_ADMIN can't be added, even through the env.
 */
export const ADMIN_WALLETS = ["0xf563fac20fe0f85e573fefee0013d5a2062a41d3"];
export const NEVER_ADMIN = ["0x3c10ff39f8e372c03e8ed03b241655c1bb0ad2ba"];
export const ADMIN_SESSION_MS = 60 * 60_000; // 1 hour
export const ADMIN_NONCE_MS = 5 * 60_000;
export const CLI_ACTOR = "assistant-cli";
