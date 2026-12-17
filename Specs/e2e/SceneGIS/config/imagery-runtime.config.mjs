import { defineConfig } from "@playwright/test";
import split from "./imagery-split.config.mjs";

export default defineConfig({
  ...split,
  testMatch: [
    "scenegis-planar-imagery-*.spec.js",
    "scenegis-planar-sparse-imagery.spec.js",
  ],
  outputDir: "../../../../Build/Specs/e2e/imagery-runtime",
});
