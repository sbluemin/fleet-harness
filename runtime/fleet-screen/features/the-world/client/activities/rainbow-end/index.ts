import {
  pickActivityText,
  type WorldActivityDefinition,
  type WorldActivityEngineContext,
  type WorldActivityEngineStage,
  type WorldActivityQueryContext,
  type WorldActivitySpot,
} from "../activity-contract.js";
import {
  getActiveRainbowSession,
  markRainbowReached,
  RAINBOW_ACTIVITY_ID,
  RAINBOW_RECORD_ID,
  RAINBOW_SPOT_ID,
  RAINBOW_SPOT_RADIUS,
  RAINBOW_TEXT,
  syncRainbowSession,
} from "./rainbow-logic.js";
import { createRainbowEndStage } from "./rainbow-stage.js";

const EMPTY_SPOTS: readonly WorldActivitySpot[] = [];

function getDynamicSpots(ctx: WorldActivityQueryContext): readonly WorldActivitySpot[] {
  const { session } = syncRainbowSession({
    weatherMode: ctx.weatherMode,
    previousWeatherMode: ctx.previousWeatherMode,
    weatherChangedAt: ctx.weatherChangedAt,
    rainbowActive: ctx.rainbowActive,
    currentRegionId: ctx.currentRegionId,
    playerX: ctx.playerX,
    playerZ: ctx.playerZ,
  });
  if (!session) return EMPTY_SPOTS;

  return [
    {
      id: RAINBOW_SPOT_ID,
      x: session.endX,
      z: session.endZ,
      radius: RAINBOW_SPOT_RADIUS,
      prompt: RAINBOW_TEXT.prompt,
      icon: "rainbow",
      tone: "amber",
      priority: "facility",
    },
  ];
}

function createStage(ctx: WorldActivityEngineContext): WorldActivityEngineStage {
  const stage = createRainbowEndStage({
    getGroundHeight: ctx.getGroundHeight,
    getWaterLevel: ctx.getWaterLevel,
    isWalkable: ctx.isWalkable,
    spawnBurst: ctx.spawnBurst,
    triggerPlayerEmote: ctx.triggerPlayerEmote,
    playSfx: ctx.playSfx,
    onRainbowAppeared: () => {
      ctx.pushToast(RAINBOW_TEXT.appearedToast);
    },
  });

  return {
    root: stage.group,
    update(frame) {
      stage.update(frame);
    },
    onCommand(command) {
      if (command === "celebrate") {
        stage.triggerCelebration();
      }
    },
    dispose() {
      stage.dispose();
    },
  };
}

export const rainbowEndActivity: WorldActivityDefinition = {
  id: RAINBOW_ACTIVITY_ID,
  getDynamicSpots,
  createStage,
  onInteract(_spot, ctx) {
    const session = getActiveRainbowSession();
    if (!session) return;
    if (session.reached) {
      ctx.playSfx("chime");
      ctx.pushToast(RAINBOW_TEXT.alreadyReached);
      return;
    }

    markRainbowReached();
    ctx.sendEngineCommand("celebrate");

    const prevCount = ctx.storage.getRecord(RAINBOW_RECORD_ID);
    void ctx.storage
      .mutate({
        recordOps: [{ id: RAINBOW_RECORD_ID, mode: "add", value: 1 }],
      })
      .then((res) => {
        if (!res.applied) return;
        const nextCount = prevCount + 1;
        const msg = nextCount <= 1 ? RAINBOW_TEXT.reachedFirst : RAINBOW_TEXT.reachedAgain(nextCount);
        ctx.pushToast(pickActivityText(msg, ctx.locale));
      });
  },
};
