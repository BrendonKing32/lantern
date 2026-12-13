import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `npm run dev` gives hot reload for the UI and forwards /api to `npm run dev:api`.
export default defineConfig({
  plugins: [react()],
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
