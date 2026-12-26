/**
 * 돌탑 쌓기 (Alpine Stone Tower) 정적 데이터·배치 좌표·상태 도우미.
 *
 * 눈 덮인 고산의 첫 굽이 돌탑(`ALPINE_CAIRN`) 옆, 산길 바깥쪽(`side <= -2.5`)에
 * 플레이어 개인 돌탑 자리를 두고 최대 36개의 돌을 차곡차곡 쌓는다.
 * 눈썰매 경로(`side +0.8..+3.4`)와 기존 충돌체(`ALPINE_COLLIDERS`)를 침범하지 않는다.
 */

import { ALPINE_CAIRN_S, alpineHash, besideTrail } from "../../engine/regions/alpine/alpine-layout.js";
import type { WorldRegionId } from "../../engine/regions/region-contract.js";
import { REGION_PLACEMENTS } from "../../engine/regions/region-layout.js";
import type { WorldIconName, WorldIconTone } from "../../surfaces/world-icons.js";

export const STONE_TOWER_ACTIVITY_ID = "stone-tower" as const;
export const STONE_TOWER_SPOT_ID = "stone-tower:alpine-cairn" as const;
export const STONE_TOWER_RECORD_ID = "stone_tower:best" as const;
export const MAX_STONE_TOWER_STONES = 36 as const;
export const STONE_TOWER_DROP_DURATION_SEC = 0.65;
export const STONE_TOWER_COMMAND_PLACE = "place-stone" as const;
export const STONE_TOWER_COMMAND_SYNC = "sync-records" as const;

export const STONE_TOWER_MILESTONE_COUNTS = [1, 5, 14, 25, 36] as const;

export interface StoneTowerLocalizedText {
  readonly ko: string;
  readonly en: string;
}

export interface StoneTowerRecordOp {
  readonly id: typeof STONE_TOWER_RECORD_ID;
  readonly mode: "set";
  readonly value: number;
}

export interface StoneTowerMutation {
  readonly recordOps: readonly [StoneTowerRecordOp];
}

export interface StoneTowerMutationResult {
  readonly applied: boolean;
  readonly reason?: string | undefined;
}

export interface StoneTowerSpotPlacement {
  readonly id: typeof STONE_TOWER_SPOT_ID;
  readonly regionId: WorldRegionId;
  readonly lx: number;
  readonly lz: number;
  readonly y: number;
  readonly yaw: number;
  readonly s: number;
  readonly side: number;
  readonly radius: number;
  readonly prompt: StoneTowerLocalizedText;
  readonly icon: WorldIconName;
  readonly tone: WorldIconTone;
  readonly priority: "facility";
}

export interface StoneTowerPlinthPlacement {
  readonly regionId: WorldRegionId;
  readonly lx: number;
  readonly lz: number;
  readonly y: number;
  readonly yaw: number;
  readonly s: number;
  readonly side: number;
}

/**
 * 개인 돌탑 바닥 자리: 기존 `ALPINE_CAIRN`(s=134, side=-2.9, r=1.15m) 오르막 어깨 바로 곁(`s=135.8, side=-3.05`).
 * 기존 돌탑과 하나의 산길 서낭당처럼 자연스럽게 어우러지며, 돌탑 깃발 줄(`ds=±8`) 아래에 ~1.0m 여유를 두고
 * 모든 동반 돌무더기와 돌 반지름을 합쳐도 산길 바깥쪽(`side <= -2.5`)에 머문다.
 */
export const STONE_TOWER_PLINTH_S = ALPINE_CAIRN_S + 1.8;
export const STONE_TOWER_PLINTH_SIDE = -3.05;

const plinthSample = besideTrail(STONE_TOWER_PLINTH_S, STONE_TOWER_PLINTH_SIDE);

export const STONE_TOWER_PLINTH: StoneTowerPlinthPlacement = {
  regionId: "alpine",
  lx: plinthSample.x,
  lz: plinthSample.z,
  y: plinthSample.y,
  yaw: plinthSample.yaw,
  s: STONE_TOWER_PLINTH_S,
  side: STONE_TOWER_PLINTH_SIDE,
};

