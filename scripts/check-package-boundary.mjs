import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/**
 * Enforces the six cross-package import rules (R1-R6) and declared-exports rule from
 * docs/arch-transition-contract.md section 3.
 *
 * - Judgment unit: enclosing top-level runtime package of the importing file -> enclosing
 *   top-level runtime package (or npm/node target) of the resolved import target.
 * - Nested packages inherit their enclosing top-level folder's rules.
 * - Both relative paths and workspace specifiers (@fleet-console/*, @dotobokuri/*) are
 *   resolved to real target paths under the repository.
 * - Existing transition violations live in scripts/package-boundary-allowlist.json
 *   ({ rule, from, to, owner }). Unlisted violations fail, and stale allowlist entries
 *   (no longer violated) also fail so the list can only shrink.
 */

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.dirname(scriptDir);
export const DEFAULT_ALLOWLIST_PATH = path.join(scriptDir, "package-boundary-allowlist.json");

const SKIPPED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  ".fleet",
  ".git",
  ".turbo",
  ".vite",
  "release",
  ".stage",
  "android",
  "ios",
  ".expo",
  ".gradle",
  ".build",
  "test-results",
]);

const SOURCE_EXTENSIONS = /\.(?:[cm]?ts|tsx|[cm]?js|jsx)$/;
const DECLARATION_EXTENSIONS = /\.d\.[cm]?ts$/;
const RESOLVE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"];
const TS_SWAP_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"];
const INDEX_FILES = ["index.ts", "index.tsx", "index.mts", "index.js", "index.jsx", "index.mjs"];

/**
 * R1 explicit Node-only parts of runtime/fleet-protocol/.
 * Only files matched here may import Node built-ins; non-Node-only protocol files,
 * fleet-screen, and entry points must not import them.
 */
export const PROTOCOL_NODE_ONLY_PREFIXES = [
  "runtime/fleet-protocol/foundation/lifecycle/",
];
export const PROTOCOL_NODE_ONLY_FILES = new Set([
  "runtime/fleet-protocol/desktop/index.ts",
  "runtime/fleet-protocol/lifecycle/index.ts",
]);

/**
 * R4/R5 folder split for runtime/fleet-desktop/.
 * screen/ is the renderer side (R4 entry point). bridge/ holds the Node-free types both sides share.
 * Everything else in runtime/fleet-desktop/ (src/, preload/, tests, scripts) is the Electron main process side (R5).
 */
export const DESKTOP_RENDERER_PREFIXES = [
  "runtime/fleet-desktop/screen/",
];

/** Types the Desktop main process and its renderer both import: fleet-protocol (never a Node-only part) and nothing else. */
export const DESKTOP_BRIDGE_PREFIXES = [
  "runtime/fleet-desktop/bridge/",
];

/**
 * R4 folder split for runtime/fleet-mobile/.
 * Matched prefixes are the bundled web entry side (R4 entry point); everything else in
 * runtime/fleet-mobile/ is the React Native app shell / native tooling side.
 */
export const MOBILE_WEB_PREFIXES = [
  "runtime/fleet-mobile/web/",
  "runtime/fleet-mobile/src/web/",
];

const PACKAGE_NAME_RE = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

export function isProtocolNodeOnly(relPath) {
  return PROTOCOL_NODE_ONLY_FILES.has(relPath)
    || PROTOCOL_NODE_ONLY_PREFIXES.some((prefix) => relPath.startsWith(prefix));
}

export function classifySourceZone(relPath) {
  const top = topPackageOfRel(relPath);
  if (!top) return null;
  if (top === "fleet-desktop") {
    if (DESKTOP_BRIDGE_PREFIXES.some((prefix) => relPath.startsWith(prefix))) return { topPackage: top, zone: "desktop-bridge" };
    const isRenderer = DESKTOP_RENDERER_PREFIXES.some((prefix) => relPath.startsWith(prefix));
    return { topPackage: top, zone: isRenderer ? "desktop-renderer" : "desktop-main" };
  }
  if (top === "fleet-mobile") {
    const isWeb = MOBILE_WEB_PREFIXES.some((prefix) => relPath.startsWith(prefix));
    return { topPackage: top, zone: isWeb ? "mobile-web" : "mobile-shell" };
  }
  return { topPackage: top, zone: top };
}

