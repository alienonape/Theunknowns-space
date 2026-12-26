import { signCard, readCard } from "./signal-core.mjs";
import { lastPassNo } from "./passes-core.mjs";

export function passTag(n) {
  const v = Math.floor(Number(n) || 0);
  if (!(v > 0) || v > 999999) return "";
  return `#${String(v).padStart(4, "0")}`;
}

/** Short hype for the X compose box. No mint price, no Gold/Silver/1/1. */
export function mintPassShareText(passNo) {
  const tag = passTag(passNo);
  if (!tag) return "";
  return `Mint Pass granted ${tag} 👽 I earned it in The Unknowns arcade @unknownsbyaoa`;
}

export function mintPassShareTitle(passNo) {
  const tag = passTag(passNo);
  return tag ? `MINT PASS GRANTED ${tag}` : "";
}

export function mintPassShareDescription(passNo) {
  const tag = passTag(passNo);
  return tag ? `Mint Pass granted ${tag}. Earned at theunknowns.space` : "";
}

/** Sign a mint-pass share card only for a real positive server-assigned number. */
export function signMintPassShare(passNo, now = Date.now()) {
  const n = Math.floor(Number(passNo) || 0);
  if (!(n > 0) || n > 999999) return "";
  return signCard({
    kind: "mintpass",
    passNo: n,
    date: new Date(now).toISOString().slice(0, 10),
  });
}

export function readMintPassCard(id) {
  const card = readCard(id);
  if (!card || card.kind !== "mintpass") return null;
  const n = Math.floor(Number(card.passNo) || 0);
  if (!(n > 0) || n > 999999) return null;
  return { ...card, passNo: n };
}

const lc = (a) => String(a || "").trim().toLowerCase();
const isAddr = (a) => /^0x[0-9a-f]{40}$/.test(lc(a));

/**
 * Sign a share card for this wallet's latest server-granted pass number only.
 * Never accepts a client-supplied number.
 */
export async function mintPassShareForWallet(wallet, now = Date.now()) {
  const addr = lc(wallet);
  if (!isAddr(addr)) return { status: 400, body: { error: "Sign in with your wallet first.", reason: "wallet" } };
  const passNo = await lastPassNo(addr);
  if (!(passNo > 0)) return { status: 404, body: { error: "No Mint Pass granted yet.", passNo: 0 } };
  const passShareId = signMintPassShare(passNo, now);
  if (!passShareId) return { status: 404, body: { error: "No Mint Pass granted yet.", passNo: 0 } };
  return { status: 200, body: { passNo, passShareId, tag: passTag(passNo) } };
}

const FORBIDDEN = /\b(gold|silver|1\/1|1 of 1)\b|\$\s?\d|usd|mint price/i;
export function mintPassCopyIsClean(text) {
  return !!text && !FORBIDDEN.test(String(text));
}