const alpineOrigin = REGION_PLACEMENTS.alpine;
const plinthWorldX = alpineOrigin.x + STONE_TOWER_PLINTH.lx;
const plinthWorldZ = alpineOrigin.z + STONE_TOWER_PLINTH.lz;

/**
 * 돌탑 쌓기 창이 열린 동안 쓰는 측면 카메라 시점.
 * 산길 오르막 서쪽에서 개인 돌탑과 제독을 나란히 비추고, 왼쪽 오버레이 창과
 * 동쪽 기존 큰 돌탑(`ALPINE_CAIRN`)이 개인 돌탑을 가리지 않게 시선을 약간 북서쪽으로 둔다.
 */
export const STONE_TOWER_CAMERA_OVERRIDE = {
  id: "stone-tower:view",
  posX: Number((plinthWorldX - 3.1).toFixed(2)),
  posY: Number((STONE_TOWER_PLINTH.y + 1.65).toFixed(2)),
  posZ: Number((plinthWorldZ + 1.7).toFixed(2)),
  lookAtX: Number((plinthWorldX - 0.35).toFixed(2)),
  lookAtY: Number((STONE_TOWER_PLINTH.y + 0.62).toFixed(2)),
  lookAtZ: Number((plinthWorldZ - 0.55).toFixed(2)),
  fov: 40,
} as const;

/**
 * 상호작용 자리: 기존 `ALPINE_CAIRN` 바로 앞 산길 바깥쪽 절반(`side = -1.9`, `radius = 1.9`)에만 걸쳐
 * 안쪽 눈썰매 경로(`side +0.8..+3.4`)와 완전히 분리된다.
 */
export const STONE_TOWER_SPOT_S = ALPINE_CAIRN_S + 1.1;
export const STONE_TOWER_SPOT_SIDE = -1.9;
export const STONE_TOWER_SPOT_RADIUS = 1.9;

const spotSample = besideTrail(STONE_TOWER_SPOT_S, STONE_TOWER_SPOT_SIDE);

export const STONE_TOWER_SPOT: StoneTowerSpotPlacement = {
  id: STONE_TOWER_SPOT_ID,
  regionId: "alpine",
  lx: spotSample.x,
  lz: spotSample.z,
  y: spotSample.y,
  yaw: spotSample.yaw,
  s: STONE_TOWER_SPOT_S,
  side: STONE_TOWER_SPOT_SIDE,
  radius: STONE_TOWER_SPOT_RADIUS,
  prompt: {
    ko: "E · 돌탑에 돌 얹기",
    en: "E · Stack a stone",
  },
  icon: "snow",
  tone: "cerulean",
  priority: "facility",
};

export interface StoneTowerBasePebble {
  readonly x: number;
  readonly z: number;
  readonly radiusX: number;
  readonly radiusZ: number;
  readonly height: number;
  readonly yaw: number;
  readonly colorHex: number;
}

export type StoneTowerStackKind = "main" | "west" | "east";

export interface StoneTowerSlot {
  /** 1-based stone index (1..36). */
  readonly index: number;
  readonly stack: StoneTowerStackKind;
  /** Local offset from `STONE_TOWER_PLINTH` center (meters). */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radiusX: number;
  readonly radiusZ: number;
  readonly height: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly roll: number;
  readonly sides: 6 | 7;
  readonly colorHex: number;
  readonly snowTop: number;
}

/** 고산 바위·편암·화강암·빙하빛 돌 팔레트. */
const ALPINE_STONE_PALETTE = [
  0x6b7f9e, // mountain slate
  0x8fa3bf, // frost granite
  0xa6947c, // warm alpine ochre
  0x8bb6d4, // pale glacier blue
  0x788597, // weathered shale
  0xb2c0d1, // pale alpine limestone
] as const;

