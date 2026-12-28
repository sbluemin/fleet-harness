import { Group } from "three";
import type { RegionStage, RegionStageContext } from "../region-contract.js";
import { farmBuildings } from "./farm-buildings.js";
import { farmProps } from "./farm-ground.js";
import { FACING, point } from "./farm-layout.js";
import { createDistantField, createFields } from "./sunflowers.js";

function elevation(ctx: RegionStageContext) {
  return (u: number, v: number): number => {
    const { x, z } = point(u, v);
    return ctx.groundHeight(x, z);
  };
}

// The stage runner updates the near stage first, once shader compilation is
// complete. Keep the silhouette until that frame even on a direct teleport.
const drawnAt = new WeakMap<RegionStageContext, number>();

export function createFar(ctx: RegionStageContext): RegionStage {
  const silhouette = new Group();
  // The same flowers stand in both stages, so the field no longer changes shape on approach.
  silhouette.add(farmBuildings(ctx, elevation(ctx), true).root, createDistantField(ctx));
  const root = new Group();
  root.add(silhouette);
  root.rotation.y = FACING;
  return {
    root,
    update({ elapsed }) {
      silhouette.visible = drawnAt.get(ctx) !== elapsed;
    },
  };
}

export function createNear(ctx: RegionStageContext): RegionStage {
  const y = elevation(ctx);
  const { root: buildings, rotor } = farmBuildings(ctx, y, false);
  const fields = createFields(ctx);
  const root = new Group();
  root.rotation.y = FACING;
  root.add(buildings, farmProps(ctx, y), fields.root);
  return {
    root,
    update(frame) {
      drawnAt.set(ctx, frame.elapsed);
      fields.update(frame);
      if (!ctx.isReducedMotion()) rotor.rotation.z -= frame.dt * 0.29;
    },
  };
}
