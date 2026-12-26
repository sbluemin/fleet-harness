import { REGION_PLACEMENTS } from "../../engine/regions/region-layout.js";
import { POOLS } from "../../engine/regions/springs/springs-layout.js";
import type { WorldWeatherMode } from "../../../shared/world-types.js";
import type { ActivityLocalizedText, WorldSeatSpec } from "../activity-contract.js";

export type OnsenPoolId = "onsen:lower" | "onsen:middle" | "onsen:upper";

export interface OnsenWeatherScene {
  readonly badge: ActivityLocalizedText;
  readonly title: ActivityLocalizedText;
  readonly line: ActivityLocalizedText;
  readonly steamOpacity: number;
  readonly steamScale: number;
  readonly steamTintHex: number;
  readonly rippleTintHex: number;
  readonly sparkleHex: number;
}

export interface OnsenPoolSpecData {
  readonly id: OnsenPoolId;
  /** `springs-layout.ts` `POOLS` 배열의 인덱스. */
  readonly poolIndex: 0 | 1 | 2;
  /** 상호작용 칩(E) 기준 지역 좌표(보행 가능 구역). */
  readonly spotLx: number;
  readonly spotLz: number;
  /** 실제 입욕 착석 좌표(반드시 해당 `POOLS[poolIndex]` 내부). */
  readonly seatLx: number;
  readonly seatLz: number;
  /** 입욕 중 바라볼 목표 좌표(지역 기준). */
  readonly faceLx: number;
  readonly faceLz: number;
  /** 기상 시 돌아갈 안전 지면 좌표(지역 기준). */
  readonly exitLx: number;
  readonly exitLz: number;
  /** 탕 가장자리 목재 통·수건 표식을 놓을 자리(이미 정자 데크 소품이 있는 아랫탕은 null). */
  readonly markerProp: { readonly lx: number; readonly lz: number; readonly yaw: number } | null;
  readonly name: ActivityLocalizedText;
  readonly subtitle: ActivityLocalizedText;
  readonly prompt: ActivityLocalizedText;
  readonly camera: {
    readonly dist: number;
    readonly pitch: number;
    readonly fov: number;
    readonly orbitSpeed: number;
    readonly lookHeight: number;
    readonly yawOffset: number;
  };
}

export const ONSEN_RECORD_ID = "onsen:soaks" as const;

/**
 * 탕 바닥(`pool.level - 1.2`) 기준 입욕 높이 보정(m).
 * 몽글 몸통 중심이 수면 부근에 걸치고 얼굴·눈이 김 위로 포근하게 드러나도록 맞춘다.
 */
export const ONSEN_SOAK_Y_OFFSET = 0.80 as const;

/**
 * `springs-layout.ts`의 `POOLS` 세 탕에 대응하는 입욕 자리.
 * 입욕제 활동(8)이 `seat.x`/`seat.z`에서 가장 가까운 `POOLS` 항목을 찾으므로
 * 모든 `seatLx`/`seatLz`는 해당 탕 원 안쪽(반지름 2m 이내 중심 부근)에 둔다.
 */
