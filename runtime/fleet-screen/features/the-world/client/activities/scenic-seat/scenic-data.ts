import type { WorldRegionId } from "../../engine/regions/region-contract.js";
import { REGION_PLACEMENTS } from "../../engine/regions/region-layout.js";
import { ALPINE_OVERLOOK } from "../../engine/regions/alpine/alpine-terrain.js";
import { gorgePoint } from "../../engine/regions/canyon/canyon-shape.js";
import { hill as mapleHill } from "../../engine/regions/maple/maple-layout.js";
import { point as sunflowerPoint } from "../../engine/regions/sunflower/farm-layout.js";
import { HALL as WETLAND_HALL, local as wetlandLocal } from "../../engine/regions/wetland/marsh-layout.js";
import type { WorldTimeMode } from "../../../shared/world-types.js";
import type { ActivityLocalizedText, WorldSeatSpec } from "../activity-contract.js";

export type ScenicTimePhase = "day" | "sunset" | "night";

export interface ScenicTimeImpression {
  readonly title: ActivityLocalizedText;
  readonly line: ActivityLocalizedText;
}

export interface ScenicSeatSpecData {
  readonly regionId: WorldRegionId;
  /** 공용 기록 키 및 착석 ID (`scenic:<regionId>`). */
  readonly seatId: string;
  readonly recordId: string;
  /** 지역 중심 기준 벤치·착석 좌표. */
  readonly lx: number;
  readonly lz: number;
  /** 앉은 몽글이 바라보는 지역 기준 목표 좌표. */
  readonly faceLx: number;
  readonly faceLz: number;
  /** 일어날 때 돌아갈 안전 보행 좌표(지역 기준). */
  readonly exitLx: number;
  readonly exitLz: number;
  readonly name: ActivityLocalizedText;
  readonly prompt: ActivityLocalizedText;
  readonly benchWoodColor: number;
  readonly benchFrameColor: number;
  readonly cushionColor: number;
  readonly lanternColor: number;
  readonly camera: {
    readonly dist: number;
    readonly pitch: number;
    readonly fov: number;
    readonly orbitSpeed: number;
    readonly lookHeight: number;
    /** 플레이어가 바라보는 방향 대비 카메라 뒤쪽 회전 오프셋(rad). */
    readonly yawOffset: number;
  };
  readonly views: Readonly<Record<ScenicTimePhase, ScenicTimeImpression>>;
}

const canyonFallsSeat = gorgePoint(-12, true, 6.2);
const canyonFallsExit = gorgePoint(-13.4, true, 5.2);
const mapleDeckSeat = mapleHill(-8.0, 10.8);
const mapleDeckExit = mapleHill(-8.6, 9.5);
const mapleDeckFace = mapleHill(-12.0, 40.0);
const sunflowerSeat = sunflowerPoint(-8.0, -45.5);
const sunflowerExit = sunflowerPoint(-8.0, -44.0);
const sunflowerFace = sunflowerPoint(-4.0, 10.0);
const wetlandSeat = wetlandLocal(WETLAND_HALL.u, WETLAND_HALL.v + 3.2);
const wetlandExit = wetlandLocal(WETLAND_HALL.u, WETLAND_HALL.v + 1.8);
const wetlandFace = wetlandLocal(WETLAND_HALL.u, WETLAND_HALL.v + 28.0);

/**
 * 8개 명소 각각의 명당 자리 정의.
 * 모든 좌표는 각 지역 지형·데크·충돌체와 겹치지 않도록 실측 검증된 자리다.
 */
