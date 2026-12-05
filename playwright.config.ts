import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 120000,
  expect: { timeout: 25000 },
  workers: 1,
  use: { baseURL: "http://localhost:3100", screenshot: "only-on-failure" },
  webServer: {
    command: "npm run dev -- -p 3100",
    url: "http://localhost:3100",
    reuseExistingServer: true,
    timeout: 120000,
    env: { MOCK_MODE: "true", DATA_DIR: "data-e2e", MOCK_LATENCY_MS: "30" },
  },
});
