import { dispatchSignal, renderCard, renderVip, hasShareImage } from "./routes.mjs";
import { parseVip } from "./vip-card.mjs";

export default async function handler(req, res) {
  const head = req.method === "HEAD";
  const host = req.headers.host || "";
  const proto = req.headers["x-forwarded-proto"] || "https";
  const origin = `${proto}://${host}`;
  const url = new URL(req.url || "/", origin);
  let body = req.body ?? {};
  if (typeof body === "string") {
    try {
      body = JSON.parse(body || "{}");
    } catch {
      body = {};
    }
  }
  const result = await dispatchSignal({
    method: head ? "GET" : req.method,
    pathname: url.pathname,
    query: url.searchParams,
    body,
    host,
    origin,
    headers: req.headers,
  });
  if (!result) {
    res.status(404).end();
    return;
  }
  const send = (status, payload) => {
    res.status(status);
    if (head) {
      res.end();
      return;
    }
    if (payload !== undefined) res.send(payload);
    else res.end();
  };
  if (result.vipImage !== undefined) {
    if (head) {
      if (!parseVip(result.vipImage)) { send(404); return; }
      res.setHeader("Content-Type", "image/png");
      res.setHeader("Cache-Control", "public, max-age=86400");
      send(200);
      return;
    }
    const png = await renderVip(result.vipImage);
    if (!png) {
      send(404, "not a card");
      return;
    }
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("Content-Length", String(png.length));
    send(200, png);
    return;
  }
  if (result.imageId !== undefined) {
    if (head) {
      if (!hasShareImage(result.imageId)) { send(404); return; }
      res.setHeader("Content-Type", "image/png");
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      send(200);
      return;
    }
    const png = await renderCard(result.imageId);
    if (!png) {
      send(404, "not a signal");
      return;
    }
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader("Content-Length", String(png.length));
    send(200, png);
    return;
  }
  if (result.redirect) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Location", result.redirect);
    res.status(302).end();
    return;
  }
  if (result.html) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    if (result.noStore) res.setHeader("Cache-Control", "no-store");
    else if (result.cacheControl) res.setHeader("Cache-Control", result.cacheControl);
    if (result.headers) for (const [k, v] of Object.entries(result.headers)) res.setHeader(k, v);
    send(result.status || 200, result.html);
    return;
  }
  if (result.noStore) res.setHeader("Cache-Control", "no-store");
  else if (result.cacheControl) res.setHeader("Cache-Control", result.cacheControl);
  if (result.headers) for (const [k, v] of Object.entries(result.headers)) res.setHeader(k, v);
  if (head) {
    res.status(result.status || 200).end();
    return;
  }
  res.status(result.status || 200).json(result.body ?? {});
}
