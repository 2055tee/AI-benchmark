import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    include: ["tests/unit/**/*.test.ts"],
    environment: "node",
    testTimeout: 30000,
    env: { ADPIPE_FORCE_MOCK: "1", MOCK_MODE: "true", MOCK_LATENCY_MS: "3", RETRY_BASE_MS: "1", DATA_DIR: ".test-data" },
  },
});