export const SCENIC_SEATS: readonly ScenicSeatSpecData[] = [
  {
    regionId: "forest",
    seatId: "scenic:forest",
    recordId: "scenic:forest",
    lx: 5.0,
    lz: -52.0,
    faceLx: 0.0,
    faceLz: -66.0,
    exitLx: 3.6,
    exitLz: -51.2,
    name: { ko: "유적의 숲 쉼터", en: "Ruins Forest Seat" },
    prompt: { ko: "유적의 숲 명당에 앉아 쉬기", en: "Rest at Ruins Forest seat" },
    benchWoodColor: 0x7a5738,
    benchFrameColor: 0x5c6958,
    cushionColor: 0x4b8756,
    lanternColor: 0xffe4a0,
    camera: { dist: 6.1, pitch: 0.16, fov: 44, orbitSpeed: 0, lookHeight: 1.38, yawOffset: -0.46 },
    views: {
      day: {
        title: { ko: "초록 그늘 아래 고대 탑", en: "Ancient Tower in Forest Shade" },
        line: {
          ko: "거목 사이로 스며드는 초록 볕이 낡은 돌탑 마당을 차분히 덮습니다.",
          en: "Green sunlight filters through giant boughs across the mossy tower court.",
        },
      },
      sunset: {
        title: { ko: "노을을 머금은 숲속 유적", en: "Amber Light on Ancient Stone" },
        line: {
          ko: "기울어진 햇살이 이끼 낀 석탑과 고사리 잎을 따뜻한 호박빛으로 물들입니다.",
          en: "Low amber rays gild the weathered tower stones and fern fronds.",
        },
      },
      night: {
        title: { ko: "빛버섯과 별빛이 감도는 숲", en: "Glow-Mushrooms Under Starlight" },
        line: {
          ko: "길가 빛버섯이 은은하게 켜지고, 높은 탑 꼭대기 너머로 밤별이 내려앉습니다.",
          en: "Roadside glow-mushrooms awaken as stars settle above the silent spire.",
        },
      },
    },
  },
  {
    regionId: "harbor",
    seatId: "scenic:harbor",
    recordId: "scenic:harbor",
    lx: 67.2,
    lz: -30.0,
    faceLx: 96.0,
    faceLz: -34.0,
    exitLx: 65.6,
    exitLz: -30.0,
    name: { ko: "해군기지 주 부두 벤치", en: "Naval Base Pier Bench" },
    prompt: { ko: "주 부두 전망대에 앉아 쉬기", en: "Rest on the pier lookout bench" },
    benchWoodColor: 0x8f6b4a,
    benchFrameColor: 0x2f536e,
    cushionColor: 0x3b8ea5,
    lanternColor: 0xfff0b8,
    camera: { dist: 5.9, pitch: 0.16, fov: 45, orbitSpeed: 0, lookHeight: 1.32, yawOffset: -0.44 },
    views: {
      day: {
        title: { ko: "윤슬이 반짝이는 푸른 바다", en: "Sunlit Ripples on Open Sea" },
        line: {
          ko: "갈매기가 방파제 위로 선회하고, 부두 끝까지 맑은 바닷바람이 불어옵니다.",
          en: "Gulls wheel over the breakwater as a bright sea breeze crosses the pier.",
        },
      },
      sunset: {
        title: { ko: "붉게 타오르는 수평선", en: "Crimson Horizon at the Pier" },
        line: {
          ko: "잔물결마다 주황빛 노을이 부서지고, 정박한 배들이 느긋하게 흔들립니다.",
          en: "Tangerine twilight shimmers on every ripple while anchored boats sway.",
        },
      },
      night: {
        title: { ko: "신호탑 불빛이 스치는 밤바다", en: "Signal Tower at Night" },
        line: {
          ko: "북쪽 신호탑의 회전 불빛이 어두운 바다를 천천히 쓸고 지나갑니다.",
          en: "The northern signal tower sweeps its warm arc across the quiet dark tide.",
        },
      },
    },
  },
  {
    regionId: "canyon",
    seatId: "scenic:canyon",
    recordId: "scenic:canyon",
    lx: canyonFallsSeat.x,
    lz: canyonFallsSeat.z,
    faceLx: -78.0,
    faceLz: 10.0,
    exitLx: canyonFallsExit.x,
    exitLz: canyonFallsExit.z,
    name: { ko: "협곡 폭포 전망석", en: "Canyon Falls Overlook" },
    prompt: { ko: "협곡 폭포 명당에 앉아 쉬기", en: "Rest at Canyon Falls seat" },
    benchWoodColor: 0xb06c43,
    benchFrameColor: 0x7d3b27,
    cushionColor: 0xd98a4e,
    lanternColor: 0xffd28a,
    camera: { dist: 5.9, pitch: 0.17, fov: 45, orbitSpeed: 0, lookHeight: 1.32, yawOffset: 0.22 },
    views: {
      day: {
        title: { ko: "청록 물보라가 피는 붉은 협곡", en: "Turquoise Mist in Red Gorge" },
        line: {
          ko: "높은 붉은 절벽 사이로 쏟아지는 폭포가 시원한 물안개를 피워 올립니다.",
          en: "Sunlight catches the waterfall plunging between towering crimson cliffs.",
        },
      },
      sunset: {
        title: { ko: "노을에 불타는 적색 암벽", en: "Blazing Red Mesa at Dusk" },
        line: {
          ko: "저녁빛을 받은 협곡 암벽이 한층 깊게 달아오르며 계곡 바닥에 긴 그림자를 눕힙니다.",
          en: "Dusk ignites the layered sandstone walls and casts long shadows down the gorge.",
        },
      },
      night: {
        title: { ko: "별빛 아래 흐르는 협곡 물길", en: "Starlit River Through the Gorge" },
        line: {
          ko: "선반길 등불이 바위 틈을 비추고, 어둠 속에서도 폭포의 울림이 고요히 퍼집니다.",
          en: "Trail lanterns warm the ledge while the waterfall hums beneath the stars.",
        },
      },
    },
  },
  {
    regionId: "alpine",
    seatId: "scenic:alpine",
    recordId: "scenic:alpine",
    lx: ALPINE_OVERLOOK.x + 3.6,
    lz: ALPINE_OVERLOOK.z + 1.2,
    faceLx: ALPINE_OVERLOOK.x + 48.0,
    faceLz: ALPINE_OVERLOOK.z + 2.0,
    exitLx: ALPINE_OVERLOOK.x + 2.1,
    exitLz: ALPINE_OVERLOOK.z + 1.8,
    name: { ko: "고산 정상 전망대 자리", en: "Alpine Summit Seat" },
    prompt: { ko: "고산 정상 명당에 앉아 쉬기", en: "Rest at Alpine Summit seat" },
    benchWoodColor: 0x70584a,
    benchFrameColor: 0x4a5d73,
    cushionColor: 0x7cb7d9,
    lanternColor: 0xfff3cc,
    camera: { dist: 5.9, pitch: 0.15, fov: 45, orbitSpeed: 0, lookHeight: 1.32, yawOffset: -0.42 },
    views: {
      day: {
        title: { ko: "발아래 펼쳐진 초원과 설산 능선", en: "Snow Ridge Above the Valley" },
        line: {
          ko: "해발 66m 정상에서 눈 덮인 능선 너머로 아득한 초원 마을이 한눈에 들어옵니다.",
          en: "From the 66m summit, snowy ridges open onto the entire meadow valley below.",
        },
      },
      sunset: {
        title: { ko: "장밋빛으로 물드는 만년설", en: "Alpenglow on the High Peaks" },
        line: {
          ko: "하얀 설원이 분홍과 금빛 노을을 머금어 하늘과 능선의 경계가 부드럽게 녹아듭니다.",
          en: "Alpenglow washes the snowfields in rose and gold along the horizon.",
        },
      },
      night: {
        title: { ko: "별과 오로라에 가장 가까운 자리", en: "Closest Seat to Stars & Aurora" },
        line: {
          ko: "시린 산공기 위로 쏟아질 듯한 별빛과 푸른 오로라 장막이 가까이 드리웁니다.",
          en: "Crisp summit air brings the stars and aurora ribbons right overhead.",
        },
      },
    },
  },
  {
    regionId: "maple",
    seatId: "scenic:maple",
    recordId: "scenic:maple",
    lx: mapleDeckSeat.x,
    lz: mapleDeckSeat.z,
    faceLx: mapleDeckFace.x,
    faceLz: mapleDeckFace.z,
    exitLx: mapleDeckExit.x,
    exitLz: mapleDeckExit.z,
    name: { ko: "단풍 천문대 마루 자리", en: "Maple Observatory Deck Seat" },
    prompt: { ko: "단풍 천문대 명당에 앉아 쉬기", en: "Rest at Maple Observatory seat" },
    benchWoodColor: 0x80442c,
    benchFrameColor: 0x203554,
    cushionColor: 0xd95830,
    lanternColor: 0xffd991,
    camera: { dist: 5.7, pitch: 0.17, fov: 44, orbitSpeed: 0, lookHeight: 1.32, yawOffset: -0.42 },
    views: {
      day: {
        title: { ko: "붉게 타는 단풍 언덕 전망", en: "Crimson Maple Slope" },
        line: {
          ko: "천문대 마루 발치로 붉고 노란 단풍 물결이 언덕 아래까지 이어집니다.",
          en: "Scarlet and gold maple canopies cascade down the hillside below the deck.",
        },
      },
      sunset: {
        title: { ko: "석양과 하나 되는 가을 숲", en: "Autumn Leaves in Sunset Glow" },
        line: {
          ko: "저녁 햇살이 단풍 잎맥마다 스며들어 언덕 전체가 금빛으로 반짝입니다.",
          en: "Sunset light ignites every maple leaf until the whole hill glows amber.",
        },
      },
      night: {
        title: { ko: "천문대 돔과 별자리 밤하늘", en: "Observatory Dome & Starry Sky" },
        line: {
          ko: "천천히 도는 천문대 돔 옆에서 마루 등불을 벗 삼아 별자리를 올려다봅니다.",
          en: "Beside the turning dome, warm deck lanterns frame a tranquil night sky.",
        },
      },
    },
  },
  {
    regionId: "sunflower",
    seatId: "scenic:sunflower",
    recordId: "scenic:sunflower",
    lx: sunflowerSeat.x,
    lz: sunflowerSeat.z,
    faceLx: sunflowerFace.x,
    faceLz: sunflowerFace.z,
    exitLx: sunflowerExit.x,
    exitLz: sunflowerExit.z,
    name: { ko: "해바라기 언덕 전망 벤치", en: "Sunflower Hill Bench" },
    prompt: { ko: "해바라기 언덕 명당에 앉아 쉬기", en: "Rest at Sunflower Hill seat" },
    benchWoodColor: 0x9c6e3b,
    benchFrameColor: 0x5c4329,
    cushionColor: 0xe6a82e,
    lanternColor: 0xffe699,
    camera: { dist: 5.9, pitch: 0.11, fov: 45, orbitSpeed: 0, lookHeight: 1.32, yawOffset: -0.44 },
    views: {
      day: {
        title: { ko: "햇살을 따라 흔들리는 황금 밭", en: "Golden Sea of Sunflowers" },
        line: {
          ko: "풍차 날개가 느긋하게 돌고, 언덕 가득한 해바라기가 바람결에 출렁입니다.",
          en: "The windmill turns lazily while waves of golden sunflowers ripple in the breeze.",
        },
      },
      sunset: {
        title: { ko: "꿀빛 노을이 내리는 농장 언덕", en: "Honey-Lit Farm at Sunset" },
        line: {
          ko: "노을빛이 짚단과 붉은 헛간을 감싸며 들판 전체가 포근한 꿀색으로 물듭니다.",
          en: "Honeyed evening light wraps the hay bales, red barn, and blooming rows.",
        },
      },
      night: {
        title: { ko: "가로등이 켜진 고요한 들판", en: "Lantern-Lit Quiet Fields" },
        line: {
          ko: "꽃밭 사이 목재 등불이 하나씩 켜지고, 서늘한 밤바람이 풍차 언덕을 스칩니다.",
          en: "Wooden farm lamps glow across the hushed rows under a gentle night wind.",
        },
      },
    },
  },
  {
    regionId: "wetland",
    seatId: "scenic:wetland",
    recordId: "scenic:wetland",
    lx: wetlandSeat.x,
    lz: wetlandSeat.z,
    faceLx: wetlandFace.x,
    faceLz: wetlandFace.z,
    exitLx: wetlandExit.x,
    exitLz: wetlandExit.z,
    name: { ko: "습지 연꽃 정자 쉼터", en: "Wetland Pavilion Seat" },
    prompt: { ko: "습지 연꽃 정자 명당에 앉아 쉬기", en: "Rest at Wetland Pavilion seat" },
    benchWoodColor: 0x854e32,
    benchFrameColor: 0x1e5c5e,
    cushionColor: 0x3b9c8c,
    lanternColor: 0xffc978,
    camera: { dist: 4.8, pitch: 0.15, fov: 44, orbitSpeed: 0, lookHeight: 1.24, yawOffset: -0.38 },
    views: {
      day: {
        title: { ko: "버드나무와 연잎이 비치는 호수", en: "Willows & Lotus Pond" },
        line: {
          ko: "팔각 정자 그늘에 앉아 잔잔한 수면 위 연잎과 늘어진 버드나무를 바라봅니다.",
          en: "From the octagonal pavilion shade, weeping willows and lily pads drift over calm water.",
        },
      },
      sunset: {
        title: { ko: "노을빛이 번지는 잔잔한 습지", en: "Mirror Water at Dusk" },
        line: {
          ko: "정자 처마 등불에 불이 오르기 시작하고, 습지 호수가 복숭아빛 하늘을 비춥니다.",
          en: "Pavilion eaves begin to glow as the still marsh mirrors a peach-tinted sky.",
        },
      },
      night: {
        title: { ko: "반딧불이 춤추는 물 위 정자", en: "Fireflies Over the Water Pavilion" },
        line: {
          ko: "수면 위로 반딧불이 별처럼 떠다니고, 정자 등불이 물결에 길게 번집니다.",
          en: "Fireflies drift like low stars above the marsh while lantern reflections shimmer.",
        },
      },
    },
  },
  {
    regionId: "springs",
    seatId: "scenic:springs",
    recordId: "scenic:springs",
    lx: -24.5,
    lz: 3.0,
    faceLx: -4.0,
    faceLz: -8.0,
    exitLx: -25.4,
    exitLz: 2.4,
    name: { ko: "버섯숲 온천 전망 자리", en: "Mushroom Springs Overlook" },
    prompt: { ko: "온천 버섯숲 명당에 앉아 쉬기", en: "Rest at Mushroom Springs seat" },
    benchWoodColor: 0x7c4830,
    benchFrameColor: 0x36695d,
    cushionColor: 0x40b5a4,
    lanternColor: 0xffdf9e,
    camera: { dist: 6.0, pitch: 0.17, fov: 45, orbitSpeed: 0, lookHeight: 1.32, yawOffset: -0.44 },
    views: {
      day: {
        title: { ko: "하얀 김이 피어오르는 버섯 계곡", en: "Steaming Pools & Giant Caps" },
        line: {
          ko: "거대한 붉은·비취 버섯 갓 사이로 에메랄드빛 온천 김이 포근하게 피어오릅니다.",
          en: "Soft white steam rises from emerald pools beneath towering scarlet and jade mushrooms.",
        },
      },
      sunset: {
        title: { ko: "석양빛에 물드는 온천 수증기", en: "Rosy Steam at Twilight" },
        line: {
          ko: "노을을 머금은 온천 김이 버섯숲 골짜기마다 부드러운 안개처럼 번집니다.",
          en: "Sunset hues tint the drifting bath steam into ribbons of warm rose mist.",
        },
      },
      night: {
        title: { ko: "야광 버섯과 석등이 비추는 밤", en: "Bioluminescent Grove at Night" },
        line: {
          ko: "달빛과 석등, 빛나는 버섯 갓이 어우러져 숲속 온천이 몽환적으로 빛납니다.",
          en: "Stone lanterns and glowing mushroom caps bathe the steaming pools in night magic.",
        },
      },
    },
  },
];

