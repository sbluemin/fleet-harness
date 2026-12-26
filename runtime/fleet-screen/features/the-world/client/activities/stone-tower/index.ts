/**
 * 돌탑 쌓기 (Alpine Stone Tower) 활동 공개 진입점.
 */

import "./stone-tower.css";

import type {
  WorldActivityDefinition,
  WorldActivityEngineContext,
  WorldActivityEngineStage,
} from "../activity-contract.js";
import {
  STONE_TOWER_ACTIVITY_ID,
  STONE_TOWER_SPOT,
} from "./data.js";
import { StoneTowerActivityOverlay } from "./overlay.js";
import { createStoneTowerStage } from "./stage.js";

export * from "./data.js";
export * from "./audio.js";
export * from "./stage.js";
export * from "./overlay.js";

function createConnectedStoneTowerStage(ctx: WorldActivityEngineContext): WorldActivityEngineStage {
  const placement = ctx.getRegionPlacement("alpine");
  let lastRecords: Readonly<Record<string, number>> | null = ctx.getStorage().records;
  const stage = createStoneTowerStage({
    groundHeight: (lx, lz) => ctx.getGroundHeight(placement.x + lx, placement.z + lz),
    initialRecords: lastRecords,
    regionOffset: { x: placement.x, z: placement.z },
  });

  return {
    root: stage.root,
    culling: stage.culling,
    update(frame) {
      const currentRecords = ctx.getStorage().records;
      if (currentRecords !== lastRecords) {
        lastRecords = currentRecords;
        stage.syncRecords(currentRecords);
      }
      stage.update({
        dt: frame.dt,
        elapsed: frame.elapsed,
        night: frame.night,
        cameraX: frame.cameraX,
        cameraZ: frame.cameraZ,
        reducedMotion: ctx.isReducedMotion(),
      });
    },
    onCommand(command, payload) {
      stage.onCommand(command, payload);
    },
    dispose() {
      stage.dispose();
    },
  };
}

export const stoneTowerActivity: WorldActivityDefinition = {
  id: STONE_TOWER_ACTIVITY_ID,
  spots: [STONE_TOWER_SPOT],
  createStage: createConnectedStoneTowerStage,
  onInteract(_spot, ctx) {
    ctx.openOverlay();
  },
  Overlay: StoneTowerActivityOverlay,
};