export function checkPackageBoundary({
  rootDir = REPO_ROOT,
  allowlist = null,
  allowlistPath = DEFAULT_ALLOWLIST_PATH,
} = {}) {
  const resolvedRoot = path.resolve(rootDir);
  const runtimeDir = path.join(resolvedRoot, "runtime");
  const workspacePackages = discoverWorkspacePackages(resolvedRoot, runtimeDir);
  const sortedWorkspaceNames = [...workspacePackages.keys()].sort((a, b) => b.length - a.length);

  const allowEntries = allowlist !== null
    ? allowlist
    : existsSync(allowlistPath)
      ? JSON.parse(readFileSync(allowlistPath, "utf8"))
      : [];

  const allowMap = new Map();
  const duplicateAllowlist = [];
  const invalidAllowlist = [];

  if (!Array.isArray(allowEntries)) {
    throw new Error(`Allowlist must be a JSON array: ${allowlistPath}`);
  }
  for (const entry of allowEntries) {
    if (!entry || typeof entry !== "object" || typeof entry.rule !== "string" || typeof entry.from !== "string" || typeof entry.to !== "string" || typeof entry.owner !== "string") {
      invalidAllowlist.push(entry);
      continue;
    }
    const key = violationKey(entry);
    if (allowMap.has(key)) {
      duplicateAllowlist.push(entry);
      continue;
    }
    allowMap.set(key, entry);
  }

  const detectedMap = new Map();
  const files = collectSourceFiles(runtimeDir);

  for (const absFile of files) {
    const fromRel = toPosix(path.relative(resolvedRoot, absFile));
    const sourceInfo = classifySourceZone(fromRel);
    if (!sourceInfo) continue;

    const specifiers = extractImportSpecifiers(absFile);
    for (const rawSpecifier of specifiers) {
      const target = resolveSpecifier(absFile, rawSpecifier, resolvedRoot, workspacePackages, sortedWorkspaceNames);
      if (!target) continue;

      const finding = evaluateBoundary(sourceInfo, fromRel, target);
      if (!finding) continue;

      const key = violationKey(finding);
      if (!detectedMap.has(key)) {
        detectedMap.set(key, finding);
      }
    }
  }

  const matchedAllowKeys = new Set();
  const unexpected = [];
  for (const [key, finding] of detectedMap) {
    if (allowMap.has(key)) {
      matchedAllowKeys.add(key);
    } else {
      unexpected.push(finding);
    }
  }

  const stale = [];
  for (const [key, entry] of allowMap) {
    if (!matchedAllowKeys.has(key)) {
      stale.push(entry);
    }
  }

  const sortByKey = (a, b) => violationKey(a).localeCompare(violationKey(b));
  unexpected.sort(sortByKey);
  stale.sort(sortByKey);

  return {
    ok: unexpected.length === 0 && stale.length === 0 && duplicateAllowlist.length === 0 && invalidAllowlist.length === 0,
    scannedFiles: files.length,
    detected: [...detectedMap.values()].sort(sortByKey),
    unexpected,
    stale,
    duplicateAllowlist,
    invalidAllowlist,
  };
}

function violationKey(entry) {
  return `${entry.rule}\0${entry.from}\0${entry.to}`;
}

function evaluateBoundary(sourceInfo, fromRel, target) {
  const { topPackage: fromTop, zone } = sourceInfo;

  // Undeclared workspace export subpath (source deep import).
  if (target.kind === "workspace" && !target.declaredExport) {
    // If the cross-package rule itself already forbids this edge, report that rule first;
    // otherwise report the declared-exports violation.
    const ruleViolation = evaluatePackageRule(fromTop, zone, fromRel, target);
    if (ruleViolation) return ruleViolation;
    return {
      rule: "exports",
      from: fromRel,
      to: target.target,
      reason: `workspace import "${target.specifier}" does not match declared exports of ${target.workspacePackage}`,
    };
  }

  return evaluatePackageRule(fromTop, zone, fromRel, target);
}

