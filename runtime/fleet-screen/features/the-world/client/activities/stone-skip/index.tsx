import type { WorldActivityDefinition } from "../activity-contract.js";
import {
  STONE_SKIP_COPY,
  STONE_SKIP_LOCAL_X,
  STONE_SKIP_LOCAL_Z,
  STONE_SKIP_REGION_ID,
  STONE_SKIP_SPOT_RADIUS,
} from "./stone-skip-copy.js";
import { StoneSkipOverlay } from "./stone-skip-overlay.js";
import { createStoneSkipStage } from "./stone-skip-stage.js";

/**
 * 12 물수제비 활동 정의 (반딧불 습지 동쪽 나무다리 남측 자갈 물가).
 */
export const stoneSkipActivity: WorldActivityDefinition = {
  id: "stone-skip",
  spots: [
    {
      id: "wetland-pebble-shore",
      regionId: STONE_SKIP_REGION_ID,
      lx: STONE_SKIP_LOCAL_X,
      lz: STONE_SKIP_LOCAL_Z,
      radius: STONE_SKIP_SPOT_RADIUS,
      prompt: STONE_SKIP_COPY.spotPrompt,
      icon: "sparkle",
      tone: "teal",
      priority: "facility",
    },
  ],
  createStage: createStoneSkipStage,
  onInteract(_spot, ctx) {
    ctx.playSfx("select");
    ctx.openOverlay();
  },
  Overlay: StoneSkipOverlay,
};
