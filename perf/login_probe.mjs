// Times the server side of wallet sign-in + X status against the preview (test wallet, Turnstile test keys).
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
const A = process.env.BASE || "https://unknowns-arcade-preview-alien-e91e.vercel.app";
const SHARE = "REDACTED";
const r0 = await fetch(`${A}/?_vercel_share=${SHARE}`, { redirect: "manual" });
const cookie = (r0.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
const priv = secp256k1.utils.randomPrivateKey();
const pub = secp256k1.getPublicKey(priv, false).slice(1);
const wallet = "0x" + Buffer.from(keccak_256(pub).slice(-20)).toString("hex");
const hdr = (s) => ({ "content-type": "application/json", cookie, "x-device-id": "perfprobe0000000000000000000000", ...(s ? { authorization: `Bearer ${s}` } : {}) });
const t = async (label, path, body, s) => { const t0 = performance.now(); const r = await fetch(A + path, { method: "POST", headers: hdr(s), body: JSON.stringify(body) }); const j = await r.json().catch(() => ({})); const ms = Math.round(performance.now() - t0); console.log(label.padEnd(10), r.status, ms + "ms"); return { j, ms }; };
function sign(msg) {
  const m = Buffer.from(msg); const pre = Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${m.length}`), m]);
  const sig = secp256k1.sign(keccak_256(pre), priv); return "0x" + sig.toCompactHex() + (27 + sig.recovery).toString(16);
}
const T0 = performance.now();
const n = await t("nonce", "/api/gate/nonce", { wallet });
const l = await t("login", "/api/gate/login", { nonceToken: n.j.nonceToken, signature: sign(n.j.message), turnstileToken: "XXXX.DUMMY.TOKEN.XXXX" });
console.log("server sign-in total", Math.round(performance.now() - T0) + "ms", l.j.error || "ok", "x:", l.j.x?.status);
const s = l.j.session;
await t("me", "/api/gate/me", {}, s);
await t("me", "/api/gate/me", {}, s);
await t("x-status", "/api/gate/x-status", { state: "AAAAAAAAAAAAAAAAAAAAAAAA" }, s);
await t("x-status", "/api/gate/x-status", { state: "AAAAAAAAAAAAAAAAAAAAAAAA" }, s);
await t("logout", "/api/gate/logout", {}, s);
