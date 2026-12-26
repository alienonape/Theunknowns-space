/**
 * Pricing + payment config. One play = 1 credit = $0.25 USD.
 * Players pay with any enabled asset at the live USD equivalent, quoted by the server,
 * locked for QUOTE_TTL_MS, and verified on-chain against that locked quote.
 *
 * Add a chain/token: append an entry to PAY_ASSETS (set enabled: true once its RPC,
 * price sources and confirmations are checked). Nothing else in the code needs to change.
 */
export const USD_PER_CREDIT = 0.25;
export const GOLD_CREDITS = 4; // $1 gold token = 4 credits
/** Payment recipient for every credit purchase (APE + any EVM token). Owner instruction, Nov 10 2026. */
export const TREASURY = "0xf563fac20FE0f85E573fEFEe0013d5a2062A41d3";
/** OpenSea-verified wallet: Mint Pass contract owner/deployer only, NOT a payment recipient. */
export const OPENSEA_OWNER = "0x3c10ff39F8E372c03e8Ed03b241655c1BB0ad2bA";
export const QUOTE_TTL_MS = 120_000; // quote is locked for 2 minutes
export const LATE_GRACE_MS = 30_000; // block mined up to 30 s after expiry still counts as on time
export const MAX_SOURCE_SPREAD = 0.02; // price sources must agree within 2% or no quote is issued
export const LATE_TOLERANCE = 0.01; // late payments are re-priced live; 1% tolerance before credits are cut
export const MAX_CREDITS_PER_QUOTE = 100; // $25 per checkout

/**
 * price: which feeds to read. coinbase = product id, coingecko = coin id, kraken = pair.
 * fixedUsd = a stablecoin pegged price (still cross-checked against `peg` feeds when present).
 */
export const PAY_ASSETS = [
  {
    id: "ape-apechain",
    label: "APE · APECHAIN",
    chainId: 33139,
    chain: "ApeChain",
    symbol: "APE",
    kind: "native",
    decimals: 18,
    displayDecimals: 4,
    rpc: "https://rpc.apechain.com/http",
    explorer: "https://apescan.io/tx/",
    confirmations: 1,
    price: { coinbase: "APE-USD", coingecko: "apecoin", kraken: "APEUSD" },
    enabled: true,
  },
  // ETH checkout is live on Ethereum, Robinhood Chain and Base (same treasury, USD-locked quote).
  {
    id: "eth-ethereum",
    label: "ETH · ETHEREUM",
    chainId: 1,
    chain: "Ethereum",
    symbol: "ETH",
    kind: "native",
    decimals: 18,
    displayDecimals: 6,
    rpc: "https://ethereum-rpc.publicnode.com",
    explorer: "https://etherscan.io/tx/",
    confirmations: 6,
    price: { coinbase: "ETH-USD", coingecko: "ethereum", kraken: "ETHUSD" },
    enabled: true,
  },
  {
    // Robinhood Chain mainnet (Arbitrum Orbit L2, ETH gas). Verified Nov 10 2026: eth_chainId = 0x1237 (4663).
    id: "eth-robinhood",
    label: "ETH · ROBINHOOD CHAIN",
    chainId: 4663,
    chain: "Robinhood Chain",
    symbol: "ETH",
    kind: "native",
    decimals: 18,
    displayDecimals: 6,
    rpc: "https://rpc.mainnet.chain.robinhood.com",
    explorer: "https://robinhoodchain.blockscout.com/tx/",
    confirmations: 1,
    price: { coinbase: "ETH-USD", coingecko: "ethereum", kraken: "ETHUSD" },
    enabled: true,
  },
  {
    id: "eth-base",
    label: "ETH · BASE",
    chainId: 8453,
    chain: "Base",
    symbol: "ETH",
    kind: "native",
    decimals: 18,
    displayDecimals: 6,
    rpc: "https://mainnet.base.org",
    explorer: "https://basescan.org/tx/",
    confirmations: 3,
    price: { coinbase: "ETH-USD", coingecko: "ethereum", kraken: "ETHUSD" },
    enabled: true,
  },
];

export function assetById(id) {
  return PAY_ASSETS.find((a) => a.id === id) || null;
}

export function clampCredits(n) {
  const x = Math.floor(Number(n));
  if (!Number.isFinite(x)) return 1;
  return Math.min(MAX_CREDITS_PER_QUOTE, Math.max(1, x));
}

export function usdLabel(credits) {
  const usd = credits * USD_PER_CREDIT;
  return usd < 1 ? `${Math.round(usd * 100)}¢` : `$${usd.toFixed(2)}`;
}
