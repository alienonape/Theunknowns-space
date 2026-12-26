import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import JavaScriptObfuscator from "javascript-obfuscator";
import { signalApiPlugin } from "./api/_lib/vite-plugin.mjs";

/** Game modules (engine + arcade screen) go in their own chunk, which is obfuscated at build time. */
const isGameModule = (id: string) => id.includes("/src/game/") || id.endsWith("/src/Arcade.tsx");

function obfuscateGame(): Plugin {
  return {
    name: "obfuscate-game-chunk",
    apply: "build",
    // Runs after Rollup has resolved chunk-hash placeholders in import paths, so encoded
    // strings never carry an unresolved "!~{nnn}~" token. Fixed seed keeps output stable.
    generateBundle(_opts, bundle) {
      if (process.env.OBFUSCATE === "0") return;
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk" || chunk.name !== "game") continue;
      const out = JavaScriptObfuscator.obfuscate(chunk.code, {
        seed: 3333,
        target: "browser",
        compact: true,
        controlFlowFlattening: true,
        controlFlowFlatteningThreshold: 0.75,
        numbersToExpressions: true,
        simplify: true,
        stringArray: true,
        stringArrayEncoding: ["rc4"],
        stringArrayThreshold: 1,
        stringArrayRotate: true,
        stringArrayShuffle: true,
        stringArrayWrappersCount: 2,
        stringArrayWrappersType: "function",
        splitStrings: true,
        splitStringsChunkLength: 6,
        transformObjectKeys: true,
        identifierNamesGenerator: "hexadecimal",
        renameGlobals: false,
        selfDefending: false,
        deadCodeInjection: false,
        sourceMap: false,
      });
        chunk.code = out.getObfuscatedCode();
        chunk.map = null;
      }
    },
  };
}

/**
 * Two builds (see package.json "build"): the arcade (index.html) first, then the owner admin page (admin.html → /nimda)
 * with ADMIN_ENTRY=1 into the same dist. The arcade's bundles never contain or reference admin code; the admin page loads
 * only React + its sign-in shell, and the dashboard is a lazy chunk fetched after the server accepts the admin login.
 */
const adminEntry = process.env.ADMIN_ENTRY === "1";

export default defineConfig({
  plugins: [react(), signalApiPlugin(), obfuscateGame()],
  build: {
    sourcemap: false,
    emptyOutDir: !adminEntry,
    copyPublicDir: !adminEntry,
    rollupOptions: {
      input: adminEntry ? { admin: "admin.html" } : { main: "index.html" },
      output: {
        manualChunks: (id) =>
          adminEntry
            ? (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id) ? "admin-react" : undefined)
            : isGameModule(id) ? "game" : undefined,
      },
    },
  },
  server: { host: "0.0.0.0", port: 4741, strictPort: true },
  preview: { host: "0.0.0.0", port: 4741, strictPort: true },
});
