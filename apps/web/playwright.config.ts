import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000,
  retries: 1,
  workers: 1, // one shared hub engine — tests reset it in beforeEach
  use: {
    baseURL: "http://localhost:5199",
    headless: true,
    viewport: { width: 1440, height: 900 },
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      command: "pnpm --filter @reflow/server dev",
      port: 5200,
      reuseExistingServer: false, // never run e2e against a real (non-mock) hub
      timeout: 30_000,
      env: { REFLOW_LLM_MOCK: "1", REFLOW_DATA_DIR: "/tmp/reflow-e2e-data" },
    },
    {
      command: "pnpm --filter @reflow/web dev",
      port: 5199,
      reuseExistingServer: true,
      timeout: 30_000,
    },
  ],
});
