import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { CONSOLE_PACKAGE_NAME, FLEET_CORE_RELEASE_ASSETS } from "../runtime/fleet-protocol/release/index.ts";
import { FLEET_CORE_SURFACE, checkReleaseDirSurface, formatSurfaceReportText, runTarballSmokeServe } from "./check-dist-package-surface.mjs";
import { createPublishedFleetCoreManifest } from "./pack-fleet-console-manifest.mjs";
import { prepareFreshOutDir, resolveReleaseTag, withoutNpmConfig, writeReleaseAssets } from "./release-assets.mjs";

// 화면 없는 서버 패키지(@dotobokuri/fleet-core)의 릴리스 자산을 만든다. Console 패키지와 같은 core 빌드를 담고
// `dist/client`를 뺀다. Console 쪽 파일은 읽기만 하므로 어느 쪽을 먼저 만들어도 서로의 산출물이 바뀌지 않는다.
//
//   node scripts/pack-fleet-core-release.mjs --out <dir> [--version <semver>] [--smoke] [--skip-build]

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CORE_DIR = path.join(REPO_ROOT, "runtime/fleet-core");

const { values: options } = parseArgs({ options: {
  out: { type: "string" }, version: { type: "string" }, smoke: { type: "boolean", default: false }, "skip-build": { type: "boolean", default: false },
} });
if (!options.out) throw new Error("--out <dir> is required");

const consolePkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "runtime/fleet-console/package.json"), "utf8"));
const version = options.version ?? consolePkg.version;
const tag = resolveReleaseTag(version, consolePkg);
const outDir = prepareFreshOutDir(options.out);
if (!options["skip-build"]) {
  execFileSync("pnpm", ["--filter", `${CONSOLE_PACKAGE_NAME}...`, "build"], { cwd: REPO_ROOT, stdio: "inherit", shell: process.platform === "win32" });
}

const staging = mkdtempSync(path.join(os.tmpdir(), "fleet-core-pack-"));
let tarballPath;
try {
  const packageDir = path.join(staging, "package");
  cpSync(path.join(CORE_DIR, "dist"), path.join(packageDir, "dist"), { recursive: true });
  cpSync(path.join(CORE_DIR, "README.md"), path.join(packageDir, "README.md"));
  const manifest = { ...createPublishedFleetCoreManifest(consolePkg), version };
  writeFileSync(path.join(packageDir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const [result] = JSON.parse(execFileSync("npm", ["pack", "--json", "--pack-destination", staging], { cwd: packageDir, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], env: withoutNpmConfig(process.env), shell: process.platform === "win32" }));
  const packed = path.join(staging, result.filename);
  if (!existsSync(packed)) throw new Error(`npm pack wrote no ${result.filename}`);
  tarballPath = writeReleaseAssets({ outDir, assets: FLEET_CORE_RELEASE_ASSETS, packed, version, tag, enginesNode: manifest.engines.node });
} finally {
  rmSync(staging, { recursive: true, force: true });
}

const report = await checkReleaseDirSurface(outDir, { expectedVersion: version, repoRoot: REPO_ROOT, surface: FLEET_CORE_SURFACE });
if (report.ok && options.smoke) report.smoke = await runTarballSmokeServe(tarballPath, version, FLEET_CORE_SURFACE);
if (!report.ok) throw new Error(formatSurfaceReportText(report));
console.log(formatSurfaceReportText(report));
console.log(`Fleet core release assets for ${tag} in ${outDir}:`);
for (const name of readdirSync(outDir).sort()) console.log(`  ${name}`);
