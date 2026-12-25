import { Group, Mesh } from "three";
import type { InstancedSlotTransform, WorldModelSlot } from "../../world-asset-registry.js";
import type { RegionStage, RegionStageContext, WorldRegionDefinition } from "../region-contract.js";
import { createFleet } from "./harbor-boats.js";
import {
  hash,
  harborColliders,
  harborGround,
  harborLandmarks,
  harborOccluders,
  harborPaths,
  LAMP_POSTS,
  TREES,
} from "./harbor-ground.js";
import { createGullFlock } from "./harbor-gulls.js";
import {
  createLighthouseBeam,
  createSkylineGeometry,
} from "./harbor-lighthouse.js";
import { createPaintMaterial } from "./harbor-paint.js";
import { createBeachGeometry, createCapeGeometry, createWharfGeometry } from "./harbor-props.js";
import {
  createFarSeaGeometry,
  createNearSeaGeometry,
  createSeaSurface,
} from "./harbor-sea.js";
import { createTown } from "./harbor-town.js";

/** 근경이 마지막으로 그려진 시각. 원경의 성긴 바다와 지붕은 그 프레임에만 숨는다. */
const nearDrawnAt = new WeakMap<RegionStageContext, number>();

function createFar(ctx: RegionStageContext): RegionStage {
  const root = new Group();
  const sea = createSeaSurface(ctx.uniforms);
  const paint = createPaintMaterial(ctx.uniforms);
  const { geometry: seaGeometry, outerCount } = createFarSeaGeometry();
  const { geometry: skylineGeometry, towerCount } = createSkylineGeometry();
  const skyline = new Mesh(skylineGeometry, paint);
  skyline.castShadow = true;
  skyline.receiveShadow = true;
  const beam = createLighthouseBeam();
  root.add(new Mesh(seaGeometry, sea.material), skyline, beam.root);
  return {
    root,
    update(frame) {
      sea.update(frame);
      const nearVisible = nearDrawnAt.get(ctx) === frame.elapsed;
      seaGeometry.setDrawRange(0, nearVisible ? outerCount : Infinity);
      skylineGeometry.setDrawRange(0, nearVisible ? towerCount : Infinity);
      beam.update(ctx.isReducedMotion() ? 0 : frame.elapsed, frame.night, frame.rain);
    },
  };
}

function plantTrees(ctx: RegionStageContext, root: Group): void {
  const bySlot = new Map<WorldModelSlot, InstancedSlotTransform[]>();
  TREES.forEach((tree, i) => {
    const slot: WorldModelSlot = tree.kind;
    const list = bySlot.get(slot) ?? [];
    list.push({
      x: tree.x,
      y: ctx.groundHeight(tree.x, tree.z) - 0.08,
      z: tree.z,
      rotationY: hash(i, 71) * Math.PI * 2,
      scale: 0.85 + hash(i, 73) * 0.4,
    });
    bySlot.set(slot, list);
  });
  for (const [slot, transforms] of bySlot) {
    ctx.assets.mountInstancedSlot({
      slot,
      container: root,
      transforms,
      targetHeight: slot === "bush" ? 1.3 : slot === "tree-pine" ? 7 : 5.8,
      castShadow: slot !== "bush",
      receiveShadow: true,
    });
  }
}

function createNear(ctx: RegionStageContext): RegionStage {
  const root = new Group();
  const sea = createSeaSurface(ctx.uniforms);
  const paint = createPaintMaterial(ctx.uniforms);
  for (const geometry of [createWharfGeometry(ctx.groundHeight), createCapeGeometry(ctx.groundHeight), createBeachGeometry(ctx.groundHeight)]) {
    const mesh = new Mesh(geometry, paint);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    root.add(mesh);
  }
  const still = (): boolean => ctx.isReducedMotion();
  const fleet = createFleet(paint, still);
  const gulls = createGullFlock(paint, still);
  root.add(new Mesh(createNearSeaGeometry(), sea.material), createTown(ctx.materials), fleet.root, gulls.root);
  plantTrees(ctx, root);
  return {
    root,
    update(frame) {
      nearDrawnAt.set(ctx, frame.elapsed);
      sea.update(frame);
      fleet.update(frame);
      gulls.update(frame);
    },
  };
}

export const harborRegion: WorldRegionDefinition = {
  id: "harbor",
  ground: harborGround,
  colliders: harborColliders,
  occluders: harborOccluders,
  lamps: LAMP_POSTS,
  paths: harborPaths,
  landmarks: harborLandmarks,
  createFar,
  createNear,
};
