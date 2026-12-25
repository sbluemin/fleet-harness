/**
 * 더 월드 크기(m)의 단일 진실.
 *
 * - 1부는 `WORLD_PLAY_RADIUS`에서 "반경 ± 여백"으로 유도되어 반경을 바꾸면 함께 움직인다.
 * - 2부는 반경의 함수가 아니지만 현재 크기를 전제로 고른 값이다. 반경을 키울 때 각 주석을 따라 다시 정한다.
 */

/** 플레이어가 걸을 수 있는 원형 초원의 반경. */
export const WORLD_PLAY_RADIUS = 528;

// ── 1부. 반경에서 유도되는 크기 ─────────────────────────────

// 이동·배치 한계
/** 내비게이션 격자의 한 변 절반. */
export const WORLD_NAV_HALF_EXTENT = WORLD_PLAY_RADIUS - 2;
/** 비행 중 플레이어의 최대 반경. */
export const WORLD_FLIGHT_CLAMP = WORLD_PLAY_RADIUS - 6;
/** 지면 클릭 지점의 x·z 한계. */
export const WORLD_GROUND_PICK_CLAMP = WORLD_PLAY_RADIUS - 6;
/** 성탄 장식을 놓을 수 있는 최대 반경. */
export const WORLD_BOUND_RADIUS = WORLD_PLAY_RADIUS - 8;
/** 조망 카메라 주시점의 x·z 한계. */
export const WORLD_ORBIT_CLAMP = WORLD_PLAY_RADIUS - 10;
/** 마을·전초 캠프 중심의 최대 반경. */
export const MAX_WORLD_PLACE_RADIUS = WORLD_PLAY_RADIUS - 12;
/** 충돌체·길·풀 제거 구역 공간 격자의 한 변 절반. */
export const WORLD_SPATIAL_GRID_HALF_EXTENT = WORLD_PLAY_RADIUS + 10;
/** 동적 FX 전체를 감싸는 컬링 구체 반경. */
export const WORLD_FX_BOUND_RADIUS = WORLD_PLAY_RADIUS + 44;

// 미니맵 최대 투영 반경
export const WORLD_MINIMAP_MAX_RADIUS_COMPACT = WORLD_PLAY_RADIUS + 12;
export const WORLD_MINIMAP_MAX_RADIUS_EXPANDED = WORLD_PLAY_RADIUS + 20;

// 시냇물
/** 시냇물이 흐르는 x 범위의 절반. 양 끝은 고산·항구 지역(가장자리 |x| = 240) 안에서 지역의 물이 이어받는다. */
export const WORLD_BROOK_SPAN_HALF_X = 252;
/** 수면 평면의 x 길이. */
export const WORLD_BROOK_PLANE_WIDTH = (WORLD_BROOK_SPAN_HALF_X + 12) * 2;
/** 이 |x|부터 수면을 그리지 않는다. */
export const WORLD_BROOK_DISCARD_X = WORLD_BROOK_SPAN_HALF_X - 0.2;
/** 수면 알파가 옅어지기 시작하는 |x|. */
export const WORLD_BROOK_FADE_START_X = WORLD_BROOK_SPAN_HALF_X - 4.5;

// 지형 메쉬와 외곽 산맥(산맥은 플레이 반경에서 솟기 시작한다)
/** 정사각 지형의 한 변. 지형 구획(352m)의 배수로 둔다. */
export const WORLD_TERRAIN_SIZE = (WORLD_PLAY_RADIUS + 176) * 2;
/** 산맥 높이가 끝까지 오르는 반경. */
export const WORLD_RIM_RISE_END_RADIUS = WORLD_PLAY_RADIUS + 172;
/** 앞 언덕 어깨가 가장 높은 반경과 사라지는 반경. */
export const WORLD_RIM_SHOULDER_PEAK_RADIUS = WORLD_PLAY_RADIUS + 65;
export const WORLD_RIM_SHOULDER_END_RADIUS = WORLD_PLAY_RADIUS + 122;
/** 언덕 정점 색이 완성되는 반경. */
export const WORLD_RIM_COLOR_END_RADIUS = WORLD_PLAY_RADIUS + 129;
/** 상부 능선 연무 구간. */
export const WORLD_RIM_MIST_START_RADIUS = WORLD_PLAY_RADIUS + 69;
export const WORLD_RIM_MIST_END_RADIUS = WORLD_PLAY_RADIUS + 179;
/** 지형 셰이더의 능선 음영·골짜기 안개·대기 원근 구간. */
export const WORLD_RIM_ATMO_START_RADIUS = WORLD_PLAY_RADIUS - 10;
export const WORLD_RIM_RIDGE_SHADE_END_RADIUS = WORLD_PLAY_RADIUS + 32;
export const WORLD_RIM_VALLEY_MIST_END_RADIUS = WORLD_PLAY_RADIUS + 48;
export const WORLD_RIM_ATMO_END_RADIUS = WORLD_PLAY_RADIUS + 168;

