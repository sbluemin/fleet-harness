import {
  type WorldActivityDefinition,
  type WorldActivityEngineContext,
  type WorldActivityEngineStage,
  type WorldActivityOverlayProps,
  type WorldActivityQueryContext,
  type WorldActivitySpot,
} from "../activity-contract.js";
import {
  getSnowmanRuntimeState,
  isSnowmanSpotVisible,
  SNOWMAN_ACTIVITY_ID,
  SNOWMAN_BUILT_RECORD_ID,
  SNOWMAN_PLAZA_SPOT,
  SNOWMAN_SPOT_ID,
  SNOWMAN_TEXT,
  startBuildingSnowman,
} from "./snowman-logic.js";
import { SnowmanOverlay } from "./snowman-overlay.js";
import { createSnowmanStage } from "./snowman-stage.js";

const EMPTY_SPOTS: readonly WorldActivitySpot[] = [];

const BUILD_SPOT: readonly WorldActivitySpot[] = [
  {
    id: `${SNOWMAN_SPOT_ID}-build`,
    x: SNOWMAN_PLAZA_SPOT.x,
    z: SNOWMAN_PLAZA_SPOT.z,
    radius: SNOWMAN_PLAZA_SPOT.radius,
    prompt: SNOWMAN_TEXT.buildPrompt,
    icon: "snow",
    tone: "cerulean",
    priority: "facility",
  },
];

const DECORATE_SPOT: readonly WorldActivitySpot[] = [
  {
    id: `${SNOWMAN_SPOT_ID}-decorate`,
    x: SNOWMAN_PLAZA_SPOT.x,
    z: SNOWMAN_PLAZA_SPOT.z,
    radius: SNOWMAN_PLAZA_SPOT.radius,
    prompt: SNOWMAN_TEXT.decoratePrompt,
    icon: "snow",
    tone: "cerulean",
    priority: "facility",
  },
];

const MELTING_SPOT: readonly WorldActivitySpot[] = [
  {
    id: `${SNOWMAN_SPOT_ID}-melting`,
    x: SNOWMAN_PLAZA_SPOT.x,
    z: SNOWMAN_PLAZA_SPOT.z,
    radius: SNOWMAN_PLAZA_SPOT.radius,
    prompt: SNOWMAN_TEXT.meltingPrompt,
    icon: "sun",
    tone: "amber",
    priority: "facility",
  },
];

function getDynamicSpots(ctx: WorldActivityQueryContext): readonly WorldActivitySpot[] {
  if (!isSnowmanSpotVisible(ctx.weatherMode)) return EMPTY_SPOTS;
  const phase = getSnowmanRuntimeState().phase;
  if (phase === "none") return BUILD_SPOT;
  if (phase === "melting") return MELTING_SPOT;
  return DECORATE_SPOT;
}

function createStage(ctx: WorldActivityEngineContext): WorldActivityEngineStage {
  const stage = createSnowmanStage({
    getGroundHeight: ctx.getGroundHeight,
    spawnBurst: ctx.spawnBurst,
    spawnTrailSparkle: ctx.spawnTrailSparkle,
    playSfx: ctx.playSfx,
    onMeltingStarted: () => {
      ctx.pushToast(SNOWMAN_TEXT.meltingToast);
    },
    onMeltingFinished: () => {
      ctx.pushToast(SNOWMAN_TEXT.meltedToast);
    },
  });

  return {
    root: stage.group,
    update(frame) {
      stage.update(frame);
    },
    onCommand(command, payload) {
      if (command === "build-burst") {
        stage.triggerBuildBurst();
      } else if (command === "decor-sparkle") {
        stage.triggerDecorSparkle(typeof payload === "number" ? payload : undefined);
      }
    },
    dispose() {
      stage.dispose();
    },
  };
}

function SnowmanActivityOverlay({ ctx, onClose }: WorldActivityOverlayProps) {
  return (
    <SnowmanOverlay
      locale={ctx.locale}
      storage={ctx.storage}
      onClose={onClose}
      onDecorated={(colorHex) => ctx.sendEngineCommand("decor-sparkle", colorHex)}
      onPlaySfx={ctx.playSfx}
      onToast={ctx.pushToast}
    />
  );
}

export const snowmanActivity: WorldActivityDefinition = {
  id: SNOWMAN_ACTIVITY_ID,
  getDynamicSpots,
  createStage,
  onInteract(_spot, ctx) {
    const phase = getSnowmanRuntimeState().phase;
    if (phase === "none") {
      if (ctx.weatherMode !== "snow") return;
      startBuildingSnowman();
      ctx.sendEngineCommand("build-burst");
      ctx.pushToast(SNOWMAN_TEXT.builtToast);
      void ctx.storage.mutate({
        recordOps: [{ id: SNOWMAN_BUILT_RECORD_ID, mode: "add", value: 1 }],
      });
    } else {
      ctx.playSfx("select");
    }
    ctx.openOverlay();
  },
  Overlay: SnowmanActivityOverlay,
};
