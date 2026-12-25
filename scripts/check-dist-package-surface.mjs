import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";

import {
  CONSOLE_PACKAGE_NAME,
  CONSOLE_RELEASE_ASSETS,
  CONSOLE_RELEASE_SCHEMA_VERSION,
  FLEET_CORE_RELEASE_ASSETS,
  MAX_CONSOLE_RELEASE_MANIFEST_BYTES,
  MAX_CONSOLE_RELEASE_TARBALL_BYTES,
  consoleReleaseTagForVersion,
  consoleTarballName,
  isExperimentConsoleVersion,
  isStableConsoleVersion,
  parseConsoleReleaseManifest,
} from "../runtime/fleet-protocol/release/index.ts";
import { judgeEnginesNodeRange } from "./check-old-shell-node-floor.mjs";
import { EXTERNAL_DEP_NAMES, createPublishedFleetConsoleManifest } from "./pack-fleet-console-manifest.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "..");

const CLIENT_INDEX_MISSING_REASON =
  "missing dist/client/index.html — required to guarantee old Desktop shells and old Mobile apps can open /console/";

/**
 * v1.324.0 릴리스 자산(태그 v1.324.0)에서 잰 `@dotobokuri/fleet-console` 게시 표면 기준표.
 *
 * 다시 재는 방법: GitHub Release 태그 `v1.324.0`의 `fleet-console-1.324.0.tgz`를 받아
 * `tar -tzf`로 `package/` 이하 엔트리·모드를 확인하고, `package/package.json`의 필드와
 * `dist/{desktop-protocol,access-protocol,cli}.{mjs,d.ts}`의 export 목록을 대조한다.
 *
 * 게시 표면을 의도적으로 바꾸려면 반드시 이 단일 표를 갱신해야 한다.
 */
export const FROZEN_V1_324_0_SURFACE = Object.freeze({
  baselineTag: "v1.324.0",
  release: CONSOLE_RELEASE_ASSETS,
  manifest: Object.freeze({
    name: CONSOLE_PACKAGE_NAME,
    type: "module",
    main: "./dist/cli.mjs",
    types: "./dist/cli.d.ts",
    bin: Object.freeze({
      fleet: "./dist/fleet.mjs",
      "fleet-console": "./dist/cli.mjs",
    }),
    exports: Object.freeze({
      "./access-protocol": Object.freeze({
        types: "./dist/access-protocol.d.ts",
        default: "./dist/access-protocol.mjs",
      }),
      "./desktop-protocol": Object.freeze({
        types: "./dist/desktop-protocol.d.ts",
        default: "./dist/desktop-protocol.mjs",
      }),
      "./cli": Object.freeze({
        types: "./dist/cli.d.ts",
        default: "./dist/cli.mjs",
      }),
    }),
    files: Object.freeze(["dist", "postinstall.mjs", "AGENTS.md", "README.md"]),
    scripts: Object.freeze({
      postinstall: "node postinstall.mjs",
    }),
    externalDependencies: Object.freeze([
      "ws",
      "font-list",
      "koffi",
      "@anthropic-ai/claude-agent-sdk",
      "@vscode/ripgrep",
      "selfsigned",
      "@modelcontextprotocol/sdk",
      "tar",
      "fflate",
      "tldts",
      "undici",
    ]),
  }),
  archive: Object.freeze({
    rootPrefix: "package/",
    maxTarballBytes: MAX_CONSOLE_RELEASE_TARBALL_BYTES,
    maxManifestBytes: MAX_CONSOLE_RELEASE_MANIFEST_BYTES,
    clientIndexPath: "dist/client/index.html",
    clientAssetsPrefix: "dist/client/assets/",
    requiredNonAssetPaths: Object.freeze([
      "package.json",
      "postinstall.mjs",
      "AGENTS.md",
      "README.md",
      "dist/fleet.mjs",
      "dist/cli.mjs",
      "dist/cli.d.ts",
      "dist/console-reaper.mjs",
      "dist/lifecycle-worker-runtime.mjs",
      "dist/access-protocol.mjs",
      "dist/access-protocol.d.ts",
      "dist/desktop-protocol.mjs",
      "dist/desktop-protocol.d.ts",
      "dist/client/index.html",
      "dist/client/theme-boot.js",
      "dist/client/favicon.svg",
    ]),
    allowedTopLevelDistMjs: Object.freeze([
      "dist/fleet.mjs",
      "dist/cli.mjs",
      "dist/console-reaper.mjs",
      "dist/lifecycle-worker-runtime.mjs",
      "dist/access-protocol.mjs",
      "dist/desktop-protocol.mjs",
    ]),
    shebangBins: Object.freeze(["dist/fleet.mjs", "dist/cli.mjs"]),
    forbiddenPathRules: Object.freeze([
      { label: "node_modules leak", test: (p) => p === "node_modules" || p.startsWith("node_modules/") || p.includes("/node_modules/") },
      { label: "source map leak (.map)", test: (p) => p.endsWith(".map") },
      { label: "TypeScript incremental cache (.tsbuildinfo)", test: (p) => p.endsWith(".tsbuildinfo") },
      { label: "source tree leak (src/)", test: (p) => p.startsWith("src/") || p.includes("/src/") },
      { label: "prepack temporary manifest leak", test: (p) => path.posix.basename(p).startsWith(".package.json.prepack-") },
    ]),
  }),
  exports: Object.freeze({
    desktopProtocol: Object.freeze({
      subpath: "./desktop-protocol",
      jsPath: "dist/desktop-protocol.mjs",
      dtsPath: "dist/desktop-protocol.d.ts",
      zeroExternalImport: true,
      runtime: Object.freeze([
        "DESKTOP_DEVELOPMENT_ENV",
        "DESKTOP_OWNER_ID_ENV",
        "DESKTOP_OWNER_KIND_ENV",
        "DESKTOP_PROTOCOL_VERSION",
        "DESKTOP_PROTOCOL_VERSION_ENV",
        "DESKTOP_RESOURCE_ROOT_ENV",
        "DESKTOP_RESOURCE_ROOT_MARKER",
        "isCompatibleDesktopOwner",
        "isDesktopDevelopmentEnvironment",
        "readDesktopProtocolEnvironment",
        "resolveCanonicalLocalConsolePaths",
        "resolveCanonicalStableConsolePaths",
        "validateDesktopDevelopmentResourceRoot",
        "validateDesktopResourceRoot",
      ]),
      declaration: Object.freeze([
        "CanonicalConsolePaths",
        "ConsoleOwnerKind",
        "ConsoleOwnerMetadata",
        "DESKTOP_DEVELOPMENT_ENV",
        "DESKTOP_OWNER_ID_ENV",
        "DESKTOP_OWNER_KIND_ENV",
        "DESKTOP_PROTOCOL_VERSION",
        "DESKTOP_PROTOCOL_VERSION_ENV",
        "DESKTOP_RESOURCE_ROOT_ENV",
        "DESKTOP_RESOURCE_ROOT_MARKER",
        "DesktopProtocolEnvironment",
        "DesktopProtocolValidationDeps",
        "ResolveCanonicalConsolePathsInput",
        "ResolveCanonicalLocalConsolePathsInput",
        "isCompatibleDesktopOwner",
        "isDesktopDevelopmentEnvironment",
        "readDesktopProtocolEnvironment",
        "resolveCanonicalLocalConsolePaths",
        "resolveCanonicalStableConsolePaths",
        "validateDesktopDevelopmentResourceRoot",
        "validateDesktopResourceRoot",
      ]),
    }),
    accessProtocol: Object.freeze({
      subpath: "./access-protocol",
      jsPath: "dist/access-protocol.mjs",
      dtsPath: "dist/access-protocol.d.ts",
      zeroExternalImport: true,
      runtime: Object.freeze([
        "ACCESS_JOIN_PATH",
        "ACCESS_LINK_HOST",
        "ACCESS_LINK_PREFIX",
        "ACCESS_LINK_SCHEME",
        "ACCESS_LINK_VERSION",
        "MAX_ACCESS_LABEL_LENGTH",
        "encodeAccessLink",
        "isAccessLinkInput",
        "normalizeFingerprint",
        "parseAccessLink",
        "pinHostname",
        "sanitizeAccessLabel",
      ]),
      declaration: Object.freeze([
        "ACCESS_JOIN_PATH",
        "ACCESS_LINK_HOST",
        "ACCESS_LINK_PREFIX",
        "ACCESS_LINK_SCHEME",
        "ACCESS_LINK_VERSION",
        "AccessLinkPayload",
        "MAX_ACCESS_LABEL_LENGTH",
        "ValidatedAccessLink",
        "encodeAccessLink",
        "isAccessLinkInput",
        "normalizeFingerprint",
        "parseAccessLink",
        "pinHostname",
        "sanitizeAccessLabel",
      ]),
    }),
    cli: Object.freeze({
      subpath: "./cli",
      jsPath: "dist/cli.mjs",
      dtsPath: "dist/cli.d.ts",
      zeroExternalImport: false,
      runtime: Object.freeze([
        "assertCliCanControlDaemon",
        "buildConsoleHelpText",
        "createConsoleDaemonLifecycle",
        "isCliDirectRun",
        "main",
        "parseConsoleCliInvocation",
        "parseConsoleCliMode",
        "resolveDefaultServerModulePath",
        "runConsoleRestart",
        "runConsoleStatus",
        "runConsoleStop",
        "startFleetConsole",
      ]),
      declaration: Object.freeze([
        "BuildConsoleHelpTextOptions",
        "ConsoleCliInvocation",
        "ConsoleCliMode",
        "ConsoleDaemonLifecycleDeps",
        "ConsoleDaemonProcess",
        "ConsoleDaemonSpawner",
        "ConsoleRestartDeps",
        "ConsoleStatusDeps",
        "ConsoleStopDeps",
        "ConsoleStopResult",
        "StartFleetConsoleDeps",
        "StartFleetConsoleResult",
        "assertCliCanControlDaemon",
        "buildConsoleHelpText",
        "createConsoleDaemonLifecycle",
        "isCliDirectRun",
        "main",
        "parseConsoleCliInvocation",
        "parseConsoleCliMode",
        "resolveDefaultServerModulePath",
        "runConsoleRestart",
        "runConsoleStatus",
        "runConsoleStop",
        "startFleetConsole",
      ]),
    }),
  }),
  sourceDependencyManifests: Object.freeze([
    "runtime/fleet-core/package.json",
    "runtime/fleet-core/foundation/agent-runtime/package.json",
  ]),
  smoke: Object.freeze({
    expectedLifecycleWire: 1,
    expectedStopRequest: 1,
    expectedContractMajor: 2, // Chat-only wire contract; the CLI/lifecycle ABI stays unchanged.
    startupTimeoutMs: 30_000,
    stopTimeoutMs: 15_000,
  }),
});

