import { defineConfig, devices } from "@playwright/test";

// Its own ports, so the tests never reuse your `npm run dev` or `npm run dev:api` and their data.
const UI = "http://127.0.0.1:5174";
const API = "http://127.0.0.1:8788";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  // In CI, run a failed test once more, so one slow moment on the runner doesn't turn main red. A test that fails twice still fails.
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: UI,
    ...devices["Desktop Chrome"],
    // Views, panels and dialogs animate in; the tests needn't wait for them.
    reducedMotion: "reduce",
  },
  projects: [
    // Service-worker tests need a production build: see playwright.sw.config.ts.
    { name: "main", testIgnore: [/lock\.spec/, /\.sw\.spec/] },
    // A passcode locks every browser out of the shared Worker, so the lock test waits for the rest.
    { name: "lock", testMatch: /lock\.spec/, dependencies: ["main"] },
  ],
  webServer: [
    {
      // The real Worker with an empty local D1 and R2, for the tests that save writing.
      command: "node scripts/e2e-api.mjs",
      url: `${API}/api/backups/status`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: "npx vite --host 127.0.0.1 --port 5174 --strictPort",
      url: UI,
      reuseExistingServer: !process.env.CI,
      env: { LANTERN_API_URL: API },
    },
  ],
});