function buildBasePebbles(): readonly StoneTowerBasePebble[] {
  const count = 9;
  const out: StoneTowerBasePebble[] = [];
  for (let i = 0; i < count; i += 1) {
    const angle = (i / count) * Math.PI * 2 + (alpineHash(i, 1, 71) - 0.5) * 0.28;
    const dist = 0.46 + alpineHash(i, 2, 71) * 0.14;
    const rx = 0.11 + alpineHash(i, 3, 71) * 0.06;
    const rz = rx * (0.76 + alpineHash(i, 4, 71) * 0.3);
    out.push({
      x: Math.cos(angle) * dist,
      z: Math.sin(angle) * dist,
      radiusX: rx,
      radiusZ: rz,
      height: 0.055 + alpineHash(i, 5, 71) * 0.03,
      yaw: alpineHash(i, 6, 71) * Math.PI * 2,
      colorHex: ALPINE_STONE_PALETTE[i % ALPINE_STONE_PALETTE.length]!,
    });
  }
  return out;
}

export const STONE_TOWER_BASE_PEBBLES: readonly StoneTowerBasePebble[] = buildBasePebbles();

function buildStoneTowerSlots(): readonly StoneTowerSlot[] {
  const slots: StoneTowerSlot[] = [];

  // 1..14: 중심 주탑 (깃발 줄 아래 ~1m 여유를 두고 안정적으로 가늘어지는 납작한 고산 돌탑)
  let mainTop = 0.01;
  for (let i = 0; i < 14; i += 1) {
    const t = i / 13;
    const baseR = 0.37 * (1 - t * 0.66) + (alpineHash(i, 1, 83) - 0.5) * 0.022;
    const aspect = 0.84 + alpineHash(i, 2, 83) * 0.28;
    const radiusX = baseR;
    const radiusZ = baseR * aspect;
    const height = Math.max(0.052, baseR * 0.32 + 0.026);
    const jitter = (1 - t * 0.45) * 0.028;
    const x = (alpineHash(i, 3, 83) - 0.5) * 2 * jitter;
    const z = (alpineHash(i, 4, 83) - 0.5) * 2 * jitter;
    const y = mainTop + height * 0.5;
    mainTop += height * 0.91;

    slots.push({
      index: i + 1,
      stack: "main",
      x,
      y,
      z,
      radiusX,
      radiusZ,
      height,
      yaw: alpineHash(i, 5, 83) * Math.PI * 2,
      pitch: (alpineHash(i, 6, 83) - 0.5) * 0.075,
      roll: (alpineHash(i, 7, 83) - 0.5) * 0.075,
      sides: i % 2 === 0 ? 7 : 6,
      colorHex: ALPINE_STONE_PALETTE[Math.floor(alpineHash(i, 8, 83) * ALPINE_STONE_PALETTE.length)]!,
      snowTop: 0.42 + alpineHash(i, 9, 83) * 0.38,
    });
  }

  // 15..25: 서쪽(바깥쪽) 동반 돌무더기 (산길 안쪽으로 나오지 않게 바깥쪽·오르막 쪽으로 배치)
  const westAnchorX = -0.34;
  const westAnchorZ = 0.34;
  let westTop = 0.01;
  for (let i = 0; i < 11; i += 1) {
    const t = i / 10;
    const baseR = 0.25 * (1 - t * 0.62) + (alpineHash(i, 1, 97) - 0.5) * 0.016;
    const aspect = 0.85 + alpineHash(i, 2, 97) * 0.26;
    const radiusX = baseR;
    const radiusZ = baseR * aspect;
    const height = Math.max(0.048, baseR * 0.34 + 0.024);
    const jitter = (1 - t * 0.4) * 0.022;
    const x = westAnchorX + (alpineHash(i, 3, 97) - 0.5) * 2 * jitter;
    const z = westAnchorZ + (alpineHash(i, 4, 97) - 0.5) * 2 * jitter;
    const y = westTop + height * 0.5;
    westTop += height * 0.9;

    slots.push({
      index: 15 + i,
      stack: "west",
      x,
      y,
      z,
      radiusX,
      radiusZ,
      height,
      yaw: alpineHash(i, 5, 97) * Math.PI * 2,
      pitch: (alpineHash(i, 6, 97) - 0.5) * 0.08,
      roll: (alpineHash(i, 7, 97) - 0.5) * 0.08,
      sides: i % 2 === 0 ? 6 : 7,
      colorHex: ALPINE_STONE_PALETTE[(i + 2) % ALPINE_STONE_PALETTE.length]!,
      snowTop: 0.46 + alpineHash(i, 9, 97) * 0.36,
    });
  }

  // 26..33: 바깥쪽 작은 동반 돌무더기 (산길 바깥쪽으로 물려 배치)
  const eastAnchorX = -0.18;
  const eastAnchorZ = -0.42;
  let eastTop = 0.01;
  for (let i = 0; i < 8; i += 1) {
    const t = i / 7;
    const baseR = 0.21 * (1 - t * 0.56) + (alpineHash(i, 1, 109) - 0.5) * 0.014;
    const aspect = 0.84 + alpineHash(i, 2, 109) * 0.26;
    const radiusX = baseR;
    const radiusZ = baseR * aspect;
    const height = Math.max(0.045, baseR * 0.34 + 0.022);
    const jitter = (1 - t * 0.35) * 0.02;
    const x = eastAnchorX + (alpineHash(i, 3, 109) - 0.5) * 2 * jitter;
    const z = eastAnchorZ + (alpineHash(i, 4, 109) - 0.5) * 2 * jitter;
    const y = eastTop + height * 0.5;
    eastTop += height * 0.9;

    slots.push({
      index: 26 + i,
      stack: "east",
      x,
      y,
      z,
      radiusX,
      radiusZ,
      height,
      yaw: alpineHash(i, 5, 109) * Math.PI * 2,
      pitch: (alpineHash(i, 6, 109) - 0.5) * 0.075,
      roll: (alpineHash(i, 7, 109) - 0.5) * 0.075,
      sides: i % 2 === 0 ? 7 : 6,
      colorHex: ALPINE_STONE_PALETTE[(i + 4) % ALPINE_STONE_PALETTE.length]!,
      snowTop: 0.5 + alpineHash(i, 9, 109) * 0.35,
    });
  }

  // 34..36: 세 봉우리의 섬세한 꼭대기 머릿돌 (동쪽 → 서쪽 → 주탑 정상 순)
  const capstones: readonly {
    readonly stack: StoneTowerStackKind;
    readonly x: number;
    readonly baseY: number;
    readonly z: number;
    readonly rx: number;
    readonly rz: number;
    readonly h: number;
    readonly colorHex: number;
  }[] = [
    { stack: "east", x: eastAnchorX, baseY: eastTop, z: eastAnchorZ, rx: 0.085, rz: 0.076, h: 0.062, colorHex: 0x8bb6d4 },
    { stack: "west", x: westAnchorX, baseY: westTop, z: westAnchorZ, rx: 0.095, rz: 0.086, h: 0.068, colorHex: 0xb2c0d1 },
    { stack: "main", x: 0, baseY: mainTop, z: 0, rx: 0.11, rz: 0.1, h: 0.082, colorHex: 0x8bb6d4 },
  ];

  capstones.forEach((cap, idx) => {
    slots.push({
      index: 34 + idx,
      stack: cap.stack,
      x: cap.x,
      y: cap.baseY + cap.h * 0.5,
      z: cap.z,
      radiusX: cap.rx,
      radiusZ: cap.rz,
      height: cap.h,
      yaw: idx * 1.15 + 0.4,
      pitch: (idx - 1) * 0.025,
      roll: (1 - idx) * 0.02,
      sides: 7,
      colorHex: cap.colorHex,
      snowTop: 0.82,
    });
  });

  return slots;
}

