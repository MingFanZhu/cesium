import { RuntimeError } from "@cesium/core";
import {
  _SceneGISTextureUnitBudget as TextureUnitBudget,
  ContextLimits,
  ShaderDestination,
  ShaderSource,
} from "../../../index.js";
import createContext from "../../../../../Specs/createContext.js";

const { VERTEX, FRAGMENT, BOTH } = ShaderDestination;

function limitContext(vertex, fragment, combined) {
  const gl = {
    MAX_VERTEX_TEXTURE_IMAGE_UNITS: 0x8b4c,
    MAX_TEXTURE_IMAGE_UNITS: 0x8872,
    MAX_COMBINED_TEXTURE_IMAGE_UNITS: 0x8b4d,
  };
  const limits = {
    [gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS]: vertex,
    [gl.MAX_TEXTURE_IMAGE_UNITS]: fragment,
    [gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS]: combined,
  };
  gl.getParameter = jasmine
    .createSpy("get texture limits")
    .and.callFake((parameter) => limits[parameter]);
  return { _gl: gl };
}

describe("SceneGIS/Renderer/SceneGISTextureUnitBudget", function () {
  it("counts each stage and shares limits only within the owning Context", function () {
    const context = limitContext(2, 4, 4);
    const budget = new TextureUnitBudget({ context });
    budget.addSampler({
      name: "u_shared",
      type: "sampler2DArray",
      destination: VERTEX,
      source: "vertex material",
    });
    budget.addSampler({
      name: "u_shared",
      type: "sampler2DArray",
      destination: FRAGMENT,
      source: "fragment material",
    });
    budget.addSampler({
      name: "u_shared",
      type: "sampler2DArray",
      destination: FRAGMENT,
      source: "fragment material",
    });
    budget.addSampler({
      name: "u_images",
      type: "sampler2D",
      count: 2,
      destination: FRAGMENT,
      source: "imagery",
    });

    expect(budget.usage).toEqual({
      vertexCount: 1,
      fragmentCount: 3,
      combinedCount: 4,
      bindingCount: 3,
    });
    expect(budget.required[0].sources).toEqual([
      "vertex material",
      "fragment material",
    ]);
    expect(budget.remaining(VERTEX)).toBe(0);
    expect(budget.canFit(FRAGMENT)).toBe(false);
    expect(budget.validate()).toBe(true);

    const second = new TextureUnitBudget({ context });
    const other = new TextureUnitBudget({ context: limitContext(8, 9, 10) });
    expect(second.limits).toBe(budget.limits);
    expect(other.limits).toEqual({ vertex: 8, fragment: 9, combined: 10 });
    expect(context._gl.getParameter).toHaveBeenCalledTimes(3);

    second.addSampler({
      name: "u_vertex",
      type: "sampler2D",
      count: 2,
      destination: VERTEX,
    });
    expect(second.canFit(VERTEX)).toBe(false);
    expect(second.canFit(FRAGMENT, 2)).toBe(true);
    expect(second.canFit(BOTH)).toBe(false);

    const derived = budget.derive();
    derived.removeSampler("u_images");
    expect(derived.remaining(BOTH)).toBe(1);
    expect(derived.canFit(FRAGMENT, 2)).toBe(true);
    expect(derived.canFit(BOTH, 2)).toBe(false);
    derived.addSampler({
      name: "u_layers",
      type: "sampler2D",
      count: 4,
      destination: FRAGMENT,
      source: "overlay",
    });
    expect(derived.canFit(VERTEX)).toBe(false);
    expect(() => derived.validate()).toThrowError(
      RuntimeError,
      /Fragment requires 5 texture units \(limit 4\).*u_layers.*overlay[\s\S]*Combined requires 6 texture units \(limit 4\)/,
    );
    expect(budget.validate()).toBe(true);
  });

  it("seals confirmed records, isolates derivatives, and emits a joint declaration", function () {
    const parent = new TextureUnitBudget({ context: limitContext(4, 4, 8) });
    const input = {
      name: "u_material",
      type: "sampler2D",
      destination: FRAGMENT,
      count: 2,
      precision: "highp",
      source: "materials",
    };
    expect(parent.declareSampler(input)).toBe(
      "uniform highp sampler2D u_material[2];",
    );
    input.source = "changed";
    expect(() =>
      parent.addSampler({ ...input, type: "samplerCube" }),
    ).toThrowDeveloperError();
    expect(() =>
      parent.addSampler({ ...input, count: 3 }),
    ).toThrowDeveloperError();
    expect(() =>
      parent.addSampler({ ...input, count: 0 }),
    ).toThrowDeveloperError();
    expect(() =>
      parent.addSampler({ ...input, destination: 4 }),
    ).toThrowDeveloperError();
    expect(() =>
      parent.declareSampler({ ...input, precision: "maximum" }),
    ).toThrowDeveloperError();

    expect(parent.seal()).toBe(parent);
    expect(Object.isFrozen(parent.required)).toBe(true);
    expect(Object.isFrozen(parent.required[0])).toBe(true);
    expect(Object.isFrozen(parent.required[0].sources)).toBe(true);
    expect(parent.required[0].sources).toEqual(["materials"]);
    expect(() => parent.addSampler(input)).toThrowDeveloperError();
    expect(() => parent.removeSampler("u_material")).toThrowDeveloperError();
    expect(() =>
      parent.collect("uniform sampler2D u_new;", FRAGMENT),
    ).toThrowDeveloperError();

    const child = parent.derive();
    const sibling = parent.derive();
    child.removeSampler("u_material");
    child.addSampler({ ...input, destination: BOTH });
    expect(child.required[0].destination).toBe(BOTH);
    expect(sibling.required[0].destination).toBe(FRAGMENT);
    expect(parent.required[0].destination).toBe(FRAGMENT);
    expect(child.limits).toBe(parent.limits);
  });

  it("keeps macro lengths and alternative declarations out of confirmed demand", function () {
    const budget = new TextureUnitBudget({ context: limitContext(2, 2, 4) });
    budget.collect(
      [
        "// uniform sampler2D u_comment;",
        "/* uniform sampler2D u_blockComment; */",
        "#define EXAMPLE \\",
        "  uniform sampler2D u_template;",
        "#if USE_ARRAY",
        "uniform highp sampler2D u_choice[4], u_dayTextures[TEXTURE_UNITS];",
        "#else",
        "uniform sampler2DArray u_choice;",
        "#endif",
        "uniform mediump samplerCube",
        "  u_environment;",
        "uniform vec3 u_color;",
      ].join("\n"),
      FRAGMENT,
    );
    expect(budget.declared.map((entry) => entry.name)).toEqual([
      "u_choice",
      "u_dayTextures",
      "u_choice",
      "u_environment",
    ]);
    expect(budget.declared.map((entry) => entry.count)).toEqual([
      4,
      undefined,
      1,
      1,
    ]);
    expect(budget.declared.map((entry) => entry.conditional)).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect(budget.declared[1].extent).toBe("TEXTURE_UNITS");
    expect(budget.declared[3].precision).toBe("mediump");
    expect(budget.usage.fragmentCount).toBe(0);
    expect(budget.remaining(FRAGMENT)).toBeUndefined();
    expect(budget.canFit(FRAGMENT)).toBeUndefined();
    expect(budget.validate()).toBeUndefined();

    const split = budget.seal().derive();
    split.addSampler({
      name: "u_required",
      type: "sampler2D",
      count: 3,
      destination: FRAGMENT,
      source: "confirmed layer group",
    });
    expect(split.canFit(FRAGMENT)).toBe(false);
    expect(() => split.validate()).toThrowError(
      RuntimeError,
      /u_required.*confirmed layer group/,
    );
    expect(budget.usage.fragmentCount).toBe(0);
  });

  describe("using ShaderCache", function () {
    let context;
    let programs;
    const passVertex =
      "in vec4 position; void main() { gl_Position = position; }";

    beforeEach(function () {
      context = createContext();
      programs = [];
    });

    afterEach(function () {
      context._gl.useProgram(null);
      for (const program of programs) {
        program.destroy();
      }
      context.destroyForSpecs();
    });

    function options(vertex, fragment, defines = []) {
      return {
        vertexShaderSource: new ShaderSource({ sources: [vertex] }),
        fragmentShaderSource: new ShaderSource({
          defines,
          sources: [fragment],
        }),
        attributeLocations: { position: 0 },
      };
    }

    function program(vertex, fragment) {
      const shader = context.shaderCache.getShaderProgram(
        options(vertex, fragment),
      );
      programs.push(shader);
      return shader;
    }

    function watchDeclarationScans(shader) {
      // Box the string to watch the scanner's comment stripping, rather than reads.
      const text = Object(shader._fragmentShaderText);
      const scan = spyOn(text, "replace").and.callThrough();
      shader._fragmentShaderText = text;
      return scan;
    }

    it("observes cached parents and derived variants without forcing active uniform queries", function () {
      const fragment = [
        "uniform highp sampler2DArray u_base;",
        "uniform sampler2D u_unused;",
        "#ifdef CLASSIFICATION",
        "uniform sampler2D u_classification;",
        "#endif",
        "void main() {",
        "  out_FragColor = texelFetch(u_base, ivec3(0, 0, 3), 0);",
        "  out_FragColor += texture(czm_brdfLut, vec2(0.5));",
        "#ifdef CLASSIFICATION",
        "  out_FragColor += texture(u_classification, vec2(0.5));",
        "#endif",
        "}",
      ].join("\n");
      const base = program(passVertex, fragment);
      const cache = context.shaderCache;
      const derived = cache.createDerivedShaderProgram(
        base,
        "classification",
        options(passVertex, fragment, ["CLASSIFICATION"]),
      );
      const declarationScans = watchDeclarationScans(base);
      const gl = context._gl;
      const link = spyOn(gl, "linkProgram").and.callThrough();
      const reflect = spyOn(gl, "getActiveUniform").and.callThrough();
      const query = spyOn(gl, "getProgramParameter").and.callThrough();

      expect(cache.getDerivedShaderProgram(base, "classification")).toBe(
        derived,
      );
      const baseBudget = TextureUnitBudget.fromShaderProgram(context, base);
      const derivedBudget = TextureUnitBudget.fromShaderProgram(
        context,
        derived,
      );
      expect(TextureUnitBudget.fromShaderProgram(context, base)).toBe(
        baseBudget,
      );
      expect(declarationScans).toHaveBeenCalledTimes(1);
      expect(baseBudget.declared.length).toBe(4);
      expect(derivedBudget.declared.length).toBe(4);
      expect(baseBudget.canFit(FRAGMENT)).toBeUndefined();
      expect(baseBudget.required.length).toBe(0);
      expect(TextureUnitBudget.observeShaderProgram(base).status).toBe(
        "unconfirmed",
      );
      expect(link).not.toHaveBeenCalled();
      expect(query).not.toHaveBeenCalled();
      expect(reflect).not.toHaveBeenCalled();

      base._bind();
      derived._bind();
      const nativeReflectionCalls = reflect.calls.count();
      const nativeQueryCalls = query.calls.count();
      const first = TextureUnitBudget.observeShaderProgram(base);
      const second = TextureUnitBudget.observeShaderProgram(derived);
      expect(first.bindingCount).toBe(2);
      expect(second.bindingCount).toBe(3);
      expect(first.active.map((entry) => entry.name)).toEqual(
        jasmine.arrayContaining(["u_base", "czm_brdfLut"]),
      );
      expect(first.active.find((entry) => entry.name === "u_base")).toEqual(
        jasmine.objectContaining({
          type: "sampler2DArray",
          count: 1,
          destination: FRAGMENT,
        }),
      );
      expect(
        first.active.find((entry) => entry.name === "czm_brdfLut").automatic,
      ).toBe(true);
      expect(first.inactiveDeclarations).toEqual(
        jasmine.arrayContaining(["u_unused", "u_classification"]),
      );
      expect(second.inactiveDeclarations).toEqual(["u_unused"]);
      expect(
        second.active.find((entry) => entry.name === "u_classification").count,
      ).toBe(1);
      expect(TextureUnitBudget.observeShaderProgram(base)).toBe(first);
      expect(TextureUnitBudget.observeShaderProgram(derived)).toBe(second);
      expect(declarationScans).toHaveBeenCalledTimes(1);
      expect(link).toHaveBeenCalledTimes(2);
      expect(reflect.calls.count()).toBe(nativeReflectionCalls);
      expect(query.calls.count()).toBe(nativeQueryCalls);
      expect(baseBudget.required.length).toBe(0);
      expect(gl.getError()).toBe(0);
    });

    it("keeps sealed budgets tied to their source when SpectorJS relinks a program", function () {
      const hadSpector = Object.hasOwn(globalThis, "spector");
      const previousSpector = globalThis.spector;
      globalThis.spector = {};
      try {
        const shader = program(
          passVertex,
          "uniform sampler2D u_old; void main() { out_FragColor = texture(u_old, vec2(0.5)); }",
        );
        const gl = context._gl;
        const link = spyOn(gl, "linkProgram").and.callThrough();
        const reflect = spyOn(gl, "getActiveUniform").and.callThrough();
        const originalSource = shader._fragmentShaderText;
        const oldBudget = TextureUnitBudget.fromShaderProgram(context, shader);
        expect(oldBudget.declared[0].name).toBe("u_old");
        shader._bind();
        const originalObservation =
          TextureUnitBudget.observeShaderProgram(shader);

        function relink(source) {
          const onCompiled = jasmine.createSpy("relinked program");
          const onError = jasmine.createSpy("SpectorJS link error");
          shader._program.__SPECTOR_rebuildProgram(
            shader._vertexShaderText,
            source,
            onCompiled,
            onError,
          );
          expect(onError).not.toHaveBeenCalled();
          expect(onCompiled).toHaveBeenCalledOnceWith(shader._program);
        }

        relink(originalSource.replaceAll("u_old", "u_new"));
        const scans = watchDeclarationScans(shader);
        const nativeLinks = link.calls.count();
        const nativeReflections = reflect.calls.count();
        const current = TextureUnitBudget.observeShaderProgram(shader);
        const updatedBudget = TextureUnitBudget.fromShaderProgram(
          context,
          shader,
        );

        expect(updatedBudget).not.toBe(oldBudget);
        expect(updatedBudget.declared[0].name).toBe("u_new");
        expect(current.active[0].name).toBe("u_new");
        expect(oldBudget.declared[0].name).toBe("u_old");
        expect(originalObservation.active[0].name).toBe("u_old");
        expect(TextureUnitBudget.fromShaderProgram(context, shader)).toBe(
          updatedBudget,
        );
        expect(TextureUnitBudget.observeShaderProgram(shader)).toBe(current);
        expect(scans).toHaveBeenCalledTimes(1);
        expect(link.calls.count()).toBe(nativeLinks);
        expect(reflect.calls.count()).toBe(nativeReflections);

        relink(originalSource);
        expect(TextureUnitBudget.fromShaderProgram(context, shader)).toBe(
          oldBudget,
        );
        expect(
          TextureUnitBudget.observeShaderProgram(shader).active[0].name,
        ).toBe("u_old");
        expect(link).toHaveBeenCalledTimes(3);
        expect(gl.getError()).toBe(0);
      } finally {
        if (hadSpector) {
          globalThis.spector = previousSpector;
        } else {
          delete globalThis.spector;
        }
      }
    });

    it("rejects a foreign Context before caching an unlinked parent or derived program", function () {
      const other = createContext();
      try {
        const fragment = "void main() { out_FragColor = vec4(1.0); }";
        const base = program(passVertex, fragment);
        const derived = context.shaderCache.createDerivedShaderProgram(
          base,
          "foreign-context",
          options(passVertex, fragment),
        );
        const gl = context._gl;
        const link = spyOn(gl, "linkProgram").and.callThrough();
        const foreignLimits = spyOn(
          other._gl,
          "getParameter",
        ).and.callThrough();
        for (const shader of [base, derived]) {
          expect(() =>
            TextureUnitBudget.fromShaderProgram(other, shader),
          ).toThrowDeveloperError();
          const budget = TextureUnitBudget.fromShaderProgram(context, shader);
          expect(TextureUnitBudget.fromShaderProgram(context, shader)).toBe(
            budget,
          );
          expect(shader._program).toBeUndefined();
          expect(shader._pendingLink).toBeUndefined();
        }
        expect(foreignLimits).not.toHaveBeenCalled();
        expect(link).not.toHaveBeenCalled();
      } finally {
        other.destroyForSpecs();
      }
    });

    it("uses native array locations and preserves precision aliases without assigning a shared binding to one stage", function () {
      const vertex = [
        "in vec4 position;",
        "uniform sampler2D u_shared;",
        "void main() { gl_Position = position + texture(u_shared, vec2(0.4)); }",
      ].join("\n");
      const fragment = [
        "uniform sampler2D u_shared;",
        "uniform sampler2D u_images[4];",
        "uniform highp sampler2DArray u_pages;",
        "void main() {",
        "  out_FragColor = texture(u_shared, vec2(0.4)) + texture(u_images[1], vec2(0.4));",
        "  out_FragColor += texelFetch(u_pages, ivec3(0, 0, 3), 0);",
        "}",
      ].join("\n");
      const base = program(vertex, fragment);
      let renamed;
      const highpFloat = ContextLimits._highpFloatSupported;
      try {
        ContextLimits._highpFloatSupported = false;
        renamed = context.shaderCache.createDerivedShaderProgram(
          base,
          "precision-alias",
          options(vertex, fragment),
        );
      } finally {
        ContextLimits._highpFloatSupported = highpFloat;
      }

      base._bind();
      const observed = TextureUnitBudget.observeShaderProgram(base);
      const shared = observed.active.find((entry) => entry.name === "u_shared");
      const images = observed.active.find((entry) => entry.name === "u_images");
      const pages = observed.active.find((entry) => entry.name === "u_pages");
      expect(shared.count).toBe(1);
      expect(shared.candidateDestination).toBe(BOTH);
      expect(shared.destination).toBeUndefined();
      expect(images.count).toBe(base.allUniforms.u_images._locations.length);
      expect(images.count).toBeGreaterThan(0);
      expect(images.count).toBeLessThanOrEqual(4);
      expect(pages.count).toBe(1);
      expect(observed.bindingCount).toBe(images.count + 2);
      expect(observed.bindingCount).toBe(base.maximumTextureUnitIndex);

      renamed._bind();
      const aliased = TextureUnitBudget.observeShaderProgram(renamed);
      const sharedBindings = aliased.active.filter(
        (entry) => entry.name === "u_shared",
      );
      expect(sharedBindings).toEqual(
        jasmine.arrayContaining([
          jasmine.objectContaining({
            bindingName: "u_shared",
            count: 1,
            destination: VERTEX,
          }),
          jasmine.objectContaining({
            bindingName: "czm_mediump_u_shared",
            count: 1,
            destination: FRAGMENT,
          }),
        ]),
      );
      expect(sharedBindings.length).toBe(2);
      expect(sharedBindings[0].firstUnit).not.toBe(sharedBindings[1].firstUnit);
      expect(context._gl.getError()).toBe(0);
    });

    it("leaves pending native preparation alone and reports zero bindings once linked", function () {
      const shader = program(
        passVertex,
        "void main() { out_FragColor = vec4(1.0); }",
      );
      const gl = context._gl;
      const extension = gl.getExtension("KHR_parallel_shader_compile");
      if (extension) {
        const getParameter = gl.getProgramParameter.bind(gl);
        const query = spyOn(gl, "getProgramParameter").and.callFake(
          (link, parameter) =>
            parameter === extension.COMPLETION_STATUS_KHR
              ? false
              : getParameter(link, parameter),
        );
        expect(shader._prepare()).toBe(false);
        const pendingLink = shader._pendingLink;
        const queries = query.calls.count();
        expect(
          TextureUnitBudget.fromShaderProgram(context, shader).validate(),
        ).toBeUndefined();
        expect(TextureUnitBudget.observeShaderProgram(shader).status).toBe(
          "unconfirmed",
        );
        expect(shader._pendingLink).toBe(pendingLink);
        expect(query.calls.count()).toBe(queries);
        query.and.callThrough();
      }

      shader._bind();
      const observed = TextureUnitBudget.observeShaderProgram(shader);
      expect(observed.status).toBe("linked");
      expect(observed.bindingCount).toBe(0);
      expect(observed.active).toEqual([]);
      expect(TextureUnitBudget.observeShaderProgram(shader)).toBe(observed);
      expect(gl.getError()).toBe(0);
    });
  });
});