function evaluatePackageRule(fromTop, zone, fromRel, target) {
  // R1: fleet-protocol imports nothing outside itself (no workspace package, no npm package).
  // Node built-ins are allowed only in explicit Node-only parts of fleet-protocol.
  if (fromTop === "fleet-protocol") {
    if (target.kind === "node-builtin") {
      if (!isProtocolNodeOnly(fromRel)) {
        return {
          rule: "R1",
          from: fromRel,
          to: target.target,
          reason: `non-Node-only protocol file imports Node built-in "${target.target}"`,
        };
      }
      return null;
    }
    if (target.kind === "npm") {
      return {
        rule: "R1",
        from: fromRel,
        to: target.target,
        reason: `fleet-protocol must not import npm package "${target.target}"`,
      };
    }
    if (target.topPackage === "fleet-openui") {
      return {
        rule: "R6",
        from: fromRel,
        to: target.target,
        reason: `fleet-protocol must not import fleet-openui (${target.target})`,
      };
    }
    if (target.topPackage !== "fleet-protocol") {
      return {
        rule: "R1",
        from: fromRel,
        to: target.target,
        reason: `fleet-protocol must not import outside itself (${target.target})`,
      };
    }
    // Non-Node-only protocol files must not import Node-only protocol files.
    if (!isProtocolNodeOnly(fromRel) && isProtocolNodeOnly(target.target)) {
      return {
        rule: "R1",
        from: fromRel,
        to: target.target,
        reason: `browser-safe protocol file imports Node-only protocol file ${target.target}`,
      };
    }
    return null;
  }

  // R6: fleet-openui imports npm packages only, never another workspace package or Node built-ins.
  if (fromTop === "fleet-openui") {
    if (target.kind === "node-builtin") {
      return {
        rule: "R6",
        from: fromRel,
        to: target.target,
        reason: `fleet-openui must not import Node built-in "${target.target}"`,
      };
    }
    if (target.kind === "npm") return null;
    if (target.topPackage !== "fleet-openui") {
      return {
        rule: "R6",
        from: fromRel,
        to: target.target,
        reason: `fleet-openui must not import outside itself (${target.target})`,
      };
    }
    return null;
  }

  // Third-party npm packages and Node built-ins are not restricted by R2-R5.
  if (target.kind === "npm" || target.kind === "node-builtin") return null;

  // Relative imports targeting outside runtime/ (e.g., tests importing root scripts/*)
  // are outside the runtime package graph.
  if (target.topPackage === null) return null;

  // R6 consumer restriction: only fleet-core, fleet-screen, and fleet-openui itself may import fleet-openui.
  if (target.topPackage === "fleet-openui" && fromTop !== "fleet-core" && fromTop !== "fleet-screen") {
    return {
      rule: "R6",
      from: fromRel,
      to: target.target,
      reason: `${zone} must not import fleet-openui (${target.target})`,
    };
  }

  // R2: fleet-core never imports fleet-screen, fleet-web, fleet-desktop, fleet-mobile, or fleet-console.
  if (fromTop === "fleet-core") {
    if (target.topPackage !== "fleet-core" && target.topPackage !== "fleet-protocol" && target.topPackage !== "fleet-openui") {
      return {
        rule: "R2",
        from: fromRel,
        to: target.target,
        reason: `fleet-core must not import ${target.topPackage} (${target.target})`,
      };
    }
    return null;
  }

  // R3: fleet-screen never imports fleet-core, fleet-web, fleet-desktop, fleet-mobile, or fleet-console.
  // R1: fleet-screen never imports a Node-only part of fleet-protocol.
  if (fromTop === "fleet-screen") {
    if (target.topPackage === "fleet-protocol" && isProtocolNodeOnly(target.target)) {
      return {
        rule: "R1",
        from: fromRel,
        to: target.target,
        reason: `fleet-screen must not import Node-only protocol file ${target.target}`,
      };
    }
    if (target.topPackage !== "fleet-screen" && target.topPackage !== "fleet-protocol" && target.topPackage !== "fleet-openui") {
      return {
        rule: "R3",
        from: fromRel,
        to: target.target,
        reason: `fleet-screen must not import ${target.topPackage} (${target.target})`,
      };
    }
    return null;
  }

  // R4: entry points (all of fleet-web, Desktop renderer, Mobile web) import workspace code
  // only from fleet-screen, fleet-protocol (non-Node-only), and their own package.
  if (zone === "fleet-web" || zone === "desktop-renderer" || zone === "mobile-web") {
    if (target.topPackage === "fleet-protocol" && isProtocolNodeOnly(target.target)) {
      return {
        rule: "R1",
        from: fromRel,
        to: target.target,
        reason: `entry point (${zone}) must not import Node-only protocol file ${target.target}`,
      };
    }
    if (target.topPackage !== fromTop && target.topPackage !== "fleet-screen" && target.topPackage !== "fleet-protocol") {
      return {
        rule: "R4",
        from: fromRel,
        to: target.target,
        reason: `entry point (${zone}) must not import ${target.topPackage} (${target.target})`,
      };
    }
    return null;
  }

  // Mobile React Native shell (non-web side of fleet-mobile): only fleet-protocol (non-Node-only) and fleet-mobile.
  if (zone === "mobile-shell") {
    if (target.topPackage === "fleet-protocol" && isProtocolNodeOnly(target.target)) {
      return {
        rule: "R1",
        from: fromRel,
        to: target.target,
        reason: `fleet-mobile shell must not import Node-only protocol file ${target.target}`,
      };
    }
    if (target.topPackage !== "fleet-mobile" && target.topPackage !== "fleet-protocol") {
      return {
        rule: "R4",
        from: fromRel,
        to: target.target,
        reason: `fleet-mobile shell must not import ${target.topPackage} (${target.target})`,
      };
    }
    return null;
  }

  // Desktop bridge types are loaded on both sides of the process boundary: fleet-protocol (non-Node-only) and its own package.
  if (zone === "desktop-bridge") {
    if (target.topPackage === "fleet-protocol" && isProtocolNodeOnly(target.target)) {
      return {
        rule: "R1",
        from: fromRel,
        to: target.target,
        reason: `Desktop bridge must not import Node-only protocol file ${target.target}`,
      };
    }
    if (target.topPackage !== "fleet-desktop" && target.topPackage !== "fleet-protocol") {
      return {
        rule: "R5",
        from: fromRel,
        to: target.target,
        reason: `Desktop bridge must not import ${target.topPackage} (${target.target})`,
      };
    }
    return null;
  }

  // R5: Desktop main process imports workspace code only from fleet-protocol and its own package.
  if (zone === "desktop-main") {
    if (target.topPackage !== "fleet-desktop" && target.topPackage !== "fleet-protocol") {
      return {
        rule: "R5",
        from: fromRel,
        to: target.target,
        reason: `Desktop main process must not import ${target.topPackage} (${target.target})`,
      };
    }
    return null;
  }

  return null;
}

