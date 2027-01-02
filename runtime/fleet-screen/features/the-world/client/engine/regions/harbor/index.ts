import { Group, Mesh } from "three";
import { createTreeMaterial, mountTreeBatch } from "../../meadow-tree-models.js";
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
  FLOWERS,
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
  const sea = createSeaSurface(ctx);
  const paint = createPaintMaterial(ctx.uniforms);
  const { geometry: seaGeometry, outerCount } = createFarSeaGeometry();
  const { geometry: skylineGeometry, towerCount } = createSkylineGeometry();
  const skyline = new Mesh(skylineGeometry, paint);
  skyline.castShadow = true;
  skyline.receiveShadow = true;
  const beam = createLighthouseBeam();
  root.add(sea.createMesh(seaGeometry), skyline, beam.root);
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

const TARGET_HEIGHT: Partial<Record<WorldModelSlot, number>> = {
  "tree-pine": 7, "tree-oak": 5.8, bush: 1.3, "wildflower-cluster": 0.62,
};

function plantTrees(ctx: RegionStageContext, root: Group): void {
  const bySlot = new Map<WorldModelSlot, InstancedSlotTransform[]>();
  TREES.forEach((tree, i) => {
    const slot: WorldModelSlot = tree.kind;
    const list = bySlot.get(slot) ?? [];
    const scale = 0.85 + hash(i, 73) * 0.4;
    list.push({
      x: tree.x,
      y: ctx.groundHeight(tree.x, tree.z) - (slot === "bush" ? 0.08 : 0.16 * scale),
      z: tree.z,
      rotationY: hash(i, 71) * Math.PI * 2,
      scale,
    });
    bySlot.set(slot, list);
  });
  bySlot.set("wildflower-cluster", FLOWERS.map((f, i) => ({
    x: f.x,
    y: ctx.groundHeight(f.x, f.z) - 0.03,
    z: f.z,
    rotationY: hash(i, 75) * Math.PI * 2,
    scale: 0.8 + hash(i, 77) * 0.5,
  })));
  const treeMaterial = createTreeMaterial(ctx.uniforms);
  for (const [slot, transforms] of bySlot) {
    if (slot === "tree-pine" || slot === "tree-oak") {
      mountTreeBatch(root, slot === "tree-pine" ? "pine" : "oak", TARGET_HEIGHT[slot]!, transforms, treeMaterial);
      continue;
    }
    ctx.assets.mountInstancedSlot({
      slot,
      container: root,
      transforms,
      targetHeight: TARGET_HEIGHT[slot],
      castShadow: false,
      receiveShadow: true,
    });
  }
}

function createNear(ctx: RegionStageContext): RegionStage {
  const root = new Group();
  const sea = createSeaSurface(ctx);
  const paint = createPaintMaterial(ctx.uniforms);
  for (const geometry of [createWharfGeometry(ctx.groundHeight), createCapeGeometry(ctx.groundHeight), createBeachGeometry(ctx.groundHeight)]) {
    const mesh = new Mesh(geometry, paint);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    root.add(mesh);
  }
  const still = (): boolean => ctx.isReducedMotion();
  const fleet = createFleet(paint, still);
  const gulls = createGullFlock(still);
  root.add(sea.createMesh(createNearSeaGeometry()), createTown(ctx.materials), fleet.root, gulls.root);
  plantTrees(ctx, root);
  return {
    root,
    dispose: gulls.dispose,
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
