process.env.GATE_MODE = "off";
import test from "node:test";
import assert from "node:assert/strict";
import { putJSON } from "./admin-store.mjs";
import { dispatchSignal, hasShareImage, shareHtml, shareImageUrl } from "./routes.mjs";
import {
  mintPassCopyIsClean,
  mintPassShareDescription,
  mintPassShareForWallet,
  mintPassShareText,
  mintPassShareTitle,
  passTag,
  readMintPassCard,
  signMintPassShare,
} from "./pass-share.mjs";

const origin = "https://theunknowns.space";
const W = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1";

test("mint pass share cards are signed only for a real positive pass number", () => {
  assert.equal(signMintPassShare(0), "");
  assert.equal(signMintPassShare(-3), "");
  assert.equal(signMintPassShare("nope"), "");
  const id = signMintPassShare(12);
  assert.ok(id.includes("."));
  const card = readMintPassCard(id);
  assert.equal(card.kind, "mintpass");
  assert.equal(card.passNo, 12);
  assert.equal(hasShareImage(id), true);
  assert.equal(hasShareImage(signMintPassShare(0) || "nope"), false);
});

test("mint pass share page and image HEAD are 200 for Twitterbot; copy has no price or metal wording", async () => {
  const id = signMintPassShare(7, Date.parse("2026-11-12T00:00:00Z"));
  const title = mintPassShareTitle(7);
  const description = mintPassShareDescription(7);
  const text = mintPassShareText(7);
  assert.equal(title, "MINT PASS GRANTED #0007");
  assert.equal(passTag(7), "#0007");
  assert.ok(mintPassCopyIsClean(title));
  assert.ok(mintPassCopyIsClean(description));
  assert.ok(mintPassCopyIsClean(text));
  for (const sample of [title, description, text]) {
    assert.doesNotMatch(sample, /gold|silver|1\/1|1 of 1|\$\s?\d|usd|mint price/i);
  }

  const html = shareHtml(id, origin);
  const image = shareImageUrl(id, origin);
  assert.match(image, /^https:\/\/theunknowns\.space\/api\/og\?id=/);
  assert.match(html, /twitter:card" content="summary_large_image"/);
  assert.ok(html.includes(title));
  assert.ok(html.includes(description) || html.includes("Earned at theunknowns.space"));
  assert.doesNotMatch(html, /gold|silver|1\/1|1 of 1|\$\s?\d|usd|mint price/i);
  assert.doesNotMatch(html, /0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1/i);

  const page = await dispatchSignal({
    method: "HEAD",
    pathname: `/s/${id}`,
    query: new URLSearchParams(),
    body: {},
    host: "theunknowns.space",
    origin,
  });
  assert.equal(page.status, 200);
  assert.match(page.html, /MINT PASS GRANTED #0007/);
  assert.match(page.cacheControl || "", /s-maxage=/);

  const img = await dispatchSignal({
    method: "HEAD",
    pathname: "/api/og",
    query: new URLSearchParams({ id }),
    body: {},
    host: "theunknowns.space",
    origin,
  });
  assert.equal(img.status, 200);
  assert.equal(img.imageId, id);
});

test("pass-share is issued only from the wallet's server-granted last pass number", async () => {
  const missing = await mintPassShareForWallet(W);
  assert.equal(missing.status, 404);
  assert.equal(missing.body.passNo, 0);

  await putJSON(`passes/${W}.json`, { wallet: W, count: 1, lastNo: 42, nos: [42], source: "tickets", at: Date.now() });
  const ok = await mintPassShareForWallet(W);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.passNo, 42);
  assert.equal(ok.body.tag, "#0042");
  const card = readMintPassCard(ok.body.passShareId);
  assert.equal(card.passNo, 42);
});

test("Share to X copy (Nov 12 2026): tags @unknownsbyaoa, carries no plain site link (one /s/ link only), fits 280", async () => {
  const text = mintPassShareText(3);
  assert.equal(text, "Mint Pass granted #0003 👽 I earned it in The Unknowns arcade @unknownsbyaoa");
  assert.doesNotMatch(text, /theunknowns\.space|https?:/);
  assert.ok(text.length + 1 + 23 <= 280); // X counts any link as 23
});
