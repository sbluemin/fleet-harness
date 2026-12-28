import type { WorldActivityDefinition } from "../activity-contract.js";
import { JETTY, local } from "../../engine/regions/wetland/marsh-layout.js";
import { DRAGONBOAT_COPY as copy } from "./copy.js";
import { CREW_NEED } from "./course.js";
import { createDragonboatStage, startDragonboat, stopDragonboat } from "./stage.js";

/**
 * 연꽃 용선 경주 (`wetland-dragonboat`).
 *
 * 함께 산책하기로 데려온 사령관이 노를 젓고, 제독이 북과 방향을 맡는다.
 * 습지 북쪽 나루에서 떠나 호수를 두 바퀴 돌아 결승 연꽃문을 가장 먼저 지나면 성공이다.
 */
export const wetlandDragonboatActivity: WorldActivityDefinition = {
  id: "wetland-dragonboat",
  companions: CREW_NEED,
  challenge: {
    name: copy.name,
    icon: "flag",
    controls: copy.controls,
    tiers: [
      { goal: copy.goal1, perfect: copy.perfect },
      { goal: copy.goal2, perfect: copy.perfect },
      { goal: copy.goal3, atmosphere: { time: "night", weather: "clear", fog: 0.35 } },
    ],
    start: (tier) => startDragonboat(tier),
    stop: stopDragonboat,
  },
  spots: [
    {
      id: "wetland-dragonboat-jetty",
      regionId: "wetland",
      lx: local(JETTY.u, JETTY.end + 2.2).x,
      lz: local(JETTY.u, JETTY.end + 2.2).z,
      radius: 2.7,
      prompt: copy.prompt,
      icon: "flag",
      tone: "teal",
      priority: "facility",
    },
  ],
  createStage: createDragonboatStage,
  onInteract(_spot, ctx) {
    ctx.challenge.open();
  },
};
