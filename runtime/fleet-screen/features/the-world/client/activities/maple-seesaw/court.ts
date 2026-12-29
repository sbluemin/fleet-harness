import { Group, Mesh } from "three";
import { paintedLandmark, pendingLandmarkMounts } from "../../engine/regions/landmark-model.js";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import type { RegionStageContext } from "../../engine/regions/region-contract.js";
import { applyStorybookAtlas } from "../../engine/storybook.js";
import { COURT, COURT_YAW } from "./court-layout.js";
import { worldAsset } from "../../world-assets.js";

const modelUrl = worldAsset("activities/maple-seesaw/court.glb.gz");

/** 마당 바닥은 땅과 거의 같은 높이다. 겹쳐 깜빡이지 않을 만큼만 띄운다. */
const FLOOR_IN_MODEL = 0.085;
export const COURT_FLOOR_Y = COURT.y + 0.02;

/** 널을 받치는 짚단 꼭대기(마당 바닥 기준). */
export const SEESAW_PIVOT_Y = 0.95 - FLOOR_IN_MODEL;
/** 널의 기울기(rad). 양수면 +x 끝이 내려간다. 널뛰기 놀이가 쓰고 여기서는 읽기만 한다. */
export const seesawRig = { tilt: 0.2 };

/** 하늘에 띄우는 등불 모형. 같은 파일에 들어 있어 놀이가 함께 쓴다. */
export function loadSeesawModel(): Promise<Group> {
  return loadNavalModel(modelUrl).then(({ scene }) => scene);
}

export function addSeesawCourt(ctx: RegionStageContext) {
  const root = new Group();
  root.name = "maple-seesaw-court";
  root.position.set(COURT.x, COURT_FLOOR_Y - FLOOR_IN_MODEL, COURT.z);
  root.rotation.y = COURT_YAW;
  const board = new Group();
  board.position.y = 0.95;
  root.add(board);
  const task = loadSeesawModel().then((model) => {
    const paint = paintedLandmark(ctx);
    applyStorybookAtlas(paint);
    for (const [name, parent] of [["Court", root], ["Board", board], ["Glow", root]] as const) {
      const part = model.getObjectByName(name);
      if (!(part instanceof Mesh)) continue;
      const mesh = new Mesh(part.geometry, name === "Glow" ? ctx.materials.lanternGlass : paint);
      mesh.castShadow = name !== "Glow";
      mesh.receiveShadow = true;
      parent.add(mesh);
    }
  }).catch((error: unknown) => console.warn("[the-world] Failed to load the seesaw court", error));
  // 첫 접근 때 재질 준비를 기다리는 목록이다. 전망대가 먼저 등록해 둔 같은 배열에 더한다.
  pendingLandmarkMounts(ctx).push(task);
  return {
    root,
    update(): void {
      board.rotation.z = -seesawRig.tilt;
    },
  };
}
