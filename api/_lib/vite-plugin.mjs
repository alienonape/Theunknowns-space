import { existsSync } from "node:fs";
import { join } from "node:path";
import { NIMDA_HEADERS } from "../../shared/admin-csp.mjs";
import { dispatchSignal, renderCard, renderVip, hasShareImage } from "./routes.mjs";
import { parseVip } from "./vip-card.mjs";

function readJson(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        resolve({});
      }
    });
  });
}

function attach(server, mode = "dev") {
  server.middlewares.use(async (req, res, next) => {
    try {
      const host = req.headers.host || "127.0.0.1:4731";
      const origin = `http://${host}`;
      const url = new URL(req.url || "/", origin);
      // owner admin page: only /nimda (same headers as vercel.json); /admin is 404 everywhere
      if (url.pathname === "/admin" || url.pathname.startsWith("/admin/") || url.pathname === "/admin.html") {
        res.statusCode = 404; res.setHeader("Cache-Control", "no-store"); res.end("Not found."); return;
      }
      if (url.pathname === "/nimda" || url.pathname === "/nimda.html") {
        for (const [k, v] of Object.entries(NIMDA_HEADERS)) res.setHeader(k, v);
        req.url = mode === "preview" && existsSync(join(process.cwd(), "dist", "nimda.html")) ? "/nimda.html" : "/admin.html";
        return next();
      }
      if (!url.pathname.startsWith("/api/") && !url.pathname.startsWith("/s/") && !url.pathname.startsWith("/card/")) return next();
      const head = req.method === "HEAD";
      const body = req.method === "POST" ? await readJson(req) : {};
      const result = await dispatchSignal({
        method: head ? "GET" : (req.method || "GET"),
        pathname: url.pathname,
        query: url.searchParams,
        body,
        host,
        origin,
        headers: req.headers,
      });
      if (!result) return next();
      const end = (status, payload) => {
        res.statusCode = status;
        if (head) { res.end(); return; }
        if (payload !== undefined) res.end(payload);
        else res.end();
      };
      if (result.vipImage !== undefined) {
        if (head) {
          if (!parseVip(result.vipImage)) { end(404); return; }
          res.setHeader("Content-Type", "image/png");
          res.setHeader("Cache-Control", "public, max-age=86400");
          end(200);
          return;
        }
        const png = await renderVip(result.vipImage);
        if (!png) { end(404, "not a card"); return; }
        res.setHeader("Content-Type", "image/png");
        res.setHeader("Cache-Control", "public, max-age=86400");
        res.setHeader("Content-Length", String(png.length));
        end(200, png);
        return;
      }
      if (result.imageId !== undefined) {
        if (head) {
          if (!hasShareImage(result.imageId)) { end(404); return; }
          res.setHeader("Content-Type", "image/png");
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          end(200);
          return;
        }
        const png = await renderCard(result.imageId);
        if (!png) { end(404, "not a signal"); return; }
        res.setHeader("Content-Type", "image/png");
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        res.setHeader("Content-Length", String(png.length));
        end(200, png);
        return;
      }
      if (result.redirect) {
        res.statusCode = 302;
        if (result.noStore) res.setHeader("Cache-Control", "no-store");
        res.setHeader("Location", result.redirect);
        res.end();
        return;
      }
      if (result.html) {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        if (result.noStore) res.setHeader("Cache-Control", "no-store");
        else if (result.cacheControl) res.setHeader("Cache-Control", result.cacheControl);
        end(result.status || 200, result.html);
        return;
      }
      res.setHeader("Content-Type", "application/json");
      if (result.noStore) res.setHeader("Cache-Control", "no-store");
      else if (result.cacheControl) res.setHeader("Cache-Control", result.cacheControl);
      if (result.headers) for (const [k, v] of Object.entries(result.headers)) res.setHeader(k, v);
      end(result.status || 200, JSON.stringify(result.body ?? {}));
    } catch (error) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : "signal error" }));
    }
  });
}

export function signalApiPlugin() {
  return {
    name: "signal-api",
    configureServer: attach,
    configurePreviewServer: (server) => attach(server, "preview"),
  };
}
