import assert from "node:assert/strict";
import { readFile, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import ts from "typescript";
import { createDistributionDeclarations } from "./build-distribution.mjs";
import { declarationReferences } from "./declaration-references.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const output = path.join(root, "Build/SceneGIS");

test("engine declarations expose exactly the shipped core compatibility aliases", async () => {
  const engine = path.join(root, "packages/engine");
  const runtime = await readFile(path.join(engine, "index.js"), "utf8");
  const declarations = await readFile(path.join(engine, "index.d.ts"), "utf8");
  const modules = Array.from(
    runtime.matchAll(/\/Core\/Deprecated\/(\w+)\.js/g),
    (match) => match[1],
  );
  const aliases = Array.from(
    declarations.matchAll(/export \{ _\w+Shim as (\w+) \};/g),
    (match) => match[1],
  );
  assert.ok(modules.includes("Cartesian3"));
  assert.deepEqual(aliases.sort(), modules.sort());
});

test("global name checks distinguish nested declarations from unqualified references", () => {
  const source = `/**
Animation widget
*/
declare class Animation_2 {}
export { Animation_2 as Animation };
declare class Request_2 {}
export { Request_2 as Request };
export declare namespace SceneGISShaderPreparation {
  export type Request = { release(): void };
}
export type LocalRequest = SceneGISShaderPreparation.Request;
export type GlobalRequest = typeof globalThis.Request;
`;
  const names = ["Animation", "Request"];
  assert.equal(declarationReferences(source, names).size, 0);
  const conflict = "export type NativeRequest = Request;";
  assert.equal(
    declarationReferences(source + conflict, names).get("Request"),
    conflict,
  );
});

test("declarations retain ESM exports and expose a SceneGIS global", () => {
  const result = createDistributionDeclarations(
    `/** new Cesium.Scene() */
export declare class Scene { destroy(): void; }
declare class Event {}
export { Event as Event };
export type Listener = (event: Event) => void;`,
    "1.148.0",
  );
  assert.match(result, /export as namespace SceneGIS;/);
  assert.match(result, /new SceneGIS\.Scene/);
  assert.match(result, /export declare class Scene/);
  assert.match(result, /export \{ Event as Event \};/);
  assert.match(result, /export type Listener/);
  assert.match(result, /export declare const VERSION: "1\.148\.0";/);
  assert.throws(
    () =>
      createDistributionDeclarations('declare module "cesium" {}', "1.148.0"),
    /Expected/,
  );
  assert.throws(
    () => createDistributionDeclarations("export {};", "1.148.0"),
    /Expected/,
  );
});

test("delivered public declaration values exist in the single ESM entry", async () => {
  const program = ts.createProgram([path.join(output, "SceneGIS.d.ts")], {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    moduleDetection: ts.ModuleDetectionKind.Legacy,
    noEmit: true,
    strict: true,
    skipLibCheck: false,
  });
  const diagnostics = ts.getPreEmitDiagnostics(program);
  assert.equal(
    diagnostics.length,
    0,
    ts.formatDiagnosticsWithColorAndContext(diagnostics, {
      getCurrentDirectory: () => root,
      getCanonicalFileName: (file) => file,
      getNewLine: () => "\n",
    }),
  );
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(path.join(output, "SceneGIS.d.ts"));
  const symbols = checker.getExportsOfModule(
    checker.getSymbolAtLocation(source),
  );
  const runtime = await import(pathToFileURL(path.join(output, "index.js")));
  const missing = symbols
    .filter((symbol) => {
      const value =
        symbol.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(symbol)
          : symbol;
      return value.flags & ts.SymbolFlags.Value && !(symbol.name in runtime);
    })
    .map((symbol) => symbol.name);
  assert.deepEqual(missing, []);
  for (const name of ["parseGlb", "getNodeTransform"]) {
    assert.equal(typeof runtime[name], "function");
    assert.ok(!symbols.some((symbol) => symbol.name === name), name);
  }
  for (const name of [
    "Scene",
    "Cartesian3",
    "Event",
    "ImageryLayer",
    "I3SLayer",
    "IonAssetElementService",
    "Panorama",
    "VERSION",
    "Viewer",
    "SceneGISPlanarWorld",
    "SceneGISWindSimulation",
    "SceneGIS3DTilesVoxelizer",
  ]) {
    assert.ok(name in runtime, name);
    assert.ok(
      symbols.some((symbol) => symbol.name === name),
      `declaration ${name}`,
    );
  }
  const packageJson = JSON.parse(
    await readFile(path.join(output, "package.json"), "utf8"),
  );
  assert.equal(packageJson.exports["."].import, "./index.js");
  assert.equal(packageJson.exports["."].types, "./SceneGIS.d.ts");
});

test("isolated downstream imports and script globals compile without source workspaces", async () => {
  const fixture = path.join(root, "Build/distribution-type-consumer");
  await mkdir(fixture, { recursive: true });
  try {
    await writeFile(path.join(fixture, "package.json"), '{"type":"module"}');
    await writeFile(
      path.join(fixture, "module.ts"),
      `
import { Scene, Viewer, SceneGISPlanarWorld, VERSION, I3SLayer, Panorama } from "../SceneGIS/index.js";
const scene: Scene = null as unknown as Scene;
const world: SceneGISPlanarWorld | undefined = undefined;
const viewer: Viewer | undefined = undefined;
void [scene, world, viewer, VERSION, I3SLayer, Panorama];
`,
    );
    await writeFile(
      path.join(fixture, "global.cts"),
      `
/// <reference path="../SceneGIS/SceneGIS.d.ts" />
globalThis.SCENEGIS_BASE_URL = "/vendor/SceneGIS/";
const position = new SceneGIS.Cartesian3(1, 2, 3);
const options: SceneGIS.Viewer.ConstructorOptions = { baseLayer: false };
declare const world: SceneGIS.SceneGISWorld;
const loaded: boolean = world.tilesLoaded;
// @ts-expect-error Only the world implementation updates tile readiness.
world.tilesLoaded = true;
void [position, options, loaded, SceneGIS.VERSION];
`,
    );
    const program = ts.createProgram(
      [path.join(fixture, "module.ts"), path.join(fixture, "global.cts")],
      {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        moduleDetection: ts.ModuleDetectionKind.Legacy,
        noEmit: true,
        strict: true,
        skipLibCheck: false,
        types: [],
      },
    );
    const diagnostics = ts.getPreEmitDiagnostics(program);
    assert.equal(
      diagnostics.length,
      0,
      ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCurrentDirectory: () => root,
        getCanonicalFileName: (file) => file,
        getNewLine: () => "\n",
      }),
    );
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});
