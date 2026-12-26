import test from "node:test";
import assert from "node:assert/strict";
import { signCard } from "./signal-core.mjs";
import { dispatchSignal, hasShareImage, shareHtml, shareImageUrl } from "./routes.mjs";

const card = {
  kind: "arcade",
  game: "stack",
  gameName: "Unknown Stack",
  runId: "abc123",
  score: 1397,
  skill: 92,
  skillLabel: "floors",
  continues: 8,
  tickets: 1,
  bestCombo: 3,
  closes: 39,
  outcome: "played",
  wallet: "0xf563fac20fe0f85e573fefee0013d5a2062a41d3",
  holder: true,
  aliens: 112,
  rank: 5,
  date: "2026-11-12",
};

const origin = "https://theunknowns.space";

test("share page meta uses an absolute https /api/og image with dimensions, never a relative URL", () => {
  const id = signCard(card);
  const html = shareHtml(id, origin);
  const image = shareImageUrl(id, origin);
  assert.match(image, /^https:\/\/theunknowns\.space\/api\/og\?id=/);
  assert.doesNotMatch(image, /\/api\/card\//);
  assert.match(html, /twitter:card" content="summary_large_image"/);
  assert.ok(html.includes(`content="${image}"`));
  assert.match(html, /og:image:width" content="1200"/);
  assert.match(html, /og:image:height" content="630"/);
  assert.match(html, /og:image:type" content="image\/png"/);
  assert.equal(hasShareImage(id), true);
  assert.equal(hasShareImage("nope"), false);
  // full wallet must not be a visible image URL concern; the page itself may include the signed id
  assert.doesNotMatch(html, /0xf563fac20fe0f85e573fefee0013d5a2062a41d3/);
});

test("HEAD on the share page and image is 200 with the right content type (Twitterbot)", async () => {
  const id = signCard(card);
  const page = await dispatchSignal({
    method: "HEAD",
    pathname: `/s/${id}`,
    query: new URLSearchParams(),
    body: {},
    host: "theunknowns.space",
    origin,
  });
  assert.equal(page.status, 200);
  assert.match(page.html, /twitter:card/);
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
