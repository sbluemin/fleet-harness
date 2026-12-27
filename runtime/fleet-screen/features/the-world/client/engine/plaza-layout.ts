import { NAVAL_BASE_ENABLED, NAVAL_BASE_LAYOUT } from "./regions/naval-base/layout.js";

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
const MEADOW_PROPS: PlazaLayoutSpec = {
  guildHall: { x: 0.0, z: -10.8, rotationY: 0.0 },
  windmill: { x: 9.8, z: -10.4, rotationY: 0.0 },
  well: { x: -6.2, z: -2.0, rotationY: 0.0 },
  campfire: { x: 5.4, z: 1.6, rotationY: 0.0 },
  benchEast: { x: 7.45, z: 1.45, rotationY: -1.4137 },
  benchSouth: { x: 5.15, z: 3.65, rotationY: 3.1416 },
  signpost: { x: -3.8, z: 5.2, rotationY: 0.28 },
};
// PLAZA_LAYOUT_DATA_END

/** 공용 시설과 제독 시점. 사령관별 마을의 배치·경로와 독립된 월드 좌표다. */
const base = NAVAL_BASE_LAYOUT;
const { rally } = base;

/** 월드의 행동·피킹과 장면이 같은 소품 위치를 쓴다. */
export const PLAZA_LAYOUT: PlazaLayoutSpec = NAVAL_BASE_ENABLED ? {
  guildHall: { x: base.headquarters.x, z: base.headquarters.z, rotationY: 0 },
  windmill: { ...base.windmill, rotationY: MEADOW_PROPS.windmill.rotationY },
  well: { ...base.well, rotationY: MEADOW_PROPS.well.rotationY },
  campfire: { ...base.campfire, rotationY: MEADOW_PROPS.campfire.rotationY },
  benchEast: { ...base.benchEast, rotationY: MEADOW_PROPS.benchEast.rotationY },
  benchSouth: { ...base.benchSouth, rotationY: MEADOW_PROPS.benchSouth.rotationY },
  signpost: { ...base.signpost, rotationY: MEADOW_PROPS.signpost.rotationY },
} : MEADOW_PROPS;

export const PLAZA = NAVAL_BASE_ENABLED ? {
  spawn: { ...base.spawn, y: base.plazaY },
  warp: rally,
  flightPin: rally,
  flightCenter: rally,
  emergency: rally,
  salute: base.headquarters.entrance,
  burst: rally,
  levelUp: rally,
  bellRally: rally,
  paradeBell: base.paradeBell,
  mailbox: base.mailbox,
  noticeBoard: base.noticeBoard,
  entrance: base.headquarters.entrance,
  roundtable: base.roundtable,
  campfireSeat: base.campfireSeat,
  snowman: base.snowman,
  tree: { x: base.well.x, z: base.well.z - 8 },
  standup: rally,
} : {
  spawn: { x: 0.4, y: 0.36, z: 2.2 },
  warp: { x: 0, z: -1.5 },
  flightPin: { x: 1.4, z: -0.6 },
  flightCenter: { x: 0, z: 0 },
  emergency: { x: 0, z: -0.8 },
  salute: { x: 0, z: -3.2 },
  burst: { x: 0, z: -1.6 },
  levelUp: { x: 0, z: -1.2 },
  bellRally: { x: 0, z: -0.6 },
  paradeBell: { x: -8.4, z: 3.2 },
  mailbox: { x: -3.4, z: -5.4 },
  noticeBoard: { x: 8.6, z: -4.4 },
  entrance: { x: 0, z: -8.8 },
  roundtable: { x: -11.8, z: -7.2 },
  campfireSeat: { x: 5.4, z: 3.25 },
  snowman: { x: 2.4, z: -1.6 },
  tree: { x: 4.7, z: -4.6 },
  standup: { x: 0, z: 0 },
};

export const ROUNDTABLE_VIEWER = NAVAL_BASE_ENABLED
  ? { x: PLAZA.roundtable.x + 3.8, z: PLAZA.roundtable.z }
  : { x: PLAZA.roundtable.x - 4.2, z: PLAZA.roundtable.z - 2.6 };

export const HALL_FRONT = NAVAL_BASE_ENABLED ? base.headquarters.door : MEADOW_PROPS.guildHall;
export const MAILBOX_YAW = Math.atan2(PLAZA.spawn.x - PLAZA.mailbox.x, PLAZA.spawn.z - PLAZA.mailbox.z);
export const ROUNDTABLE_YAW = 0.35;

export const NOTICE_BOARD_YAW = NAVAL_BASE_ENABLED
  ? 0
  : Math.atan2(PLAZA.warp.x - PLAZA.noticeBoard.x, PLAZA.warp.z - PLAZA.noticeBoard.z);
export const WORLD_NOTICE_BOARD_POS = { ...PLAZA.noticeBoard, radius: 1.95 };
export const WORLD_GUILD_HALL_POS = { ...PLAZA.entrance, radius: 3.4 };
export const WORLD_CAMPFIRE_BENCH_POS = {
  ...PLAZA.campfireSeat,
  // 거리 벤치의 나무 좌판 윗면. 기존 광장은 바닥에 앉는다.
  seatHeight: NAVAL_BASE_ENABLED ? 0.55 : 0,
  faceX: PLAZA_LAYOUT.campfire.x,
  faceZ: PLAZA_LAYOUT.campfire.z,
  radius: 2.3,
};
export const WORLD_ROUNDTABLE_POS = {
  ...PLAZA.roundtable,
  radius: 2.6,
  frameYaw: ROUNDTABLE_YAW,
  stoolCount: 6,
  stoolRadius: 1.34,
  outerRing1Radius: 2.68,
  outerRing2Radius: 3.72,
} as const;

/** 점호 대열과 제독 카메라가 같은 기준점에서 움직인다. */
export const STANDUP_VIEWER = { x: PLAZA.standup.x - 0.15, z: PLAZA.standup.z + 4.1 };
export const STANDUP_FRONT = { x: STANDUP_VIEWER.x, z: PLAZA.standup.z - 2.4 };