export const STONE_TOWER_SLOTS: readonly StoneTowerSlot[] = buildStoneTowerSlots();

/**
 * 평온한 진행 문구. 출석·연속·하루 제한 느낌을 주지 않고,
 * 산길을 지날 때마다 조용히 남겨 두는 나만의 흔적을 표현한다.
 */
export function getStoneTowerMilestone(count: number): StoneTowerLocalizedText {
  const safe = clampStoneTowerCount(count);
  if (safe === 0) {
    return {
      ko: "바람이 지나는 고산 굽이. 마음에 드는 순간에 돌 하나를 얹어 둘 수 있어요.",
      en: "A quiet bend in the alpine wind. Leave a stone here whenever you pass by.",
    };
  }
  if (safe === 1) {
    return {
      ko: "첫 돌이 눈 위에 자리 잡았어요. 다시 들를 때도 이 자리에 그대로 남아 있을 거예요.",
      en: "Your first stone rests in the snow. It will wait right here whenever you return.",
    };
  }
  if (safe < 5) {
    return {
      ko: "지나가다 얹어 둔 돌들이 차분히 포개지고 있어요.",
      en: "Stones left along the way are quietly finding their balance.",
    };
  }
  if (safe < 14) {
    return {
      ko: "제법 모양을 갖춘 작은 돌탑이 산길 모퉁이를 지키고 있어요.",
      en: "A steady little cairn now watches over the alpine bend.",
    };
  }
  if (safe === 14) {
    return {
      ko: "가운데 주탑이 단정하게 섰어요. 이제 곁에 작은 동반 돌무더기도 자라기 시작해요.",
      en: "The central spire stands tall. A companion cairn is ready to grow beside it.",
    };
  }
  if (safe < 25) {
    return {
      ko: "주탑 곁에 나란한 돌무더기가 하나씩 더해지며 풍경이 깊어지고 있어요.",
      en: "A companion stack rises beside the main cairn, deepening the quiet silhouette.",
    };
  }
  if (safe === 25) {
    return {
      ko: "두 돌탑이 눈바람 속에서 서로 기대듯 서 있어요.",
      en: "Twin cairns stand side by side in the crisp mountain air.",
    };
  }
  if (safe < MAX_STONE_TOWER_STONES) {
    return {
      ko: "세 갈래 돌무더기가 고산의 깃발 아래 조용한 안식처를 이루고 있어요.",
      en: "Three companion stacks gather beneath the prayer flags like a quiet alpine sanctuary.",
    };
  }
  return {
    ko: "서른여섯 개의 돌이 고요히 완성되었어요. 언제 다시 올라와도 이 흔적이 반겨 줄 거예요.",
    en: "All thirty-six stones rest in quiet harmony—a lasting trace whenever you climb back up.",
  };
}

