import { OPENSEA_OWNER as OWNER, TREASURY as PAY_TO } from "../shared/pay-config.mjs";
/** Payment recipient for credit purchases (single source: shared/pay-config.mjs). */
export const TREASURY = PAY_TO;
/** OpenSea-verified wallet (Mint Pass owner only). */
export const OPENSEA_OWNER = OWNER;
export const CHAIN_ID = 33139;
export const CHAIN_NAME = "ApeChain";
export const SUPPLY = 3333;
export const ALIEN_ON_APE = "0xF32Af230cB32dB30E81dcc8fc88B88DBE989cae6";

export function alienTokenId(index: number): number {
  return 8801 + index;
}

export function alienTokenIds(count: number): number[] {
  return Array.from({ length: Math.max(0, count) }, (_, index) => alienTokenId(index));
}
export const SITE_HOST = "theunknowns.space";
/** Every Share to X tags the project account. The post carries ONE link (the /s/ card link) so X shows the big image. */
export const X_TAG = "@unknownsbyaoa";
export const SITE_URL = "https://theunknowns.space";
/** 1 play = 1 credit = $0.25 USD. Paid in APE or any enabled EVM token at the live USD equivalent (server quote). */
export const PLAY_USD_LABEL = "$0.25";
export const CREDIT_CENTS = 25;
export const CREDIT_LABEL = "25¢";
/** One coin (the gold Unknowns token) = 1 credit = 25¢. There is no other coin. */
export const COIN_LABEL = "1 coin = 1 credit = 25¢";
export const EVM_TREASURY = TREASURY;

export const HOLDER_ADDRESS = "0xA11E000000000000000000000000000000003339";
export const VISITOR_ADDRESS = "0xB07A000000000000000000000000000000003339";

/** Example figures only. Not a live pool and not a promise. */
export const EXAMPLE_ODDS = {
  poolTickets: 8420,
  mintPasses: 3,
};

export type Tile = {
  id: number;
  name: string;
  color: string;
  ink: string;
  freq: number;
  bits: string;
};

export const TILES: Tile[] = [
  { id: 0, name: "DRIFT", color: "#ff148c", ink: "#1a0610", freq: 329.63, bits: "1000001000001000001000001" },
  { id: 1, name: "MOSS", color: "#1f9d64", ink: "#04140c", freq: 392, bits: "0010000100111110010000100" },
  { id: 2, name: "HALO", color: "#ffd2e6", ink: "#3a1024", freq: 493.88, bits: "0111010001100011000101110" },
  { id: 3, name: "CORE", color: "#d7ffe9", ink: "#062016", freq: 587.33, bits: "1111110001101011000111111" },
];

export function roundTiming(round: number): { on: number; gap: number } {
  return {
    on: Math.max(170, 620 - (round - 1) * 55),
    gap: Math.max(80, 260 - (round - 1) * 22),
  };
}

export function timingPoints(reactionMs: number): number {
  const fast = 180;
  const slow = 900;
  if (reactionMs <= fast) return 25;
  if (reactionMs >= slow) return 0;
  return Math.round((25 * (slow - reactionMs)) / (slow - fast));
}

export function baseTickets(score: number): number {
  if (score <= 0) return 0;
  if (score < 250) return 1;
  if (score < 450) return 2;
  if (score < 700) return 3;
  if (score < 1000) return 4;
  return 5;
}


export function xIntentLink(text: string, url: string): string {
  return `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
}

export function passTag(n: number): string {
  const v = Math.floor(Number(n) || 0);
  if (!(v > 0)) return "";
  return `#${String(v).padStart(4, "0")}`;
}

/** Short hype for the X compose box. No mint price, no Gold/Silver/1/1. */
export function mintPassShareText(passNo: number): string {
  const tag = passTag(passNo);
  if (!tag) return "";
  return `Mint Pass granted ${tag} 👽 I earned it in The Unknowns arcade ${X_TAG}`;
}

export function shortAddr(addr: string): string {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function utcDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function xIntent(outcome: "win" | "lose", score: number, tickets: number, best: number): string {
  const text =
    outcome === "win"
      ? `I decoded the signal. Score ${score}. ${tickets} tickets toward a Mint Pass. ${X_TAG}\n${SITE_HOST}`
      : `Signal lost. Try again tomorrow. Best score ${best}. ${X_TAG}\n${SITE_HOST}`;
  return `https://x.com/intent/post?text=${encodeURIComponent(text)}`;
}

export type BoardRow = { name: string; detail: string; value: string };

export const SAMPLE_DAILY: BoardRow[] = [
  { name: "0x51gnal", detail: "score 1,840", value: "9 tickets" },
  { name: "0xchunk", detail: "score 1,220", value: "7 tickets" },
  { name: "0xe4rth", detail: "score 990", value: "6 tickets" },
  { name: "0xglint", detail: "score 860", value: "5 tickets" },
  { name: "0xmoss", detail: "score 640", value: "4 tickets" },
  { name: "0xvoid7", detail: "score 410", value: "3 tickets" },
];

export const SAMPLE_ALLTIME: BoardRow[] = [
  { name: "0xhalo", detail: "42 runs", value: "12,480" },
  { name: "0xape33", detail: "30 runs", value: "9,910" },
  { name: "0xrelay", detail: "27 runs", value: "8,440" },
  { name: "0xchunk", detail: "19 runs", value: "6,205" },
  { name: "0x51gnal", detail: "16 runs", value: "5,770" },
  { name: "0xglint", detail: "11 runs", value: "3,980" },
];

export const SAMPLE_SHARED: BoardRow[] = [
  { name: "0xrelay", detail: "sample shares", value: "6" },
  { name: "0xhalo", detail: "sample shares", value: "5" },
  { name: "0xmoss", detail: "sample shares", value: "4" },
  { name: "0xe4rth", detail: "sample shares", value: "3" },
  { name: "0xvoid7", detail: "sample shares", value: "2" },
  { name: "0xape33", detail: "sample shares", value: "2" },
];
