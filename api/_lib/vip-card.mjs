// Per-player VIP card share: /card/<slug>.<payload> page + /api/vipcard/<slug>.<payload>.png OG image (1200×630).
// Payload is unsigned base64url JSON written by the walk-in client; everything is sanitised here.
import { readFileSync } from "node:fs";
import React from "react";

const TIERS = { guest: "GUEST", member: "MEMBER", alien: "ALIEN", roller: "HIGH ROLLER" };
const MAT = { guest: "smoke acrylic", member: "polished silver", alien: "polished gold", roller: "black diamond" };
// live-field etch colours, matched to the in-app engraving (silver/gold darkened for contrast)
const INK = { guest: "#f2f2f6", member: "#0b1216", alien: "#1d0f03", roller: "#eef6ff" };
// "THE UNKNOWNS" title as rendered in each share art: fill + (metal) engraved rim; the Mint Pass line copies it
const TITLE = { guest: ["#f7f7f7", ""], member: ["#454544", "#d9d8d6"], alien: ["#483f37", "#dcbf86"], roller: ["#f4f5f5", ""] };
const ACCENT = { guest: "#c8c8d2", member: "#dfe8ef", alien: "#f0c14a", roller: "#9fd0ff" };

function clean(s, max, re) {
  return String(s ?? "").replace(re, "").slice(0, max).trim();
}

