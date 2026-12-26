import type { WorldActivityDefinition } from "../activity-contract.js";
import { BOAT_COPY } from "./boat-copy.js";
import {
  BOAT_BOARD_LOCAL,
  BOAT_BOARD_RADIUS,
  WETLAND_BOAT_ACTIVITY_ID,
  WETLAND_BOAT_RIDE_ID,
  WETLAND_BOAT_SPOT_ID,
} from "./boat-navigation.js";
import { createWetlandBoatStage } from "./boat-stage.js";

/**
 * 습지 나룻배 활동 (`wetland-boat`).
 *
 * 반딧불 습지 부두 끝 서쪽 모서리(`u=18.2, v=21.5`, 반경 1.55m)에서 나룻배에 타고
 * 호수 위를 천천히 떠다니며, `Space`로 뱃머리 초롱불을 흔들어 반딧불을 모은다.
 */
export const wetlandBoatActivity: WorldActivityDefinition = {
  id: WETLAND_BOAT_ACTIVITY_ID,
  spots: [
    {
      id: WETLAND_BOAT_SPOT_ID,
      regionId: "wetland",
      lx: BOAT_BOARD_LOCAL.x,
      lz: BOAT_BOARD_LOCAL.z,
      radius: BOAT_BOARD_RADIUS,
      prompt: BOAT_COPY.boardPrompt,
      icon: "compass",
      tone: "teal",
      priority: "facility",
    },
  ],
  createStage: createWetlandBoatStage,
  onInteract(_spot, ctx) {
    if (ctx.activeRideId === WETLAND_BOAT_RIDE_ID) {
      ctx.stopRide();
      return;
    }
    ctx.sendEngineCommand("board");
  },
};
