#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const packageRoot = path.resolve(scriptDir, "..");
export const DEFAULT_CONSOLE_DIST_DIR = path.join(packageRoot, "dist", "console");

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

function walkRelativeFiles(rootDir, prefix = "", results = []) {
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(rootDir, entry.name);
    const st = lstatSync(abs);
    if (st.isSymbolicLink()) {
      throw new Error(`Symbolic link is forbidden in embedded console assets: ${rel}`);
    }
    if (st.isDirectory()) {
      walkRelativeFiles(abs, rel, results);
    } else if (st.isFile()) {
      results.push(rel);
    }
  }
  return results;
}

/**
 * Validate `runtime/fleet-mobile/dist/console` against Spec §7 (`manifest.json`, byte size,
 * SHA-256, no unlisted files, no `.map` sourcemaps, no symlinks) and stage a clean copy into
 * `<destinationDir>` (typically `<App>.app/console`).
 *
 * Mirrors Android's `stageEmbeddedConsoleAssets` Gradle task rule-for-rule.
 */
export function stageConsoleAssets({
  sourceDir = DEFAULT_CONSOLE_DIST_DIR,
  destinationDir,
}) {
  if (!destinationDir || typeof destinationDir !== "string") {
    throw new Error("Missing destinationDir for staging embedded Fleet Console assets.");
  }

  const resolvedSource = path.resolve(sourceDir);
  if (!existsSync(resolvedSource) || !lstatSync(resolvedSource).isDirectory()) {
    throw new Error(
      `Missing built mobile web assets at ${resolvedSource}. Run 'pnpm --dir runtime/fleet-mobile web:build' first.`,
    );
  }

  const manifestPath = path.join(resolvedSource, "manifest.json");
  if (!existsSync(manifestPath) || !lstatSync(manifestPath).isFile()) {
    throw new Error(`Missing mobile web asset manifest at ${manifestPath}.`);
  }

  const manifestBytes = readFileSync(manifestPath);
  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8"));
  } catch (error) {
    throw new Error(`Invalid JSON in ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (
    !manifest ||
    typeof manifest !== "object" ||
    Array.isArray(manifest) ||
    manifest.version !== 1 ||
    typeof manifest.entry !== "string" ||
    manifest.entry.length === 0
  ) {
    throw new Error(`Invalid manifest header in ${manifestPath} (expected version=1 and non-empty entry).`);
  }
  if (typeof manifest.commit !== "string" || manifest.commit.length === 0) {
    throw new Error(`Missing commit field in ${manifestPath}.`);
  }
  if (
    !manifest.files ||
    typeof manifest.files !== "object" ||
    Array.isArray(manifest.files) ||
    Object.keys(manifest.files).length === 0
  ) {
    throw new Error(`Manifest files map is missing or empty in ${manifestPath}.`);
  }
  if (!Object.prototype.hasOwnProperty.call(manifest.files, manifest.entry)) {
    throw new Error(`Manifest entry '${manifest.entry}' is not listed in files.`);
  }

  // Collect every actual file under dist/console (excluding manifest.json) and reject sourcemaps / symlinks.
  const actualFiles = new Set();
  for (const rel of walkRelativeFiles(resolvedSource)) {
    if (rel === "manifest.json") continue;
    if (rel.toLowerCase().endsWith(".map")) {
      throw new Error(`Sourcemap file is forbidden in embedded console assets: ${rel}`);
    }
    actualFiles.add(rel);
  }

  const verifiedFiles = new Map();
  for (const [relPath, meta] of Object.entries(manifest.files)) {
    if (
      relPath.length === 0 ||
      relPath.startsWith("/") ||
      relPath.includes("..") ||
      relPath.includes("\\")
    ) {
      throw new Error(`Invalid relative asset path in manifest: ${relPath}`);
    }
    if (relPath.toLowerCase().endsWith(".map")) {
      throw new Error(`Sourcemap path is forbidden in manifest: ${relPath}`);
    }
    if (
      !meta ||
      typeof meta !== "object" ||
      Array.isArray(meta) ||
      typeof meta.mime !== "string" ||
      meta.mime.trim().length === 0 ||
      !Number.isInteger(meta.size) ||
      meta.size < 0 ||
      typeof meta.sha256 !== "string" ||
      !SHA256_HEX_RE.test(meta.sha256.toLowerCase())
    ) {
      throw new Error(`Invalid metadata for '${relPath}' in ${manifestPath}.`);
    }

    const filePath = path.join(resolvedSource, relPath);
    if (!existsSync(filePath)) {
      throw new Error(`Manifest lists '${relPath}' but file is missing in ${resolvedSource}.`);
    }
    const st = lstatSync(filePath);
    if (!st.isFile() || st.isSymbolicLink()) {
      throw new Error(`Manifest entry '${relPath}' must be a regular file in ${resolvedSource}.`);
    }
    const bytes = readFileSync(filePath);
    if (bytes.byteLength !== meta.size) {
      throw new Error(
        `Asset size mismatch for '${relPath}': expected ${meta.size}, got ${bytes.byteLength}.`,
      );
    }
    const digest = createHash("sha256").update(bytes).digest("hex");
    const expectedSha = meta.sha256.toLowerCase();
    if (digest !== expectedSha) {
      throw new Error(
        `Asset SHA-256 mismatch for '${relPath}': expected ${expectedSha}, got ${digest}.`,
      );
    }
    verifiedFiles.set(relPath, bytes);
  }

  const unlisted = [...actualFiles].filter((rel) => !verifiedFiles.has(rel)).sort();
  if (unlisted.length > 0) {
    throw new Error(`Unlisted files present in ${resolvedSource}: ${unlisted.join(", ")}`);
  }

  const resolvedDest = path.resolve(destinationDir);
  rmSync(resolvedDest, { recursive: true, force: true });
  mkdirSync(resolvedDest, { recursive: true });
  writeFileSync(path.join(resolvedDest, "manifest.json"), manifestBytes);

  for (const [relPath, bytes] of verifiedFiles.entries()) {
    const outPath = path.join(resolvedDest, relPath);
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, bytes);
  }

  return {
    commit: manifest.commit,
    entry: manifest.entry,
    fileCount: verifiedFiles.size,
    destinationDir: resolvedDest,
  };
}

function resolveDestinationsFromEnv(env = process.env) {
  const resourcesFolder = env.UNLOCALIZED_RESOURCES_FOLDER_PATH;
  const targetBuildDir = env.TARGET_BUILD_DIR;
  if (!targetBuildDir || !resourcesFolder) {
    throw new Error(
      "TARGET_BUILD_DIR and UNLOCALIZED_RESOURCES_FOLDER_PATH must be set (or pass --dest <dir>).",
    );
  }
  const destinations = [path.resolve(targetBuildDir, resourcesFolder, "console")];
  if (env.ACTION === "install" && env.SKIP_INSTALL === "NO" && env.INSTALL_DIR) {
    const installDest = path.resolve(env.INSTALL_DIR, resourcesFolder, "console");
    if (!destinations.includes(installDest)) {
      destinations.push(installDest);
    }
  }
  return destinations;
}

function parseCliArgs(argv) {
  let sourceDir = DEFAULT_CONSOLE_DIST_DIR;
  let destDir = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--source" && argv[i + 1]) {
      sourceDir = argv[i + 1];
      i += 1;
    } else if (arg === "--dest" && argv[i + 1]) {
      destDir = argv[i + 1];
      i += 1;
    }
  }
  return { sourceDir, destDir };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  try {
    const { sourceDir, destDir } = parseCliArgs(process.argv.slice(2));
    const destinations = destDir ? [path.resolve(destDir)] : resolveDestinationsFromEnv(process.env);
    for (const destinationDir of destinations) {
      const summary = stageConsoleAssets({ sourceDir, destinationDir });
      console.log(
        `Staged ${summary.fileCount} embedded Fleet Console assets (commit ${summary.commit}) into ${summary.destinationDir}`,
      );
    }
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