function discoverWorkspacePackages(rootDir, runtimeDir) {
  const packages = new Map();
  if (!existsSync(runtimeDir)) return packages;

  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) walk(path.join(dir, entry.name));
        continue;
      }
      if (entry.name !== "package.json") continue;
      const manifestPath = path.join(dir, entry.name);
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (typeof manifest.name !== "string" || !manifest.name) continue;
      const dirRel = toPosix(path.relative(rootDir, dir));
      const topPackage = topPackageOfRel(dirRel);
      if (!topPackage) continue;
      packages.set(manifest.name, {
        name: manifest.name,
        dirRel,
        dirAbs: dir,
        topPackage,
        exports: manifest.exports,
        main: typeof manifest.main === "string" ? manifest.main : null,
      });
    }
  }

  walk(runtimeDir);
  return packages;
}

function collectSourceFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) collectSourceFiles(path.join(dir, entry.name), out);
    } else if (SOURCE_EXTENSIONS.test(entry.name) && !DECLARATION_EXTENSIONS.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

function extractImportSpecifiers(absFile) {
  const text = readFileSync(absFile, "utf8");
  const source = ts.createSourceFile(absFile, text, ts.ScriptTarget.Latest, true);
  const specifiers = [];

  function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      specifiers.push(node.argument.literal.text);
    } else if (ts.isCallExpression(node) && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
      const expr = node.expression;
      const isDynImport = expr.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(expr) && expr.text === "require";
      const isViMock = ts.isPropertyAccessExpression(expr)
        && ts.isIdentifier(expr.expression)
        && expr.expression.text === "vi"
        && (expr.name.text === "mock" || expr.name.text === "doMock");
      if (isDynImport || isRequire || isViMock) {
        specifiers.push(node.arguments[0].text);
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  return specifiers;
}

function resolveSpecifier(fromAbs, rawSpecifier, rootDir, workspacePackages, sortedWorkspaceNames) {
  const clean = rawSpecifier.replace(/[?#].*$/, "");
  if (!clean) return null;

  if (clean.startsWith("node:") || isBuiltin(clean)) {
    return { kind: "node-builtin", specifier: rawSpecifier, target: clean, topPackage: null };
  }

  if (clean.startsWith(".")) {
    const resolvedAbs = resolveRelativeFile(path.resolve(path.dirname(fromAbs), clean));
    const toRel = toPosix(path.relative(rootDir, resolvedAbs));
    return {
      kind: "relative",
      specifier: rawSpecifier,
      target: toRel,
      topPackage: topPackageOfRel(toRel),
    };
  }

  const matchedName = sortedWorkspaceNames.find((name) => clean === name || clean.startsWith(`${name}/`));
  if (matchedName) {
    const pkg = workspacePackages.get(matchedName);
    const subpath = clean === matchedName ? "." : `./${clean.slice(matchedName.length + 1)}`;
    const resolved = resolvePackageExport(pkg, subpath);
    return {
      kind: "workspace",
      specifier: rawSpecifier,
      workspacePackage: matchedName,
      declaredExport: resolved.declared,
      target: resolved.rel,
      topPackage: pkg.topPackage,
    };
  }

  return {
    kind: "npm",
    specifier: rawSpecifier,
    target: normalizeNpmPackageName(clean) ?? clean,
    topPackage: null,
  };
}

function resolveRelativeFile(candidateAbs) {
  if (isFile(candidateAbs)) return candidateAbs;

  if (/\.[cm]?jsx?$/.test(candidateAbs)) {
    const stem = candidateAbs.replace(/\.[cm]?jsx?$/, "");
    for (const ext of TS_SWAP_EXTENSIONS) {
      if (isFile(`${stem}${ext}`)) return `${stem}${ext}`;
    }
  }

  for (const ext of RESOLVE_EXTENSIONS) {
    if (isFile(`${candidateAbs}${ext}`)) return `${candidateAbs}${ext}`;
  }

  if (isDirectory(candidateAbs)) {
    for (const idx of INDEX_FILES) {
      const joined = path.join(candidateAbs, idx);
      if (isFile(joined)) return joined;
    }
  }

  return candidateAbs;
}

function resolvePackageExport(pkg, subpath) {
  const exp = pkg.exports;
  if (exp === undefined || exp === null) {
    const rel = subpath === "." && pkg.main
      ? path.posix.normalize(path.posix.join(pkg.dirRel, pkg.main))
      : path.posix.normalize(path.posix.join(pkg.dirRel, subpath));
    return { declared: true, rel };
  }

  if (typeof exp === "string") {
    if (subpath === ".") {
      return { declared: true, rel: path.posix.normalize(path.posix.join(pkg.dirRel, exp)) };
    }
    return { declared: false, rel: path.posix.normalize(path.posix.join(pkg.dirRel, subpath)) };
  }

  if (typeof exp === "object") {
    if (Object.prototype.hasOwnProperty.call(exp, subpath)) {
      const target = pickExportTarget(exp[subpath]);
      if (target) {
        return { declared: true, rel: path.posix.normalize(path.posix.join(pkg.dirRel, target)) };
      }
    }

    const wildcards = Object.keys(exp)
      .filter((key) => key.includes("*"))
      .sort((a, b) => b.length - a.length);
    for (const pattern of wildcards) {
      const star = pattern.indexOf("*");
      const prefix = pattern.slice(0, star);
      const suffix = pattern.slice(star + 1);
      if (subpath.startsWith(prefix) && subpath.endsWith(suffix) && subpath.length >= prefix.length + suffix.length) {
        const matched = subpath.slice(prefix.length, subpath.length - suffix.length);
        const target = pickExportTarget(exp[pattern]);
        if (target) {
          return { declared: true, rel: path.posix.normalize(path.posix.join(pkg.dirRel, target.replace("*", matched))) };
        }
      }
    }
  }

  return { declared: false, rel: path.posix.normalize(path.posix.join(pkg.dirRel, subpath)) };
}

function pickExportTarget(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      const picked = pickExportTarget(item);
      if (picked) return picked;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const key of ["import", "default", "types", "browser", "node"]) {
      if (key in value) {
        const picked = pickExportTarget(value[key]);
        if (picked) return picked;
      }
    }
  }
  return null;
}

function topPackageOfRel(relPath) {
  const normalized = toPosix(relPath);
  if (!normalized.startsWith("runtime/")) return null;
  const parts = normalized.split("/");
  return parts[1] || null;
}

function normalizeNpmPackageName(specifier) {
  const segments = specifier.split("/");
  const name = specifier.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0];
  return PACKAGE_NAME_RE.test(name) ? name : null;
}

function isFile(filePath) {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isDirectory(filePath) {
  try {
    return statSync(filePath).isDirectory();
  } catch {
    return false;
  }
}

function toPosix(filePath) {
  return filePath.split(path.sep).join("/");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkPackageBoundary();

  if (result.invalidAllowlist.length > 0) {
    console.error("Invalid entries in scripts/package-boundary-allowlist.json (expected { rule, from, to, owner }):");
    for (const entry of result.invalidAllowlist) console.error(`- ${JSON.stringify(entry)}`);
  }
  if (result.duplicateAllowlist.length > 0) {
    console.error("Duplicate entries in scripts/package-boundary-allowlist.json:");
    for (const entry of result.duplicateAllowlist) console.error(`- [${entry.rule}] ${entry.from} -> ${entry.to}`);
  }
  if (result.unexpected.length > 0) {
    console.error("Package boundary violations (not in scripts/package-boundary-allowlist.json):");
    for (const violation of result.unexpected) {
      console.error(`- [${violation.rule}] ${violation.from} -> ${violation.to} (${violation.reason})`);
    }
  }
  if (result.stale.length > 0) {
    console.error("Stale entries in scripts/package-boundary-allowlist.json are no longer violated — remove them:");
    for (const entry of result.stale) {
      console.error(`- [${entry.rule}] ${entry.from} -> ${entry.to} (owner: ${entry.owner})`);
    }
  }

  if (result.scannedFiles === 0) {
    console.error("Package boundary check scanned no runtime source files.");
  }
  if (!result.ok || result.scannedFiles === 0) {
    process.exit(1);
  }
  console.log(`Package boundary check passed across ${result.scannedFiles} file(s) (${result.detected.length} allowlisted).`);
}
