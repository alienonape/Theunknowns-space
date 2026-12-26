// Admin project only: bundle the official MetaMask SDK into one ES module at dist/admin-vendor/metamask-sdk.js
// (loaded at runtime by src/admin/mmSdk.ts, so the public arcade build never includes it).
import { build } from "esbuild";
import { join } from "node:path";
const out = join(process.cwd(), "dist", "admin-vendor", "metamask-sdk.js");
await build({
  stdin: { contents: 'export { MetaMaskSDK } from "@metamask/sdk";', resolveDir: process.cwd(), loader: "js" },
  bundle: true, format: "esm", platform: "browser", target: "es2020", minify: true, outfile: out,
  define: { "process.env.NODE_ENV": '"production"', global: "globalThis" }, logLevel: "warning",
});
console.log("[build-mm-sdk] wrote dist/admin-vendor/metamask-sdk.js");
