import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "..",
  testMatch: "scenegis-city-lights.spec.js",
  outputDir: "../../../../Build/Specs/e2e/city-lights",
  workers: 1,
  retries: 0,
  timeout: 120000,
  reporter: "list",
  use: {
    baseURL: process.env.SCENEGIS_TEST_BASE_URL ?? "http://localhost:8080",
    channel: process.env.SCENEGIS_CHROMIUM_CHANNEL ?? "chromium",
    launchOptions: {
      args: process.platform === "win32" ? ["--use-angle=d3d11"] : [],
    },
  },
});
