import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  isWorldAssetPath,
  parseWorldAssetList,
  WORLD_ASSET_LIST_SCHEMA,
  worldAssetFileName,
} from "../runtime/fleet-protocol/features/the-world/shared/world-assets.ts";

// 월드 장면에서만 쓰는 모델과 표면 그림(`runtime/fleet-screen/assets/world/`)을 읽는 한 곳.
// 화면 빌드(Vite 플러그인)와 월드 릴리스 스크립트가 같은 목록을 만든다.

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const WORLD_ASSETS_DIR = path.join(REPO_ROOT, "runtime/fleet-screen/assets/world");
/** 릴리스 빌드가 앱에 넣을 목록 파일. 없으면 개발 빌드라 파일을 앱에 함께 넣는다. */
export const WORLD_LIST_ENV = "FLEET_WORLD_LIST";

const LIST_MODULE = "/features/the-world/client/world-asset-files.ts";
const IGNORED = new Set(["README.md", ".DS_Store"]);

/** 경로 순서로 정렬한 `경로 → { hash, size }`. */
export function readWorldAssets(dir = WORLD_ASSETS_DIR) {
  if (!existsSync(dir)) return {};
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !IGNORED.has(entry.name))
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
  return Object.fromEntries(files.map((file) => {
    if (!isWorldAssetPath(file)) throw new Error(`assets/world/${file}: use lowercase names ending in .glb, .glb.gz, .webp or .jpg`);
    const bytes = readFileSync(path.join(dir, file));
    return [file, { hash: createHash("sha256").update(bytes).digest("hex"), size: bytes.length }];
  }));
}

/** 목록이 이 트리의 파일과 정확히 같은가. */
export function listMatchesAssets(list, assets) {
  const paths = Object.keys(assets);
  return paths.length === Object.keys(list.files).length && paths.every((file) => list.files[file]?.hash === assets[file].hash);
}

export function readReleasedList(file, assets) {
  const list = parseWorldAssetList(JSON.parse(readFileSync(file, "utf8")), { released: true });
  if (!list) throw new Error(`${file} is not a released World list`);
  if (!listMatchesAssets(list, assets)) throw new Error(`${file} does not describe ${path.relative(REPO_ROOT, WORLD_ASSETS_DIR)}`);
  return list;
}

/**
 * 화면의 `world-asset-files.ts`를 이 트리의 목록으로 채운다.
 *
 * - 개발 서버와 개발 빌드: 파일의 주소까지 적어 내려받지 않고 바로 읽는다.
 * - 릴리스 빌드(`FLEET_WORLD_LIST`)와 `bundle: false`: 목록만 넣는다.
 */
export function worldAssets({ bundle = true } = {}) {
  let config;
  let assets;
  return {
    name: "fleet-world-assets",
    configResolved(resolved) { config = resolved; },
    configureServer(server) {
      const refresh = (_event, file) => {
        if (!file.startsWith(WORLD_ASSETS_DIR)) return;
        assets = undefined;
        for (const module of server.moduleGraph.getModulesByFile(path.join(REPO_ROOT, "runtime/fleet-screen", LIST_MODULE)) ?? []) {
          server.moduleGraph.invalidateModule(module);
        }
        server.ws.send({ type: "full-reload" });
      };
      server.watcher.add(WORLD_ASSETS_DIR);
      server.watcher.on("all", refresh);
    },
    load(id) {
      if (!id.split("?")[0].replaceAll("\\", "/").endsWith(LIST_MODULE)) return null;
      assets ??= readWorldAssets();
      const released = process.env[WORLD_LIST_ENV];
      const list = released ? readReleasedList(released, assets) : { schema: WORLD_ASSET_LIST_SCHEMA, files: assets };
      let urls = null;
      if (bundle && !released) {
        urls = Object.fromEntries(Object.entries(assets).map(([file, { hash }]) => {
          const source = path.join(WORLD_ASSETS_DIR, file);
          if (config.command === "serve") return [file, `${config.base}@fs/${source.split(path.sep).join("/").replace(/^\//, "")}`];
          const fileName = `${config.build.assetsDir}/world/${worldAssetFileName(file, hash)}`;
          this.emitFile({ type: "asset", fileName, source: readFileSync(source) });
          return [file, `${config.base}${fileName}`];
        }));
      }
      return `export const WORLD_ASSET_LIST = ${JSON.stringify(list)};\nexport const WORLD_ASSET_URLS = ${JSON.stringify(urls)};\n`;
    },
    // 이름을 잘못 적으면 월드에서 모델이 조용히 빠진다. 주소를 묶던 때처럼 빌드에서 멈춘다.
    transform(code, id) {
      if (!id.includes("/features/the-world/client/") || !code.includes("worldAsset")) return null;
      assets ??= readWorldAssets();
      const names = Object.keys(assets);
      for (const [, all, name] of code.matchAll(/\bworldAsset(s?)\(\s*["']([^"']+)["']/gu)) {
        if (!(all ? names.some((file) => file.startsWith(name)) : assets[name])) this.error(`assets/world/${name} does not exist (${id})`);
      }
      return null;
    },
  };
}