export const SCENIC_SEATS_BY_ID: Readonly<Record<string, ScenicSeatSpecData>> = Object.fromEntries(
  SCENIC_SEATS.map((seat) => [seat.seatId, seat]),
);

export const SCENIC_TIME_PHASE_LABELS: Readonly<Record<ScenicTimePhase, ActivityLocalizedText>> = {
  day: { ko: "낮", en: "Day" },
  sunset: { ko: "노을", en: "Sunset" },
  night: { ko: "밤", en: "Night" },
};

export function resolveScenicTimePhase(timeMode: WorldTimeMode, nightFactor: number): ScenicTimePhase {
  if (timeMode === "day") return "day";
  if (timeMode === "sunset") return "sunset";
  if (timeMode === "night") return "night";
  if (nightFactor >= 0.65) return "night";
  if (nightFactor >= 0.12) return "sunset";
  return "day";
}

export function getScenicWorldCoords(seat: ScenicSeatSpecData): {
  readonly x: number;
  readonly z: number;
  readonly faceX: number;
  readonly faceZ: number;
  readonly exitX: number;
  readonly exitZ: number;
} {
  const placement = REGION_PLACEMENTS[seat.regionId];
  return {
    x: placement.x + seat.lx,
    z: placement.z + seat.lz,
    faceX: placement.x + seat.faceLx,
    faceZ: placement.z + seat.faceLz,
    exitX: placement.x + seat.exitLx,
    exitZ: placement.z + seat.exitLz,
  };
}

