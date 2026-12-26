import { readFileSync } from "node:fs";
import React from "react";
import { arcadeCheck, arcadeContinue, arcadeContinuePay, arcadeDie, arcadeEnd, arcadeStart } from "./arcade-core.mjs";
import { awardRoute, passesStatus, transferCredits, transferSignMessage } from "./passes-core.mjs";
import { mintPassShareForWallet, mintPassShareDescription, mintPassShareTitle } from "./pass-share.mjs";
import { payConfig, payQuote, payVerify, pretendAllowed } from "./pay-core.mjs";
import { holderClaim, holderStatus } from "./holders-core.mjs";
import { claimSignMessage, claimsClaim, claimsStatus } from "./claims-core.mjs";
import { adminDispatch } from "./admin-core.mjs";
import { parseVip, renderVip, vipCardHtml } from "./vip-card.mjs";
import { advance, answer, authorizeContinue, endRun, readCard, resumeContinue, startRun } from "./signal-core.mjs";
import { pretendLogin } from "./gate-core.mjs";
import { gateLogin, gateMe, gateNonce, gateOn, gatePublicConfig, requirePlayer, xCallback, xStart, xStatus, xDisconnect, xMoveConfirm, gateLogout, shortWallet } from "./gate-core.mjs";
import { creditBalanceOf, ledgerCredit, ledgerDebit } from "./ledger-core.mjs";
import { redeemPass } from "./voucher-core.mjs";
import { withReadCache } from "./admin-store.mjs";
import { boardRoute, migrateLegacyBests } from "./board-core.mjs";
import { clientInfo, rateLimit } from "./ratelimit.mjs";
import { randomBytes } from "node:crypto";
import { presenceRoute } from "./presence-core.mjs";

const lcw = (a) => String(a || "").trim().toLowerCase();

/** Credit the server ledger from a successful claim / payment result (idempotent per ref). */
async function creditFrom(result, wallet, ref, source) {
  const n = Number(result?.body?.credits) || 0;
  if (result?.status === 200 && n > 0 && wallet) {
    const c = await ledgerCredit(wallet, n, { ref, source });
    result.body.ledgerBalance = c.balance;
  }
  return result;
}

let imageResponse;

async function loadOg() {
  if (!imageResponse) {
    const mod = await import("@vercel/og");
    imageResponse = mod.ImageResponse;
  }
  return imageResponse;
}

function localHost(host) {
  const value = String(host || "");
  return value.startsWith("127.0.0.1") || value.startsWith("localhost") || value.startsWith("[::1]");
}

/** Every API request runs with a request-scoped read cache (one MGET for the keys a status read needs). */
export async function dispatchSignal(req) {
  const req2 = req?.method === "HEAD" ? { ...req, method: "GET" } : req;
  return withReadCache(() => dispatchInner(req2));
}

