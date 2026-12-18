import { defineConfig, devices } from "@playwright/test";

// Browser tests that need a real service worker, which only registers in a production build
// (src/main.tsx). The Worker serves `vite build` from dist/ and the API on one origin, as in
// production, with its own port and empty local D1 and R2, so it can run beside
// playwright.config.ts. Run with `npm run test:e2e:sw`.
const PORT = 8798;
const ORIGIN = `http://127.0.0.1:${PORT}`;
process.env.LANTERN_E2E_API = ORIGIN;

export default defineConfig({
  testDir: "./e2e",
  testMatch: /\.sw\.spec\.ts$/,
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: ORIGIN,
    ...devices["Desktop Chrome"],
    reducedMotion: "reduce",
  },
  webServer: {
    command: "npx vite build && node scripts/e2e-api.mjs",
    url: `${ORIGIN}/api/backups/status`,
    // Never another checkout's Worker on the same port: it would serve a different build.
    reuseExistingServer: false,
    timeout: 240_000,
    env: { E2E_API_PORT: String(PORT), E2E_PERSIST: ".wrangler/e2e-sw" },
  },
});