/**
 * `@dotobokuri/fleet-core`의 게시 표면. Console 패키지에서 브라우저 화면(`dist/client`)과 설치 끝 자동 기동,
 * 전환용 `fleet-console` 명령을 뺀 것이다. 같은 core 빌드를 담으므로 나머지 기준은 위 표를 그대로 따른다.
 */
export const FLEET_CORE_SURFACE = Object.freeze({
  ...FROZEN_V1_324_0_SURFACE,
  release: FLEET_CORE_RELEASE_ASSETS,
  manifest: Object.freeze({
    ...FROZEN_V1_324_0_SURFACE.manifest,
    name: FLEET_CORE_RELEASE_ASSETS.package,
    bin: Object.freeze({ fleet: "./dist/fleet.mjs" }),
    files: Object.freeze(["dist", "README.md"]),
    scripts: undefined,
  }),
  archive: Object.freeze({
    ...FROZEN_V1_324_0_SURFACE.archive,
    clientIndexPath: null,
    requiredNonAssetPaths: Object.freeze(FROZEN_V1_324_0_SURFACE.archive.requiredNonAssetPaths.filter((entry) =>
      !entry.startsWith("dist/client/") && entry !== "postinstall.mjs" && entry !== "AGENTS.md")),
    forbiddenPathRules: Object.freeze([
      ...FROZEN_V1_324_0_SURFACE.archive.forbiddenPathRules,
      { label: "browser screen in the core package", test: (p) => p === "dist/client" || p.startsWith("dist/client/") },
    ]),
  }),
});

/**
 * gzip된 USTAR/PAX/GNU-LongName tar 버퍼를 외부 tar CLI 없이 플랫폼 무관하게 파싱한다.
 */
export function readTarGzEntries(tarGzBuffer) {
  const tarBuffer = gunzipSync(tarGzBuffer);
  const entries = [];
  let offset = 0;
  let pendingPaxPath = null;
  let pendingLongName = null;

  while (offset + 512 <= tarBuffer.length) {
    const header = tarBuffer.subarray(offset, offset + 512);
    if (isAllZeroBlock(header)) break;
    offset += 512;

    const rawName = readTarString(header, 0, 100);
    const mode = parseTarOctal(header, 100, 8);
    const size = parseTarSize(header, 124, 12);
    const typeFlag = String.fromCharCode(header[156] || 0x30);
    const prefix = readTarString(header, 345, 155);
    const dataEnd = offset + size;
    if (dataEnd > tarBuffer.length) {
      throw new Error(`truncated tar archive entry "${rawName}"`);
    }
    const content = Buffer.from(tarBuffer.subarray(offset, dataEnd));
    offset += Math.ceil(size / 512) * 512;

    if (typeFlag === "x") {
      const pax = parsePaxHeaders(content.toString("utf8"));
      if (pax.path) pendingPaxPath = pax.path;
      continue;
    }
    if (typeFlag === "g") {
      continue;
    }
    if (typeFlag === "L") {
      pendingLongName = content.toString("utf8").replace(/\0+$/, "");
      continue;
    }

    const fullPath = pendingPaxPath ?? pendingLongName ?? (prefix ? `${prefix}/${rawName}` : rawName);
    pendingPaxPath = null;
    pendingLongName = null;

    const isFile = typeFlag === "0" || typeFlag === "\0";
    const isDir = typeFlag === "5";
    entries.push({
      rawPath: fullPath,
      normalizedPath: fullPath.replace(/^\.\//, ""),
      mode,
      size,
      type: isFile ? "file" : isDir ? "dir" : typeFlag,
      content: isFile ? content : Buffer.alloc(0),
    });
  }

  return entries;
}

export function stripTsComments(source) {
  let out = "";
  let i = 0;
  let quote = null;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < source.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i + 1 < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") out += "\n";
        i += 1;
      }
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
    }
    out += ch;
    i += 1;
  }
  return out;
}

export function extractExportClauseNames(codeText) {
  const names = [];
  for (const match of codeText.matchAll(/\bexport\s*\{([^}]*)\}\s*;?/gs)) {
    const block = match[1];
    for (const rawEntry of block.split(",")) {
      const cleaned = rawEntry.trim().replace(/^type\s+/, "");
      if (!cleaned) continue;
      const parts = cleaned.split(/\s+as\s+/);
      const exported = (parts[parts.length - 1] ?? "").trim();
      if (exported) names.push(exported);
    }
  }
  return [...new Set(names)].sort();
}

