import { Vector3, type Camera } from "three";
import type { WorldPhotoMission } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { REGION_PLACEMENTS } from "./regions/region-layout.js";
import { NAVAL_BASE_LAYOUT } from "./regions/naval-base/layout.js";
import { TOWER, TREES } from "./regions/maple/maple-layout.js";

export function framedSubjects(camera: Camera, ground: (x: number, z: number) => number): WorldPhotoMission[] {
  const hits: WorldPhotoMission[] = [];
  const point = new Vector3();
  function visible({ x, z }: { x: number; z: number }, lift: number, range: number) {
    point.set(x, ground(x, z) + lift, z);
    if (point.distanceToSquared(camera.position) > range * range) return false;
    point.project(camera);
    return point.z >= -1 && point.z <= 1 && Math.abs(point.x) < .96 && Math.abs(point.y) < .96;
  }
  const { headquarters, campfire, benchEast, benchSouth } = NAVAL_BASE_LAYOUT;
  if (visible(headquarters.door, 1, 90) && visible(headquarters.door, 6.65, 90)) hits.push("harbor");
  if (visible(campfire, .5, 24) && (visible(benchEast, .4, 24) || visible(benchSouth, .4, 24))) hits.push("campfire");
  const local = (p: { x: number; z: number }) =>
    ({ x: REGION_PLACEMENTS.maple.x + p.x, z: REGION_PLACEMENTS.maple.z + p.z });
  if (visible(local(TOWER), 10, 90) && TREES.some(tree => visible(local(tree), tree.scale * 5, 55))) hits.push("maple");
  return hits;
}