export function isStoneTowerMilestone(count: number): boolean {
  return (STONE_TOWER_MILESTONE_COUNTS as readonly number[]).includes(count);
}

export function clampStoneTowerCount(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(MAX_STONE_TOWER_STONES, Math.floor(value));
}

/**
 * 계약 §2.2 준수: `Object.hasOwn`으로 안전하게 기록 키를 읽고 표시 범위(`0..36`)로 정리한다.
 */
export function readStoneTowerCount(records: Readonly<Record<string, number>> | null | undefined): number {
  if (!records || !Object.hasOwn(records, STONE_TOWER_RECORD_ID)) return 0;
  return clampStoneTowerCount(records[STONE_TOWER_RECORD_ID] ?? 0);
}

export function canStackAnotherStone(records: Readonly<Record<string, number>> | null | undefined): boolean {
  return readStoneTowerCount(records) < MAX_STONE_TOWER_STONES;
}

/**
 * 상한(`MAX_STONE_TOWER_STONES`)을 넘지 않도록 보장하는 `set` 연산을 반환한다.
 * 이미 상한에 도달했으면 `null`을 반환한다.
 */
export function getAddStoneRecordOp(currentCount: number): StoneTowerRecordOp | null {
  const safe = clampStoneTowerCount(currentCount);
  if (safe >= MAX_STONE_TOWER_STONES) return null;
  return {
    id: STONE_TOWER_RECORD_ID,
    mode: "set",
    value: safe + 1,
  };
}

export function createAddStoneMutation(
  records: Readonly<Record<string, number>> | null | undefined,
): StoneTowerMutation | null {
  const op = getAddStoneRecordOp(readStoneTowerCount(records));
  if (!op) return null;
  return { recordOps: [op] };
}