export function inspectDtsSurface(dtsText, expectedExports, label) {
  const problems = [];
  if (dtsText.includes("workspace:")) {
    problems.push(`${label}: declaration contains forbidden "workspace:" reference`);
  }

  const codeOnly = stripTsComments(dtsText);
  const specifierPatterns = [
    /\b(?:import|export)\b[^;\n]*?\bfrom\s*(['"])([^'"]+)\1/g,
    /^[ \t]*import\s*(['"])([^'"]+)\1/gm,
    /\bimport\s*\(\s*(['"])([^'"]+)\1\s*\)/g,
    /declare\s+module\s*(['"])([^'"]+)\1/g,
  ];
  const leakedSpecifiers = new Set();
  for (const pattern of specifierPatterns) {
    for (const match of codeOnly.matchAll(pattern)) {
      const specifier = match[2];
      if (
        specifier.startsWith("@fleet-console/")
        || specifier.startsWith("workspace:")
        || specifier.startsWith("./")
        || specifier.startsWith("../")
      ) {
        leakedSpecifiers.add(specifier);
      }
    }
  }
  for (const specifier of [...leakedSpecifiers].sort()) {
    problems.push(`${label}: declaration leaks unresolved module specifier "${specifier}"`);
  }

  if (codeOnly.includes("@fleet-console/") && leakedSpecifiers.size === 0) {
    problems.push(`${label}: declaration code references unpublished "@fleet-console/" scope`);
  }

  const actualExports = extractExportClauseNames(codeOnly);
  const expectedSorted = [...expectedExports].sort();
  if (actualExports.length === 0) {
    problems.push(`${label}: declaration export clause is missing`);
  } else {
    const missing = expectedSorted.filter((name) => !actualExports.includes(name));
    const added = actualExports.filter((name) => !expectedSorted.includes(name));
    if (missing.length > 0) problems.push(`${label}: declaration missing export(s): ${missing.join(", ")}`);
    if (added.length > 0) problems.push(`${label}: declaration has unexpected export(s): ${added.join(", ")}`);
  }

  return {
    ok: problems.length === 0,
    bytes: Buffer.byteLength(dtsText, "utf8"),
    exportCount: actualExports.length,
    leakedSpecifiers: [...leakedSpecifiers].sort(),
    problems,
  };
}

export function checkPublishedManifest(pkg, { expectedVersion, surface = FROZEN_V1_324_0_SURFACE } = {}) {
  const problems = [];
  const expected = surface.manifest;

  if (!pkg || typeof pkg !== "object" || Array.isArray(pkg)) {
    return { ok: false, problems: ["package.json is not a JSON object"] };
  }
  if (pkg.name !== expected.name) {
    problems.push(`package.json name is "${pkg.name}", expected "${expected.name}"`);
  }
  if (expectedVersion !== undefined && pkg.version !== expectedVersion) {
    problems.push(`package.json version is "${pkg.version}", expected "${expectedVersion}"`);
  }
  if (typeof pkg.version !== "string" || (!isStableConsoleVersion(pkg.version) && !isExperimentConsoleVersion(pkg.version))) {
    problems.push(`package.json version "${pkg.version}" is not a valid Console release version`);
  }
  if ("private" in pkg) {
    problems.push(`package.json must omit "private" (found private=${JSON.stringify(pkg.private)}) — leaving private:true forces channel="local"`);
  }
  if (pkg.type !== expected.type) {
    problems.push(`package.json type is "${pkg.type}", expected "${expected.type}"`);
  }
  if (pkg.main !== expected.main) {
    problems.push(`package.json main is "${pkg.main}", expected "${expected.main}"`);
  }
  if (pkg.types !== expected.types) {
    problems.push(`package.json types is "${pkg.types}", expected "${expected.types}"`);
  }
  if (!deepEqualJson(pkg.bin, expected.bin)) {
    problems.push(`package.json bin mismatch: expected ${JSON.stringify(expected.bin)}, received ${JSON.stringify(pkg.bin)}`);
  }
  if (!deepEqualJson(pkg.exports, expected.exports)) {
    problems.push(`package.json exports mismatch: expected ${JSON.stringify(expected.exports)}, received ${JSON.stringify(pkg.exports)}`);
  }
  if (!Array.isArray(pkg.files) || !expected.files.every((entry) => pkg.files.includes(entry))) {
    problems.push(`package.json files must include ${JSON.stringify(expected.files)}, received ${JSON.stringify(pkg.files)}`);
  }
  const enginesJudge = judgeEnginesNodeRange(pkg.engines?.node);
  if (!enginesJudge.ok) {
    problems.push(`package.json engines.node invalid for old-shell floor: ${enginesJudge.reason}`);
  }
  if (!deepEqualJson(pkg.scripts, expected.scripts)) {
    problems.push(`package.json scripts mismatch: expected ${JSON.stringify(expected.scripts)}, received ${JSON.stringify(pkg.scripts)}`);
  }

  const actualDeps = pkg.dependencies && typeof pkg.dependencies === "object" && !Array.isArray(pkg.dependencies)
    ? Object.keys(pkg.dependencies).sort()
    : [];
  const expectedDeps = [...expected.externalDependencies].sort();
  const missingDeps = expectedDeps.filter((dep) => !actualDeps.includes(dep));
  const extraDeps = actualDeps.filter((dep) => !expectedDeps.includes(dep));
  if (missingDeps.length > 0) {
    problems.push(`package.json dependencies missing required external(s): ${missingDeps.join(", ")}`);
  }
  if (extraDeps.length > 0) {
    problems.push(`package.json dependencies contains unexpected external(s): ${extraDeps.join(", ")}`);
  }

  for (const [section, entries] of Object.entries(pkg)) {
    if (!section.endsWith("Dependencies") || !entries || typeof entries !== "object" || Array.isArray(entries)) continue;
    for (const [dep, spec] of Object.entries(entries)) {
      if (typeof spec === "string" && spec.startsWith("workspace:")) {
        problems.push(`package.json ${section}.${dep} leaks "${spec}"`);
      }
    }
  }

  return {
    ok: problems.length === 0,
    version: pkg.version ?? null,
    enginesNode: pkg.engines?.node ?? null,
    dependencyCount: actualDeps.length,
    problems,
  };
}

export function checkExternalDependencyRangeSync(rootDir = REPO_ROOT, consoleManifest = null) {
  const problems = [];
  const frozenSorted = [...FROZEN_V1_324_0_SURFACE.manifest.externalDependencies].sort();
  const packListSorted = [...EXTERNAL_DEP_NAMES].sort();
  if (!deepEqualJson(frozenSorted, packListSorted)) {
    problems.push(
      `EXTERNAL_DEP_NAMES in pack-fleet-console-manifest.mjs (${packListSorted.join(", ")}) differs from FROZEN_V1_324_0_SURFACE (${frozenSorted.join(", ")})`,
    );
  }

  const consolePkg = consoleManifest
    ?? JSON.parse(readFileSync(path.join(rootDir, "runtime/fleet-console/package.json"), "utf8"));
  const consoleDeps = consolePkg.dependencies ?? {};

  const sourceManifests = FROZEN_V1_324_0_SURFACE.sourceDependencyManifests.map((relPath) => ({
    relPath,
    pkg: JSON.parse(readFileSync(path.join(rootDir, relPath), "utf8")),
  }));

  for (const dep of FROZEN_V1_324_0_SURFACE.manifest.externalDependencies) {
    const consoleRange = consoleDeps[dep];
    if (!consoleRange) {
      problems.push(`runtime/fleet-console/package.json is missing external dependency "${dep}"`);
      continue;
    }
    let matchedAnySource = false;
    for (const { relPath, pkg } of sourceManifests) {
      const sourceRange = pkg.dependencies?.[dep];
      if (sourceRange === undefined) continue;
      matchedAnySource = true;
      if (sourceRange !== consoleRange) {
        problems.push(
          `external dependency "${dep}" version drift: published manifest declares "${consoleRange}" but ${relPath} declares "${sourceRange}"`,
        );
      }
    }
    if (!matchedAnySource) {
      problems.push(
        `external dependency "${dep}" is declared in published manifest but absent from ${FROZEN_V1_324_0_SURFACE.sourceDependencyManifests.join(", ")}`,
      );
    }
  }

  return { ok: problems.length === 0, checked: frozenSorted.length, problems };
}

function extractClientHtmlReferencedPaths(html) {
  const refs = [];
  for (const match of html.matchAll(/\b(?:src|href)\s*=\s*(['"])\/console\/([^"'?#]+)(?:[?#][^'"]*)?\1/gi)) {
    refs.push(match[2]);
  }
  return [...new Set(refs)].sort();
}

function checkClientBundleRefs(indexHtml, availablePaths) {
  const problems = [];
  const referenced = extractClientHtmlReferencedPaths(indexHtml);
  if (referenced.length === 0) {
    problems.push("dist/client/index.html references no /console/ assets");
  }
  for (const ref of referenced) {
    const expectedPath = `dist/client/${ref}`;
    if (!availablePaths.has(expectedPath)) {
      problems.push(`dist/client/index.html references "/console/${ref}", which is missing (${expectedPath})`);
    }
  }
  return { referenced, problems };
}

async function verifyExportPair({ contract, jsText, dtsText, importPath }) {
  const problems = [];
  const dtsResult = inspectDtsSurface(dtsText, contract.declaration, contract.dtsPath);
  problems.push(...dtsResult.problems);

  let runtimeExports;
  if (importPath) {
    try {
      const loaded = await import(`${pathToFileURL(importPath).href}?surface=${Date.now()}-${Math.random().toString(36).slice(2)}`);
      runtimeExports = Object.keys(loaded).sort();
    } catch (error) {
      problems.push(`${contract.jsPath}: dynamic import failed: ${error instanceof Error ? error.message : String(error)}`);
      runtimeExports = extractExportClauseNames(jsText);
    }
  } else {
    runtimeExports = extractExportClauseNames(jsText);
  }

  const expectedRuntime = [...contract.runtime].sort();
  const missingRuntime = expectedRuntime.filter((name) => !runtimeExports.includes(name));
  const addedRuntime = runtimeExports.filter((name) => !expectedRuntime.includes(name));
  if (missingRuntime.length > 0) {
    problems.push(`${contract.jsPath}: runtime missing export(s): ${missingRuntime.join(", ")}`);
  }
  if (addedRuntime.length > 0) {
    problems.push(`${contract.jsPath}: runtime has unexpected export(s): ${addedRuntime.join(", ")}`);
  }

  return {
    ok: problems.length === 0,
    subpath: contract.subpath,
    runtimeCount: runtimeExports.length,
    declarationCount: dtsResult.exportCount,
    dtsBytes: dtsResult.bytes,
    dynamicImportVerified: Boolean(importPath),
    problems,
  };
}

export async function checkTarballSurface(tarballPath, { expectedVersion, repoRoot = REPO_ROOT, surface = FROZEN_V1_324_0_SURFACE } = {}) {
  const problems = [];
  const resolvedTarball = path.resolve(tarballPath);
  const rawBuffer = readFileSync(resolvedTarball);
  const tarballBytes = rawBuffer.length;
  const tarballSha256 = sha256Buffer(rawBuffer);

  if (tarballBytes <= 0 || tarballBytes > surface.archive.maxTarballBytes) {
    problems.push(`tarball size ${tarballBytes} exceeds allowed range 1..${surface.archive.maxTarballBytes}`);
  }

  const entries = readTarGzEntries(rawBuffer);
  const fileEntries = entries.filter((entry) => entry.type === "file");
  const byRelativePath = new Map();
  const rootPrefix = surface.archive.rootPrefix;

  for (const entry of fileEntries) {
    if (!entry.normalizedPath.startsWith(rootPrefix)) {
      problems.push(`tarball entry "${entry.rawPath}" does not start with "${rootPrefix}"`);
      continue;
    }
    const rel = entry.normalizedPath.slice(rootPrefix.length);
    if (byRelativePath.has(rel)) {
      problems.push(`tarball contains duplicate entry "${rel}"`);
    }
    byRelativePath.set(rel, entry);
  }

  const allRelativePaths = [...byRelativePath.keys()].sort();
  const pathSet = new Set(allRelativePaths);

  if (surface.archive.clientIndexPath !== null && !pathSet.has(surface.archive.clientIndexPath)) {
    problems.push(CLIENT_INDEX_MISSING_REASON);
  }
  for (const required of surface.archive.requiredNonAssetPaths) {
    if (required === surface.archive.clientIndexPath) continue;
    if (!pathSet.has(required)) {
      problems.push(`tarball missing required file "${required}"`);
    }
  }

  const allowedMjs = new Set(surface.archive.allowedTopLevelDistMjs);
  for (const rel of allRelativePaths) {
    if (/^dist\/[^/]+\.mjs$/.test(rel) && !allowedMjs.has(rel)) {
      problems.push(`tarball contains unexpected top-level dist bundle "${rel}"`);
    }
    for (const rule of surface.archive.forbiddenPathRules) {
      if (rule.test(rel)) {
        problems.push(`tarball contains forbidden entry "${rel}" (${rule.label})`);
      }
    }
  }

  for (const mjsPath of surface.archive.allowedTopLevelDistMjs) {
    const entry = byRelativePath.get(mjsPath);
    if (!entry) continue;
    if ((entry.mode & 0o111) === 0) {
      problems.push(`tarball bundle "${mjsPath}" is not executable (mode 0${entry.mode.toString(8)})`);
    }
  }
  for (const binPath of surface.archive.shebangBins) {
    const entry = byRelativePath.get(binPath);
    if (!entry) continue;
    const firstLine = entry.content.subarray(0, 64).toString("utf8").split("\n")[0];
    if (firstLine !== "#!/usr/bin/env node") {
      problems.push(`tarball bin "${binPath}" missing "#!/usr/bin/env node" shebang (found ${JSON.stringify(firstLine)})`);
    }
  }

  const assetPaths = allRelativePaths.filter((rel) => rel.startsWith(surface.archive.clientAssetsPrefix));
  if (surface.archive.clientIndexPath === null) {
    // The core package has no screen; the forbidden rule above reports any that slipped in.
  } else if (assetPaths.length === 0) {
    problems.push(`tarball has no client assets under "${surface.archive.clientAssetsPrefix}"`);
  } else {
    if (!assetPaths.some((rel) => rel.endsWith(".js"))) {
      problems.push("tarball client assets contain no .js bundle");
    }
    if (!assetPaths.some((rel) => rel.endsWith(".css"))) {
      problems.push("tarball client assets contain no .css stylesheet");
    }
  }

  let htmlReferencedAssets = [];
  const indexEntry = byRelativePath.get(surface.archive.clientIndexPath);
  if (indexEntry) {
    const refCheck = checkClientBundleRefs(indexEntry.content.toString("utf8"), pathSet);
    htmlReferencedAssets = refCheck.referenced;
    problems.push(...refCheck.problems);
  }

  let manifestCheck = { ok: false, version: null, enginesNode: null, dependencyCount: 0, problems: ["package.json missing from tarball"] };
  let parsedPkg = null;
  const pkgEntry = byRelativePath.get("package.json");
  if (pkgEntry) {
    try {
      parsedPkg = JSON.parse(pkgEntry.content.toString("utf8"));
      manifestCheck = checkPublishedManifest(parsedPkg, { expectedVersion, surface });
    } catch (error) {
      manifestCheck = {
        ok: false,
        version: null,
        enginesNode: null,
        dependencyCount: 0,
        problems: [`package.json could not be parsed: ${error instanceof Error ? error.message : String(error)}`],
      };
    }
  }
  problems.push(...manifestCheck.problems);

  let depSync = null;
  if (repoRoot && parsedPkg) {
    depSync = checkExternalDependencyRangeSync(repoRoot, parsedPkg);
    problems.push(...depSync.problems);
  }

  const exportsReport = {};
  const tempImportDir = mkdtempSync(path.join(os.tmpdir(), "fleet-surface-exports-"));
  try {
    for (const [key, contract] of Object.entries(surface.exports)) {
      const jsEntry = byRelativePath.get(contract.jsPath);
      const dtsEntry = byRelativePath.get(contract.dtsPath);
      if (!jsEntry || !dtsEntry) {
        exportsReport[key] = {
          ok: false,
          subpath: contract.subpath,
          runtimeCount: 0,
          declarationCount: 0,
          dtsBytes: 0,
          dynamicImportVerified: false,
          problems: [`${contract.subpath}: missing ${!jsEntry ? contract.jsPath : contract.dtsPath}`],
        };
        continue;
      }
      let importPath = null;
      if (contract.zeroExternalImport) {
        importPath = path.join(tempImportDir, path.posix.basename(contract.jsPath));
        writeFileSync(importPath, jsEntry.content);
      }
      const result = await verifyExportPair({
        contract,
        jsText: jsEntry.content.toString("utf8"),
        dtsText: dtsEntry.content.toString("utf8"),
        importPath,
      });
      exportsReport[key] = result;
      problems.push(...result.problems);
    }
  } finally {
    rmSync(tempImportDir, { recursive: true, force: true });
  }

  return {
    ok: problems.length === 0,
    baselineTag: surface.baselineTag,
    tarball: {
      path: resolvedTarball,
      bytes: tarballBytes,
      sha256: tarballSha256,
      totalFiles: allRelativePaths.length,
      nonAssetFiles: allRelativePaths.length - assetPaths.length,
      clientAssetFiles: assetPaths.length,
      htmlReferencedAssets,
    },
    manifest: manifestCheck,
    dependencySync: depSync,
    exports: exportsReport,
    problems,
  };
}

export async function checkReleaseDirSurface(releaseDir, { expectedVersion, repoRoot = REPO_ROOT, surface = FROZEN_V1_324_0_SURFACE } = {}) {
  const problems = [];
  const assets = surface.release;
  const resolvedDir = path.resolve(releaseDir);
  if (!existsSync(resolvedDir)) {
    return {
      ok: false,
      baselineTag: surface.baselineTag,
      releaseDir: resolvedDir,
      problems: [`release directory does not exist: ${resolvedDir}`],
    };
  }

  const entries = readdirSync(resolvedDir).sort();
  const manifestPath = path.join(resolvedDir, assets.manifest);
  const checksumsPath = path.join(resolvedDir, assets.checksums);
  const aliasPath = path.join(resolvedDir, assets.tarballAlias);

  let releaseManifest = null;
  if (!existsSync(manifestPath)) {
    problems.push(`release dir missing "${assets.manifest}"`);
  } else {
    const manifestRaw = readFileSync(manifestPath);
    if (manifestRaw.length > surface.archive.maxManifestBytes) {
      problems.push(`${assets.manifest} exceeds ${surface.archive.maxManifestBytes} bytes (${manifestRaw.length})`);
    }
    try {
      const json = JSON.parse(manifestRaw.toString("utf8"));
      const version = expectedVersion ?? json?.version;
      const expectedTag = typeof version === "string" ? consoleReleaseTagForVersion(version) : null;
      const parsed = parseConsoleReleaseManifest(json, { assets, ...(expectedTag && !isStableConsoleVersion(version) ? { tag: expectedTag } : {}) });
      if (!parsed.ok) {
        problems.push(`${assets.manifest} rejected by parseConsoleReleaseManifest: ${parsed.reason}`);
      } else {
        releaseManifest = parsed.manifest;
        if (expectedVersion !== undefined && releaseManifest.version !== expectedVersion) {
          problems.push(`${assets.manifest} version is "${releaseManifest.version}", expected "${expectedVersion}"`);
        }
        if (releaseManifest.schema !== CONSOLE_RELEASE_SCHEMA_VERSION) {
          problems.push(`${assets.manifest} schema is ${releaseManifest.schema}, expected ${CONSOLE_RELEASE_SCHEMA_VERSION}`);
        }
      }
    } catch (error) {
      problems.push(`${assets.manifest} is invalid JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const resolvedVersion = expectedVersion ?? releaseManifest?.version;
  const canonicalTarballName = resolvedVersion ? consoleTarballName(resolvedVersion, assets) : null;
  const expectedFiles = canonicalTarballName
    ? [canonicalTarballName, assets.tarballAlias, assets.manifest, assets.checksums].sort()
    : null;

  if (expectedFiles && !deepEqualJson(entries, expectedFiles)) {
    problems.push(`release dir files mismatch: expected ${JSON.stringify(expectedFiles)}, received ${JSON.stringify(entries)}`);
  }

  let tarballReport = null;
  const canonicalTarballPath = canonicalTarballName ? path.join(resolvedDir, canonicalTarballName) : null;
  if (!canonicalTarballPath || !existsSync(canonicalTarballPath)) {
    problems.push(`release dir missing versioned tarball "${canonicalTarballName ?? `${assets.tarballPrefix}<version>.tgz`}"`);
  } else {
    tarballReport = await checkTarballSurface(canonicalTarballPath, { expectedVersion: resolvedVersion, repoRoot, surface });
    problems.push(...tarballReport.problems);

    if (releaseManifest) {
      if (tarballReport.tarball.bytes !== releaseManifest.tarball.size) {
        problems.push(
          `${assets.manifest} tarball.size (${releaseManifest.tarball.size}) != actual (${tarballReport.tarball.bytes})`,
        );
      }
      if (tarballReport.tarball.sha256 !== releaseManifest.tarball.sha256) {
        problems.push(
          `${assets.manifest} tarball.sha256 (${releaseManifest.tarball.sha256}) != actual (${tarballReport.tarball.sha256})`,
        );
      }
      if (tarballReport.manifest.enginesNode && releaseManifest.engines?.node !== tarballReport.manifest.enginesNode) {
        problems.push(
          `${assets.manifest} engines.node (${releaseManifest.engines?.node}) != packed package.json (${tarballReport.manifest.enginesNode})`,
        );
      }
    }
  }

  if (!existsSync(aliasPath)) {
    problems.push(`release dir missing alias tarball "${assets.tarballAlias}"`);
  } else if (tarballReport) {
    const aliasBuffer = readFileSync(aliasPath);
    const aliasSha = sha256Buffer(aliasBuffer);
    if (aliasBuffer.length !== tarballReport.tarball.bytes || aliasSha !== tarballReport.tarball.sha256) {
      problems.push(`${assets.tarballAlias} is not byte-identical to ${canonicalTarballName}`);
    }
  }

  if (!existsSync(checksumsPath)) {
    problems.push(`release dir missing "${assets.checksums}"`);
  } else if (canonicalTarballName) {
    const rawSums = readFileSync(checksumsPath, "utf8");
    const lines = rawSums.trimEnd().split("\n");
    const expectedOrder = [canonicalTarballName, assets.tarballAlias, assets.manifest];
    if (lines.length !== expectedOrder.length) {
      problems.push(`${assets.checksums} expected ${expectedOrder.length} lines, received ${lines.length}`);
    } else {
      for (let i = 0; i < expectedOrder.length; i += 1) {
        const expectedName = expectedOrder[i];
        const match = /^([0-9a-f]{64})  (.+)$/.exec(lines[i]);
        if (!match) {
          problems.push(`${assets.checksums} line ${i + 1} has invalid format: ${JSON.stringify(lines[i])}`);
          continue;
        }
        const [, recordedSha, recordedName] = match;
        if (recordedName !== expectedName) {
          problems.push(`${assets.checksums} line ${i + 1} names "${recordedName}", expected "${expectedName}"`);
          continue;
        }
        const target = path.join(resolvedDir, expectedName);
        if (existsSync(target)) {
          const actualSha = sha256Buffer(readFileSync(target));
          if (recordedSha !== actualSha) {
            problems.push(`${assets.checksums} mismatch for "${expectedName}": recorded ${recordedSha}, actual ${actualSha}`);
          }
        }
      }
    }
  }

  return {
    ok: problems.length === 0,
    baselineTag: surface.baselineTag,
    releaseDir: resolvedDir,
    version: resolvedVersion ?? null,
    releaseAssets: {
      files: entries,
      manifestValid: releaseManifest !== null,
      manifestBytes: existsSync(manifestPath) ? statSync(manifestPath).size : 0,
    },
    tarball: tarballReport?.tarball ?? null,
    manifest: tarballReport?.manifest ?? null,
    dependencySync: tarballReport?.dependencySync ?? null,
    exports: tarballReport?.exports ?? null,
    problems,
  };
}

export async function checkWorkspacePackageSurface(rootDir = REPO_ROOT) {
  const problems = [];
  const resolvedRoot = path.resolve(rootDir);
  const consoleDir = path.join(resolvedRoot, "runtime/fleet-console");
  const originalPkg = JSON.parse(readFileSync(path.join(consoleDir, "package.json"), "utf8"));
  const publishedPkg = createPublishedFleetConsoleManifest(originalPkg);

  const manifestCheck = checkPublishedManifest(publishedPkg, { expectedVersion: originalPkg.version });
  problems.push(...manifestCheck.problems);

  const depSync = checkExternalDependencyRangeSync(resolvedRoot, publishedPkg);
  problems.push(...depSync.problems);

  const distFiles = collectRelativeFiles(path.join(consoleDir, "dist"), "dist");
  const topFiles = ["package.json", "postinstall.mjs", "AGENTS.md", "README.md"].filter((file) =>
    existsSync(path.join(consoleDir, file)),
  );
  const allRelativePaths = [...new Set([...topFiles, ...distFiles])].sort();
  const pathSet = new Set(allRelativePaths);

  if (!pathSet.has(FROZEN_V1_324_0_SURFACE.archive.clientIndexPath)) {
    problems.push(CLIENT_INDEX_MISSING_REASON);
  }
  for (const required of FROZEN_V1_324_0_SURFACE.archive.requiredNonAssetPaths) {
    if (required === FROZEN_V1_324_0_SURFACE.archive.clientIndexPath) continue;
    if (!pathSet.has(required)) {
      problems.push(`workspace bundle missing required file "${required}"`);
    }
  }

  const allowedMjs = new Set(FROZEN_V1_324_0_SURFACE.archive.allowedTopLevelDistMjs);
  for (const rel of distFiles) {
    if (/^dist\/[^/]+\.mjs$/.test(rel) && !allowedMjs.has(rel)) {
      problems.push(`workspace dist contains unexpected top-level bundle "${rel}"`);
    }
    for (const rule of FROZEN_V1_324_0_SURFACE.archive.forbiddenPathRules) {
      if (rule.test(rel)) {
        problems.push(`workspace dist contains forbidden file "${rel}" (${rule.label})`);
      }
    }
  }

  for (const binPath of FROZEN_V1_324_0_SURFACE.archive.shebangBins) {
    const abs = path.join(consoleDir, binPath);
    if (!existsSync(abs)) continue;
    const firstLine = readFileSync(abs, "utf8").split("\n")[0];
    if (firstLine !== "#!/usr/bin/env node") {
      problems.push(`workspace bin "${binPath}" missing "#!/usr/bin/env node" shebang`);
    }
  }

  const assetPaths = distFiles.filter((rel) => rel.startsWith(FROZEN_V1_324_0_SURFACE.archive.clientAssetsPrefix));
  if (assetPaths.length === 0) {
    problems.push(`workspace dist has no client assets under "${FROZEN_V1_324_0_SURFACE.archive.clientAssetsPrefix}"`);
  } else {
    if (!assetPaths.some((rel) => rel.endsWith(".js"))) problems.push("workspace client assets contain no .js bundle");
    if (!assetPaths.some((rel) => rel.endsWith(".css"))) problems.push("workspace client assets contain no .css stylesheet");
  }

  let htmlReferencedAssets = [];
  const indexAbs = path.join(consoleDir, FROZEN_V1_324_0_SURFACE.archive.clientIndexPath);
  if (existsSync(indexAbs)) {
    const refCheck = checkClientBundleRefs(readFileSync(indexAbs, "utf8"), pathSet);
    htmlReferencedAssets = refCheck.referenced;
    problems.push(...refCheck.problems);
  }

  const exportsReport = {};
  for (const [key, contract] of Object.entries(FROZEN_V1_324_0_SURFACE.exports)) {
    const jsAbs = path.join(consoleDir, contract.jsPath);
    const dtsAbs = path.join(consoleDir, contract.dtsPath);
    if (!existsSync(jsAbs) || !existsSync(dtsAbs)) {
      exportsReport[key] = {
        ok: false,
        subpath: contract.subpath,
        runtimeCount: 0,
        declarationCount: 0,
        dtsBytes: 0,
        dynamicImportVerified: false,
        problems: [`${contract.subpath}: missing ${!existsSync(jsAbs) ? contract.jsPath : contract.dtsPath}`],
      };
      continue;
    }
    const result = await verifyExportPair({
      contract,
      jsText: readFileSync(jsAbs, "utf8"),
      dtsText: readFileSync(dtsAbs, "utf8"),
      importPath: jsAbs,
    });
    exportsReport[key] = result;
    problems.push(...result.problems);
  }

  return {
    ok: problems.length === 0,
    mode: "workspace",
    baselineTag: FROZEN_V1_324_0_SURFACE.baselineTag,
    version: originalPkg.version,
    files: {
      totalFiles: allRelativePaths.length,
      clientAssetFiles: assetPaths.length,
      htmlReferencedAssets,
    },
    manifest: manifestCheck,
    dependencySync: depSync,
    exports: exportsReport,
    problems,
  };
}

/**
 * 격리된 임시 데이터 폴더와 동적 포트(0)로 게시 타볼을 전역 설치·기동·검증하고,
 * 성공/실패/시그널 어느 경로에서든 자식 프로세스와 임시 폴더를 반드시 정리한다.
 */
export async function runTarballSmokeServe(tarballPath, expectedVersion, surface = FROZEN_V1_324_0_SURFACE) {
  const resolvedTarball = path.resolve(tarballPath);
  const sandbox = mkdtempSync(path.join(os.tmpdir(), "fleet-console-smoke-"));
  const prefix = path.join(sandbox, "prefix");
  const { env, dataDir, consoleDir } = prepareIsolatedSmokeEnv(sandbox);
  const lockFile = path.join(consoleDir, "console.lock");

  let serveChild = null;
  let cleanedUp = false;

  const emergencyCleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (serveChild && serveChild.exitCode === null && serveChild.signalCode === null) {
      try { serveChild.kill("SIGKILL"); } catch { /* already gone */ }
    }
    try { rmSync(sandbox, { recursive: true, force: true, maxRetries: 3 }); } catch { /* best-effort on signal */ }
  };

  const onSignal = (signal) => {
    emergencyCleanup();
    process.exit(signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : 129);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  process.once("SIGHUP", onSignal);

  try {
    execFileSync("npm", ["install", "--global", "--prefix", prefix, "--no-audit", "--no-fund", resolvedTarball], {
      stdio: "inherit",
      env,
      shell: process.platform === "win32",
    });

    const fleetBin = process.platform === "win32" ? path.join(prefix, "fleet.cmd") : path.join(prefix, "bin", "fleet");
    const consoleBin = process.platform === "win32" ? path.join(prefix, "fleet-console.cmd") : path.join(prefix, "bin", "fleet-console");
    const installedPkgRoot = process.platform === "win32"
      ? path.join(prefix, "node_modules", ...surface.manifest.name.split("/"))
      : path.join(prefix, "lib", "node_modules", ...surface.manifest.name.split("/"));

    const reportedVersion = execFileSync(fleetBin, ["--version"], {
      encoding: "utf8",
      env,
      shell: process.platform === "win32",
    }).split("\n")[0].trim();
    const expectedBanner = `${surface.manifest.name} ${expectedVersion} (${isExperimentConsoleVersion(expectedVersion) ? "experiment" : "stable"})`;
    if (reportedVersion !== expectedBanner) {
      throw new Error(`smoke fleet --version reported "${reportedVersion}", expected "${expectedBanner}"`);
    }

    execFileSync(fleetBin, ["--help"], { stdio: "ignore", env, shell: process.platform === "win32" });
    if (surface.manifest.bin["fleet-console"]) execFileSync(consoleBin, ["--help"], { stdio: "ignore", env, shell: process.platform === "win32" });

    // 설치된 패키지의 3개 export를 실제 런타임에서 import해 외부 의존 해석까지 증명한다.
    const importedExports = {};
    for (const [key, contract] of Object.entries(surface.exports)) {
      const target = path.join(installedPkgRoot, contract.jsPath);
      const loaded = await import(`${pathToFileURL(target).href}?smoke=${Date.now()}`);
      const actual = Object.keys(loaded).sort();
      const expected = [...contract.runtime].sort();
      if (!deepEqualJson(actual, expected)) {
        throw new Error(`installed ${contract.subpath} runtime exports mismatch: expected ${expected.join(",")}, received ${actual.join(",")}`);
      }
      importedExports[key] = actual.length;
    }

    // 빈 격리 데이터 폴더(settings.json 부재)에서는 portMode="dynamic"(포트 0 자동 배정)으로 뜬다.
    const cliPath = path.join(installedPkgRoot, "dist", "cli.mjs");
    const stderrChunks = [];
    serveChild = spawn(process.execPath, [cliPath, "serve"], {
      cwd: installedPkgRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    serveChild.stderr?.on("data", (chunk) => {
      if (stderrChunks.length < 32) stderrChunks.push(chunk.toString("utf8"));
    });

    const exitedPromise = new Promise((resolve) => {
      serveChild.once("exit", (code, signal) => resolve({ code, signal }));
    });

    const { lock, health } = await waitForSmokeServerReady(
      serveChild,
      lockFile,
      surface.smoke.startupTimeoutMs,
      stderrChunks,
    );

    if (lock.pid !== serveChild.pid) {
      throw new Error(`console.lock pid (${lock.pid}) != spawned serve pid (${serveChild.pid})`);
    }
    if (lock.version !== expectedVersion) {
      throw new Error(`console.lock version (${lock.version}) != expected (${expectedVersion})`);
    }
    if (health.ok !== true || health.pid !== lock.pid) {
      throw new Error(`unexpected /api/v1/health payload: ${JSON.stringify(health)}`);
    }
    if (health.lifecycleWire !== surface.smoke.expectedLifecycleWire) {
      throw new Error(`/api/v1/health lifecycleWire=${health.lifecycleWire}, expected ${surface.smoke.expectedLifecycleWire}`);
    }
    if (health.stopRequest !== surface.smoke.expectedStopRequest) {
      throw new Error(`/api/v1/health stopRequest=${health.stopRequest}, expected ${surface.smoke.expectedStopRequest}`);
    }

    const contractRes = await fetch(new URL("api/v1/contract", lock.endpoint));
    if (contractRes.status !== 200) {
      throw new Error(`GET /api/v1/contract returned ${contractRes.status}`);
    }
    const contractBody = await contractRes.json();
    if (contractBody?.contract?.major !== surface.smoke.expectedContractMajor) {
      throw new Error(`unexpected /api/v1/contract body: ${JSON.stringify(contractBody)}`);
    }

    const statusRes = await fetch(new URL("api/v1/status", lock.endpoint));
    if (statusRes.status !== 200) {
      throw new Error(`GET /api/v1/status returned ${statusRes.status}`);
    }
    const statusBody = await statusRes.json();
    if (statusBody?.version !== expectedVersion || statusBody?.channel !== "stable" || statusBody?.portMode !== "dynamic") {
      throw new Error(`unexpected /api/v1/status body: ${JSON.stringify(statusBody)}`);
    }

    const rootRes = await fetch(new URL("/", lock.endpoint), { redirect: "manual" });
    const rootLocation = rootRes.headers.get("location");
    if (rootRes.status !== 302 || rootLocation !== "/console/") {
      throw new Error(`GET / returned ${rootRes.status} location=${JSON.stringify(rootLocation)}, expected 302 /console/`);
    }

    const consoleRes = await fetch(new URL("console/", lock.endpoint));
    const consoleContentType = consoleRes.headers.get("content-type") ?? "";
    const consoleHtml = await consoleRes.text();
    if (surface.archive.clientIndexPath === null) {
      if (consoleRes.status !== 404) throw new Error(`GET /console/ returned ${consoleRes.status}, expected 404 from a package without a screen`);
    } else if (consoleRes.status !== 200 || !consoleContentType.includes("text/html") || !/<html\b/i.test(consoleHtml)) {
      throw new Error(`GET /console/ failed: status=${consoleRes.status}, content-type=${consoleContentType}`);
    }

    const stopRes = await fetch(new URL("api/v1/lifecycle/stop", lock.endpoint), {
      method: "POST",
      headers: { Authorization: `Bearer ${lock.token}` },
    });
    if (stopRes.status !== 202) {
      throw new Error(`POST /api/v1/lifecycle/stop returned ${stopRes.status}`);
    }
    const stopBody = await stopRes.json();
    if (stopBody?.accepted !== true || stopBody?.pid !== lock.pid) {
      throw new Error(`unexpected /api/v1/lifecycle/stop body: ${JSON.stringify(stopBody)}`);
    }

    const exit = await Promise.race([
      exitedPromise,
      delay(surface.smoke.stopTimeoutMs).then(() => null),
    ]);
    if (exit === null) {
      throw new Error(`serve did not exit within ${surface.smoke.stopTimeoutMs}ms after lifecycle/stop`);
    }
    if (exit.code !== 0 || exit.signal !== null) {
      throw new Error(`serve exited abnormally after lifecycle/stop: code=${exit.code}, signal=${exit.signal}`);
    }
    if (existsSync(lockFile)) {
      throw new Error("console.lock remained on disk after clean lifecycle/stop");
    }

    const exitRecordPath = path.join(consoleDir, `console.exit.${lock.pid}-${lock.startedAt}.json`);
    if (!existsSync(exitRecordPath)) {
      throw new Error(`expected exit record was not written: ${path.basename(exitRecordPath)}`);
    }
    const exitRecord = JSON.parse(readFileSync(exitRecordPath, "utf8"));
    if (exitRecord.v !== 1 || exitRecord.outcome !== "clean" || exitRecord.stopReason !== "request") {
      throw new Error(`unexpected console.exit record: ${JSON.stringify(exitRecord)}`);
    }

    return {
      ok: true,
      reportedVersion,
      importedExports,
      port: statusBody.port,
      portMode: statusBody.portMode,
      channel: statusBody.channel,
      health: { ok: health.ok, lifecycleWire: health.lifecycleWire, stopRequest: health.stopRequest },
      contractMajor: contractBody.contract.major,
      rootRedirectStatus: rootRes.status,
      consoleHtmlStatus: consoleRes.status,
      stopStatus: stopRes.status,
      exitCode: exit.code,
      exitOutcome: exitRecord.outcome,
      stopReason: exitRecord.stopReason,
    };
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    process.removeListener("SIGHUP", onSignal);
    if (serveChild && serveChild.exitCode === null && serveChild.signalCode === null) {
      const terminated = new Promise((resolve) => serveChild.once("exit", resolve));
      try { serveChild.kill("SIGTERM"); } catch { /* ignore */ }
      await Promise.race([terminated, delay(3_000)]);
      if (serveChild.exitCode === null && serveChild.signalCode === null) {
        try { serveChild.kill("SIGKILL"); } catch { /* ignore */ }
        await Promise.race([terminated, delay(2_000)]);
      }
    }
    if (!cleanedUp) {
      cleanedUp = true;
      rmSync(sandbox, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

export function formatSurfaceReportText(report) {
  const lines = [];
  const header = report.ok ? "PASS" : "FAIL";
  lines.push(`Fleet Console package surface check [${header}] (baseline: ${report.baselineTag})`);
  if (report.releaseDir) lines.push(`  releaseDir: ${report.releaseDir}`);
  if (report.tarball) {
    lines.push(
      `  tarball: ${path.basename(report.tarball.path)} (${report.tarball.bytes} B, ${report.tarball.totalFiles} files: ${report.tarball.nonAssetFiles} non-asset + ${report.tarball.clientAssetFiles} client assets)`,
    );
  } else if (report.files) {
    lines.push(`  workspace files: ${report.files.totalFiles} total (${report.files.clientAssetFiles} client assets)`);
  }
  if (report.manifest) {
    lines.push(
      `  manifest: version=${report.manifest.version}, engines.node=${report.manifest.enginesNode}, externalDeps=${report.manifest.dependencyCount} [${report.manifest.ok ? "OK" : "FAIL"}]`,
    );
  }
  if (report.dependencySync) {
    lines.push(`  dependency range sync: ${report.dependencySync.checked} externals [${report.dependencySync.ok ? "OK" : "FAIL"}]`);
  }
  if (report.exports) {
    for (const entry of Object.values(report.exports)) {
      lines.push(
        `  export ${entry.subpath}: runtime=${entry.runtimeCount}, dts=${entry.declarationCount} (${entry.dtsBytes} B, import=${entry.dynamicImportVerified ? "live" : "static"}) [${entry.ok ? "OK" : "FAIL"}]`,
      );
    }
  }
  if (report.smoke) {
    lines.push(
      `  smoke serve: ${report.smoke.reportedVersion}, port=${report.smoke.port} (${report.smoke.portMode}), health(wire=${report.smoke.health.lifecycleWire}, stopReq=${report.smoke.health.stopRequest}), /console/=${report.smoke.consoleHtmlStatus}, stop=${report.smoke.exitOutcome}/${report.smoke.stopReason} [OK]`,
    );
  }
  if (report.problems.length > 0) {
    lines.push("  problems:");
    for (const problem of report.problems) {
      lines.push(`    - ${problem}`);
    }
  }
  return lines.join("\n");
}

const SMOKE_STUB_CLIS = Object.freeze(["claude", "codex", "agy"]);
const SMOKE_STRIPPED_ENV_KEYS = new Set([
  "home",
  "userprofile",
  "homedrive",
  "homepath",
  "xdg_config_home",
  "xdg_cache_home",
  "xdg_data_home",
  "appdata",
  "localappdata",
  "claude_bin",
  "claude_config_dir",
  "codex_bin",
  "agy_bin",
]);

/**
 * 스모크의 npm 설치·서버 자식이 사람 계정의 홈(~/.fleet, ~/.claude.json, ~/.npm 등)이나
 * 기계의 실제 에이전트 CLI에 닿지 않도록 sandbox 내부 홈·캐시·대역 실행 파일 환경을 만든다.
 */
export function prepareIsolatedSmokeEnv(sandbox, { baseEnv = process.env, platform = process.platform } = {}) {
  const resolvedSandbox = path.resolve(sandbox);
  const dataDir = path.join(resolvedSandbox, "data");
  const consoleDir = path.join(dataDir, "console");
  const homeDir = path.join(resolvedSandbox, "home");
  const xdgConfigHome = path.join(homeDir, ".config");
  const xdgCacheHome = path.join(homeDir, ".cache");
  const xdgDataHome = path.join(homeDir, ".local", "share");
  const appData = path.join(homeDir, "AppData", "Roaming");
  const localAppData = path.join(homeDir, "AppData", "Local");
  const npmCacheDir = path.join(resolvedSandbox, "npm-cache");
  const stubBinDir = path.join(resolvedSandbox, "stub-bin");

  for (const dir of [dataDir, consoleDir, homeDir, xdgConfigHome, xdgCacheHome, xdgDataHome, appData, localAppData, npmCacheDir, stubBinDir]) {
    mkdirSync(dir, { recursive: true });
  }

  const stubs = {};
  const isWin = platform === "win32";
  for (const cliName of SMOKE_STUB_CLIS) {
    const stubPath = path.join(stubBinDir, isWin ? `${cliName}.cmd` : cliName);
    writeFileSync(stubPath, isWin ? "@exit /b 0\r\n" : "#!/bin/sh\nexit 0\n");
    if (!isWin) chmodSync(stubPath, 0o755);
    stubs[cliName] = stubPath;
  }

  const cleaned = {};
  let existingPath = "";
  let pathKey = isWin ? "Path" : "PATH";
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (lower === "path") {
      existingPath = value;
      pathKey = isWin ? key : "PATH";
      continue;
    }
    if (lower.startsWith("npm_config_") || lower.startsWith("fleet_") || SMOKE_STRIPPED_ENV_KEYS.has(lower)) {
      continue;
    }
    cleaned[key] = value;
  }

  const sep = isWin ? ";" : ":";
  const nextPath = existingPath ? `${stubBinDir}${sep}${existingPath}` : stubBinDir;

  const env = {
    ...cleaned,
    [pathKey]: nextPath,
    HOME: homeDir,
    USERPROFILE: homeDir,
    XDG_CONFIG_HOME: xdgConfigHome,
    XDG_CACHE_HOME: xdgCacheHome,
    XDG_DATA_HOME: xdgDataHome,
    APPDATA: appData,
    LOCALAPPDATA: localAppData,
    npm_config_cache: npmCacheDir,
    FLEET_CONSOLE_NO_AUTO_START: "1",
    FLEET_DATA_DIR: dataDir,
    FLEET_CONSOLE_DATA_DIR: consoleDir,
    FLEET_CONSOLE_DIR: consoleDir,
    CLAUDE_BIN: stubs.claude,
    CODEX_BIN: stubs.codex,
    AGY_BIN: stubs.agy,
  };

  return {
    env,
    dataDir,
    consoleDir,
    homeDir,
    npmCacheDir,
    stubBinDir,
    stubs,
  };
}

async function waitForSmokeServerReady(child, lockFile, timeoutMs, stderrChunks) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `serve exited before ready (code=${child.exitCode}, signal=${child.signalCode}): ${stderrChunks.join("").trim()}`,
      );
    }
    if (existsSync(lockFile)) {
      try {
        const lock = JSON.parse(readFileSync(lockFile, "utf8"));
        if (lock?.endpoint && lock?.token) {
          const response = await fetch(new URL("api/v1/health", lock.endpoint), {
            headers: { Authorization: `Bearer ${lock.token}` },
            signal: AbortSignal.timeout(2_000),
          });
          if (response.status === 200) {
            const health = await response.json();
            return { lock, health };
          }
        }
      } catch {
        // Server still binding or starting up.
      }
    }
    await delay(100);
  }
  throw new Error(`serve did not become healthy within ${timeoutMs}ms: ${stderrChunks.join("").trim()}`);
}

function collectRelativeFiles(dir, prefix) {
  if (!existsSync(dir)) return [];
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = `${prefix}/${entry.name}`;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectRelativeFiles(full, rel));
    } else if (entry.isFile()) {
      results.push(rel);
    }
  }
  return results;
}

function isAllZeroBlock(block) {
  for (let i = 0; i < block.length; i += 1) {
    if (block[i] !== 0) return false;
  }
  return true;
}

function readTarString(buffer, start, length) {
  let end = start;
  const max = start + length;
  while (end < max && buffer[end] !== 0) end += 1;
  return buffer.subarray(start, end).toString("utf8");
}

function parseTarOctal(buffer, start, length) {
  const raw = readTarString(buffer, start, length).trim();
  if (!raw) return 0;
  return Number.parseInt(raw, 8);
}

function parseTarSize(buffer, start, length) {
  // Base-256 extension for large files (high bit set on first byte).
  if ((buffer[start] & 0x80) !== 0) {
    let size = 0;
    for (let i = start + 1; i < start + length; i += 1) {
      size = size * 256 + buffer[i];
    }
    return size;
  }
  return parseTarOctal(buffer, start, length);
}

function parsePaxHeaders(text) {
  const headers = {};
  let cursor = 0;
  while (cursor < text.length) {
    const space = text.indexOf(" ", cursor);
    if (space === -1) break;
    const length = Number.parseInt(text.slice(cursor, space), 10);
    if (!Number.isInteger(length) || length <= 0) break;
    const record = text.slice(space + 1, cursor + length).replace(/\n$/, "");
    const eq = record.indexOf("=");
    if (eq !== -1) {
      headers[record.slice(0, eq)] = record.slice(eq + 1);
    }
    cursor += length;
  }
  return headers;
}

function sha256Buffer(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function deepEqualJson(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => deepEqualJson(item, b[index]));
  }
  const aKeys = Object.keys(a).sort();
  const bKeys = Object.keys(b).sort();
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key, index) => key === bKeys[index] && deepEqualJson(a[key], b[key]));
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseCliArgs(argv) {
  const options = {
    workspace: false,
    releaseDir: undefined,
    tarball: undefined,
    version: undefined,
    smokeServe: false,
    repoSync: true,
    jsonOut: undefined,
    surface: FROZEN_V1_324_0_SURFACE,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const [flag, inline] = arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
    const value = () => inline ?? argv[++i];
    if (flag === "--workspace") options.workspace = true;
    else if (flag === "--release-dir") options.releaseDir = value();
    else if (flag === "--tarball") options.tarball = value();
    else if (flag === "--version") options.version = value();
    else if (flag === "--smoke-serve") options.smokeServe = true;
    else if (flag === "--no-repo-sync") options.repoSync = false;
    else if (flag === "--json") options.jsonOut = value();
    else if (flag === "--core") options.surface = FLEET_CORE_SURFACE;
    else {
      throw new Error(
        `Unknown argument: ${arg}\nUsage: check-dist-package-surface.mjs (--workspace | --release-dir <dir> | --tarball <tgz>) [--version <ver>] [--smoke-serve] [--core] [--no-repo-sync] [--json <file|->]`,
      );
    }
  }
  const modes = [options.workspace, Boolean(options.releaseDir), Boolean(options.tarball)].filter(Boolean).length;
  if (modes === 0) options.workspace = true;
  if (modes > 1) {
    throw new Error("Specify only one of --workspace, --release-dir, or --tarball");
  }
  return options;
}

async function runCli() {
  const options = parseCliArgs(process.argv.slice(2));
  const repoRoot = options.repoSync ? REPO_ROOT : null;

  let report;
  if (options.workspace) {
    report = await checkWorkspacePackageSurface(REPO_ROOT);
  } else if (options.releaseDir) {
    report = await checkReleaseDirSurface(options.releaseDir, { expectedVersion: options.version, repoRoot, surface: options.surface });
  } else {
    report = await checkTarballSurface(options.tarball, { expectedVersion: options.version, repoRoot, surface: options.surface });
  }

  if (options.smokeServe && report.ok) {
    const tarballToSmoke = options.tarball
      ? path.resolve(options.tarball)
      : report.tarball?.path;
    const versionToSmoke = options.version ?? report.version ?? report.manifest?.version;
    if (!tarballToSmoke || !versionToSmoke) {
      report.ok = false;
      report.problems.push("--smoke-serve requires --tarball or --release-dir with a valid version");
    } else {
      try {
        report.smoke = await runTarballSmokeServe(tarballToSmoke, versionToSmoke, options.surface);
      } catch (error) {
        report.ok = false;
        report.problems.push(`smoke serve failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  if (options.jsonOut) {
    const serialized = `${JSON.stringify(report, null, 2)}\n`;
    if (options.jsonOut === "-") {
      process.stdout.write(serialized);
    } else {
      const target = path.resolve(options.jsonOut);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, serialized);
    }
  }

  const summary = formatSurfaceReportText(report);
  if (report.ok) {
    if (options.jsonOut !== "-") console.log(summary);
  } else {
    console.error(summary);
    process.exit(1);
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCli();
}
