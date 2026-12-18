import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { buildCore } from "../../packages/core/scripts/build.js";
import { buildGltf } from "../../packages/gltf/scripts/build.js";
import { buildEngine } from "../../packages/engine/scripts/build.js";
import { buildWidgets } from "../../packages/widgets/scripts/build.js";
import { buildCesium } from "../build.js";

import { buildDocumentation } from "./build-documentation.mjs";

export const distributionDirectory = "Build/SceneGIS";

/** Keep API Extractor's external module intact, including type-only and aliased exports. */
export function createDistributionDeclarations(source, version) {
  const file = ts.createSourceFile(
    "Cesium.d.ts",
    source,
    ts.ScriptTarget.Latest,
  );
  if (
    !ts.isExternalModule(file) ||
    !file.statements.some(ts.isClassDeclaration)
  ) {
    throw new Error("Expected the generated Cesium ES module declarations.");
  }

  // VERSION is added by the runtime barrel, outside the workspace declarations.
  return `// Generated from the combined Cesium declarations.
export as namespace SceneGIS;
declare global {
  var SCENEGIS_BASE_URL: string | undefined;
  var CESIUM_BASE_URL: string | undefined;
}

${source.replace(/\bCesium\./g, "SceneGIS.")}
export declare const VERSION: ${JSON.stringify(version)};
`;
}

/** Build a self-contained browser/ESM distribution from the native source chain. */
export async function buildDistribution() {
  await buildCore({});
  await buildGltf({});
  await buildEngine({});
  await buildWidgets({});
  await buildCesium({
    outputDirectory: distributionDirectory,
    globalName: "SceneGIS",
    iife: true,
    node: false,
    minify: true,
    // Keep public input validation in this first branded distribution.
    removePragmas: false,
    sourcemap: false,
  });

  execFileSync(process.execPath, ["node_modules/gulp/bin/gulp.js", "buildTs"], {
    stdio: "inherit",
  });
  await mkdir(distributionDirectory, { recursive: true });
  const { version } = JSON.parse(await readFile("package.json", "utf8"));
  await writeFile(
    path.join(distributionDirectory, "SceneGIS.d.ts"),
    createDistributionDeclarations(
      await readFile("Source/Cesium.d.ts", "utf8"),
      version,
    ),
  );
  await writeFile(
    path.join(distributionDirectory, "index.d.ts"),
    'export * from "./SceneGIS.js";\nexport as namespace SceneGIS;\n',
  );
  await writeFile(
    path.join(distributionDirectory, "package.json"),
    `${JSON.stringify(
      {
        name: "@scenegis/engine",
        version,
        private: true,
        type: "module",
        module: "./index.js",
        types: "./SceneGIS.d.ts",
        exports: {
          ".": { types: "./SceneGIS.d.ts", import: "./index.js" },
          "./*": "./*",
        },
        sideEffects: ["./Widgets/**/*.css"],
        license: "Apache-2.0",
      },
      null,
      2,
    )}\n`,
  );
  for (const file of [
    "LICENSE.md",
    "ThirdParty.json",
    "ThirdParty.extra.json",
  ]) {
    await copyFile(file, path.join(distributionDirectory, file));
  }
  await buildDocumentation();
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await buildDistribution();
}
