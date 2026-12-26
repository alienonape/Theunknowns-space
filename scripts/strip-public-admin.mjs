// After both builds: the admin page is served only at /nimda (dist/nimda.html); there is never a static /admin or /admin.html.
// DISABLE_PUBLIC_ADMIN=1 (kill switch, public project only) removes the admin page and its bundles entirely.
import { existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

const dist = join(process.cwd(), "dist");
const src = join(dist, "admin.html");
if (process.env.DISABLE_PUBLIC_ADMIN === "1" && process.env.ADMIN_APP !== "1") {
  const gone = [];
  for (const f of ["admin.html", "nimda.html"]) { rmSync(join(dist, f), { force: true }); gone.push(f); }
  for (const f of readdirSync(join(dist, "assets"))) {
    if (/^(admin|admin-react|Dashboard)-[\w-]+\.(js|css)$/.test(f)) { rmSync(join(dist, "assets", f), { force: true }); gone.push(`assets/${f}`); }
  }
  rmSync(join(dist, "admin-vendor"), { recursive: true, force: true });
  console.log(`[strip-public-admin] kill switch on: removed ${gone.join(", ")}`);
  process.exit(0);
}
await import("./build-mm-sdk.mjs");
if (existsSync(src)) { renameSync(src, join(dist, "nimda.html")); console.log("[strip-public-admin] admin page served at /nimda only"); }
