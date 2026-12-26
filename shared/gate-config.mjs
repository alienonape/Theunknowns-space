/**
 * Anti-exploit play gate: EVERY threshold lives here. Server code imports this file; nothing else hard-codes a limit.
 * Env overrides (optional) are read in api/_lib/gate-core.mjs via gateConfig().
 */
export const GATE = {
  /** "enforce": wallet signature + X + captcha + minimums required to play. "off": legacy preview behaviour. Env GATE_MODE. */
  mode: "enforce",

  session: { ttlMs: 12 * 60 * 60_000, nonceTtlMs: 10 * 60_000 },

  /** X (Twitter) account minimums. Env X_MIN_AGE_DAYS / X_MIN_FOLLOWERS / X_REJECT_DEFAULT_AVATAR. */
  x: {
    minAccountAgeDays: 30,
    minFollowers: 25,
    rejectDefaultAvatar: true,
    /** OAuth 2.0 scopes. users.read needs tweet.read on X. offline.access is not requested (no refresh tokens kept). */
    scopes: ["users.read", "tweet.read"],
    authorizeUrl: "https://x.com/i/oauth2/authorize",
    tokenUrl: "https://api.x.com/2/oauth2/token",
    meUrl: "https://api.x.com/2/users/me?user.fields=created_at,public_metrics,profile_image_url,verified",
    stateTtlMs: 10 * 60_000,
  },

  /** ApeChain wallet history. Pass if txCount >= minTx OR first tx is at least minFirstTxAgeDays old. Alien holders bypass. */
  wallet: {
    minTx: 5,
    minFirstTxAgeDays: 7,
    rpc: "https://rpc.apechain.com/http",
    /** Blockscout-compatible explorer API (ApeScan is Etherscan-family; apechain.calderaexplorer.xyz is Blockscout). Env APECHAIN_EXPLORER_API. */
    explorerApi: "https://apechain.calderaexplorer.xyz/api",
    alienContract: "0xf32af230cb32db30e81dcc8fc88b88dbe989cae6",
    cacheMs: 30 * 60_000,
  },

  /** Cloudflare Turnstile. Preview uses Cloudflare's always-pass TEST keys unless real keys are set in env. */
  turnstile: {
    verifyUrl: "https://challenges.cloudflare.com/turnstile/v0/siteverify",
    testSiteKey: "1x00000000000000000000AA",
    testSecretKey: "1x0000000000000000000000000000000AA",
  },

  /**
   * Rate limits: [max requests, window seconds]. Each action is limited per wallet, per IP and per device id.
   * "score" covers /api/arcade/die and /api/arcade/end.
   * "quote" is generous so a normal continue / insert-coin flow never 429s; "pay" covers verify.
   * "continue" covers mid-run continue-pay. Abuse still trips IP/device caps.
   */
  rateLimits: {
    auth: { wallet: [10, 600], ip: [30, 600], device: [15, 600] },
    /** sign-in message requests: cheap (a signed blob, nothing stored), so refreshes and retries never lock a player out */
    nonce: { wallet: [60, 600], ip: [240, 600], device: [90, 600] },
    /** login: every attempt is capped loosely (abuse), and only FAILED signatures count toward the strict "loginFail" cap */
    login: { wallet: [40, 600], ip: [200, 600], device: [60, 600] },
    loginFail: { wallet: [8, 300], ip: [40, 300], device: [12, 300] },
    start: { wallet: [30, 600], ip: [90, 600], device: [40, 600] },
    // score / continue need a signed run token from a start that already passed the wallet+ip+device limits, so they
    // count per wallet only (each extra dimension is one more Upstash command on every run)
    score: { wallet: [60, 600] },
    claim: { wallet: [10, 600], ip: [30, 600], device: [15, 600] },
    award: { wallet: [12, 3600], ip: [40, 3600], device: [15, 3600] },
    transfer: { wallet: [3, 3600], ip: [10, 3600], device: [5, 3600] },
    redeem: { wallet: [12, 3600], ip: [40, 3600], device: [15, 3600] },
    quote: { wallet: [180, 600], ip: [400, 600], device: [240, 600] },
    pay: { wallet: [160, 600], ip: [300, 600], device: [200, 600] }, // verify is polled while a real tx confirms
    continue: { wallet: [60, 600] },
    /** mid-run ticket check (/api/arcade/check): the client sends at most one every few seconds while a run is live */
    check: { wallet: [400, 600], ip: [900, 600], device: [500, 600] },
    /** owner admin (xrelease / xbinds and other privileged admin writes) */
    admin: { wallet: [30, 600], ip: [60, 600] },
    /** owner admin gift credits: sends/undos, and the gift tab's reads (list + wallet lookups) */
    admingift: { wallet: [20, 600], ip: [20, 600] },
    admingiftread: { wallet: [120, 600], ip: [120, 600] },
    /** owner admin sign-in (nonce + login): per IP, behind Vercel Authentication on the private admin project */
    adminauth: { ip: [30, 600] },
  },
};

/** "offchain" (server ledger + EIP-712 vouchers) or "onchain" (soulbound pass contract burned by TheUnknowns.passMint). Env PASS_MODE. */
export const PASS_MODE_DEFAULT = "offchain";
export const VOUCHER_TTL_MS = 24 * 60 * 60_000;
