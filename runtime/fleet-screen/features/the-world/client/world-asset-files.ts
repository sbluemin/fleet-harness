import type { WorldAssetList } from "@fleet-console/protocol/features/the-world/shared/world-assets";

// 빌드가 `assets/world/`의 목록으로 채운다(`scripts/world-assets.mjs`). 아래 값은 그 플러그인 없이 도는 곳의 빈 자리다.

export const WORLD_ASSET_LIST: WorldAssetList = { schema: 1, files: {} };
/** 파일을 앱에 함께 넣은 개발 빌드에서만 있는 경로별 주소. */
export const WORLD_ASSET_URLS: Readonly<Record<string, string>> | null = null;
