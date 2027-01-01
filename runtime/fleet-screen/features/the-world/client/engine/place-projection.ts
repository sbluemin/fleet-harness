import type { Vector3 } from "three";
import type { CameraOccluder, MeadowSceneHandle } from "./scene/scene-types.js";

export interface PlaceAnchor {
  readonly x: number;
  readonly z: number;
  readonly height: number;
  readonly supply?: boolean;
  readonly expeditionId?: string;
  readonly trophyVillageId?: string;
  readonly fishing?: boolean;
  /** 문 반대편에서도 건물 자체를 찾을 수 있도록 외벽 위에 표시한다. */
  readonly building?: { readonly x: number; readonly z: number; readonly radius: number };
}

export interface PlaceProjection {
  x: number;
  y: number;
  w: number;
}

/** 표지판과 카메라 사이의 다른 건물만 검사한다. 관목·장식·표지판 주인은 제외한다. */
export function createPlaceOcclusionTest(meadow: MeadowSceneHandle) {
  const nearby: CameraOccluder[] = [];
  return (eye: Vector3, target: Vector3, building: PlaceAnchor["building"]) => {
    const dx = target.x - eye.x;
    const dz = target.z - eye.z;
    const lenSq = dx * dx + dz * dz;
    if (lenSq < 1) return false;
    meadow.queryCameraOccludersInBox(
      Math.min(eye.x, target.x), Math.min(eye.z, target.z),
      Math.max(eye.x, target.x), Math.max(eye.z, target.z), nearby,
    );
    for (let i = 0; i < nearby.length; i++) {
      const o = nearby[i]!;
      if (o.kind !== "building") continue;
      if (building && (o.x - building.x) ** 2 + (o.z - building.z) ** 2 <= building.radius ** 2) continue;
      const t = ((o.x - eye.x) * dx + (o.z - eye.z) * dz) / lenSq;
      if (t <= 0 || t >= 1) continue;
      if ((eye.x + t * dx - o.x) ** 2 + (eye.z + t * dz - o.z) ** 2 >= o.radius ** 2) continue;
      const y = eye.y + t * (target.y - eye.y) - (o.baseY ?? meadow.getGroundHeight(o.x, o.z));
      if (y > (o.minY ?? 0) && y < o.height) return true;
    }
    return false;
  };
}
