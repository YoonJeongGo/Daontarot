// Run from the app directory. Parse TS syntax so comments and test doubles cannot
// create false edges. A lazy import is not a synchronous initialization dependency.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const files = new Set(
  fs
    .readdirSync("src", { recursive: true })
    .map((name) => name.split(path.sep).join("/"))
    .filter(
      (name) =>
        /\.tsx?$/.test(name) && !/(^|\/)(__tests__|test|tests)\/|\.(test|spec|d)\.tsx?$/.test(name),
    )
    .sort(),
);
const graph = new Map();
const dbAccess = new Set();
const violations = [];
const unresolved = [];
let dynamic = 0;
let types = 0;

function resolve(file, spec) {
  if (!spec.startsWith(".") && !spec.startsWith("@/")) return;
  const base = spec.startsWith("@/")
    ? spec.slice(2)
    : path.posix.join(path.posix.dirname(file), spec);
  if (/\.(css|json|jpg|png|svg|webp|woff2?)$|\?/.test(base)) return;
  const stem = base.replace(/\.jsx?$/, "");
  const target = [base, stem + ".ts", stem + ".tsx", stem + "/index.ts", stem + "/index.tsx"].find(
    (candidate) => files.has(candidate),
  );
  if (!target) unresolved.push([file, spec]);
  return target;
}

function onlyTypes(node) {
  const clause = ts.isImportDeclaration(node) ? node.importClause : node;
  if (clause?.isTypeOnly) return true;
  if (ts.isImportDeclaration(node) && clause?.name) return false;
  const bindings = ts.isImportDeclaration(node)
    ? node.importClause?.namedBindings
    : node.exportClause;
  return bindings?.elements?.length && bindings.elements.every((item) => item.isTypeOnly);
}

for (const file of files) {
  const source = ts.createSourceFile(
    file,
    fs.readFileSync(path.join("src", file), "utf8"),
    ts.ScriptTarget.Latest,
  );
  const edges = new Set();
  graph.set(file, edges);
  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      const target = resolve(file, node.moduleSpecifier.text);
      if (!target) return;
      if (file.startsWith("lib/") && /^(routes|components|hooks)\//.test(target))
        violations.push([file, target]);
      if (onlyTypes(node)) types++;
      else edges.add(target);
    }
    if (ts.isCallExpression(node)) {
      const arg = node.arguments[0];
      if (arg && ts.isStringLiteralLike(arg)) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword && resolve(file, arg.text))
          dynamic++;
        if (
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === "from" &&
          arg.text === "bookings" &&
          /^(routes|components|hooks)\//.test(file) &&
          !file.startsWith("routes/api/")
        )
          dbAccess.add(file);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

// A back edge to any module in the current path closes an import cycle.
const visiting = new Set();
const visited = new Set();
const cycles = [];
function walk(file) {
  if (visiting.has(file)) {
    const stack = [...visiting];
    cycles.push([...stack.slice(stack.indexOf(file)), file]);
    return;
  }
  if (visited.has(file)) return;
  visiting.add(file);
  for (const next of graph.get(file)) walk(next);
  visiting.delete(file);
  visited.add(file);
}
for (const file of files) walk(file);

console.log(
  JSON.stringify(
    {
      modules: files.size,
      staticEdges: [...graph.values()].reduce((count, targets) => count + targets.size, 0),
      typeDeclarations: types,
      lazyImports: dynamic,
      cycles,
      directBookingAccess: [...dbAccess],
      domainImportsUI: violations,
      unresolved,
    },
    null,
    2,
  ),
);
if (cycles.length || dbAccess.size || violations.length || unresolved.length) process.exitCode = 1;
