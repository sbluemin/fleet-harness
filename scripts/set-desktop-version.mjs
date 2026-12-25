#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 릴리스 커밋을 만드는 잡과 설치본을 만드는 잡이 같은 방식으로 셸 버전을 적는다.
// 설치본은 릴리스 커밋보다 먼저 빌드되므로, 두 곳의 결과가 갈라지면 다른 버전이 게시된다.
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const DESKTOP_PACKAGE_PATHS = [
  path.resolve(scriptDir, "../runtime/fleet-desktop/package.json"),
  path.resolve(scriptDir, "../runtime/fleet-desktop-newer/package.json"),
];

export function setDesktopVersion(version, files = DESKTOP_PACKAGE_PATHS) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
    throw new Error("Usage: node scripts/set-desktop-version.mjs <x.y.z>");
  }
  for (const file of files) {
    const raw = readFileSync(file, "utf8");
    const updated = raw.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`);
    if (JSON.parse(updated).version !== version) {
      throw new Error(`Failed to set the version field in ${file}`);
    }
    if (updated !== raw) writeFileSync(file, updated);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const version = process.argv[2];
  setDesktopVersion(version);
  console.log(`Desktop shell version: ${version}`);
}