/**
 * player-controller.ts가 `seat.x + (seat.faceX - seat.x) * 0.18`을 카메라 주시점으로 쓰므로,
 * 시선 벡터 길이를 5.5m로 정규화해 앉은 몽글과 앞쪽 풍경이 화면 중앙-상단에 함께 담기게 한다.
 */
const SCENIC_FACE_VECTOR_M = 5.5;

export function buildScenicSeatSpec(seat: ScenicSeatSpecData, timePhase: ScenicTimePhase): WorldSeatSpec {
  const coords = getScenicWorldCoords(seat);
  const view = seat.views[timePhase];
  const dx = coords.faceX - coords.x;
  const dz = coords.faceZ - coords.z;
  const dist = Math.hypot(dx, dz) || 1;
  const normFaceX = coords.x + (dx / dist) * SCENIC_FACE_VECTOR_M;
  const normFaceZ = coords.z + (dz / dist) * SCENIC_FACE_VECTOR_M;
  const faceYaw = Math.atan2(dx, dz);
  return {
    id: seat.seatId,
    kind: "scenic",
    x: coords.x,
    z: coords.z,
    yOffset: 0.24,
    faceX: normFaceX,
    faceZ: normFaceZ,
    exitX: coords.exitX,
    exitZ: coords.exitZ,
    pose: "sit",
    allowDoze: true,
    showFocusTimer: true,
    camera: {
      dist: seat.camera.dist,
      pitch: seat.camera.pitch,
      fov: seat.camera.fov,
      orbitSpeed: seat.camera.orbitSpeed,
      lookHeight: seat.camera.lookHeight,
      initialYaw: faceYaw + Math.PI + seat.camera.yawOffset,
    },
    bannerLabel: {
      ko: `${seat.name.ko} · ${view.title.ko}`,
      en: `${seat.name.en} · ${view.title.en}`,
    },
  };
}

export function countVisitedScenicSeats(records: Readonly<Record<string, number>>): number {
  let count = 0;
  for (let i = 0; i < SCENIC_SEATS.length; i += 1) {
    const recordId = SCENIC_SEATS[i]!.recordId;
    if ((records[recordId] ?? 0) > 0) count += 1;
  }
  return count;
}
