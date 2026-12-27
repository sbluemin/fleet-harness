import { Group } from "three";
import { landmark } from "../landmark-model.js";
import type { RegionStageContext } from "../region-contract.js";
import { FRONT, TOWER } from "./maple-layout.js";

/** 본관과 지붕이 같은 기준점을 쓰고, 망원경은 돔과 함께 회전한다. */
export function observatory(ctx: RegionStageContext, far: boolean) {
  const root = new Group();
  root.position.set(TOWER.x, ctx.groundHeight(TOWER.x, TOWER.z), TOWER.z);
  root.rotation.y = FRONT;
  const hall = landmark(ctx, far ? "HallFar" : "Hall", far);
  const dome = landmark(ctx, far ? "DomeFar" : "Dome", far);
  dome.position.y = 11.2;
  dome.rotation.y = 1.04;
  root.add(hall, dome);
  if (!far) root.add(landmark(ctx, "Panes"));
  return { root, dome };
}
