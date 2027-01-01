import type { WorldActivityDefinition } from "./activity-contract.js";
import { createWorldActivityRegistry } from "./activity-registry.js";
import { alpineSledActivity } from "./alpine-sled/index.js";
import { angelRingsActivity, devilRingsActivity } from "./angel-rings/index.js";
import { bathSaltsActivity } from "./bath-salts/index.js";
import { animalFriends } from "./village/friends.js";
import { villageDecor } from "./village/decor.js";
import { villageRelay } from "./village/relay.js";
import "./village/fair.css";
import { bubblePlayActivity } from "./bubble-play/index.js";
import { canyonEchoActivity } from "./canyon-echo/index.js";
import { canyonGlideActivity } from "./canyon-glide/index.js";
import { constellationActivity } from "./constellation/index.js";
import { festivalActivity } from "./festival/index.js";
import { deepSeaActivity } from "./deep-sea/index.js";
import { forestSwingActivity } from "./forest-swing/index.js";
import { galleryAt } from "./gallery/index.js";
import { NAVAL_BASE_ENABLED } from "../engine/regions/naval-base/layout.js";
import { GALLERY_SITE } from "./gallery/site.js";
import { harborSurfActivity } from "./harbor-surf/index.js";
import { landmarkThoughtsActivity } from "./landmark-thoughts/index.js";
import { mapleSeesawActivity } from "./maple-seesaw/index.js";
import { mushroomCodexActivity } from "./mushroom-codex/index.js";
import { navalSaluteActivity } from "./naval-salute/index.js";
import { onsenBathActivity } from "./onsen-bath/index.js";
import { rainbowEndActivity } from "./rainbow-end/index.js";
import { scenicSeatActivity } from "./scenic-seat/index.js";
import { seasonGatheringActivities } from "./season-gathering/index.js";
import { shellSnackShareActivity } from "./shell-snack-share/index.js";
import { snowmanActivity } from "./snowman/index.js";
import { soundBottlesActivity } from "./sound-bottles/index.js";
import { starTrailActivity } from "./star-trail/index.js";
import { steleStoryActivity } from "./stele-story/index.js";
import { stoneSkipActivity } from "./stone-skip/index.js";
import { stoneTowerActivity } from "./stone-tower/index.js";
import { sunflowerBalloonActivity } from "./sunflower-balloon/index.js";
import { sunflowerHideSeekActivity } from "./sunflower-hide-seek/index.js";
import { wetlandBoatActivity } from "./wetland-boat/index.js";
import { wetlandDragonboatActivity } from "./wetland-dragonboat/index.js";

/**
 * 「더 월드」 명소·광장 놀이 활동 등록부.
 *
 * 새 콘텐츠는 `client/activities/<id>/index.ts`에 자급자족 모듈을 만든 뒤
 * 아래 `WORLD_ACTIVITIES` 배열에 1줄만 추가한다.
 */
export const WORLD_ACTIVITIES: readonly WorldActivityDefinition[] = [
  scenicSeatActivity,
  festivalActivity,
  ...seasonGatheringActivities,
  onsenBathActivity,
  shellSnackShareActivity,
  wetlandBoatActivity,
  wetlandDragonboatActivity,
  steleStoryActivity,
  starTrailActivity,
  canyonEchoActivity,
  canyonGlideActivity,
  angelRingsActivity,
  devilRingsActivity,
  stoneTowerActivity,
  alpineSledActivity,
  harborSurfActivity,
  ...(NAVAL_BASE_ENABLED ? [deepSeaActivity] : []),
  mushroomCodexActivity,
  bathSaltsActivity,
  soundBottlesActivity,
  sunflowerHideSeekActivity,
  landmarkThoughtsActivity,
  rainbowEndActivity,
  snowmanActivity,
  constellationActivity,
  ...(NAVAL_BASE_ENABLED ? [galleryAt(GALLERY_SITE), navalSaluteActivity] : []),
  animalFriends,
  villageDecor,
  villageRelay,
  bubblePlayActivity,
  sunflowerBalloonActivity,
  stoneSkipActivity,
  mapleSeesawActivity,
  forestSwingActivity,
];

export const WORLD_ACTIVITY_REGISTRY = createWorldActivityRegistry(WORLD_ACTIVITIES);
