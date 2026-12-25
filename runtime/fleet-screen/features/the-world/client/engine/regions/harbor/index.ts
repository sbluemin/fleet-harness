import type { WorldRegionDefinition } from "../region-contract.js";
import {
  harborColliders,
  harborGround,
  harborLandmarks,
  harborOccluders,
  harborPaths,
  LAMP_POSTS,
} from "./harbor-ground.js";

export const harborRegion: WorldRegionDefinition = {
  id: "harbor",
  ground: harborGround,
  colliders: harborColliders,
  occluders: harborOccluders,
  lamps: LAMP_POSTS,
  paths: harborPaths,
  landmarks: harborLandmarks,
};
