import { _SceneGISLightingPassLayout as LightingPassLayout } from "../../../index.js";

describe("SceneGIS/Scene/SceneGISLightingPassLayout", function () {
  function select(coat, ao, ssil, capacity) {
    const layouts = LightingPassLayout.forEffects(true, coat, ao, ssil);
    return LightingPassLayout.select(layouts, capacity);
  }

  it("selects combined, dedicated, or existing split passes from the hardware limit", function () {
    const cases = [
      [false, true, true, 8, [7]],
      [false, true, true, 5, [5, 2]],
      [true, false, true, 8, [7, 2]],
      [true, true, true, 8, [8, 2]],
      [true, true, true, 7, [7, 4]],
      [true, true, false, 7, [7, 2]],
    ];
    for (const [coat, ao, ssil, capacity, counts] of cases) {
      const template = select(coat, ao, ssil, capacity);
      const passes = [template.main, template.auxiliary].filter(Boolean);
      expect(passes.map((pass) => pass.outputs.length)).toEqual(counts);
      expect(select(coat, ao, ssil, capacity)).toBe(template);
    }
    expect(select(true, true, true, 6)).toBeUndefined();

    const ordinary = LightingPassLayout.forEffects(false, false, false, false);
    expect(LightingPassLayout.select(ordinary, 1).main.outputs[0].name).toBe(
      "color",
    );
  });

  it("shares storage requirements but gives each split its own outputs and program identity", function () {
    const dedicated = select(true, true, true, 8);
    const original = select(true, true, true, 7);
    expect(dedicated.storage).toBe(original.storage);
    expect(dedicated.main.key).not.toBe(original.main.key);
    expect(dedicated.auxiliary.key).not.toBe(original.auxiliary.key);
    expect(dedicated.main.outputs.map((output) => output.name)).toEqual([
      "color",
      "baseRay",
      "baseWeight",
      "baseEnvironment",
      "coatRay",
      "coatWeight",
      "coatEnvironment",
      "indirect",
    ]);
    expect(dedicated.main.defines).toContain("SCENEGIS_AO_LOCATION 7");
    expect(dedicated.auxiliary.outputs.map((output) => output.name)).toEqual([
      "diffuseSource",
      "diffuseResponse",
    ]);
    expect(dedicated.auxiliary.defines).toContain(
      "SCENEGIS_SSIL_RESPONSE_LOCATION 1",
    );
    expect(dedicated.auxiliary.inputs).not.toContain("modelIbl");
    expect(dedicated.auxiliary.writesColor).toBe(false);
    expect(original.auxiliary.writesColor).toBe(true);
    expect(dedicated.main.outputs[1]).toEqual({
      name: "baseRay",
      resource: "rays",
      index: 0,
    });
    expect(dedicated.main.outputs[4]).toEqual({
      name: "coatRay",
      resource: "rays",
      index: 1,
    });
    expect(original.auxiliary.inputs).toContain("modelIbl");
    expect(original.auxiliary.defines).toContain("SCENEGIS_AO_LOCATION 1");
    expect(original.auxiliary.defines).toContain(
      "SCENEGIS_SSIL_RESPONSE_LOCATION 3",
    );
    expect(Object.isFrozen(dedicated)).toBe(true);
    expect(Object.isFrozen(dedicated.main.outputs)).toBe(true);
    expect(Object.isFrozen(dedicated.auxiliary.defines)).toBe(true);
  });

  it("keeps ordinary AO scratch and SSIL slots separate for all eight-output passes", function () {
    const dedicated = select(true, true, true, 8);
    const single = select(true, true, false, 8);
    for (const [template, ssil] of [
      [dedicated, true],
      [single, false],
    ]) {
      const { directional, ordinary } = template.splitLighting;
      const ssilOutputs = ssil ? ["diffuseSource", "diffuseResponse"] : [];
      expect(directional.diffuse.outputs.map((output) => output.name)).toEqual([
        "color",
        ...ssilOutputs,
      ]);
      expect(ordinary.diffuse.outputs.map((output) => output.name)).toEqual([
        "color",
        "diffuseIndirect",
        ...ssilOutputs,
      ]);
      expect(ordinary.diffuse.outputs[1].resource).toBe("radiance");
      expect(ordinary.diffuse.defines).toContain("SCENEGIS_AO_LOCATION 1");
      expect(directional.diffuse.ao).toBe(false);
      expect(ordinary.diffuse.ssil).toBe(ssil);
      if (ssil) {
        expect(ordinary.diffuse.defines).toContain(
          "SCENEGIS_SSIL_SOURCE_LOCATION 2",
        );
        expect(ordinary.diffuse.defines).toContain(
          "SCENEGIS_SSIL_RESPONSE_LOCATION 3",
        );
      }
      expect(ordinary.specular.outputs).toEqual(template.main.outputs);
      expect(directional.specular.outputs).toEqual(template.main.outputs);
      expect(ordinary.specular.inputs).toContain("splitIndirect");
      expect(directional.specular.inputs).not.toContain("splitIndirect");
      expect(ordinary.specular.key).not.toBe(directional.specular.key);
      expect(ordinary.diffuse.key).not.toBe(directional.diffuse.key);
    }
    expect(select(true, true, true, 7).splitLighting).toBeUndefined();
    expect(select(true, true, true, 10).splitLighting).toBeUndefined();
    expect(select(true, false, false, 8).splitLighting).toBeUndefined();
  });
});
