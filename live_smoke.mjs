import { keccak_256 } from "@noble/hashes/sha3";
import { secp256k1 } from "@noble/curves/secp256k1";
const BASE = process.argv[2], SHARE = process.argv[3];
const r0 = await fetch(`${BASE}/?_vercel_share=${SHARE}`, { redirect: "manual" });
const cookie = (r0.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
console.log("share status", r0.status, cookie ? "cookie ok" : "no cookie");
const H = { cookie, "content-type": "application/json", "x-device-id": "smoke-1" };
const get = async (p, body) => { const r = await fetch(BASE + p, { method: body ? "POST" : "GET", headers: H, body: body ? JSON.stringify(body) : undefined }); return [r.status, await r.json().catch(() => ({}))]; };
console.log("config", ...(await get("/api/gate/config")));
console.log("start w/o session", (await get("/api/arcade/start", { game: "stack" }))[0]);
const KEY = secp256k1.utils.randomPrivateKey();
const W = "0x" + Buffer.from(keccak_256(secp256k1.getPublicKey(KEY, false).slice(1)).slice(12)).toString("hex");
const [s1, n] = await get("/api/gate/nonce", { wallet: W });
console.log("nonce", s1, n.message?.split("\n")[0]);
const msg = Buffer.from(n.message); const hash = keccak_256(Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${msg.length}`), msg]));
const sg = secp256k1.sign(hash, KEY); const signature = "0x" + sg.toCompactHex() + (27 + sg.recovery).toString(16);
const [s2, l] = await get("/api/gate/login", { nonceToken: n.nonceToken, signature, turnstileToken: "XXXX.DUMMY.TOKEN.XXXX" });
console.log("login", s2, JSON.stringify({ canPlay: l.canPlay, blockers: l.blockers, x: l.x, credits: l.credits, err: l.error }));
const [s3] = await get("/api/gate/login", { nonceToken: n.nonceToken, signature, turnstileToken: "XXXX.DUMMY.TOKEN.XXXX" });
console.log("nonce replay", s3);
H.authorization = `Bearer ${l.session}`;
const [s4, st] = await get("/api/arcade/start", { game: "stack" });
console.log("start (fresh wallet)", s4, st.error);
const [s5, xs] = await get("/api/gate/x-start", {});
if (xs.url) {
  const u = new URL(xs.url);
  const scopes = (u.searchParams.get("scope") || "").split(" ").filter(Boolean).sort();
  console.log("x-start", s5, u.origin + u.pathname, {
    hasClientId: u.searchParams.has("client_id") && (u.searchParams.get("client_id") || "").length > 0,
    redirect: u.searchParams.get("redirect_uri"),
    scopes,
    pkce: u.searchParams.get("code_challenge_method"),
    hasChallenge: !!(u.searchParams.get("code_challenge") || "").length,
    hasState: !!(u.searchParams.get("state") || "").length,
    hasOffline: scopes.includes("offline.access"),
  });
} else {
  console.log("x-start", s5, xs.error || xs.reason || xs);
}
const cb = await fetch(BASE + "/api/gate/x-callback?state=bogus&code=nope", { headers: H, redirect: "manual" });
const loc = cb.headers.get("location") || "";
console.log("x-callback bad state", cb.status, /x=fail/.test(loc), /reason=(state|expired)/.test(loc));
