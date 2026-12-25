import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  CONSOLE_RELEASE_SCHEMA_VERSION,
  consoleReleaseTagForVersion,
  consoleTarballName,
  isExperimentConsoleVersion,
  isStableConsoleVersion,
  parseConsoleReleaseManifest,
} from "../runtime/fleet-protocol/release/index.ts";

// Console과 core 패키지가 함께 쓰는 릴리스 자산 만들기. 두 패키지는 같은 버전·태그로 같은 Release에 올라가고
// 파일 이름만 다르다(`FleetReleaseAssets`).

/** 트리가 선언한 버전만 게시한다. 다른 버전은 실험 prerelease(X.Y.Z-exp.N)로만 허용한다. */
export function resolveReleaseTag(version, pkg) {
  const tag = consoleReleaseTagForVersion(version);
  if (tag === null) throw new Error(`Unsupported Console release version: ${version} (expected X.Y.Z or X.Y.Z-exp.N)`);
  if (version !== pkg.version && !isExperimentConsoleVersion(version)) {
    throw new Error(`Version ${version} differs from ${pkg.name}@${pkg.version}; only an experimental X.Y.Z-exp.N may override the tree version.`);
  }
  return tag;
}

export function prepareFreshOutDir(out) {
  const outDir = path.resolve(out);
  if (existsSync(outDir) && readdirSync(outDir).length > 0) {
    throw new Error(`${outDir} is not empty; use a fresh directory so no stale asset is uploaded.`);
  }
  mkdirSync(outDir, { recursive: true });
  return outDir;
}

/** 타볼, 별칭, manifest, 체크섬을 쓰고 타볼 경로를 돌려준다. 만든 manifest는 업데이터와 같은 parser로 다시 확인한다. */
export function writeReleaseAssets({ outDir, assets, packed, version, tag, enginesNode }) {
  const tarballName = consoleTarballName(version, assets);
  const tarballPath = path.join(outDir, tarballName);
  renameOrCopy(packed, tarballPath);
  copyFileSync(tarballPath, path.join(outDir, assets.tarballAlias));

  const tarball = { name: tarballName, size: statSync(tarballPath).size, sha256: sha256(tarballPath) };
  const manifest = { schema: CONSOLE_RELEASE_SCHEMA_VERSION, package: assets.package, version, tag, tarball, engines: { node: enginesNode } };
  const parsed = parseConsoleReleaseManifest(manifest, { assets, ...(isStableConsoleVersion(version) ? {} : { tag }) });
  if (!parsed.ok) throw new Error(`Generated manifest is rejected by the release contract: ${parsed.reason}`);
  writeFileSync(path.join(outDir, assets.manifest), `${JSON.stringify(manifest, null, 2)}\n`);
  // GNU coreutils 형식(`<hex>␠␠<name>`)이라 `shasum -a 256 -c`와 `sha256sum -c`가 그대로 읽는다.
  const sums = [tarballName, assets.tarballAlias, assets.manifest].map((name) => `${sha256(path.join(outDir, name))}  ${name}`);
  writeFileSync(path.join(outDir, assets.checksums), `${sums.join("\n")}\n`);
  return tarballPath;
}

// pnpm이나 npm 스크립트 아래에서 실행되면 npm_config_*가 새어 들어와 pack·설치의 대상과 prefix를 바꾼다.
export function withoutNpmConfig(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !key.toLowerCase().startsWith("npm_config_")));
}

function renameOrCopy(from, to) {
  try {
    renameSync(from, to);
  } catch {
    copyFileSync(from, to);
  }
}

function sha256(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}
