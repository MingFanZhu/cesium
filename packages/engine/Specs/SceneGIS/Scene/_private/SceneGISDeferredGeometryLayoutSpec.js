import {
  _SceneGISDeferredGeometryLayout as GeometryLayout,
  _SceneGISDeferredMaterialExtensions as MaterialExtensions,
} from "../../../../index.js";

describe("SceneGIS/Scene/SceneGISDeferredGeometryLayout", function () {
  const fields = MaterialExtensions.layout(new Set(["USE_ANISOTROPY"]));
  const unextended = MaterialExtensions.layout(new Set());
  const classification = GeometryLayout.required(false, false, true, false);
  const withDepth = GeometryLayout.required(true, false, true, true);
  const full = GeometryLayout.required(true, true, true, true);

  it("places vector after combined extensions and retains inverse capture positions", function () {
    const layout = GeometryLayout.select(
      undefined,
      8,
      classification,
      fields,
      true,
    );
    expect(layout.main.count).toBe(8);
    expect(layout.main.classification).toBe(4);
    expect(layout.main.extension).toBe(5);
    expect(layout.main.vector).toBe(7);
    expect(layout.main.defines).toContain(
      "SCENEGIS_DEFERRED_CLASSIFICATION_LOCATION 4",
    );
    expect(layout.main.vectorDefine).toBe(
      "SCENEGIS_DEFERRED_VECTOR_OVERLAY_LOCATION 7",
    );
    expect(layout.inverse.count).toBe(6);
    expect(layout.inverse.classification).toBeUndefined();
    expect(layout.inverse.extension).toBe(4);
    expect(layout.inverse.vector).toBeUndefined();
    expect(layout.inverse.defines).toEqual([]);

    const raw = { getColorTexture: (layer) => `base ${layer}` };
    const extensions = { getColorTexture: (layer) => `extension ${layer}` };
    expect(
      GeometryLayout.colorAttachments(layout.main, {
        raw,
        extensions,
        classification: "classification",
        vector: "vector",
      }),
    ).toEqual([
      "base 0",
      "base 1",
      "base 2",
      "base 3",
      "classification",
      "extension 0",
      "extension 1",
      "vector",
    ]);
    expect(
      GeometryLayout.colorAttachments(layout.inverse, { raw, extensions }),
    ).toEqual([
      "base 0",
      "base 1",
      "base 2",
      "base 3",
      "extension 0",
      "extension 1",
    ]);
  });

  it("replays the whole extension group from zero and still places the vector output", function () {
    const layout = GeometryLayout.select(undefined, 8, withDepth, fields, true);
    expect(withDepth.count).toBe(7);
    expect(layout.main.style).toBe(4);
    expect(layout.main.classification).toBe(5);
    expect(layout.main.depth).toBe(6);
    expect(layout.main.vector).toBe(7);
    expect(layout.main.extension).toBeUndefined();
    expect(layout.main.defines).toEqual([
      "SCENEGIS_DEFERRED_STYLE_TARGET",
      "SCENEGIS_DEFERRED_CLASSIFICATION_LOCATION 5",
      "SCENEGIS_DEFERRED_DEPTH_LOCATION 6",
    ]);
    expect(layout.inverse.style).toBe(4);
    expect(layout.inverse.depth).toBeUndefined();
    expect(layout.inverse.extension).toBeUndefined();
    expect(layout.inverse.defines).toEqual(["SCENEGIS_DEFERRED_STYLE_TARGET"]);
    expect(layout.replay.extension).toBe(0);
    expect(layout.replay.count).toBe(2);
    expect(layout.replay.defines).toEqual([
      "SCENEGIS_DEFERRED_EXTENSION_ONLY",
      "SCENEGIS_DEFERRED_EXTENSIONS",
    ]);
  });

  it("keeps mandatory outputs when no optional attachments fit", function () {
    const layout = GeometryLayout.select(undefined, 8, full, unextended, true);
    expect(layout.main.count).toBe(8);
    expect(layout.main.style).toBe(4);
    expect(layout.main.ocean).toBe(5);
    expect(layout.main.classification).toBe(6);
    expect(layout.main.depth).toBe(7);
    expect(layout.main.vector).toBeUndefined();
    expect(layout.replay).toBeUndefined();
    expect(layout.inverse.count).toBe(5);
    expect(layout.inverse.style).toBe(4);
    expect(layout.main.defines).toContain("SCENEGIS_DEFERRED_OCEAN_LOCATION 5");
    expect(layout.main.defines).toContain("SCENEGIS_DEFERRED_DEPTH_LOCATION 7");
    expect(() =>
      GeometryLayout.select(layout, 7, full, unextended, false),
    ).toThrowError(
      "Deferred material layout requires 8 floating-point color attachments.",
    );
  });

  it("reuses equivalent selections and distinguishes equal counts with other fields", function () {
    const layout = GeometryLayout.select(
      undefined,
      8,
      classification,
      fields,
      true,
    );
    const sameFields = MaterialExtensions.layout(new Set(["USE_ANISOTROPY"]));
    expect(
      GeometryLayout.select(layout, 9, classification, sameFields, true),
    ).toBe(layout);
    const otherFields = MaterialExtensions.layout(new Set(["USE_CLEARCOAT"]));
    expect(otherFields.count).toBe(fields.count);
    const changed = GeometryLayout.select(
      layout,
      8,
      classification,
      otherFields,
      true,
    );
    expect(changed).not.toBe(layout);
    expect(changed.main.extension).toBe(layout.main.extension);
    expect(changed.main.programNames[0]).not.toBe(layout.main.programNames[0]);
    expect(changed.inverse.programNames[0]).not.toBe(
      layout.inverse.programNames[0],
    );
  });
});
