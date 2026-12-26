import type { WorldActivityDefinition } from "./activity-contract.js";
import { createWorldActivityRegistry } from "./activity-registry.js";
import { landmarkRestActivity } from "./landmark-rest/index.js";
import { landmarkThoughtsActivity } from "./landmark-thoughts/index.js";
import { sunflowerHideSeekActivity } from "./sunflower-hide-seek/index.js";

/**
 * 「더 월드」 명소·광장 놀이 활동 등록부.
 *
 * 새 콘텐츠는 `client/activities/<id>/index.ts`에 자급자족 모듈을 만든 뒤
 * 아래 `WORLD_ACTIVITIES` 배열에 1줄만 추가한다.
 */
export const WORLD_ACTIVITIES: readonly WorldActivityDefinition[] = [
  landmarkRestActivity,
  sunflowerHideSeekActivity,
  landmarkThoughtsActivity,
];

export const WORLD_ACTIVITY_REGISTRY = createWorldActivityRegistry(WORLD_ACTIVITIES);
