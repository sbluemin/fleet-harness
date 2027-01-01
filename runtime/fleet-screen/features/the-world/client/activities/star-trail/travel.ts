import { requestWorldTeleport } from "../../world-store.js";
import { nextChapter } from "./chapters.js";

/** 조각 앞 네다섯 걸음에서 내린다. 마지막 몇 걸음은 직접 걷는다. */
export function visitShard(count: number) {
  const next = nextChapter(count);
  requestWorldTeleport(next.startX, next.startZ, { exactLanding: true, lookAtX: next.x, lookAtZ: next.z });
}