async function dispatchInner({ method, pathname, query, body, host, origin, headers = {} }) {
  // /api/gate/* is served by the arcade function (vercel.json rewrite) to stay within the function limit
  if (pathname.startsWith("/api/arcade/gate-")) pathname = "/api/gate/" + pathname.slice("/api/arcade/gate-".length);
  // /admin, /admin/* and /admin.html are rewritten to the admin function with the original path kept in req.url
  if ((method === "GET" || method === "HEAD") && (pathname === "/admin" || pathname.startsWith("/admin/") || pathname === "/admin.html")) pathname = "/api/admin/surface";
  try {
    if (pathname.startsWith("/api/admin/")) {
      const r = await adminDispatch({ method, action: pathname.slice("/api/admin/".length), body, query, headers, origin, host });
      return { ...r, noStore: true };
    }
    // ---- play gate: wallet signature (SIWE) + Turnstile + X OAuth + minimums
    if (method === "GET" && pathname === "/api/gate/config") return { ...gatePublicConfig(), noStore: true };
    if (method === "POST" && pathname === "/api/gate/pretend") return { ...(await pretendLogin({ host: host || "", headers })), noStore: true };
    if (method === "POST" && pathname === "/api/gate/nonce") return { ...(await gateNonce(body, { origin, host, headers })), noStore: true };
    if (method === "POST" && pathname === "/api/gate/login") return { ...(await gateLogin(body, { headers })), noStore: true };
    if ((method === "GET" || method === "POST") && pathname === "/api/gate/me") return { ...(await gateMe(headers, body)), noStore: true };
    if (method === "POST" && pathname === "/api/gate/x-start") return { ...(await xStart(headers, body, { origin })), noStore: true };
    if (method === "GET" && pathname === "/api/gate/x-callback") return await xCallback(query, { origin });
    if ((method === "GET" || method === "POST") && pathname === "/api/gate/x-status") return { ...(await xStatus(headers, body, query)), noStore: true };
    if (method === "POST" && pathname === "/api/gate/x-disconnect") return { ...(await xDisconnect(headers, body)), noStore: true };
    if (method === "POST" && pathname === "/api/gate/x-move-confirm") return { ...(await xMoveConfirm(headers, body)), noStore: true };
    if (method === "POST" && pathname === "/api/gate/logout") return { ...(await gateLogout(headers, body)), noStore: true };

    if (pathname === "/api/claims/status" && (method === "GET" || method === "POST")) return await claimsStatus(method === "GET" ? { wallet: query.get("wallet") } : body);
    if (pathname === "/api/claims/message" && (method === "GET" || method === "POST")) return claimSignMessage(method === "GET" ? { wallet: query.get("wallet"), list: query.get("list") } : body);
    if (method === "POST" && (pathname === "/api/claims/claim" || pathname === "/api/holders/claim")) {
      const g = await requirePlayer("claim", { headers, body, needPlay: false });
      if (!g.ok) return g.res;
      if (gateOn() && lcw(body?.wallet) !== g.wallet) return { status: 403, body: { error: "Claim with the wallet you signed in with." } };
      // the signed-in session (wallet signature at sign-in) is the proof of ownership: no second signature on phones
      const opts = gateOn() && !g.legacy ? { sessionWallet: g.wallet } : {};
      const r = pathname === "/api/claims/claim" ? await claimsClaim(body, opts) : await holderClaim(body, opts);
      return await creditFrom(r, lcw(body?.wallet), `claim:${r?.body?.receipt?.rid || randomBytes(6).toString("hex")}`, "claim");
    }
    if (method === "POST" && pathname === "/api/signal/start") {
      const g = await requirePlayer("start", { headers, body });
      if (!g.ok) return g.res;
      const forceFlag = body?.demo === "unstable" && localHost(host);
      return await startRun({ ...body, ...(g.legacy ? {} : { wallet: g.wallet }), forceFlag });
    }
    if (method === "GET" && pathname === "/api/pay/config") return { ...payConfig(host), noStore: true };
    if (method === "POST" && pathname === "/api/pay/pretend-zero") {
      // PREVIEW ONLY: empty the signed-in wallet's coins so the 0-coin Buy more state can be tested
      if (!pretendAllowed(host)) return { status: 404, body: { error: "Not found." } };
      const g = await requirePlayer("pay", { headers, body, needPlay: false, light: true });
      if (!g.ok) return g.res;
      if (g.legacy || !g.wallet) return { status: 403, body: { error: "Sign in first." } };
      const bal = Number(await creditBalanceOf(g.wallet)) || 0;
      if (bal > 0) {
        const d = await ledgerDebit(g.wallet, bal, { ref: `pretend-zero:${randomBytes(6).toString("hex")}`, reason: "preview-zero" });
        if (!d.ok) return { status: 409, body: { error: d.error, credits: d.balance } };
        return { status: 200, body: { credits: d.balance } };
      }
      return { status: 200, body: { credits: 0 } };
    }
    if (method === "POST" && pathname === "/api/pay/quote") {
      // a quote (and so a payment) is tied to the signed-in wallet: the server ledger credits only that wallet
      const g = await requirePlayer("quote", { headers, body, needPlay: false, light: true });
      if (!g.ok) return g.res;
      if (!g.legacy && lcw(body?.wallet) !== g.wallet) return { status: 403, body: { error: "Buy with the wallet you signed in with.", reason: "wallet" } };
      return await payQuote(body);
    }
    if (method === "POST" && pathname === "/api/pay/verify") {
      const g = await requirePlayer("pay", { headers, body, needPlay: false });
      if (!g.ok) return g.res;
      if (!g.legacy && lcw(body?.wallet) !== g.wallet) return { status: 403, body: { error: "Buy with the wallet you signed in with.", reason: "wallet" } };
      const r = await payVerify(body, { host: host || "" });
      // credit purchases go on the server ledger; a "continue" payment stays a one-time receipt for that run
      if (r.status === 200 && r.body?.receipt?.purpose === "credits") return await creditFrom(r, r.body.receipt.wallet, r.body.receipt.ref || `pay:${r.body.receipt.rid}`, "purchase");
      return r;
    }
    if (pathname === "/api/holders/status" && (method === "GET" || method === "POST")) return await holderStatus(method === "GET" ? { wallet: query.get("wallet") } : body);
    // walk-in multiplayer: instance presence + voice-chat signaling
    if (method === "POST" && pathname === "/api/arcade/presence") return await presenceRoute(body, headers);
    if (method === "POST" && pathname === "/api/arcade/start") {
      const g = await requirePlayer("start", { headers, body });
      if (!g.ok) return g.res;
      if (g.legacy) return await arcadeStart({ ...body, paid: false }); // the browser can never mark a run as paid
      const ref = `start:${randomBytes(8).toString("hex")}`;
      const d = await ledgerDebit(g.wallet, 1, { ref, reason: `play:${String(body?.game || "").slice(0, 12)}` });
      if (!d.ok) return { status: 402, body: { error: d.error, reason: "credits", credits: d.balance } };
      const r = await arcadeStart({ ...body, wallet: g.wallet, holder: g.status.history.holder, aliens: g.status.history.aliens, paid: true });
      if (r.status !== 200) await ledgerCredit(g.wallet, 1, { ref: `refund:${ref}`, source: "refund" });
      else r.body.credits = d.balance;
      return r;
    }
    if (method === "POST" && (pathname === "/api/arcade/die" || pathname === "/api/arcade/end")) {
      const g = await requirePlayer("score", { headers, body, needPlay: false });
      if (!g.ok) return g.res;
      return pathname === "/api/arcade/die" ? await arcadeDie(body) : await arcadeEnd(body);
    }
    if (method === "POST" && pathname === "/api/arcade/check") {
      const g = await requirePlayer("check", { headers, body, needPlay: false, light: true });
      if (!g.ok) return g.res;
      return await arcadeCheck(body);
    }
    if (method === "POST" && pathname === "/api/arcade/continue-pay") {
      const g = await requirePlayer("continue", { headers, body, needPlay: false });
      if (!g.ok) return g.res;
      return await arcadeContinuePay(body, Date.now(), { sessionWallet: g.legacy ? "" : g.wallet });
    }
    if (method === "POST" && pathname === "/api/arcade/continue") return await arcadeContinue(body);
    if (method === "GET" && pathname === "/api/arcade/board") {
      return await boardRoute(query.get("tab"));
    }
    if (method === "POST" && (pathname === "/api/arcade/board/legacy" || pathname === "/api/arcade/legacy-board")) {
      const g = await requirePlayer("legacy-board", { headers, body, needPlay: false });
      if (!g.ok) return g.res;
      if (g.legacy) return { status: 403, body: { error: "Sign in with your wallet first.", reason: "session" } };
      return await migrateLegacyBests({ wallet: g.wallet, bests: body?.bests });
    }
    if ((method === "GET" || method === "POST") && pathname === "/api/arcade/pass-share") {
      const g = await requirePlayer("pass-share", { headers, body, needPlay: false });
      if (!g.ok) return g.res;
      if (g.legacy) return { status: 403, body: { error: "Sign in with your wallet first.", reason: "session" } };
      return { ...(await mintPassShareForWallet(g.wallet)), noStore: true };
    }
    if ((method === "GET" || method === "POST") && pathname === "/api/arcade/wallet") {
      return await passesStatus(method === "GET" ? { wallet: query.get("wallet") } : body);
    }
    if (method === "POST" && pathname === "/api/arcade/award-pass") {
      const g = await requirePlayer("award", { headers, body });
      if (!g.ok) return g.res;
      return await awardRoute(g.legacy ? body : { ...body, wallet: g.wallet });
    }
    if (method === "POST" && pathname === "/api/arcade/redeem-pass") {
      const g = await requirePlayer("redeem", { headers, body });
      if (!g.ok) return g.res;
      if (g.legacy) return { status: 403, body: { error: "Sign in with your wallet first." } };
      return { ...(await redeemPass(g.wallet)), noStore: true };
    }
    if ((method === "GET" || method === "POST") && pathname === "/api/arcade/transfer-message") {
      return transferSignMessage(method === "GET" ? { wallet: query.get("wallet"), to: query.get("to"), credits: query.get("credits") } : body);
    }
    if (method === "POST" && pathname === "/api/arcade/transfer") {
      const g = await requirePlayer("transfer", { headers, body, needPlay: false });
      if (!g.ok) return g.res;
      if (gateOn() && lcw(body?.wallet) !== g.wallet) return { status: 403, body: { error: "Transfer from the wallet you signed in with." } };
      return await transferCredits(body);
    }
    if (method === "POST" && pathname === "/api/signal/advance") return await advance(body?.token);
    if (method === "POST" && pathname === "/api/signal/answer") return await answer(body?.token, body?.slot);
    if (method === "POST" && pathname === "/api/signal/continue-pay") {
      return await authorizeContinue(body?.token, body?.offerId);
    }
    if (method === "POST" && pathname === "/api/signal/continue") return await resumeContinue(body?.token);
    if (method === "POST" && pathname === "/api/signal/end") return await endRun(body?.token);
    // per-player VIP card share links
    if (method === "GET" && pathname.startsWith("/card/")) {
      const id = decodeURIComponent(pathname.slice("/card/".length).replace(/\/$/, ""));
      return { status: parseVip(id) ? 200 : 404, html: vipCardHtml(id, origin) };
    }
    if (method === "GET" && pathname.startsWith("/api/vipcard/") && pathname.endsWith(".png")) {
      return { status: 200, vipImage: decodeURIComponent(pathname.slice("/api/vipcard/".length, -".png".length)) };
    }
    if (method === "GET" && pathname === "/api/share" && query.get("vip")) {
      const id = query.get("vip") || "";
      return { status: parseVip(id) ? 200 : 404, html: vipCardHtml(id, origin) };
    }
    if (method === "GET" && pathname === "/api/og" && query.get("vip")) {
      return { status: 200, vipImage: query.get("vip") || "" };
    }
    if (method === "GET" && pathname.startsWith("/api/card/") && pathname.endsWith(".png")) {
      const id = decodeURIComponent(pathname.slice("/api/card/".length, -".png".length));
      return { status: 200, imageId: id, origin };
    }
    if (method === "GET" && pathname.startsWith("/s/")) {
      const id = decodeURIComponent(pathname.slice(3).replace(/\/$/, ""));
      return { status: 200, html: shareHtml(id, origin), cacheControl: "public, max-age=300, s-maxage=86400" };
    }
    if (method === "GET" && pathname === "/api/og") {
      return { status: 200, imageId: query.get("id") || "", origin };
    }
    if (method === "GET" && pathname === "/api/share") {
      return { status: 200, html: shareHtml(query.get("id") || "", origin), cacheControl: "public, max-age=300, s-maxage=86400" };
    }
    return null;
  } catch (err) {
    if (err?.code === "STORE_REQUIRED" || err?.code === "STORE_DOWN") {
      return { status: 503, body: { error: err.message } };
    }
    if (err?.code === "STALE") {
      return { status: 409, body: { error: "That signal was already used." } };
    }
    if (pathname.startsWith("/api/pay/") || pathname.startsWith("/api/holders/") || pathname.startsWith("/api/claims/") || pathname.startsWith("/api/admin/")) {
      return { status: 500, body: { error: err?.message || "Server error." } };
    }
    return { status: 400, body: { error: "That signal could not be read." } };
  }
}