// 지평선 수목 띠(앞층·뒤층)와 그 대기 원근 구간
export const WORLD_HORIZON_FRONT_MIN_RADIUS = WORLD_PLAY_RADIUS + 6;
export const WORLD_HORIZON_FRONT_MAX_RADIUS = WORLD_PLAY_RADIUS + 28;
export const WORLD_HORIZON_BACK_MIN_RADIUS = WORLD_PLAY_RADIUS + 40;
export const WORLD_HORIZON_BACK_MAX_RADIUS = WORLD_PLAY_RADIUS + 72;
export const WORLD_HORIZON_ATMO_START_RADIUS = WORLD_PLAY_RADIUS - 4;
export const WORLD_HORIZON_ATMO_END_RADIUS = WORLD_PLAY_RADIUS + 89;

// 플레이 반경 안쪽 가장자리의 자연물 띠
/** 산기슭 숲 띠의 안쪽 반경. */
export const WORLD_FOOTHILL_GROVE_MIN_RADIUS = WORLD_PLAY_RADIUS - 28;
/** 산맥 경계 암반 띠의 안쪽 반경. */
export const WORLD_FOOTHILL_CRAG_MIN_RADIUS = WORLD_PLAY_RADIUS - 15.5;
/** 황금 반딧불이가 퍼지는 최대 반경. */
export const WORLD_GOLDEN_FIREFLY_MAX_RADIUS = WORLD_PLAY_RADIUS - 8;

// ── 2부. 현재 크기를 전제로 한 고정값 ───────────────────────

// 하늘·카메라
/** 하늘 돔은 원점에 고정된다. 반경을 키우면 지형 모서리와 카메라를 모두 감싸도록 함께 키운다. */
export const WORLD_SKY_DOME_RADIUS = 1500;
/** 가장자리에 선 카메라에서 돔 반대편까지 닿아야 한다. 돔을 키우면 함께 키우고 깊이 정밀도를 확인한다. */
export const WORLD_CAMERA_FAR = 2200;
/** 원점 기준 유성 고도 구의 반경. 하늘 돔 안쪽, 산맥 바깥쪽에 있어야 한다. */
export const WORLD_METEOR_DOME_RADIUS = 1080;
/** 원점 기준 오로라 리본의 위·아래 반경. 플레이어가 리본 밖으로 나가지 않도록 키운다. */
export const WORLD_AURORA_TOP_RADIUS = 900;
export const WORLD_AURORA_BOTTOM_RADIUS = 980;
/** 무지개의 고정 z. 넓어진 초원 안에 서지 않도록 산맥 쪽으로 옮긴다. */
export const WORLD_RAINBOW_Z = -560;
/** 지수 안개 농도(초기값·낮 기준값). 시야가 길어지면 외곽이 묻히지 않도록 낮춘다. */
export const WORLD_FOG_DENSITY_INITIAL = 0.0008;
export const WORLD_FOG_DENSITY_DAY = 0.00105;
/** 구름이 바람 방향으로 순환하는 범위의 절반. 구름별 시작 위치 표도 함께 넓힌다. */
export const WORLD_CLOUD_DRIFT_HALF = 900;
/** 이 구간 안쪽의 구름을 더 높인다. 산맥 위치에 맞춰 옮긴다. */
export const WORLD_CLOUD_INNER_LIFT_START_RADIUS = 560;
export const WORLD_CLOUD_INNER_LIFT_END_RADIUS = 720;

// 클릭 광선의 최대 거리(먼 조망 시점에서 맵 전체를 클릭하려면 늘린다)
/** 마을·지면 클릭. */
export const WORLD_GROUND_PICK_MAX_DIST = 2000;
export const WORLD_DISTRICT_PICK_MAX_DIST = 900;
export const WORLD_LANDMARK_PICK_MAX_DIST = 220;
export const WORLD_TROPHY_PICK_MAX_DIST = 200;
export const WORLD_PLAZA_PROP_PICK_MAX_DIST = 180;

