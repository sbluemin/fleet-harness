/**
 * 중앙 길드 광장 고정 소품 배치 단일 진실(Single Source of Truth).
 *
 * `meadow-scene.ts`의 3D 배치·충돌체·풀 제거 구역과
 * `~/workspace/blend/the-world/the-world-master.blend` (`WorldStage` 씬)이
 * 동일한 Three.js 월드 좌표 `(x, z, rotationY)`를 공유한다.
 *
 * Blender에서 소품을 옮긴 뒤 `export_layout.py`를 실행하면
 * 아래 `PLAZA_LAYOUT_DATA_START ~ END` 블록이 자동으로 동기화된다.
 */

export interface PlazaPropPlacement {
  readonly x: number;
  readonly z: number;
  readonly rotationY: number;
}

export interface PlazaLayoutSpec {
  readonly guildHall: PlazaPropPlacement;
  readonly windmill: PlazaPropPlacement;
  readonly well: PlazaPropPlacement;
  readonly campfire: PlazaPropPlacement;
  readonly benchEast: PlazaPropPlacement;
  readonly benchSouth: PlazaPropPlacement;
  readonly signpost: PlazaPropPlacement;
}

// PLAZA_LAYOUT_DATA_START
export const PLAZA_LAYOUT: PlazaLayoutSpec = {
  guildHall: { x: 0.0, z: -7.2, rotationY: 0.0 },
  windmill: { x: 6.2, z: -7.5, rotationY: 0.0 },
  well: { x: -3.8, z: -1.4, rotationY: 0.0 },
  campfire: { x: 2.8, z: 1.0, rotationY: 0.0 },
  benchEast: { x: 4.75, z: 0.85, rotationY: -1.4137 },
  benchSouth: { x: 2.55, z: 2.95, rotationY: 3.1416 },
  signpost: { x: -2.6, z: 5.4, rotationY: 0.25 },
};
// PLAZA_LAYOUT_DATA_END
