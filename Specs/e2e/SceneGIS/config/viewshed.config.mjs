import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "..",
  testMatch: "scenegis-viewshed.spec.js",
  outputDir: "../../../../Build/Specs/e2e/viewshed",
  retries: 0,
  workers: 1,
  reporter: "list",
  use: {
    channel: "chromium",
    baseURL: process.env.SCENEGIS_TEST_BASE_URL ?? "http://localhost:8080",
    viewport: { width: 1280, height: 800 },
  },
});
