import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "..",
  testMatch: "scenegis-performance.spec.js",
  outputDir: "../../../../Build/Specs/e2e/performance",
  workers: 1,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: process.env.SCENEGIS_URL ?? "http://localhost:8080",
    channel: process.env.SCENEGIS_CHANNEL,
    viewport: { width: 960, height: 540 },
    deviceScaleFactor: 1,
  },
});