export function parseVip(id) {
  try {
    const raw = String(id || "").replace(/\.png$/, "").split("/").pop();
    const payload = raw.includes(".") ? raw.slice(raw.lastIndexOf(".") + 1) : raw;
    if (!payload || payload.length > 400) return null;
    const json = JSON.parse(Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    const t = Object.prototype.hasOwnProperty.call(TIERS, json.t) ? json.t : null;
    if (!t) return null;
    const credits = Math.min(99999, Math.max(0, Math.floor(Number(json.c) || 0)));
    return {
      id: raw,
      tier: t,
      tierName: TIERS[t],
      name: clean(json.n, 28, /[^A-Za-z0-9 _.\-@#]/g) || TIERS[t],
      handle: clean(json.h, 32, /[^A-Za-z0-9 _.\-@#…]/g),
      credits,
      no: clean(json.no, 16, /[^0-9A-Z ]/g),
      // latest server-assigned Mint Pass number (engraved as MINT PASS GRANTED #0001); 0 = none
      pass: Math.min(999999, Math.max(0, Math.floor(Number(json.p) || 0))),
    };
  } catch {
    return null;
  }
}

const esc = (v) => String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function vipCardHtml(id, origin) {
  const c = parseVip(id);
  const o = origin || "";
  if (!c) return `<!doctype html><html><head><meta charset="utf-8"><link rel="icon" href="/favicon.svg" /><title>Card not found</title></head><body style="background:#07060c;color:#f1ecff;font-family:sans-serif;display:grid;place-items:center;min-height:100vh"><p>This player card link is not valid. <a style="color:#7cf7ff" href="/">Enter the Arcade</a></p></body></html>`;
  const image = `${o}/api/vipcard/${encodeURIComponent(c.id)}.png`;
  const url = `${o}/card/${encodeURIComponent(c.id)}`;
  const title = `${c.name} · ${c.tierName} card · The Unknowns Arcade`;
  const desc = `${c.handle ? c.handle + " · " : ""}${c.credits} credit${c.credits === 1 ? "" : "s"} · ${MAT[c.tier]} player card. Walk in and play at theunknowns.space`;
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8" /><link rel="icon" type="image/svg+xml" href="/favicon.svg" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${esc(title)}" />
<meta name="twitter:description" content="${esc(desc)}" />
<meta name="twitter:image" content="${esc(image)}" />
<meta name="twitter:image:alt" content="${esc(`${c.tierName} Unknowns arcade card for ${c.name}`)}" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="The Unknowns" />
<meta property="og:title" content="${esc(title)}" />
<meta property="og:description" content="${esc(desc)}" />
<meta property="og:image" content="${esc(image)}" />
<meta property="og:image:width" content="1200" /><meta property="og:image:height" content="630" />
<meta property="og:url" content="${esc(url)}" />
<meta name="theme-color" content="#07060c" />
<style>
  *{box-sizing:border-box} body{margin:0;min-height:100vh;background:radial-gradient(70% 60% at 40% 40%,#14102a,#07060c 70%);color:#f1ecff;font-family:ui-sans-serif,system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:22px;padding:24px}
  img{width:min(960px,100%);height:auto;border-radius:14px;box-shadow:0 24px 60px #000a}
  a.enter{display:inline-block;padding:16px 26px;border-radius:10px;background:linear-gradient(135deg,#ff148c,#7c3aff);color:#fff;text-decoration:none;font-weight:800;letter-spacing:.12em;box-shadow:0 0 24px #ff148c66}
  p{margin:0;color:#a9a3b8;font-size:13px;letter-spacing:.08em}
</style></head>
<body>
<img alt="${esc(`${c.tierName} Unknowns arcade card for ${c.name}`)}" src="${esc(image)}" width="1200" height="630" />
<a class="enter" href="/">ENTER THE ARCADE</a>
<p>theunknowns.space · FOR AMUSEMENT ONLY · NO CASH VALUE</p>
</body></html>`;
}

let Og, assets;
function asset(name) {
  return readFileSync(new URL(`../_assets/${name}`, import.meta.url));
}
function loadAssets() {
  if (assets) return assets;
  assets = {
    fonts: [
      { name: "Barlow", data: asset("BarlowCondensed-Regular.ttf"), weight: 400, style: "normal" },
      { name: "Barlow", data: asset("BarlowCondensed-SemiBold.ttf"), weight: 600, style: "normal" },
      { name: "Barlow", data: asset("BarlowCondensed-Bold.ttf"), weight: 700, style: "normal" },
    ],
    art: {},
  };
  return assets;
}
function art(t) {
  const a = loadAssets();
  if (!a.art[t]) a.art[t] = `data:image/png;base64,${asset(`vip_${t}_front.png`).toString("base64")}`;
  return a.art[t];
}

const h = (type, props, ...kids) => React.createElement(type, props, ...kids);

export async function renderVip(id) {
  const c = parseVip(id);
  if (!c) return null;
  if (!Og) Og = (await import("@vercel/og")).ImageResponse;
  const { fonts } = loadAssets();
  const CW = 720, CH = Math.round((CW * 318) / 575), S = CW / 575;
  const ink = INK[c.tier];
  const metal = c.tier === "member" || c.tier === "alien";
  const coins = Math.max(0, Math.floor(c.credits)); // 1 gold coin = 1 credit = 25¢
  // text at a CSS-px baseline on the 575×318 card face
  const at = (x, base, size, weight, ls, op, text, extra = {}) =>
    h("div", { style: { position: "absolute", left: x * S, top: (base - size) * S, fontSize: size * S, lineHeight: 1.2, fontWeight: weight, letterSpacing: ls * S, color: ink, opacity: op, whiteSpace: "nowrap", display: "flex", ...extra } }, text);
  const card = h(
    "div",
    { style: { position: "absolute", left: 56, top: 128, width: CW, height: CH, display: "flex", transform: "rotate(-4deg)", boxShadow: "0 30px 60px rgba(0,0,0,0.65)", borderRadius: 18 } },
    h("img", { src: art(c.tier), width: CW, height: CH, style: { position: "absolute", left: 0, top: 0 } }),
    at(186, 126, 15, 700, 1.8, metal ? 1 : 0.9, c.name.toUpperCase(), { maxWidth: 262 * S, overflow: "hidden" }),
    at(186, 144, 13, 600, 1.3, metal ? 1 : 0.75, c.handle, { maxWidth: 262 * S, overflow: "hidden" }),
    at(186, 167, 12, 400, 1.92, 0.8, "CREDITS"),
    at(186, 211, 48, 700, 0, 1, String(c.credits)),
    at(186, 230.2, 14, metal ? 600 : 400, 0, metal ? 1 : 0.8, `${coins} GOLD COIN${coins === 1 ? "" : "S"} · 1 COIN = 1 CREDIT = 25¢`),
    at(116, 256.2, 15, 400, 2.1, 1, c.no),
    ...(c.pass
      ? [at(244, 167, 14, 700, 1.5, 1, `MINT PASS GRANTED #${String(c.pass).padStart(4, "0")}`, {
          color: TITLE[c.tier][0],
          ...(TITLE[c.tier][1] ? { textShadow: `0 ${Math.round(S)}px 0 ${TITLE[c.tier][1]}` } : {}),
          WebkitTextStroke: `${(0.45 * S).toFixed(2)}px ${TITLE[c.tier][0]}`,
        })]
      : []),
  );
  const acc = ACCENT[c.tier];
  const el = h(
    "div",
    {
      style: {
        width: 1200, height: 630, display: "flex", position: "relative", fontFamily: "Barlow", color: "#f1ecff",
        backgroundColor: "#07060c",
        backgroundImage: "radial-gradient(circle at 34% 55%, rgba(124,247,255,0.16), rgba(7,6,12,0) 46%), radial-gradient(circle at 92% 8%, rgba(255,20,140,0.18), rgba(7,6,12,0) 40%), linear-gradient(180deg, #110c22 0%, #07060c 70%)",
      },
    },
    h("div", { style: { position: "absolute", left: 56, top: 40, display: "flex", fontSize: 30, fontWeight: 700, letterSpacing: 6 } }, "THE UNKNOWNS"),
    h("div", { style: { position: "absolute", left: 58, top: 78, display: "flex", fontSize: 16, fontWeight: 600, letterSpacing: 4, color: "#a9a3b8" } }, "ARCADE · PLAYER CARD"),
    card,
    h(
      "div",
      { style: { position: "absolute", left: 830, top: 150, width: 330, display: "flex", flexDirection: "column" } },
      h("div", { style: { display: "flex", alignSelf: "flex-start", padding: "6px 14px", borderRadius: 8, border: `2px solid ${acc}`, color: acc, fontSize: 22, fontWeight: 700, letterSpacing: 4 } }, c.tierName),
      h("div", { style: { display: "flex", marginTop: 22, fontSize: 52, fontWeight: 700, lineHeight: 1, letterSpacing: 1, maxWidth: 330, overflow: "hidden" } }, c.name.toUpperCase()),
      c.handle ? h("div", { style: { display: "flex", marginTop: 8, fontSize: 28, fontWeight: 600, color: "#cfc8e2" } }, c.handle) : null,
      h("div", { style: { display: "flex", alignItems: "flex-end", marginTop: 30 } },
        h("div", { style: { display: "flex", fontSize: 76, fontWeight: 700, lineHeight: 0.9, color: acc } }, String(c.credits)),
        h("div", { style: { display: "flex", marginLeft: 12, marginBottom: 6, fontSize: 24, fontWeight: 600, letterSpacing: 3, color: "#a9a3b8" } }, c.credits === 1 ? "CREDIT" : "CREDITS")),
      h("div", { style: { display: "flex", marginTop: 10, fontSize: 20, color: "#a9a3b8", letterSpacing: 1 } }, `${coins} gold coin${coins === 1 ? "" : "s"} · 1 coin = 1 credit = 25¢`),
    ),
    h("div", { style: { position: "absolute", right: 48, bottom: 64, display: "flex", fontSize: 14, letterSpacing: 2, color: "rgba(169,163,184,0.75)" } }, "FOR AMUSEMENT ONLY · NO CASH VALUE"),
    h("div", { style: { position: "absolute", right: 48, bottom: 32, display: "flex", fontSize: 24, fontWeight: 600, letterSpacing: 2, color: "#7cf7ff" } }, "theunknowns.space"),
  );
  const res = new Og(el, { width: 1200, height: 630, fonts });
  return Buffer.from(await res.arrayBuffer());
}
