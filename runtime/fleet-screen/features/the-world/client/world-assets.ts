import {
  THE_WORLD_ASSETS_PATH,
  worldAssetFileName,
  type WorldAssetsFailure,
  type WorldAssetsStatus,
} from "@fleet-console/protocol/features/the-world/shared/world-assets";

import { WORLD_ASSET_LIST, WORLD_ASSET_URLS } from "./world-asset-files.js";

/**
 * 월드 장면에서만 쓰는 모델과 표면 그림(`fleet-screen/assets/world/`)의 주소.
 * 배포한 앱에는 파일이 없다. 들어갈 때 `ensureWorldAssets`가 이 컴퓨터의 콘솔에 받아 두고 거기서 읽는다.
 */

/** 파일을 받아 두는 콘솔. */
export interface WorldAssetHost {
  readonly request: (path: string, init: RequestInit) => Promise<Response>;
  readonly mediaUrl: (path: string) => string;
}

/** `outdated`는 받아 둘 콘솔이 이 화면보다 옛 버전인 경우다. */
export type WorldAssetsProblem = WorldAssetsFailure | "outdated" | "unknown";

export class WorldAssetsError extends Error {
  constructor(readonly problem: WorldAssetsProblem) {
    super(`world_assets_${problem}`);
  }
}

const POLL_MS = 300;

let host: WorldAssetHost | null = null;
let substitutes: Readonly<Record<string, string>> = {};

/** 받아 둘 콘솔이 정해진 뒤에 부른다. 월드 밖에서도 불러오는 모듈은 파일을 읽는 함수 안에서 부른다. */
export function worldAsset(path: string): string {
  if (WORLD_ASSET_URLS) {
    const url = WORLD_ASSET_URLS[path];
    if (!url) throw new Error(`Missing world asset: ${path}`);
    return url;
  }
  const file = WORLD_ASSET_LIST.files[path];
  const route = `${THE_WORLD_ASSETS_PATH}/${substitutes[path] ?? (file ? worldAssetFileName(path, file.hash) : path)}`;
  return host?.mediaUrl(route) ?? route;
}

/** `prefix`로 시작하는 파일 전부. 열쇠는 `prefix`를 뗀 이름이다. */
export function worldAssets(prefix: string): Readonly<Record<string, string>> {
  return Object.fromEntries(Object.keys(WORLD_ASSET_LIST.files)
    .filter((path) => path.startsWith(prefix))
    .map((path) => [path.slice(prefix.length), worldAsset(path)]));
}

/** 월드에 필요한 파일이 다 있게 한다. 받는 동안 `onProgress`를 부르고, 월드를 세울 수 없으면 던진다. */
export async function ensureWorldAssets(
  from: WorldAssetHost | null,
  onProgress: (doneBytes: number, totalBytes: number) => void,
): Promise<void> {
  if (WORLD_ASSET_URLS) return;
  if (!from) throw new WorldAssetsError("unknown");
  host = from;
  for (let retry = true; ; retry = false) {
    const response = await from.request(THE_WORLD_ASSETS_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ list: WORLD_ASSET_LIST, retry }),
    });
    if (response.status === 404) throw new WorldAssetsError("outdated");
    if (!response.ok) throw new WorldAssetsError("unknown");
    const status = await response.json() as WorldAssetsStatus;
    if (status.state === "failed") throw new WorldAssetsError(status.error);
    if (status.state !== "downloading") {
      substitutes = status.state === "stale" ? status.substitutes : {};
      return;
    }
    onProgress(status.doneBytes, status.totalBytes);
    await new Promise((resolve) => { setTimeout(resolve, POLL_MS); });
  }
}