export const ONSEN_POOLS: readonly OnsenPoolSpecData[] = [
  {
    id: "onsen:lower",
    poolIndex: 0,
    spotLx: 4.0,
    spotLz: 19.2,
    seatLx: 4.0,
    seatLz: 13.8,
    faceLx: 6.0,
    faceLz: -4.0,
    exitLx: 4.0,
    exitLz: 20.6,
    markerProp: null,
    name: { ko: "아랫탕", en: "Lower Pavilion Bath" },
    subtitle: { ko: "정자 앞 넓은 노천탕", en: "Wide open bath by the lacquer pavilion" },
    prompt: { ko: "아랫탕에 몸 담그기", en: "Soak in the Lower Bath" },
    camera: { dist: 5.5, pitch: 0.23, fov: 44, orbitSpeed: 0.04, lookHeight: 0.84, yawOffset: 0.56 },
  },
  {
    id: "onsen:middle",
    poolIndex: 1,
    spotLx: -21.2,
    spotLz: -7.0,
    seatLx: -11.5,
    seatLz: -7.0,
    faceLx: 2.0,
    faceLz: -7.0,
    exitLx: -21.8,
    exitLz: -7.0,
    markerProp: { lx: -20.8, lz: -5.3, yaw: 0.35 },
    name: { ko: "가운뎃탕", en: "Middle Mushroom Bath" },
    subtitle: { ko: "붉은 거대 버섯 아래 계단탕", en: "Terraced pool beneath scarlet mushrooms" },
    prompt: { ko: "가운뎃탕에 몸 담그기", en: "Soak in the Middle Bath" },
    camera: { dist: 5.4, pitch: 0.23, fov: 44, orbitSpeed: 0.04, lookHeight: 0.84, yawOffset: -0.52 },
  },
  {
    id: "onsen:upper",
    poolIndex: 2,
    spotLx: 10.0,
    spotLz: -34.0,
    seatLx: 3.2,
    seatLz: -27.2,
    faceLx: 0.0,
    faceLz: -10.0,
    exitLx: 10.6,
    exitLz: -34.6,
    markerProp: { lx: 11.4, lz: -32.6, yaw: -0.78 },
    name: { ko: "윗탕", en: "Upper Canopy Bath" },
    subtitle: { ko: "버섯숲을 내려다보는 높은 노천탕", en: "High overlook pool above the steaming grove" },
    prompt: { ko: "윗탕에 몸 담그기", en: "Soak in the Upper Bath" },
    camera: { dist: 5.6, pitch: 0.22, fov: 45, orbitSpeed: 0.025, lookHeight: 0.92, yawOffset: 0.72 },
  },
];

export const ONSEN_POOLS_BY_ID: Readonly<Record<string, OnsenPoolSpecData>> = Object.fromEntries(
  ONSEN_POOLS.map((pool) => [pool.id, pool]),
);

export const ONSEN_WEATHER_SCENES: Readonly<Record<WorldWeatherMode, OnsenWeatherScene>> = {
  clear: {
    badge: { ko: "맑음", en: "Clear" },
    title: { ko: "햇살과 비취빛 온천 김", en: "Sunlit Jade Steam" },
    line: {
      ko: "맑은 하늘 아래 투명한 물결이 일렁이고, 대나무 물통 소리와 함께 하얀 김이 잔잔히 오릅니다.",
      en: "Warm turquoise ripples shimmer beneath a clear sky as gentle steam curls past the bamboo spout.",
    },
    steamOpacity: 0.52,
    steamScale: 1.0,
    steamTintHex: 0xf4fffe,
    rippleTintHex: 0xc2fff3,
    sparkleHex: 0xd8fff7,
  },
  sakura: {
    badge: { ko: "벚꽃", en: "Blossom" },
    title: { ko: "꽃잎이 떠다니는 봄빛 노천탕", en: "Floating Petals on Warm Water" },
    line: {
      ko: "분홍 벚꽃잎이 김 서린 수면 위로 내려앉아 잔물결을 따라 느리게 맴돕니다.",
      en: "Soft pink petals drift onto the steaming pool and circle gently on the warm ripples.",
    },
    steamOpacity: 0.58,
    steamScale: 1.06,
    steamTintHex: 0xffeef4,
    rippleTintHex: 0xffd1e2,
    sparkleHex: 0xffb8d2,
  },
  rain: {
    badge: { ko: "비", en: "Rain" },
    title: { ko: "빗방울 파문이 번지는 안개 온천", en: "Raindrop Rings in Misty Steam" },
    line: {
      ko: "따뜻한 탕 위로 빗방울이 잔잔한 동심원을 그리고, 버섯 갓 너머로 촉촉한 물안개가 번집니다.",
      en: "Raindrops tap concentric rings across the hot water while soft mist settles through the mushrooms.",
    },
    steamOpacity: 0.64,
    steamScale: 1.14,
    steamTintHex: 0xdceef7,
    rippleTintHex: 0xb5e6f8,
    sparkleHex: 0xaadcf5,
  },
  snow: {
    badge: { ko: "눈", en: "Snow" },
    title: { ko: "함박눈 속 포근한 설경 온천", en: "Snowfall Over Thick Hot Steam" },
    line: {
      ko: "차가운 눈송이가 닿기 전에 짙은 하얀 김이 피어오르며, 눈 쌓인 버섯숲의 겨울 정취를 품습니다.",
      en: "Thick luminous steam rises into drifting snowflakes amid the frost-dusted mushroom grove.",
    },
    steamOpacity: 0.78,
    steamScale: 1.28,
    steamTintHex: 0xe6f8ff,
    rippleTintHex: 0xdaf6ff,
    sparkleHex: 0xe8fbff,
  },
};

