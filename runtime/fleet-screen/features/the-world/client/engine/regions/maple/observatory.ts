import { Group } from "three";
import { landmark } from "../landmark-model.js";
import type { RegionStageContext } from "../region-contract.js";
import { FRONT, TOWER } from "./maple-layout.js";
import type { Stonework } from "./stonework.js";

/**
 * 본관과 돔이 같은 기준점을 쓰고, 망원경은 돔과 함께 회전한다.
 * 근경의 `Site`에는 앞마당의 전망 마루, 삼각대 망원경, 별자리판도 제자리에 구워져 있다.
 */
export function observatory(ctx: RegionStageContext, stonework?: Stonework) {
  const root = new Group();
  root.position.set(TOWER.x, ctx.groundHeight(TOWER.x, TOWER.z), TOWER.z);
  root.rotation.y = FRONT;
  const hall = stonework?.mount("Site") ?? landmark(ctx, "HallFar", true);
  const dome = stonework?.mount("Dome") ?? landmark(ctx, "DomeFar", true);
  dome.position.y = 11.2;
  dome.rotation.y = 1.04;
  root.add(hall, dome);
  return { root, dome };
}
