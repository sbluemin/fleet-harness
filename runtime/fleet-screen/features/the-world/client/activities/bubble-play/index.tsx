import type { WorldActivityDefinition } from "../activity-contract.js";
import {
  BUBBLE_PLAY_COPY,
  BUBBLE_PLAY_LOCAL_X,
  BUBBLE_PLAY_LOCAL_Z,
  BUBBLE_PLAY_REGION_ID,
  BUBBLE_PLAY_SPOT_RADIUS,
} from "./bubble-play-copy.js";
import { BubblePlayOverlay } from "./bubble-play-overlay.js";
import { createBubblePlayStage } from "./bubble-play-stage.js";

/**
 * 9 비눗방울 활동 정의 (해바라기 농장 헛간 오른쪽 앞 평지 마당).
 */
export const bubblePlayActivity: WorldActivityDefinition = {
  id: "bubble-play",
  spots: [
    {
      id: "sunflower-bubble-stand",
      regionId: BUBBLE_PLAY_REGION_ID,
      lx: BUBBLE_PLAY_LOCAL_X,
      lz: BUBBLE_PLAY_LOCAL_Z,
      radius: BUBBLE_PLAY_SPOT_RADIUS,
      prompt: BUBBLE_PLAY_COPY.spotPrompt,
      icon: "sparkle",
      tone: "cerulean",
      priority: "facility",
    },
  ],
  createStage: createBubblePlayStage,
  onInteract(_spot, ctx) {
    ctx.playSfx("select");
    ctx.openOverlay();
  },
  Overlay: BubblePlayOverlay,
};