export function getOnsenPoolWaterLevel(pool: OnsenPoolSpecData): number {
  return POOLS[pool.poolIndex].level;
}

export function getOnsenPoolRadius(pool: OnsenPoolSpecData): number {
  return POOLS[pool.poolIndex].r;
}

export function getOnsenPoolWorldCoords(pool: OnsenPoolSpecData): {
  readonly poolCenterX: number;
  readonly poolCenterZ: number;
  readonly seatX: number;
  readonly seatZ: number;
  readonly faceX: number;
  readonly faceZ: number;
  readonly exitX: number;
  readonly exitZ: number;
  readonly waterY: number;
} {
  const placement = REGION_PLACEMENTS.springs;
  const rawPool = POOLS[pool.poolIndex];
  return {
    poolCenterX: placement.x + rawPool.x,
    poolCenterZ: placement.z + rawPool.z,
    seatX: placement.x + pool.seatLx,
    seatZ: placement.z + pool.seatLz,
    faceX: placement.x + pool.faceLx,
    faceZ: placement.z + pool.faceLz,
    exitX: placement.x + pool.exitLx,
    exitZ: placement.z + pool.exitLz,
    waterY: rawPool.level,
  };
}

export function findOnsenPoolForSeat(seat: WorldSeatSpec | null): OnsenPoolSpecData | null {
  if (!seat || seat.kind !== "onsen") return null;
  const byId = ONSEN_POOLS_BY_ID[seat.id];
  if (byId) return byId;
  const placement = REGION_PLACEMENTS.springs;
  const lx = seat.x - placement.x;
  const lz = seat.z - placement.z;
  let best: OnsenPoolSpecData | null = null;
  let bestDistSq = Infinity;
  for (let i = 0; i < ONSEN_POOLS.length; i += 1) {
    const candidate = ONSEN_POOLS[i]!;
    const raw = POOLS[candidate.poolIndex];
    const d2 = (lx - raw.x) ** 2 + (lz - raw.z) ** 2;
    if (d2 < bestDistSq) {
      bestDistSq = d2;
      best = candidate;
    }
  }
  return best;
}

const ONSEN_FACE_VECTOR_M = 5.0;

export function buildOnsenSeatSpec(pool: OnsenPoolSpecData, weather: WorldWeatherMode): WorldSeatSpec {
  const coords = getOnsenPoolWorldCoords(pool);
  const weatherScene = ONSEN_WEATHER_SCENES[weather];
  const dx = coords.faceX - coords.seatX;
  const dz = coords.faceZ - coords.seatZ;
  const dist = Math.hypot(dx, dz) || 1;
  const normFaceX = coords.seatX + (dx / dist) * ONSEN_FACE_VECTOR_M;
  const normFaceZ = coords.seatZ + (dz / dist) * ONSEN_FACE_VECTOR_M;
  const faceYaw = Math.atan2(dx, dz);
  return {
    id: pool.id,
    kind: "onsen",
    x: coords.seatX,
    z: coords.seatZ,
    yOffset: ONSEN_SOAK_Y_OFFSET,
    faceX: normFaceX,
    faceZ: normFaceZ,
    exitX: coords.exitX,
    exitZ: coords.exitZ,
    pose: "soak",
    allowDoze: true,
    showFocusTimer: true,
    camera: {
      dist: pool.camera.dist,
      pitch: pool.camera.pitch,
      fov: pool.camera.fov,
      orbitSpeed: pool.camera.orbitSpeed,
      lookHeight: pool.camera.lookHeight,
      initialYaw: faceYaw + pool.camera.yawOffset,
    },
    bannerLabel: {
      ko: `온천 ${pool.name.ko} · ${weatherScene.title.ko}`,
      en: `${pool.name.en} · ${weatherScene.title.en}`,
    },
    getBannerLabel: ({ weatherMode }) => {
      const liveScene = ONSEN_WEATHER_SCENES[weatherMode];
      return {
        ko: `온천 ${pool.name.ko} · ${liveScene.title.ko}`,
        en: `${pool.name.en} · ${liveScene.title.en}`,
      };
    },
  };
}
