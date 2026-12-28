/**
 * 단풍 널뛰기(`maple-seesaw`). 함께 산책하기로 데려온 사령관과 마주 서서 번갈아 뛴다.
 * 규칙은 `seesaw-sim`, 자리와 카메라는 `seesaw-run`, 보이는 것은 `seesaw-stage`가 맡는다.
 */

import type { WorldActivityDefinition } from "../activity-contract.js";
import { runGoal, SEESAW_COPY, SEESAW_TIER_SPECS } from "./seesaw-copy.js";
import { ORIGIN, toWorld } from "./seesaw-place.js";
import { createSeesawRuns, SEESAW_COMPANIONS, type SeesawHost } from "./seesaw-run.js";
import { createSeesawStage } from "./seesaw-stage.js";

let runs: ReturnType<typeof createSeesawRuns> | null = null;

export const mapleSeesawActivity: WorldActivityDefinition = {
  id: "maple-seesaw",
  companions: SEESAW_COMPANIONS,
  spots: [{
    id: "maple-seesaw:board",
    ...toWorld(0, 2.4),
    radius: 4.6,
    prompt: SEESAW_COPY.prompt,
    icon: "leaf",
    tone: "amber",
    priority: "facility",
  }],
  challenge: {
    name: SEESAW_COPY.title,
    icon: "leaf",
    controls: SEESAW_COPY.controls,
    tiers: SEESAW_TIER_SPECS,
    start(tier, ctx) {
      const host: SeesawHost = {
        progress(sim) {
          const { spec } = sim;
          ctx.challenge.progress({
            ...(spec.trickGoal ? { goal: runGoal(spec, sim.tricks) } : {}),
            count: { value: sim.caught, max: spec.lanternGoal, label: SEESAW_COPY.lanterns },
            lives: { left: sim.hearts, max: spec.hearts },
            ...(tier < 3 ? { perfect: sim.flawless } : {}),
          });
        },
        finish(result) {
          ctx.challenge.finish({
            success: result.success,
            perfect: tier < 3 && result.perfect,
            stats: [
              { label: SEESAW_COPY.lanterns, value: `${result.lanterns}` },
              result.tier > 1
                ? { label: SEESAW_COPY.tricks, value: `${result.tricks}` }
                : { label: SEESAW_COPY.flow, value: `${Math.floor(result.bestFlow)}` },
              { label: SEESAW_COPY.height, value: `${Math.round(result.topHeight)}m` },
            ],
          });
        },
        abandon: () => ctx.challenge.cancel(),
      };
      return runs?.start(tier, { x: ctx.playerX, z: ctx.playerZ }, host) ?? false;
    },
    stop: () => runs?.stop(),
  },
  createStage(ctx) {
    const stage = createSeesawStage(ctx);
    const own = createSeesawRuns(ctx, stage);
    runs = own;
    return {
      root: stage.root,
      culling: { x: ORIGIN.x, z: ORIGIN.z, showDistance: 150 },
      update: stage.update,
      onCommand(command) {
        if (command === "world-leave") own.stop();
      },
      dispose() {
        own.stop();
        if (runs === own) runs = null;
        stage.dispose();
      },
    };
  },
  onInteract(_spot, ctx) {
    ctx.challenge.open();
  },
};
