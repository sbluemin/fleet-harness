import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const protocolRoot = path.join(repoRoot, "runtime/fleet-protocol");
const foundations = [
  path.join(repoRoot, "runtime/fleet-core/foundation"),
  path.join(repoRoot, "runtime/fleet-screen/foundation"),
  // The slot contract is the type-only layer below the screen foundation; it may import fleet-protocol only.
  path.join(repoRoot, "runtime/fleet-screen/slots"),
  path.join(protocolRoot, "foundation"),
];
const substrate = path.join(repoRoot, "runtime/fleet-core/foundation/agent-runtime/src");
const violations = [];
const permitted = new Set(["@fleet-console/agent-runtime", "@fleet-console/process", "@fleet-console/infra", "@fleet-console/markdown", "@fleet-console/font-picker", "@fleet-console/i18n", "@fleet-console/ui", "@fleet-console/protocol", "@fleet-console/openui"]);

function files(root) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    if (["node_modules", "dist", "build", "coverage"].includes(entry.name)) return [];
    const file = path.join(root, entry.name);
    return entry.isDirectory() ? files(file) : [file];
  });
}
function report(file, message) { violations.push(`${path.relative(repoRoot, file)}: ${message}`); }
function insideAnyFoundationOrProtocol(target) {
  return foundations.some((dir) => target.startsWith(dir + path.sep)) || target.startsWith(protocolRoot + path.sep);
}
function checkSpecifier(file, specifier) {
  if (specifier.startsWith(".")) {
    const target = path.resolve(path.dirname(file), specifier);
    if (["tools", "mcp", "claude"].some((part) => file.startsWith(path.join(substrate, part) + path.sep)) && target.startsWith(path.join(substrate, "fleet") + path.sep)) report(file, `substrate imports Fleet policy: ${specifier}`);
    if (!insideAnyFoundationOrProtocol(target)) report(file, `foundation reaches outside its dependencies: ${specifier}`);
  } else if (specifier.startsWith("@fleet-") || specifier.startsWith("@dotobokuri/")) {
    const name = specifier.split("/").slice(0, 2).join("/");
    if (!permitted.has(name)) report(file, `foundation imports ${specifier}`);
    // fleet-protocol is consumed as source through declared path exports (./foundation/*, ./features/*), so a
    // "/src/" segment there is a public path. check-package-boundary.mjs rejects undeclared protocol subpaths.
    else if (name !== "@fleet-console/protocol" && /\/(src|internal)\//.test(specifier)) report(file, `private source import: ${specifier}`);
  }
}
for (const foundation of foundations) {
  if (!existsSync(foundation)) report(foundation, "foundation directory is missing");
  for (const file of files(foundation)) {
    // Gateway integration fixtures belong with the consuming feature, never the substrate suite.
    if (file.endsWith("package.json")) {
      const manifest = JSON.parse(readFileSync(file, "utf8"));
      for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
        for (const name of Object.keys(manifest[field] ?? {})) checkSpecifier(file, name);
      }
    }
    if (!/\.(?:[cm]?ts|tsx)$/.test(file) || file.endsWith(".d.ts")) continue;
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    function visit(node) {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) checkSpecifier(file, node.moduleSpecifier.text);
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) checkSpecifier(file, node.argument.literal.text);
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === "require") && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) checkSpecifier(file, node.arguments[0].text);
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
}
for (const file of files(path.join(repoRoot, "packages"))) {
  if (/\.(?:[cm]?ts|tsx|json)$/.test(file)) report(file, "retired root packages tree still contains source or a manifest");
}
if (violations.length) {
  console.error("Console boundary violations:\n" + violations.map((v) => `- ${v}`).join("\n"));
  process.exitCode = 1;
} else console.log("Console foundation boundary guard passed");