// 내비게이션(셀 수와 버퍼 크기는 반경의 제곱으로 늘어난다)
/** 메모리를 줄이려고 키우면 좁은 통로가 막히는지 확인한다. */
export const WORLD_NAV_CELL_SIZE = 1.30;
/** 맵을 가로지르는 탐색이 이 횟수 안에 끝나는지 확인한다. */
export const WORLD_NAV_MAX_ASTAR_POPS = 9000;
/** 경로 역추적 버퍼의 셀 수. 가장 긴 경로의 셀 수보다 커야 한다. */
export const WORLD_NAV_RAW_PATH_CAPACITY = 1024;
/** 평탄화된 경로의 최대 웨이포인트 수. 넘으면 경로가 목적지 전에 끊긴다. */
export const WORLD_NAV_MAX_WAYPOINTS = 40;

// 메쉬 분할과 인스턴스 예산(반경이 3배면 면적은 9배라서 그대로 두면 밀도가 1/9이 된다)
/** 수면 평면의 x 분할 수. 평면이 길어지면 같은 비율로 늘린다. */
export const WORLD_BROOK_PLANE_SEGMENTS_X = 260;
/** 이 반경 안의 풀·들꽃은 리빌드 때 한꺼번에 심는다. 바깥은 카메라가 다가간 구획만 심으므로 이동 반경과 함께 키우지 않는다. */
export const WORLD_MEADOW_CORE_RADIUS = 176;
/** 풀·들꽃 구획의 한 변(m). LOD 거리보다 충분히 작아야 한다. */
export const WORLD_GRASS_TILE_SPAN = 44;
export const WORLD_FLOWER_TILE_SPAN = 176 / 3;
/** 바깥 초원에서 1m²마다 심어 보는 자리 수. 중심 초원 가장자리의 밀도와 맞춘다. */
export const WORLD_OUTER_GRASS_DENSITY = 0.273;
export const WORLD_OUTER_FLOWER_DENSITY = 0.042;
/** 중심 초원에 심는 풀·들꽃 총량과 구획당 상한. */
export const WORLD_MAX_GRASS = 28000;
export const WORLD_MAX_GRASS_PER_CHUNK = 1100;
export const WORLD_MAX_FLOWERS = 5400;
export const WORLD_MAX_FLOWERS_PER_CHUNK = 360;
/** 초원 전역에 흩뿌리는 반딧불이 수. */
export const WORLD_MAX_FIREFLIES = 128;
export const WORLD_MAX_GOLDEN_FIREFLIES = 240;
/** 지평선 수목 수. 둘레에 비례해 늘리지 않으면 띠에 틈이 생긴다. */
export const WORLD_HORIZON_FRONT_COUNT = 396;
export const WORLD_HORIZON_BACK_COUNT = 312;
/** 산기슭 숲·암반 수. 지평선 수목처럼 둘레에 비례해 늘린다. */
export const WORLD_FOOTHILL_GROVE_COUNT = 96;
export const WORLD_FOOTHILL_CRAG_COUNT = 120;

// 배치
/** 광장 둘레의 손으로 놓은 숲 밖에서 숲 군락을 흩뿌리는 격자 한 칸과 시작 반경. */
export const WORLD_GROVE_CELL = 44;
export const WORLD_GROVE_MIN_RADIUS = 72;
/** 한 땅에 두 종씩만 자라 지역마다 숲 인상이 다르고, 종마다 생기는 그리기 호출도 적다. */
export const WORLD_GROVE_BIOME_CELL = 210;
/** 비행용 하늘 고리가 놓인 타원의 두 반지름. 넓어진 맵에 맞춰 코스를 다시 정한다. */
export const WORLD_SKY_RING_RADIUS_X = 150;
export const WORLD_SKY_RING_RADIUS_Z = 138;
/** 산맥 위 랜드마크 좌표. 반경을 키우면 초원 안쪽에 남으므로 새 산기슭으로 옮긴다. */
export const WORLD_OUTER_LIGHTHOUSE_POS = { x: -470, z: -297 } as const;
export const WORLD_OUTER_GAZEBO_POS = { x: 393, z: -393 } as const;
/** 오솔길 셰이더가 물가 페이드를 계산하는 |x| 한계. 길이 더 멀리서 시냇물과 만나면 늘린다. */
export const WORLD_ROAD_BROOK_FADE_HALF_X = 178;

/** GLSL float 리터럴로 쓴다. 소수 첫째 자리까지만 남긴다. */
export function worldGlslFloat(value: number): string {
  return value.toFixed(1);
}
