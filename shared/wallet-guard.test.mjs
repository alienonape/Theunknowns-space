// Ported from Mud Run test/wallet-guard.test.js (unit cases only).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import * as W from "./wallet-guard.mjs";

const RAW_32002 = '{"code":-32002,"message":"Request of type \'personal_sign\' already pending for origin 891186b4654b247bc0ea2af7474aa0ddfeeb5f7ee50dcd8b5a7298eb80318bf4. Please wait."}';
const here = dirname(fileURLToPath(import.meta.url));

test("-32002 'already pending' is recognised in every shape it arrives in, and never shown raw", () => {
  const shapes = [{ code: -32002, message: "x" }, new Error(RAW_32002), RAW_32002, "WalletConnect: " + RAW_32002,
    { error: { code: -32002 } }, { data: { originalError: { code: -32002 } } }, new Error("Request of type 'personal_sign' already pending for origin abc. Please wait.")];
  for (const e of shapes) {
    assert.equal(W.classify(e), "pending", JSON.stringify(String(e)));
    for (const how of ["wc", "injected", "glyph"]) {
      const t = W.friendly(e, how);
      assert.doesNotMatch(t, /[{}]|-32002|origin|personal_sign/, t);
    }
  }
  assert.equal(W.friendly({ code: -32002 }, "injected"), "A sign request is already waiting in your wallet app. Open it to approve or reject, then try again.");
  assert.match(W.friendly({ code: -32002 }, "wc"), /reset WalletConnect.*fresh connection/);
});

test("user rejection (4001 / WC 5000 / ACTION_REJECTED) gets a friendly message", () => {
  for (const e of [{ code: 4001, message: "User rejected the request." }, { code: 5000, message: "User rejected." }, { code: "ACTION_REJECTED" }, new Error('{"code":4001,"message":"User denied message signature."}')]) {
    assert.equal(W.classify(e), "rejected");
    assert.equal(W.friendly(e, "wc"), "You rejected the sign request in your wallet. Pick a wallet to try again.");
  }
  assert.match(W.friendly({ code: 4001 }, "glyph"), /Glyph/);
});

test("WalletConnect 'Failed to publish payload' and timeouts map to friendly text; unknown errors never leak", () => {
  const pub = new Error("Failed to publish payload, please try again. id:1793494841444378112 tag:1108");
  assert.equal(W.classify(pub), "publish");
  assert.doesNotMatch(W.friendly(pub, "wc"), /id:|tag:|payload/);
  assert.equal(W.classify(W.mrError(W.TIMEOUT)), "timeout");
  assert.match(W.friendly(W.mrError(W.TIMEOUT), "wc"), /reset WalletConnect/);
  assert.match(W.friendly(W.mrError(W.LOAD_TIMEOUT), "wc"), /taking too long to load/);
  assert.equal(W.friendly(W.mrError(W.CANCELLED), "wc"), "", "Start over / superseded attempts stay silent");
  const weird = new Error('{"code":-32603,"message":"Internal JSON-RPC error.","data":{"stack":"at x"}}');
  assert.equal(W.friendly(weird, "wc"), W.MSG.unknown);
  const apiErr = Object.assign(new Error("signature does not match"), { mrApi: true });
  assert.equal(W.friendly(apiErr, "wc"), "signature does not match", "our own server text is fine to show");
});

test("singleFlight: one attempt at a time; same option re-tap is ignored; a newer attempt or Start over cancels the old one", async () => {
  const f = W.singleFlight();
  const a = f.begin("wlWc");
  assert.ok(a && a.live());
  assert.equal(f.begin("wlWc"), null, "double tap / re-tap after returning from the wallet sends nothing");
  const neverSettles = new Promise(() => {});
  const guarded = f.guard(a, neverSettles);
  const b = f.begin("wlGlyph");
  assert.ok(b.live()); assert.equal(a.live(), false);
  await assert.rejects(guarded, (e) => W.classify(e) === "cancelled");
  f.end(a); assert.ok(b.live(), "ending a stale token does not clear the live one");
  const c = f.cancel("start over");
  assert.equal(c, b); assert.equal(f.busy(), false);
  await assert.rejects(b.cancelled, (e) => e.code === W.CANCELLED);
  assert.ok(f.begin("wlWc"), "after Start over the same option can be tapped again");
});

