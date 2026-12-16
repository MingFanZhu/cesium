import AutomaticUniforms from "../../../Renderer/AutomaticUniforms.js";
import ShaderDestination from "../../../Renderer/ShaderDestination.js";

const { NONE, VERTEX, FRAGMENT } = ShaderDestination;
const declarationsByProgram = new WeakMap();
const observationsByLink = new WeakMap();
const unconfirmed = Object.freeze({ status: "unconfirmed" });

const samplerType =
  /^(?:sampler(?:2D(?:Array)?(?:Shadow)?|3D|Cube(?:Shadow)?|ExternalOES)|[iu]sampler(?:2D(?:Array)?|3D|Cube))$/;
const sourceItems =
  /^[\t ]*#[\t ]*(\w+)(?:[^\n]*\\\r?\n)*[^\n]*|\buniform\s+(?:(lowp|mediump|highp)\s+)?([iu]?sampler\w*)\b([^;#{}]*)(;|(?=[#{}]|$))/gm;

function collect(text, destination) {
  const uncommented = text.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,
    (comment) => comment.replace(/[^\r\n]/g, " "),
  );
  const declarations = [];
  let conditionalDepth = 0;
  for (const [
    ,
    directive,
    precision,
    type,
    list,
    terminator,
  ] of uncommented.matchAll(sourceItems)) {
    if (directive) {
      if (
        directive === "if" ||
        directive === "ifdef" ||
        directive === "ifndef"
      ) {
        ++conditionalDepth;
      } else if (directive === "endif") {
        --conditionalDepth;
      }
      continue;
    }

    for (const declarator of list.split(/,(?![^\[\]]*\])/)) {
      const declaration = declarator.trim();
      const parts = /^([A-Za-z_]\w*)(?:\s*\[\s*([^\]]*)\s*\])?$/.exec(
        declaration,
      );
      const extent = parts?.[2]?.trim();
      const length =
        extent === undefined
          ? 1
          : /^\d+$/.test(extent)
            ? Number(extent)
            : undefined;
      const count =
        parts &&
        terminator &&
        samplerType.test(type) &&
        Number.isSafeInteger(length) &&
        length > 0
          ? length
          : undefined;

      declarations.push(
        Object.freeze({
          name: parts?.[1],
          type,
          destination,
          precision,
          count,
          extent,
          conditional: conditionalDepth > 0,
          declaration,
        }),
      );
    }
  }
  return declarations;
}

function getDeclarations(program) {
  const vertex = program._vertexShaderText;
  const fragment = program._fragmentShaderText;
  let byVertex = declarationsByProgram.get(program);
  if (!byVertex) {
    byVertex = new Map();
    declarationsByProgram.set(program, byVertex);
  }
  let byFragment = byVertex.get(vertex);
  if (!byFragment) {
    byFragment = new Map();
    byVertex.set(vertex, byFragment);
  }
  let declarations = byFragment.get(fragment);
  if (!declarations) {
    declarations = Object.freeze([
      ...collect(vertex, VERTEX),
      ...collect(fragment, FRAGMENT),
    ]);
    byFragment.set(fragment, declarations);
  }
  return declarations;
}

function observe(program) {
  const link = program._program;
  const bindingCount = program.maximumTextureUnitIndex;
  if (
    program.isDestroyed() ||
    program._pendingLink ||
    !link ||
    bindingCount === undefined
  ) {
    return unconfirmed;
  }
  const cached = observationsByLink.get(link);
  if (cached) {
    return cached;
  }

  const byName = new Map();
  for (const declaration of getDeclarations(program)) {
    const { name } = declaration;
    if (name === undefined) {
      continue;
    }
    if (!byName.has(name)) {
      byName.set(name, []);
    }
    byName.get(name).push(declaration);
  }

  const active = [];
  const unmatchedBindings = [];
  for (const [bindingName, uniform] of Object.entries(
    program._uniformsByName,
  )) {
    if (typeof uniform._setSampler !== "function") {
      continue;
    }
    const candidates = byName.get(bindingName) ?? [];
    const candidateDestination = candidates.reduce(
      (destination, candidate) => destination | candidate.destination,
      NONE,
    );
    const type = candidates[0]?.type;
    const locations = uniform._locations;
    // Native precision renaming changes the binding key but preserves the callback name.
    const name = uniform.name;
    active.push(
      Object.freeze({
        name,
        bindingName,
        type: candidates.every((candidate) => candidate.type === type)
          ? type
          : undefined,
        automatic: Object.hasOwn(AutomaticUniforms, name),
        count: locations?.length ?? 1,
        firstUnit: uniform.textureUnitIndex,
        candidateDestination,
        destination:
          candidateDestination === VERTEX || candidateDestination === FRAGMENT
            ? candidateDestination
            : undefined,
      }),
    );
    if (candidates.length === 0) {
      unmatchedBindings.push(bindingName);
    }
    byName.delete(bindingName);
  }

  const result = Object.freeze({
    status: "linked",
    bindingCount,
    active: Object.freeze(active),
    inactiveDeclarations: Object.freeze([...byName.keys()]),
    unmatchedBindings: Object.freeze(unmatchedBindings),
  });
  observationsByLink.set(link, result);
  return result;
}

/** Reads ShaderProgram's existing text and sampler reflection without initializing it. @private */
const _SceneGISShaderSamplerAnalysis = {
  collect,
  getDeclarations,
  getContext: (program) => program._cachedShader?.cache._context,
  isSamplerType: (type) => typeof type === "string" && samplerType.test(type),
  observe,
};

export default _SceneGISShaderSamplerAnalysis;
