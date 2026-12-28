import { exhibition } from "../../../activities/gallery/exterior.js";
import { garden } from "./garden/index.js";
import { greens } from "./greens.js";
import { headquarters } from "./headquarters.js";
import { plaza } from "./plaza/index.js";
import { portFacilities } from "./port/index.js";
import { west } from "./west.js";
import { ships } from "./ships.js";
import { woods } from "./woods.js";
import type { Group } from "three";
import type { InstancedBucketBuilder } from "../../instanced-buckets.js";
import type { SceneContext } from "../../scene/scene-context.js";
import type { CameraOccluder, CircleCollider } from "../../scene/scene-types.js";

import { operationsTable } from "./operations-table.js";
import { operationSignals } from "./operations.js";

export interface NavalFootprint {
  readonly x0: number;
  readonly x1: number;
  readonly z0: number;
  readonly z1: number;
}

/** 월드 좌표. 통로·계단을 뺀 바닥과 층별 차폐를 등록하고, 공유 자원은 반환한 함수로 해제한다. */
export interface NavalBaseStructure {
  readonly footprints?: readonly NavalFootprint[];
  readonly colliders?: readonly CircleCollider[];
  readonly occluders?: readonly Omit<CameraOccluder, "baseY">[];
  build(ctx: SceneContext, buckets: InstancedBucketBuilder, parent: Group): void | (() => void);
}

// 각 시설은 이 목록에 한 번만 추가한다. 모델·재질은 모듈 평가 때가 아닌 build 안에서 요청한다.
export const NAVAL_BASE_STRUCTURES: readonly NavalBaseStructure[] = [
  exhibition,
  headquarters,
  portFacilities,
  west,
  greens,
  woods,
  garden,
  ships,
  operationsTable,
  operationSignals,
  plaza,
];
