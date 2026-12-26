import type { WorldRegionDefinition } from "../region-contract.js";
import { colliders, ground, landmarks, occluders, paths, point, posts } from "./farm-layout.js";
import { createFar, createNear } from "./farm-stage.js";

export const sunflowerRegion: WorldRegionDefinition = {
  id: "sunflower",
  ground,
  colliders,
  occluders,
  lamps: posts.map(([u, v]) => point(u, v)),
  paths,
  landmarks,
  createFar,
  createNear,
};
