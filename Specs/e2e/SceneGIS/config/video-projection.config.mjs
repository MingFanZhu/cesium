import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "..",
  testMatch: "scenegis-video-projection.spec.js",
  outputDir: "../../../../Build/Specs/e2e/video-projection",
  retries: 0,
  workers: 1,
  reporter: "list",
  use: {
    channel: "chromium",
    baseURL: process.env.SCENEGIS_TEST_BASE_URL ?? "http://localhost:8080",
    viewport: { width: 1280, height: 800 },
  },
});
