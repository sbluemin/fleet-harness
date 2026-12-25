#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 릴리스 커밋을 만드는 잡과 설치본을 만드는 잡이 같은 방식으로 셸 버전을 적는다.
// 설치본은 릴리스 커밋보다 먼저 빌드되므로, 두 곳의 결과가 갈라지면 다른 버전이 게시된다.
const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../runtime/fleet-desktop/package.json");
const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error("Usage: node scripts/set-desktop-version.mjs <x.y.z>");

const raw = readFileSync(file, "utf8");
const updated = raw.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`);
if (JSON.parse(updated).version !== version) throw new Error(`Failed to set the version field in ${file}`);
if (updated !== raw) writeFileSync(file, updated);
console.log(`Desktop shell version: ${version}`);
