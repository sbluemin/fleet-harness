import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  parseWorldAssetList,
  WORLD_ASSET_LIST_NAME,
  WORLD_ASSET_LIST_SCHEMA,
  worldAssetFileName,
  worldReleaseNumber,
} from "../runtime/fleet-protocol/features/the-world/shared/world-assets.ts";
import { listMatchesAssets, readWorldAssets, WORLD_ASSETS_DIR } from "./world-assets.mjs";

// 월드 릴리스(`world-v1`, `world-v2` …)를 올리고 읽는다. 앱은 여기 적힌 파일을 월드에 들어갈 때 내려받는다.
//
//   node scripts/world-release.mjs publish --repo <owner/name> --target <sha>
//     `assets/world/`가 마지막 월드 릴리스와 다르면 바뀐 파일과 전체 목록을 새 릴리스로 공개한다. 같으면 아무것도 하지 않는다.
//   node scripts/world-release.mjs list --repo <owner/name> --out <file>
//     이 트리와 똑같은 월드 릴리스의 목록을 받는다. 앱 빌드가 FLEET_WORLD_LIST로 읽는다.
//
// 옛 앱이 옛 릴리스의 파일을 읽으므로 공개한 월드 릴리스는 지우거나 고치지 않는다. 설치 전에도 돌도록 의존성이 없고,
// GitHub는 gh로만 부른다. 콘솔 업데이트가 `releases/latest`를 읽으므로 월드 릴리스는 latest가 될 수 없는 prerelease다.

const UPLOAD_BATCH = 40;

export function runWorldRelease(argv, { gh = runGh, dir = WORLD_ASSETS_DIR, log = console.log } = {}) {
  const [command, ...rest] = argv;
  const options = {};
  for (let index = 0; index < rest.length; index += 2) options[rest[index]] = rest[index + 1];
  const repo = options["--repo"];
  if (!repo) throw new Error("--repo <owner/name> is required");
  const assets = readWorldAssets(dir);
  if (Object.keys(assets).length === 0) throw new Error(`${dir} has no world assets`);
  const work = mkdtempSync(path.join(os.tmpdir(), "fleet-world-"));
  try {
    if (command === "publish") {
      if (!options["--target"]) throw new Error("--target <sha> is required");
      return publish({ gh, log, repo, assets, dir, work, target: options["--target"] });
    }
    if (command === "list") {
      if (!options["--out"]) throw new Error("--out <file> is required");
      return writeMatchingList({ gh, log, repo, assets, work, out: options["--out"] });
    }
    throw new Error("Usage: world-release.mjs publish|list --repo <owner/name> …");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** 번호가 큰 것부터. 공개하지 못하고 남은 초안도 들어 있다. */
function worldReleases(gh, repo) {
  const lines = gh(["api", `repos/${repo}/releases?per_page=100`, "--paginate", "-q", ".[] | [.tag_name, .draft, .id] | @json"]);
  return lines.split("\n").filter(Boolean).map((line) => JSON.parse(line))
    .map(([tag, draft, id]) => ({ tag, draft, id, number: worldReleaseNumber(tag) }))
    .filter(({ number }) => number !== null)
    .sort((a, b) => b.number - a.number);
}

function readList(gh, repo, tag, work) {
  const file = path.join(work, `${tag}.json`);
  gh(["release", "download", tag, "-R", repo, "--pattern", WORLD_ASSET_LIST_NAME, "--output", file]);
  const list = parseWorldAssetList(JSON.parse(readFileSync(file, "utf8")), { released: true });
  if (!list) throw new Error(`${tag} has an invalid ${WORLD_ASSET_LIST_NAME}`);
  return list;
}

function publish({ gh, log, repo, assets, dir, work, target }) {
  const releases = worldReleases(gh, repo);
  const latest = releases.find(({ draft }) => !draft);
  const previous = latest ? readList(gh, repo, latest.tag, work) : { files: {} };
  if (latest && listMatchesAssets(previous, assets)) {
    log(`assets/world is unchanged since ${latest.tag}. Skipping the World release.`);
    return { published: null };
  }

  const tag = `world-v${(latest?.number ?? 0) + 1}`;
  const uploaded = new Map(Object.entries(previous.files).map(([file, entry]) => [worldAssetFileName(file, entry.hash), entry.release]));
  const outDir = path.join(work, "assets");
  mkdirSync(outDir);
  const changed = new Set();
  const files = Object.fromEntries(Object.entries(assets).map(([file, { hash, size }]) => {
    const name = worldAssetFileName(file, hash);
    const release = uploaded.get(name) ?? tag;
    if (release === tag && !changed.has(name)) {
      changed.add(name);
      copyFileSync(path.join(dir, file), path.join(outDir, name));
    }
    return [file, { hash, size, release }];
  }));
  const list = { schema: WORLD_ASSET_LIST_SCHEMA, files };
  if (!parseWorldAssetList(list, { released: true })) throw new Error("The generated World list is rejected by its own contract");
  writeFileSync(path.join(outDir, WORLD_ASSET_LIST_NAME), `${JSON.stringify(list, null, 2)}\n`);
  log(`${tag}: ${changed.size} new or changed of ${Object.keys(assets).length} files`);

  // 앞선 실행이 공개 전에 멈춘 초안은 아무도 읽지 않았다. 파일이 섞이지 않게 버리고 다시 만든다.
  for (const draft of releases.filter((release) => release.draft)) gh(["api", "-X", "DELETE", `repos/${repo}/releases/${draft.id}`]);
  gh(["release", "create", tag, "-R", repo, "--draft", "--prerelease", "--latest=false", "--target", target, "--title", tag,
    "--notes", "Models and textures The World downloads when you enter it. Fleet installs do not need this release."]);
  const names = [...changed, WORLD_ASSET_LIST_NAME];
  for (let index = 0; index < names.length; index += UPLOAD_BATCH) {
    gh(["release", "upload", tag, "-R", repo, "--clobber", ...names.slice(index, index + UPLOAD_BATCH).map((name) => path.join(outDir, name))]);
  }
  gh(["release", "edit", tag, "-R", repo, "--draft=false", "--prerelease", "--latest=false"]);
  log(`Published ${tag}.`);
  return { published: tag };
}

function writeMatchingList({ gh, log, repo, assets, work, out }) {
  for (const { tag } of worldReleases(gh, repo).filter(({ draft }) => !draft)) {
    const list = readList(gh, repo, tag, work);
    if (!listMatchesAssets(list, assets)) continue;
    writeFileSync(out, `${JSON.stringify(list, null, 2)}\n`);
    log(`This tree matches ${tag}.`);
    return { tag };
  }
  throw new Error("No published World release matches assets/world. Publish it before building the apps that download it.");
}

function runGh(args) {
  return execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 64 * 1024 * 1024 });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) runWorldRelease(process.argv.slice(2));