test("withTimeout rejects with the given code and passes values through", async () => {
  assert.equal(await W.withTimeout(Promise.resolve(7), 50), 7);
  await assert.rejects(W.withTimeout(new Promise(() => {}), 10, W.LOAD_TIMEOUT), (e) => e.code === W.LOAD_TIMEOUT);
});

test("WC storage keys, in-app wallet detection and deep-link safety", () => {
  for (const k of ["wc@2:client:0.3:session", "@appkit/connection_status", "W3M_RECENT", "@w3m/x"]) assert.ok(W.isWcStorageKey(k), k);
  for (const k of ["privy-caw:app", "mr_fresh_connect", "theme"]) assert.ok(!W.isWcStorageKey(k), k);
  assert.equal(W.inAppWallet("Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile Safari/537.36", undefined, true), null, "plain Android Chrome");
  assert.equal(W.inAppWallet("Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile MetaMaskMobile/7.40", { isMetaMask: true }, true), "MetaMask");
  assert.equal(W.inAppWallet("Mozilla/5.0 (iPhone) Mobile", { isMetaMask: true }, true), "MetaMask");
  assert.equal(W.inAppWallet("Mozilla/5.0 (X11; Linux) Chrome/130", { isMetaMask: true }, false), null, "desktop extension is not an in-app browser");
  assert.equal(W.inAppWallet("Mozilla/5.0 (Android) Chrome", { isMetaMask: true, isBraveWallet: true }, true), null, "Brave is a real browser");
  assert.equal(W.safeDeepLink("metamask://"), "metamask://");
  assert.equal(W.safeDeepLink("https://metamask.app.link"), "https://metamask.app.link");
  for (const bad of ["javascript:alert(1)", "data:text/html,x", "http://x", "", null, "nope"]) assert.equal(W.safeDeepLink(bad), null, String(bad));
});

test("wallet redirect after publish: Android prefers the app's own scheme (no 'Open with' sheet), iOS the universal link", () => {
  const c = { choice: "metamask://", native: "metamask://", universal: "https://metamask.app.link" };
  assert.equal(W.pickWalletRedirect(c, true), "metamask://");
  assert.equal(W.pickWalletRedirect(c, false), "https://metamask.app.link");
  assert.equal(W.pickWalletRedirect({ universal: "https://metamask.app.link" }, true), "https://metamask.app.link", "only option left");
  assert.equal(W.pickWalletRedirect({ choice: "javascript:alert(1)" }, true), null);
  assert.equal(W.pickWalletRedirect({}, true), null);
});

test("dapp-browser links are refused; MetaMask goes over metamask://wc?uri=", () => {
  for (const bad of ["https://metamask.app.link/dapp/theunknowns.space/", "https://metamask.app.link/dapp/theunknowns.space/?x=1", "metamask://dapp/theunknowns.space", "https://link.trustwallet.com/dapp?url=x"]) {
    assert.equal(W.isDappLink(bad), true, bad); assert.equal(W.safeDeepLink(bad), null, bad);
  }
  for (const ok of ["metamask://", "https://metamask.app.link", "https://metamask.app.link/wc?uri=wc%3Aab", "metamask://wc?uri=wc%3Aab"]) assert.equal(W.isDappLink(ok), false, ok);
  const uri = "wc:" + "a".repeat(64) + "@2?relay-protocol=irn&symKey=" + "b".repeat(64) + "&expiryTimestamp=1";
  assert.equal(W.metaMaskWcLink(uri), "metamask://wc?uri=" + encodeURIComponent(uri));
  assert.equal(W.metaMaskWcLink("https://metamask.app.link/dapp/x"), null);
  // Android Connect/Open: always a launchable href, even with no URI or a stale session
  assert.equal(W.androidOpenHref({ uri }), "metamask://wc?uri=" + encodeURIComponent(uri));
  assert.equal(W.androidOpenHref({ uri, staleSession: true }), "metamask://", "stale session: bare app, not a pairing we are about to drop");
  assert.equal(W.androidOpenHref({}), "metamask://");
  assert.equal(W.androidOpenHref({ uri: "not-a-uri" }), "metamask://");
  assert.equal(W.androidOpenHref({ uri: "https://metamask.app.link/dapp/x" }), "metamask://");
  assert.equal(W.wcPairingTopic(uri), "a".repeat(64));
  assert.equal(W.wcPairingTopic("nope"), null);
  const link = W.metaMaskWcLink(uri);
  assert.equal(W.uriFromWcLink(link), uri);
  assert.equal(W.uriFromWcLink("https://metamask.app.link/wc?uri=" + encodeURIComponent(uri)), uri);
  assert.equal(W.uriFromWcLink("metamask://"), null);
  assert.equal(W.wcConnectLink("https://metamask.app.link/dapp/x", uri), null);
  assert.equal(W.pickWalletRedirect({ choice: "https://metamask.app.link/dapp/x", native: "metamask://" }, false), "metamask://");
});

