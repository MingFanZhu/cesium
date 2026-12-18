import ts from "typescript";

/**
 * Locate unqualified uses that could be shadowed by an API Extractor rename.
 * @param {string} source
 * @param {string[]} names
 */
export function declarationReferences(source, names) {
  const file = ts.createSourceFile(
    "Cesium.d.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const candidates = new Set(names);
  const references = new Map();

  function visit(node) {
    if (!ts.isIdentifier(node)) {
      ts.forEachChild(node, visit);
      return;
    }
    const name = node.text;
    if (!candidates.has(name) || references.has(name)) {
      return;
    }
    const parent = node.parent;
    if (
      (ts.isExportSpecifier(parent) &&
        parent.name === node &&
        parent.propertyName?.text === `${name}_2`) ||
      (ts.isQualifiedName(parent) && parent.right === node) ||
      (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
      (ts.isTypeAliasDeclaration(parent) &&
        parent.name === node &&
        ts.isModuleBlock(parent.parent))
    ) {
      return;
    }
    const start = node.getStart(file);
    references.set(
      name,
      source.slice(source.lastIndexOf("\n", start) + 1).split("\n", 1)[0],
    );
  }

  visit(file);
  return references;
}
