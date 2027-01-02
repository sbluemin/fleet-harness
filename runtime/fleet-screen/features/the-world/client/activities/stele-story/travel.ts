import { REGION_PLACEMENTS } from "../../engine/regions/region-layout.js";
import { requestWorldTeleport } from "../../world-store.js";
import type { SteleChapterSpec } from "./data.js";

/** 비석 앞 읽는 자리에 내린다. 읽는 것은 직접 한다. */
export function visitStele({ lx, lz, stoneX, stoneZ }: SteleChapterSpec) {
  const origin = REGION_PLACEMENTS.forest;
  requestWorldTeleport(origin.x + lx, origin.z + lz, { exactLanding: true, lookAtX: origin.x + stoneX, lookAtZ: origin.z + stoneZ });
}