test("glyph popup blocked -> 'popup' (not the generic 'didn't go through')", () => {
  assert.equal(W.classify(new Error("Failed to initialize request\n\nDetails: Failed to initialize request\nVersion: viem@2.57.8")), "popup");
  assert.equal(W.classify({ code: W.POPUP_BLOCKED }), "popup");
  assert.match(W.friendly(new Error("Failed to initialize request"), "glyph"), /blocked the Glyph window/);
  assert.equal(W.classify(new Error("User rejected request")), "rejected");
});

test("webviewName: in-app browsers vs real browsers", () => {
  const ios = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
  assert.equal(W.webviewName(ios + " Version/18.7.5 Mobile/15E148 Safari/604.1", undefined, true), null, "iOS Safari");
  assert.equal(W.webviewName(ios + " CriOS/141.0 Mobile/15E148 Safari/604.1", undefined, true), null, "iOS Chrome");
  assert.equal(W.webviewName(ios + " Mobile/22H352 Twitter for iPhone/12.39", undefined, true), "X");
  assert.equal(W.webviewName(ios + " Mobile/22H352", undefined, true), "this app");
  assert.equal(W.webviewName("Mozilla/5.0 (Linux; Android 17; SM-F976U Build/CP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/156.0 Safari/537.36 WebView MetaMaskMobile", { isMetaMask: true }, true), "MetaMask");
  assert.equal(W.webviewName("Mozilla/5.0 (Linux; Android 14; Pixel 7; wv) AppleWebKit/537.36 Version/4.0 Chrome/156.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/450.0;]", undefined, true), "Facebook");
  assert.equal(W.webviewName("Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0 Mobile Safari/537.36", undefined, true), null, "Android Chrome");
  assert.equal(W.webviewName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/156.0 Safari/537.36", { isMetaMask: true }, false), null, "desktop + extension");
  assert.match(W.openInBrowserLink("https://theunknowns.space/", { android: true }), /^intent:\/\/theunknowns\.space\/#Intent;scheme=https;package=com\.android\.chrome;/);
  assert.equal(W.openInBrowserLink("https://theunknowns.space/", { ios: true }), "x-safari-https://theunknowns.space/");
  assert.equal(W.openInBrowserLink("javascript:alert(1)", { ios: true }), null);
});

test("Fold / Desktop-site UA is still a phone when the pointer is coarse", () => {
  const foldDesktopSite = W.deviceKind({ ua: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36", uaPlatform: "Android", coarse: true, touchPoints: 5 });
  assert.equal(foldDesktopSite.mobile, true);
  assert.equal(foldDesktopSite.android, true);
  assert.equal(foldDesktopSite.desktopSite, true);
  const realDesktop = W.deviceKind({ ua: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/156.0 Safari/537.36", coarse: false, touchPoints: 0 });
  assert.equal(realDesktop.mobile, false);
  assert.equal(realDesktop.desktopSite, false);
});

test("arcade sign-in wiring still has the ported phone flow (no dapp-browser, Glyph tap, relay restart)", () => {
  const flow = readFileSync(join(here, "../src/walletFlow.ts"), "utf8");
  const sheet = readFileSync(join(here, "../src/walkin/WalkIn.tsx"), "utf8");
  assert.match(flow, /restartTransport/);
  assert.match(flow, /visibilitychange/);
  assert.match(flow, /takeWcDeepLinkChoice/);
  assert.match(flow, /relayer_publish/);
  assert.match(flow, /pairWc/);
  assert.match(flow, /metaMaskWcLink/);
  assert.match(flow, /needs Chrome or Safari/);
  assert.match(flow, /Connect Glyph/);
  assert.doesNotMatch(flow, /app\.link\/dapp/);
  assert.match(sheet, /data-testid="connect-browser"/);
  assert.match(sheet, /Step 1 of 2|step\.n/);
  // Android locked-wallet / retry: every Connect/Open tap must open the app (bare fallback);
  // a stale session must not block the in-gesture open; iOS stays behind the DEV.android gate.
  assert.match(flow, /androidOpenHref/);
  assert.match(flow, /openWalletInTap/);
  assert.match(flow, /!DEV\.android/);
  assert.match(flow, /androidConnectAction|connect-tap-open/);
  assert.match(flow, /refreshConnectPairing/);
  assert.match(flow, /expirePairing/);
  assert.match(flow, /Continue in MetaMask/);
  assert.match(flow, /deliveredConnectUri/);
  assert.match(sheet, /Checking you're human/);
  assert.match(sheet, /Finish the human check above first/);
  assert.match(sheet, /needHuman|tokenRef\.current/);
});

test("Android Step 2: sign request pre-published, same-bytes re-send, session-loss reconnect, reset drops every session", () => {
  const flow = readFileSync(join(here, "../src/walletFlow.ts"), "utf8");
  const sheet = readFileSync(join(here, "../src/walkin/WalkIn.tsx"), "utf8");
  // the sign request goes out when the session lands; the Open tap only opens the app (no gate that sends on the tap)
  assert.match(flow, /if \(DEV\.android && redirect\) return androidSign\(/);
  assert.doesNotMatch(flow, /sign-wait-tap/);
  // re-send = the captured encrypted wc_sessionRequest (tag 1108) published again, never a second request id
  assert.match(flow, /opts\.tag === 1108/);
  assert.match(flow, /republishSign\("return"\)/);
  // a lost session goes back to Step 1 with a fresh Connect request (once), Android only
  assert.match(flow, /DEV\.android && round === 0 && tok\.live\(\) && isSessionLost\(e\)/);
  // Start over / reset on Android ends every session on the relay (MetaMask drops queued requests for them)
  assert.match(flow, /if \(DEV\.android\) \{ await androidDropAll\(\); resetWcState\(\); return; \}/);
  // a bare app link is not a delivered Connect request on Android
  assert.match(flow, /!DEV\.android && tapOpened\.href === W\.METAMASK_NATIVE/);
  // the MetaMask button waits for its Connect request (Android only)
  assert.match(sheet, /!mmReady/);
  assert.match(flow, /export const metaMaskPrepped = \(\) => !DEV\.android \|\| !prepWaiting/);
});

test("Android Step 2 return: fast pickup first, re-send only after a quiet live socket and never while an answer arrives", () => {
  const flow = readFileSync(join(here, "../src/walletFlow.ts"), "utf8");
  const b0 = flow.indexOf("s.back = () => {");
  const back = flow.slice(b0, flow.indexOf("const send = (async () => {", b0));
  // the socket is probed right away (PROBE_MS ≈ 0.8 s) and replaced when silent or down
  assert.match(flow, /const PROBE_MS = 800;/);
  assert.match(back, /pullPending\(PROBE_MS\)/);
  assert.match(back, /await kickRelay\(r\)/);
  // a connect attempt stuck "connecting" is abandoned so the SDK opens a fresh socket
  assert.match(flow, /events\?\.emit\?\.\("disconnect"\)/);
  // re-send only after a live socket stayed quiet, with nothing arriving, and no answer in history
  assert.match(back, /liveAt && performance\.now\(\) - liveAt >= SIGN_QUIET_MS && Date\.now\(\) - lastInboundAt >= 1500/);
  assert.ok(back.indexOf("wcAnswerFromHistory(hex)") < back.indexOf('republishSign("return")'));
  assert.match(back, /Date\.now\(\) - lastInboundAt < 1500 \|\| await wcAnswerFromHistory\(hex\)/);
  // Android only: the return handler for Step 2 is behind DEV.android
  assert.match(flow, /if \(DEV\.android && wcSigning\?\.back\)/);
});