function publicOrigin(origin) {
  const o = String(origin || "").replace(/\/$/, "");
  if (/^https:\/\//i.test(o) && !/localhost|127\.0\.0\.1|\[::1\]/.test(o)) return o;
  return "https://theunknowns.space";
}

export function shareImageUrl(id, origin) {
  return `${publicOrigin(origin)}/api/og?id=${encodeURIComponent(id)}`;
}

export function hasShareImage(id) {
  return !!readCard(id);
}

export function shareHtml(id, origin) {
  const card = readCard(id);
  const safeOrigin = publicOrigin(origin);
  const image = shareImageUrl(id, safeOrigin);
  if (!card) {
    return `<!doctype html><html><head><title>Signal lost</title></head><body><p>This signal card is not valid.</p></body></html>`;
  }
  const arcade = card.kind === "arcade";
  const mintpass = card.kind === "mintpass";
  const title = mintpass
    ? mintPassShareTitle(card.passNo)
    : arcade
    ? `${card.gameName}: Score ${card.score}${card.continues ? ` · ${card.continues} continue${card.continues === 1 ? "" : "s"}` : ""}`
    : card.outcome === "win"
    ? "I decoded the signal"
    : card.outcome === "unstable"
      ? "Signal unstable"
      : `Signal decoded: ${card.signals ?? 0} · Score ${card.score ?? 0}`;
  const description = mintpass
    ? mintPassShareDescription(card.passNo)
    : arcade
    ? `${card.gameName}. Score ${card.score}. ${card.skill} ${card.skillLabel}. ${card.continues} continues. ${card.tickets} Mint Pass tickets. theunknowns.space`
    : `Score ${card.score}. ${card.tickets} tickets. ${card.phase}. theunknowns.space`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${escapeHtml(title)}" />
<meta name="twitter:description" content="${escapeHtml(description)}" />
<meta name="twitter:image" content="${escapeHtml(image)}" />
<meta name="twitter:image:alt" content="${escapeHtml(title)}" />
<meta property="og:type" content="website" />
<meta property="og:title" content="${escapeHtml(title)}" />
<meta property="og:description" content="${escapeHtml(description)}" />
<meta property="og:image" content="${escapeHtml(image)}" />
<meta property="og:image:secure_url" content="${escapeHtml(image)}" />
<meta property="og:image:type" content="image/png" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta property="og:image:alt" content="${escapeHtml(title)}" />
<meta property="og:url" content="${escapeHtml(`${safeOrigin}/s/${encodeURIComponent(id)}`)}" />
<style>
  body { margin: 0; background: #07060c; color: #f6f2f8; font-family: ui-monospace, monospace; display: grid; place-items: center; min-height: 100vh; }
  img { width: min(920px, 100%); height: auto; }
  p { color: #ff148c; }
</style>
</head>
<body>
<img alt="${escapeHtml(title)}" src="${escapeHtml(image)}" />
<p>theunknowns.space</p>
</body>
</html>`;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const ALIEN = [
  [1, 1, "#ff148c"], [3, 1, "#146e46"], [4, 1, "#146e46"], [5, 1, "#146e46"], [6, 1, "#146e46"], [8, 1, "#ff148c"],
  [2, 2, "#146e46"], [3, 2, "#ffd2e6"], [4, 2, "#ff148c"], [5, 2, "#146e46"], [6, 2, "#ff148c"], [7, 2, "#ffd2e6"], [8, 2, "#146e46"],
  [2, 3, "#146e46"], [3, 3, "#ff148c"], [4, 3, "#ff148c"], [5, 3, "#146e46"], [6, 3, "#ff148c"], [7, 3, "#ff148c"], [8, 3, "#146e46"],
  [2, 4, "#146e46"], [3, 4, "#146e46"], [4, 4, "#111114"], [5, 4, "#111114"], [6, 4, "#146e46"], [7, 4, "#146e46"],
  [1, 5, "#ff148c"], [3, 5, "#146e46"], [4, 5, "#146e46"], [5, 5, "#146e46"], [6, 5, "#146e46"], [8, 5, "#ff148c"],
  [3, 6, "#146e46"], [4, 6, "#146e46"], [5, 6, "#146e46"], [6, 6, "#146e46"],
  [3, 7, "#146e46"], [6, 7, "#146e46"],
  [2, 8, "#146e46"], [3, 8, "#146e46"], [6, 8, "#146e46"], [7, 8, "#146e46"],
];

export { renderVip };

export async function renderCard(id) {
  const card = readCard(id);
  if (!card) return null;
  const Og = await loadOg();
  const font = readFileSync(new URL("../_assets/press-start-2p-latin-400-normal.woff", import.meta.url));
  const mintpass = card.kind === "mintpass";
  const headline = mintpass
    ? mintPassShareTitle(card.passNo)
    : card.kind === "arcade" && card.outcome !== "unstable"
    ? (card.tickets > 0 ? "I EARNED MINT PASS TICKETS" : "I BROKE THROUGH THE VOID")
    : card.outcome === "win"
    ? "I DECODED THE SIGNAL"
    : card.outcome === "unstable"
      ? "SIGNAL UNSTABLE"
      : `SIGNAL DECODED: ${card.signals ?? 0}`;
  const accent = card.outcome === "unstable" ? "#8d8796" : "#ff148c";
  const pixels = ALIEN.map(([x, y, color], index) =>
    React.createElement("div", {
      key: index,
      style: {
        position: "absolute",
        left: x * 14,
        top: y * 14,
        width: 14,
        height: 14,
        background: color,
      },
    }),
  );
  const element = React.createElement(
    "div",
    {
      style: {
        width: "1200px",
        height: "630px",
        display: "flex",
        background: "#07060c",
        color: "#f6f2f8",
        fontFamily: "PressStart",
        padding: "36px",
      },
    },
    ReactElement(
      "div",
      { style: { display: "flex", width: "28px", background: accent } },
    ),
    ReactElement(
      "div",
      { style: { display: "flex", flexDirection: "column", marginLeft: "28px", marginRight: "36px" } },
      ReactElement("div", { style: { display: "flex", color: "#1f9d64", fontSize: "18px" } }, "THE UNKNOWNS"),
      ReactElement(
        "div",
        {
          style: {
            display: "flex",
            position: "relative",
            width: 140,
            height: 140,
            background: "#ffffff",
            marginTop: "28px",
          },
        },
        ...pixels,
      ),
      ReactElement("div", { style: { display: "flex", color: accent, fontSize: "22px", marginTop: "28px", maxWidth: "280px" } }, headline),
    ),
    ReactElement(
      "div",
      { style: { display: "flex", flexDirection: "column", flex: 1, fontSize: "22px", lineHeight: 1.6 } },
      ...(mintpass
        ? [
            line("THE UNKNOWNS ARCADE"),
            line(mintPassShareTitle(card.passNo)),
            line("EARNED IN THE ARCADE"),
            line(card.date || ""),
          ]
        : card.kind === "arcade"
        ? [
            line(String(card.gameName).toUpperCase()),
            line(`SCORE ${card.score}`),
            line(`${card.continues} CONTINUE${card.continues === 1 ? "" : "S"}`),
            line(`${card.skill} ${String(card.skillLabel).toUpperCase()}  COMBO ${card.bestCombo}`),
            line(`${card.tickets} MINT PASS TICKETS`),
          ]
        : [
            line(card.continues > 0 ? `SCORE ${card.score} · ${card.continues} CONTINUES` : `SCORE ${card.score}`),
            line(`${card.tickets} TICKETS`),
            line(`ROUNDS ${card.rounds}  STREAK ${card.bestStreak}`),
            line(`PHASE ${String(card.phase).toUpperCase()}`),
          ]),
      ...(mintpass
        ? []
        : [
            line(card.holder ? `HOLDER  ${card.aliens} ALIENS` : "VISITOR"),
            line(shortWallet(card.wallet)),
            line(`RANK ${card.rank}  ${card.date}`),
            line(`RUN ${card.runId}`),
          ]),
      ReactElement("div", { style: { display: "flex", color: "#ff148c", marginTop: "18px", fontSize: "18px" } }, "theunknowns.space"),
    ),
  );
  const response = new Og(element, {
    width: 1200,
    height: 630,
    fonts: [{ name: "PressStart", data: font, weight: 400, style: "normal" }],
  });
  return Buffer.from(await response.arrayBuffer());
}

function line(text) {
  return React.createElement("div", { style: { display: "flex" } }, text);
}

function ReactElement(type, props, ...children) {
  return React.createElement(type, props, ...children);
}
