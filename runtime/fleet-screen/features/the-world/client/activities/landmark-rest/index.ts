import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from "three";

import {
  pickActivityText,
  type WorldActivityDefinition,
  type WorldActivityEngineContext,
  type WorldActivityEngineStage,
  type WorldSeatSpec,
} from "../activity-contract.js";
import { REGION_PLACEMENTS } from "../../engine/regions/region-layout.js";

/**
 * 기준 예제 활동: 유적의 숲 입구 쉼터 (`landmark-rest`).
 *
 * 공용 틀(지역 좌표 자리, E 근접 안내, 임의 착석, 공용 기록 저장, 거리 컬링 3D 소품)의
 * 최소 동작 예제이며, 후속 14(명당 자리) 목표가 이어받아 확장하거나 교체할 수 있다.
 */

const FOREST_REST_LOCAL_X = 2.6;
const FOREST_REST_LOCAL_Z = 118.0;
const FOREST_REST_FACE_LOCAL_X = 0.0;
const FOREST_REST_FACE_LOCAL_Z = 82.0;
const FOREST_REST_EXIT_LOCAL_X = 0.5;
const FOREST_REST_EXIT_LOCAL_Z = 120.5;
const VISIT_RECORD_ID = "visit:forest-gate";

function createRestBenchStage(ctx: WorldActivityEngineContext): WorldActivityEngineStage {
  const placement = ctx.getRegionPlacement("forest");
  const wx = placement.x + FOREST_REST_LOCAL_X;
  const wz = placement.z + FOREST_REST_LOCAL_Z;
  const wy = ctx.getGroundHeight(wx, wz);

  const root = new Group();
  root.name = "activity-landmark-rest-forest-gate";
  root.position.set(wx, wy, wz);
  const faceAngle = Math.atan2(
    FOREST_REST_FACE_LOCAL_X - FOREST_REST_LOCAL_X,
    FOREST_REST_FACE_LOCAL_Z - FOREST_REST_LOCAL_Z,
  );
  root.rotation.y = faceAngle;

  const woodMat = new MeshStandardMaterial({ color: 0x7c5838, roughness: 0.88, metalness: 0.04 });
  const stoneMat = new MeshStandardMaterial({ color: 0x8b9288, roughness: 0.94, metalness: 0.02 });

  const seatGeo = new BoxGeometry(1.5, 0.14, 0.52);
  const seatMesh = new Mesh(seatGeo, woodMat);
  seatMesh.position.set(0, 0.42, 0);
  seatMesh.castShadow = true;
  seatMesh.receiveShadow = true;
  root.add(seatMesh);

  const legGeo = new BoxGeometry(0.24, 0.38, 0.42);
  for (const lx of [-0.52, 0.52]) {
    const leg = new Mesh(legGeo, stoneMat);
    leg.position.set(lx, 0.19, 0);
    leg.castShadow = true;
    leg.receiveShadow = true;
    root.add(leg);
  }

  return {
    root,
    culling: {
      x: wx,
      z: wz,
      showDistance: 72,
      hideDistance: 92,
    },
  };
}

export const landmarkRestActivity: WorldActivityDefinition = {
  id: "landmark-rest",
  spots: [
    {
      id: "forest-gate-bench",
      regionId: "forest",
      lx: FOREST_REST_LOCAL_X,
      lz: FOREST_REST_LOCAL_Z,
      radius: 4.2,
      prompt: {
        ko: "E · 유적의 숲 쉼터에 앉기",
        en: "E · Rest at Forest Gate",
      },
      icon: "sparkle",
      tone: "teal",
      priority: "facility",
    },
  ],
  createStage: createRestBenchStage,
  onInteract(spot, ctx) {
    const placement = REGION_PLACEMENTS.forest;
    const seat: WorldSeatSpec = {
      id: "landmark-rest:forest-gate",
      kind: "scenic",
      x: spot.worldX,
      z: spot.worldZ,
      yOffset: 0.14,
      faceX: placement.x + FOREST_REST_FACE_LOCAL_X,
      faceZ: placement.z + FOREST_REST_FACE_LOCAL_Z,
      exitX: placement.x + FOREST_REST_EXIT_LOCAL_X,
      exitZ: placement.z + FOREST_REST_EXIT_LOCAL_Z,
      pose: "sit",
      allowDoze: true,
      camera: {
        dist: 4.8,
        pitch: 0.24,
        fov: 42,
        orbitSpeed: 0.10,
        lookHeight: 0.95,
      },
      bannerLabel: {
        ko: "유적의 숲 입구에서 쉬는 중 · 일어날 땐 WASD · E · Esc",
        en: "Resting at Forest Gate · WASD · E · Esc to stand",
      },
      showFocusTimer: true,
    };
    ctx.playSfx("select");
    ctx.setSeat(seat);
    void ctx.storage.mutate({
      recordOps: [{ id: VISIT_RECORD_ID, mode: "add", value: 1 }],
    }).then((res) => {
      if (res.applied) {
        const visits = ctx.storage.getRecord(VISIT_RECORD_ID);
        ctx.pushToast(
          pickActivityText(
            {
              ko: `유적의 숲 쉼터에서 잠시 숨을 고릅니다 (${visits}회 방문)`,
              en: `Taking a quiet rest at Forest Gate (${visits} visits)`,
            },
            ctx.locale,
          ),
        );
      }
    });
  },
};
