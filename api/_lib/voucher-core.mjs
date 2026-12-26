/**
 * Mint Pass redemption (MINT PASS = FREE MINT), both modes. Mode = env PASS_MODE ("offchain" default | "onchain").
 *
 * offchain: passes live only in the server ledger (passes/<wallet>.json from awardMintPass, cap 10).
 *           Redeeming burns one pass in the ledger (passes/<wallet>/burned/<n>.json, putOnce) and signs an EIP-712
 *           Voucher(to, quantity, nonce, deadline) for TheUnknowns.voucherMint. The nonce is derived from (wallet, n),
 *           so a burned pass maps to exactly one nonce, and the contract rejects a reused nonce.
 * onchain:  passes are a soulbound counter on UnknownsGTDPass v2; TheUnknowns.passMint(q) burns them on-chain.
 *           The server does not sign vouchers in this mode.
 */
import { keccak_256 } from "@noble/hashes/sha3";
import { secp256k1 } from "@noble/curves/secp256k1";
import { createHmac } from "node:crypto";
import { PASS_MODE_DEFAULT, VOUCHER_TTL_MS } from "../../shared/gate-config.mjs";
import { getJSON, listKeys, putOnce } from "./admin-store.mjs";

const lc = (a) => String(a || "").trim().toLowerCase();
const isAddr = (a) => /^0x[0-9a-f]{40}$/.test(lc(a));
const hex = (u8) => Buffer.from(u8).toString("hex");
const kec = (...parts) => keccak_256(Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p) : Buffer.from(p)))));
const word = (v) => Buffer.from(BigInt(v).toString(16).padStart(64, "0"), "hex");
const addrWord = (a) => Buffer.from(lc(a).slice(2).padStart(64, "0"), "hex");

export const passMode = () => (process.env.PASS_MODE === "onchain" ? "onchain" : process.env.PASS_MODE === "offchain" ? "offchain" : PASS_MODE_DEFAULT);

const DOMAIN_TYPEHASH = kec("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
const VOUCHER_TYPEHASH = kec("Voucher(address to,uint256 quantity,uint256 nonce,uint256 deadline)");

export function voucherDigest({ chainId, contract, to, quantity, nonce, deadline }) {
  const domain = kec(Buffer.concat([Buffer.from(DOMAIN_TYPEHASH), Buffer.from(kec("TheUnknowns")), Buffer.from(kec("1")), word(chainId), addrWord(contract)]));
  const struct = kec(Buffer.concat([Buffer.from(VOUCHER_TYPEHASH), addrWord(to), word(quantity), word(nonce), word(deadline)]));
  return kec(Buffer.concat([Buffer.from([0x19, 0x01]), Buffer.from(domain), Buffer.from(struct)]));
}

export function signDigest(digest, privKeyHex) {
  const sig = secp256k1.sign(digest, String(privKeyHex).replace(/^0x/, ""), { lowS: true });
  return "0x" + sig.toCompactHex() + (27 + sig.recovery).toString(16);
}

export function addressOf(privKeyHex) {
  const pub = secp256k1.getPublicKey(String(privKeyHex).replace(/^0x/, ""), false).slice(1);
  return "0x" + hex(keccak_256(pub).slice(12));
}

/** Launch: VOUCHER_SIGNER_KEY (env secret). Preview only: a throwaway key derived from RUN_TOKEN_SECRET. */
export function voucherSigner() {
  const k = process.env.VOUCHER_SIGNER_KEY;
  if (k) return { key: k, preview: false };
  if (process.env.VERCEL_ENV === "production" || process.env.PAY_MODE === "live") return null;
  const seed = createHmac("sha256", process.env.RUN_TOKEN_SECRET || "dev").update("unknowns-preview-voucher-signer").digest("hex");
  return { key: seed, preview: true };
}

export function voucherTarget() {
  return {
    chainId: Number(process.env.UNKNOWNS_CHAIN_ID || 33139),
    contract: lc(process.env.UNKNOWNS_CONTRACT || "0x0000000000000000000000000000000000000000"),
  };
}

const burnedKey = (w, n) => `passes/${w}/burned/${n}.json`;

async function passTotals(w) {
  const rec = await getJSON(`passes/${w}.json`);
  const awarded = Math.max(0, Math.floor(Number(rec?.count) || 0));
  // no pass was ever awarded → nothing can be burned (redeem needs a held pass): skip the burned listing
  let burned = 0;
  if (awarded > 0) {
    burned = (await listKeys(`passes/${w}/burned/`)).length;
    while (await getJSON(burnedKey(w, burned + 1))) burned += 1;
  }
  return { awarded, burned, held: Math.max(0, awarded - burned), lastNo: Math.max(0, Math.floor(Number(rec?.lastNo) || 0)) };
}

export async function passSummary(wallet) {
  const w = lc(wallet);
  if (!isAddr(w)) return { awarded: 0, burned: 0, held: 0, lastNo: 0 };
  return passTotals(w);
}

/** Burn 1 ledger pass and return a signed voucher (offchain mode). */
export async function redeemPass(wallet, { now = Date.now() } = {}) {
  const w = lc(wallet);
  if (!isAddr(w)) return { status: 400, body: { error: "Connect a wallet first." } };
  const mode = passMode();
  if (mode === "onchain") {
    return { status: 200, body: { mode, burned: false, how: "On-chain mode: your Mint Pass is burned by the mint itself (TheUnknowns.passMint)." } };
  }
  const signer = voucherSigner();
  if (!signer) return { status: 503, body: { error: "Mint is not open yet." } };
  for (let i = 0; i < 4; i++) {
    const t = await passTotals(w);
    if (t.held < 1) return { status: 403, body: { error: "No Mint Pass to redeem.", mintPasses: 0 } };
    const n = t.burned + 1;
    const nonce = BigInt("0x" + hex(kec(`unknowns-voucher:${w}:${n}`)));
    const deadline = Math.floor((now + VOUCHER_TTL_MS) / 1000);
    const target = voucherTarget();
    const digest = voucherDigest({ ...target, to: w, quantity: 1, nonce, deadline });
    const signature = signDigest(digest, signer.key);
    const voucher = { to: w, quantity: 1, nonce: nonce.toString(), deadline, signature, chainId: target.chainId, contract: target.contract, signer: addressOf(signer.key), previewSigner: signer.preview };
    if (await putOnce(burnedKey(w, n), { wallet: w, n, at: now, nonce: voucher.nonce, deadline })) {
      return { status: 200, body: { mode, burned: true, mintPassesLeft: t.held - 1, voucher } };
    }
  }
  return { status: 409, body: { error: "Busy. Try again." } };
}
