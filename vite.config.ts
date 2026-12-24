import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// Writes this deploy's built files into dist/sw.js, so the service worker can
// delete files from earlier deploys (public/sw.js, pruneAssets). Reads dist/assets
// itself so files copied from public/assets are listed too.
function serviceWorkerAssets(): Plugin {
  let outDir = "dist";
  return {
    name: "lantern-sw-assets",
    apply: "build",
    configResolved(config) {
      outDir = config.build.outDir.startsWith("/") ? config.build.outDir : join(config.root, config.build.outDir);
    },
    closeBundle() {
      const assets = join(outDir, "assets");
      const files = readdirSync(assets, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => "/assets/" + relative(assets, join(entry.parentPath, entry.name)).split(sep).join("/"))
        .sort();
      const sw = join(outDir, "sw.js");
      const source = readFileSync(sw, "utf8");
      const placeholder = "const BUILD_ASSETS = null;";
      if (!source.includes(placeholder)) throw new Error(`${sw} has no "${placeholder}" line for the built files.`);
      writeFileSync(sw, source.replace(placeholder, `const BUILD_ASSETS = ${JSON.stringify(files)};`));
    },
  };
}

// `npm run dev` gives hot reload for the UI and forwards /api to `npm run dev:api`.
export default defineConfig({
  plugins: [react(), serviceWorkerAssets()],
  build: {
    chunkSizeWarningLimit: 1200,
    rolldownOptions: {
      output: {
        // React changes far less often than the app, so it gets a chunk of its
        // own that keeps its file name, and stays cached, across deploys.
        codeSplitting: {
          groups: [{ name: "react", test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/ }],
        },
      },
    },
  },
  // Inline HTML in chapters doesn't need CSS or JavaScript highlighting; see
  // src/noCodeGrammars.ts.
  resolve: {
    alias: [
      {
        find: /^@codemirror\/lang-(css|javascript)$/,
        replacement: fileURLToPath(new URL("./src/noCodeGrammars.ts", import.meta.url)),
      },
    ],
  },
  // Harper finds its WebAssembly file relative to its own module, which
  // pre-bundling would break in dev.
  optimizeDeps: { exclude: ["harper.js"] },
  server: {
    // The browser tests point this at their own Worker (scripts/e2e-api.mjs).
    proxy: { "/api": process.env.LANTERN_API_URL ?? "http://localhost:8787" },
    // No hot reload for them either: going offline and back would make Vite reload the page.
    hmr: process.env.LANTERN_API_URL ? false : undefined,
  },
  // Worker tests run in Node, where `cloudflare:workers` doesn't exist.
  test: {
    exclude: ["e2e/**", "node_modules/**"],
    alias: { "cloudflare:workers": fileURLToPath(new URL("./test/cloudflare-workers.ts", import.meta.url)) },
    // The markdown and HTML grammars go through Vite so tests get the alias above, as the build does.
    server: { deps: { inline: ["@cloudflare/workers-oauth-provider", /@codemirror\/lang-(html|markdown)/] } },
  },
});
