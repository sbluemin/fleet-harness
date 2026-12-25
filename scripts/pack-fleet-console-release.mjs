import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CONSOLE_PACKAGE_NAME, CONSOLE_RELEASE_ASSETS } from "../runtime/fleet-protocol/release/index.ts";
import {
  checkReleaseDirSurface,
  formatSurfaceReportText,
  runTarballSmokeServe,
} from "./check-dist-package-surface.mjs";
import { prepareFreshOutDir, resolveReleaseTag, withoutNpmConfig, writeReleaseAssets } from "./release-assets.mjs";

// GitHub Release에 올릴 Console 자산을 만든다. stable 릴리스(stable-release.yml의 console-assets)와
// 지휘관이 로컬에서 게시하는 실험 prerelease가 같은 경로를 쓴다 — 두 경로의 자산이 갈라지면
// 실험 e2e가 stable을 입증하지 못한다.
//
//   node scripts/pack-fleet-console-release.mjs --out <dir> [--version <semver>] [--smoke] [--skip-build] [--surface-json <file>]
//
// --skip-build는 방금 `pnpm install`의 postinstall이 같은 트리를 빌드한 CI에서만 쓴다.
// --version을 생략하면 package.json의 버전을 쓴다. 트리와 다른 버전은 실험 prerelease(X.Y.Z-exp.N)로만
// 허용한다 — stable 번호를 트리가 선언하지 않은 내용에 붙이지 않기 위해서다.
//
// 자산 이름·태그 규칙·manifest 스키마는 업데이터와 같은 @fleet-console/protocol/release를 읽는다
// (import가 없는 순수 TS라 Node 22 type stripping으로 바로 불러온다). 생성한 manifest도 그 parser에
// 다시 넣어 확인하므로, 생성기와 소비자가 어긋나면 게시 전에 여기서 멈춘다.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const PKG_DIR = path.join(REPO_ROOT, "runtime/fleet-console");
const PKG_PATH = path.join(PKG_DIR, "package.json");

await main(parseArgs(process.argv.slice(2)));

function parseArgs(argv) {
  const options = { out: undefined, version: undefined, smoke: false, skipBuild: false, surfaceJson: undefined };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    const [flag, inline] = arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
    const value = () => inline ?? argv[++index];
    if (flag === "--out") options.out = value();
    else if (flag === "--version") options.version = value();
    else if (flag === "--smoke") options.smoke = true;
    else if (flag === "--skip-build") options.skipBuild = true;
    else if (flag === "--surface-json") options.surfaceJson = value();
    else throw new Error(`Unknown argument: ${arg}\nUsage: pack-fleet-console-release.mjs --out <dir> [--version <semver>] [--smoke] [--skip-build] [--surface-json <file>]`);
  }
  if (!options.out) throw new Error("--out <dir> is required");
  return options;
}

async function main(options) {
  const original = readFileSync(PKG_PATH, "utf8");
  const pkg = JSON.parse(original);
  const version = options.version ?? pkg.version;
  if (pkg.name !== CONSOLE_PACKAGE_NAME) throw new Error(`${PKG_PATH} names ${pkg.name}, not ${CONSOLE_PACKAGE_NAME}`);
  const tag = resolveReleaseTag(version, pkg);
  const outDir = prepareFreshOutDir(options.out);

  if (!options.skipBuild) {
    execFileSync("pnpm", ["--filter", `${CONSOLE_PACKAGE_NAME}...`, "build"], {
      cwd: REPO_ROOT,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
  }

  const packDir = mkdtempSync(path.join(os.tmpdir(), "fleet-console-pack-"));
  let packed;
  try {
    // npm pack이 prepack/postpack으로 게시용 manifest를 만들고 되돌린다. 버전만 여기서 잠시 바꾼다.
    if (version !== pkg.version) writeFileSync(PKG_PATH, original.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`));
    const [result] = JSON.parse(execFileSync("npm", ["pack", "--json", "--pack-destination", packDir], { cwd: PKG_DIR, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], env: withoutNpmConfig(process.env) }));
    packed = path.join(packDir, result.filename);
  } finally {
    writeFileSync(PKG_PATH, original);
  }

  const tarballPath = writeReleaseAssets({ outDir, assets: CONSOLE_RELEASE_ASSETS, packed, version, tag, enginesNode: pkg.engines.node });
  rmSync(packDir, { recursive: true, force: true });

  // v1.324.0 고정 표면 대비 릴리스 자산 4종·타볼 엔트리·게시 manifest·3개 export/타입을 기계 대조한다.
  const surfaceReport = await checkReleaseDirSurface(outDir, { expectedVersion: version, repoRoot: REPO_ROOT });
  if (!surfaceReport.ok) {
    if (options.surfaceJson) writeSurfaceJson(options.surfaceJson, surfaceReport);
    throw new Error(formatSurfaceReportText(surfaceReport));
  }

  if (options.smoke) {
    surfaceReport.smoke = await runTarballSmokeServe(tarballPath, version);
    console.log(
      `Smoke install & serve OK: ${surfaceReport.smoke.reportedVersion} (port=${surfaceReport.smoke.port}, /console/=${surfaceReport.smoke.consoleHtmlStatus}, stop=${surfaceReport.smoke.exitOutcome}/${surfaceReport.smoke.stopReason})`,
    );
  }

  if (options.surfaceJson) {
    writeSurfaceJson(options.surfaceJson, surfaceReport);
  }

  console.log(formatSurfaceReportText(surfaceReport));
  console.log(`Console release assets for ${tag} in ${outDir}:`);
  for (const name of readdirSync(outDir).sort()) console.log(`  ${name}`);
}

function writeSurfaceJson(targetPath, report) {
  const resolved = path.resolve(targetPath);
  mkdirSync(path.dirname(resolved), { recursive: true });
  writeFileSync(resolved, `${JSON.stringify(report, null, 2)}\n`);
}
