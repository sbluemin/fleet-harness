import { point } from "../../engine/regions/sunflower/farm-layout.js";
import type { WorldActivityDefinition } from "../activity-contract.js";
import { COPY, TIERS } from "./balloon-copy.js";
import { LAUNCH, SUNFLOWER_BALLOON_ID } from "./balloon-course.js";
import { balloonHandle, COMPANIONS, createBalloonStage } from "./balloon-stage.js";

/**
 * 해바라기 농장 열기구 비행. 산책으로 데려온 사령관이 불을, 제독이 줄과 방향을 맡는다.
 * 높이마다 다른 바람을 골라 타며 별등을 모으고 과녁에 내려앉는다.
 */
const spot = point(LAUNCH.u - 3.2, LAUNCH.v - 0.6);

export const sunflowerBalloonActivity: WorldActivityDefinition = {
  id: SUNFLOWER_BALLOON_ID,
  companions: COMPANIONS,
  challenge: {
    name: COPY.title,
    icon: "sun",
    controls: COPY.controls,
    tiers: TIERS,
    start: tier => balloonHandle.start?.(tier) ?? false,
    stop: () => balloonHandle.stop?.(),
  },
  spots: [{
    id: "sunflower-balloon-deck",
    regionId: "sunflower",
    lx: spot.x,
    lz: spot.z,
    radius: 3.4,
    prompt: COPY.prompt,
    icon: "sun",
    tone: "amber",
    priority: "facility",
  }],
  createStage: createBalloonStage,
  onInteract: (_, ctx) => ctx.challenge.open(),
};
