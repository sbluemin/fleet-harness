import type { Color } from "three";
import { brookProfile, brookSlope } from "../../brook-geometry.js";
import type {
  RegionCollider,
  RegionGround,
  RegionLandmark,
  RegionOccluder,
  RegionPath,
  RegionPoint,
} from "../region-contract.js";
import { REGION_BLEND } from "../region-field.js";
import { REGION_PLACEMENTS, WORLD_WATER_Y } from "../region-layout.js";

/**
 * 바다와 항구의 순수 지형. 좌표는 모두 지역 중심 기준이다.
 *
 * 해안선은 "바다까지의 거리" 하나(`shoreDistance`, 바다 쪽이 양수)로 정하고, 모래 경사·수심·땅 색·수면 메쉬가
 * 모두 그 값을 읽는다. 남북으로는 지역 밖까지 이어지므로 월드 지형도 `harborSeaFloor`를 함께 써야 한다.
 */

const PLACE = REGION_PLACEMENTS.harbor;

export const QUAY_Y = 0.95;
export const PIER_Y = 1.0;
export const LIGHTHOUSE = { x: 50, z: -86, y: 7.4 } as const;

export interface Rect {
  readonly x0: number;
  readonly x1: number;
  readonly z0: number;
  readonly z1: number;
}

export const QUAY: Rect = { x0: -36, x1: -3, z0: -54, z1: -8 };
/** 부두 상판. 첫 칸이 본 부두, 마지막 칸이 끝 광장, 나머지가 배를 대는 곁다리다. */
export const PIER_DECKS: readonly Rect[] = [
  { x0: -3.6, x1: 56, z0: -32.2, z1: -27.8 },
  { x0: 20, x1: 23.4, z0: -27.8, z1: -11 },
  { x0: 38, x1: 41.4, z0: -48, z1: -32.2 },
  { x0: 56, x1: 70, z0: -38, z1: -22 },
];

/** 부두와 갈매기가 같은 말뚝의 위치와 높이를 읽는다. */
export const PIER_PILES = PIER_DECKS.flatMap((d) => {
  const alongX = d.x1 - d.x0 >= d.z1 - d.z0;
  const len = alongX ? d.x1 - d.x0 : d.z1 - d.z0;
  const n = Math.max(2, Math.round(len / 5.4));
  const piles = [];
  for (let i = 0; i <= n; i += 1) {
    for (const side of [0, 1]) {
      const t = 0.4 + ((len - 0.8) * i) / n;
      const x = alongX ? d.x0 + t : side ? d.x1 + 0.08 : d.x0 - 0.08;
      const z = alongX ? (side ? d.z1 + 0.08 : d.z0 - 0.08) : d.z0 + t;
      if (x < 0) continue;
      const v = hash(x, z);
      piles.push({ x, y: -0.95, z, height: 4.9 + v * 0.35, yaw: v * 6 });
    }
  }
  return piles;
});

export const BRIDGE = { x: -44, halfWidth: 1.9, z0: 8, z1: 22.6, rise: 0.95 } as const;
const BRIDGE_END_Y = 0.78;

/** 마당을 막는 건물 바닥. 문은 모두 동쪽 바다를 본다. */
export interface HouseSpec {
  readonly x: number;
  readonly z: number;
  readonly width: number;
  readonly depth: number;
  readonly wall: number;
  readonly roof: number;
  readonly tint: number;
}
export const HOUSES: readonly HouseSpec[] = [
  { x: -30, z: -47, width: 7.2, depth: 6.2, wall: 3.1, roof: 0xe2574c, tint: 0xfff6e6 },
  { x: -31, z: -38, width: 6.0, depth: 5.4, wall: 4.3, roof: 0x2f9fb0, tint: 0xffe3a8 },
  { x: -31, z: -19.6, width: 6.2, depth: 5.6, wall: 4.0, roof: 0xf0a63a, tint: 0xbfe6ea },
  { x: -29.6, z: -11.4, width: 7.0, depth: 5.4, wall: 3.0, roof: 0x4777c9, tint: 0xffd6cc },
];

const ESTUARY_HALF = 9;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function smooth(a: number, b: number, v: number): number {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smin(a: number, b: number, k: number): number {
  const h = clamp01(0.5 + (0.5 * (b - a)) / k);
  return mix(b, a, h) - k * h * (1 - h);
}

function capsule(x: number, z: number, ax: number, az: number, bx: number, bz: number, r: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const t = clamp01(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz));
  return Math.hypot(x - ax - dx * t, z - az - dz * t) - r;
}

function insideRect(r: Rect, x: number, z: number): boolean {
  return x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1;
}

/** 해안선의 x. 항구 앞은 안쪽으로 파인 만이고, 지역 밖에서는 동쪽으로 벌어져 산줄기 앞에서 끝난다. */
function coastX(z: number): number {
  const a = Math.abs(z);
  const bay = smooth(-68, -55, z) * (1 - smooth(-10, 4, z)) * 20;
  const cove = Math.exp(-(((z - 62) / 26) ** 2)) * 7;
  const ripple = Math.sin(z * 0.093 + 1.1) * 1.3 + Math.sin(z * 0.21) * 0.6;
  return 8 - bay - cove + ripple + Math.max(0, a - 110) * 0.3 + Math.max(0, a - 290) * 1.2;
}

function headlandDistance(x: number, z: number): number {
  const wobble = Math.sin(x * 0.19 + z * 0.07) * 0.9 + Math.sin(z * 0.23 - x * 0.05) * 0.7;
  return capsule(x, z, -8, -86, 53, -86, 19) + wobble;
}

function openSeaDistance(x: number, z: number): number {
  const c = coastX(z);
  const slope = coastX(z + 0.5) - coastX(z - 0.5);
  let d = (x - c) / Math.sqrt(1 + slope * slope);
  if (z < -40 && z > -130) d = smin(d, headlandDistance(x, z), 9);
  if (z > 70 && z < 150) d = smin(d, capsule(x, z, -4, 108, 32, 111, 9), 10);
  return d;
}

/** 강어귀 물길 안쪽으로 들어간 거리. 상류의 폭은 시냇물과 같고 바다로 갈수록 벌어진다. */
function estuaryDistance(x: number, z: number): number {
  if (x < -72) return -1e3;
  const brook = brookProfile(PLACE.x + x);
  const half = mix(brook.halfWidth, ESTUARY_HALF, smooth(-38, 2, x)) + Math.max(0, x - 2) * 0.3;
  // 모래톱은 다리 위쪽에서 서서히 좁아져 풀밭 둑으로 바뀐다.
  // 끝나는 x에서는 뒤 언덕이 사라지는 거리(74)보다 멀어져, 끊어도 땅에 단이 생기지 않는다.
  const fade = Math.max(0, -56 - x) / 16;
  return half - Math.abs(z - brook.centerZ) - Math.max(0, -40 - x) * 0.8 - fade * fade * 60;
}

/** 바다·강어귀 물가까지의 거리. 물 안이 양수, 뭍이 음수. */
export function shoreDistance(x: number, z: number): number {
  return -smin(-openSeaDistance(x, z), -estuaryDistance(x, z), 5);
}

function sandProfile(d: number): number {
  return d > 0
    ? WORLD_WATER_Y - 3.6 * (1 - Math.exp(-d * 0.045))
    : WORLD_WATER_Y + Math.min(0.9, -d * 0.08);
}

/** 바다가 깎은 땅. 뭍 안쪽 20 너머는 `baseY` 그대로다. 월드 지형이 지역 밖 해안과 해저에 같은 값을 쓴다. */
export function harborSeaFloor(x: number, z: number, baseY: number): number {
  if (x < -90) return baseY;
  const d = shoreDistance(x, z);
  // 산줄기가 바다와 만나는 곳은 높이에 맞춰 띠를 넓혀 절벽처럼 끊기지 않게 한다.
  const reach = 20 + Math.max(0, baseY - 2) * 2.2;
  return d <= -reach ? baseY : mix(sandProfile(d), baseY, smooth(7, reach, -d));
}

/** 항만 석축까지의 거리. 안쪽이 음수. */
export function quayDistance(x: number, z: number): number {
  const r = 2.4;
  const qx = Math.abs(x - (QUAY.x0 + QUAY.x1) * 0.5) - (QUAY.x1 - QUAY.x0) * 0.5 + r;
  const qz = Math.abs(z - (QUAY.z0 + QUAY.z1) * 0.5) - (QUAY.z1 - QUAY.z0) * 0.5 + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - r;
}

/** 석축이 물과 맞닿는 동쪽 구간. */
export const QUAY_WET_X = -15;
const COPING_DECK = 2.8;

/** 틀이 가장자리에서 섞는 비율. 강바닥은 이 비율을 되돌려 물길이 끊기지 않게 한다. */
function regionWeight(x: number, z: number): number {
  return smooth(0, 1, (PLACE.radius - Math.hypot(x, z)) / REGION_BLEND);
}

function carveRiver(x: number, z: number, h: number, baseY: number): number {
  if (x > -28 || x < -124) return h;
  const brook = brookProfile(PLACE.x + x);
  const half = brook.halfWidth;
  // 땅 격자가 시냇물 구간보다 성기므로 물길을 조금 넓게 파서, 물가 선이 격자 모서리로 꺾이지 않고 수면의 결로 그려지게 한다.
  const d = Math.max(0, Math.abs(z - brook.centerZ) - 1.2 * smooth(-118, -106, x));
  const outer = half * 1.48 + 0.35;
  if (d >= outer) return h;
  const bank = 1 - smooth(half * 0.56, outer, d);
  const shelf = 1 - smooth(half * 0.78, half * 1.08, d);
  let bed = mix(h, -0.58, bank);
  bed = Math.min(bed, mix(bed, -0.11, shelf));
  const w = regionWeight(x, z);
  // 어귀의 모래 바닥으로 서서히 넘긴다.
  if (w >= 0.999) return mix(bed, h, smooth(-40, -28, x));
  return Math.min(h, baseY + (Math.min(bed, baseY) - baseY) / Math.max(w, 0.06));
}

function groundHeight(x: number, z: number, baseY: number): number {
  const d = x < -90 ? -200 : shoreDistance(x, z);
  let h = harborSeaFloor(x, z, baseY);
  if (d < -8) {
    // 모래 뒤로 낮은 언덕이 이어져, 길목에서 바다가 한 번에 열린다.
    const back = smooth(8, 20, -d) * (1 - smooth(40, 74, -d)) * smooth(-90, -74, x);
    h += back * (0.42 + 0.34 * Math.sin(x * 0.17 + z * 0.06) + 0.24 * Math.sin(z * 0.19 - x * 0.08));
  }
  if (z < -52 && x > -40) {
    const inland = -headlandDistance(x, z);
    if (inland > 0) h = Math.max(h, mix(h, LIGHTHOUSE.y, smooth(-24, 38, x) * smooth(1.2, 9, inland)));
  }
  const q = quayDistance(x, z);
  if (q < 8) {
    const dry = 1 - smooth(-0.5, 8, q);
    const wet = 1 - smooth(-1.9, -1.3, q);
    h = mix(h, QUAY_Y, mix(dry, wet, smooth(QUAY_WET_X - 6, QUAY_WET_X, x)));
  }
  // 다리 양 끝 둑을 상판 높이까지 돋워 턱을 없앤다.
  const side = Math.abs(x - BRIDGE.x);
  if (side < 6) {
    const past = Math.max(BRIDGE.z0 - z, z - BRIDGE.z1);
    h = mix(h, BRIDGE_END_Y - 0.02, (1 - smooth(2.4, 6, side)) * smooth(-1.6, -0.6, past) * (1 - smooth(1.5, 7, past)));
  }
  return carveRiver(x, z, h, baseY);
}

function deckHeight(x: number, z: number): number | null {
  for (const deck of PIER_DECKS) if (insideRect(deck, x, z)) return PIER_Y;
  if (Math.abs(x - BRIDGE.x) <= BRIDGE.halfWidth && z >= BRIDGE.z0 && z <= BRIDGE.z1) {
    return bridgeDeckHeight(z);
  }
  if (x > QUAY_WET_X) {
    const q = quayDistance(x, z);
    if (q <= 0 && q > -COPING_DECK) return QUAY_Y + 0.02;
  }
  return null;
}

export function bridgeDeckHeight(z: number): number {
  const t = (z - BRIDGE.z0) / (BRIDGE.z1 - BRIDGE.z0);
  return BRIDGE_END_Y + BRIDGE.rise * Math.sin(t * Math.PI);
}

const BODY = 0.45;
/** 가게 좌판·짐 더미. 원형 충돌체로는 성기게 막히는 긴 물건만 상자로 둔다. */
export const STALLS: readonly RegionPoint[] = [{ x: -12, z: -46.5 }, { x: -12, z: -40.5 }, { x: -12, z: -15.5 }];

function blocked(x: number, z: number): boolean {
  if (x < QUAY.x0 || x > QUAY.x1 || z < QUAY.z0 || z > QUAY.z1) return false;
  for (const house of HOUSES) {
    if (Math.abs(x - house.x) < house.width * 0.5 + BODY && Math.abs(z - house.z) < house.depth * 0.5 + BODY) return true;
  }
  return STALLS.some((s) => Math.abs(x - s.x) < 1.1 + BODY && Math.abs(z - s.z) < 1.9 + BODY);
}

const SAND = 0xf3d79b;
const WET_SAND = 0xc9a268;
const SEABED = 0x6fb7a6;
const CLIFF = 0xc9a27c;
const PAVING_JOINT = 0xa88f72;
const DUNE_GRASS = 0x76c45a;
/** scene-terrain.ts가 시냇가에 칠하는 두 색. */
const RIVER_BANK = 0xdcc9a4;
const RIVER_BANK_WET = 0x9a8c72;

/** 두 색을 `t`만큼 섞어 쓴다. */
function mixHex(out: Color, from: number, to: number, t: number): void {
  const { r, g, b } = out.setHex(from);
  out.setHex(to);
  out.setRGB(mix(r, out.r, t), mix(g, out.g, t), mix(b, out.b, t));
}

/**
 * 초원 시냇가와 같은 모래 강둑. 시냇물 구간이 끝난 뒤에도 어귀의 모래톱까지 이어진다.
 * 2m 격자에서 높이로 칠하면 좁은 띠가 톱니로 갈라지므로, 물가까지의 거리로 두 칸 넘게 풀어 칠한다.
 */
function riverBankTint(x: number, z: number, out: Color): number {
  if (x > -28) return 0;
  const brook = brookProfile(PLACE.x + x);
  const fromWater = Math.abs(z - brook.centerZ) / Math.hypot(1, brookSlope(PLACE.x + x)) - brook.halfWidth;
  if (fromWater >= 4.6) return 0;
  const fade = 1 - smooth(-44, -28, x);
  const sand = (1 - smooth(0.2, 4.6, fromWater)) * 0.84 * fade;
  const wet = (1 - smooth(-1.2, 2.4, fromWater)) * 0.62 * fade;
  const amount = 1 - (1 - sand) * (1 - wet);
  if (amount <= 0) return 0;
  // 모래를 칠한 뒤 젖은 색을 덧칠한 결과를 한 번에 섞을 색으로 바꾼다.
  mixHex(out, RIVER_BANK, RIVER_BANK_WET, wet / amount);
  return amount;
}

export const harborGround: RegionGround = {
  meshStep: 2,
  height: groundHeight,
  deckHeight,
  waterLevel: () => WORLD_WATER_Y,
  outer: {
    height: harborSeaFloor,
    waterLevel: (x) => (x < -90 ? null : WORLD_WATER_Y),
  },
  blocked,
  meadow(x, z) {
    if (x < -90) return 1;
    const inland = smooth(13, 24, -shoreDistance(x, z));
    const cape = z < -56 ? smooth(9, 12, -headlandDistance(x, z)) : 0;
    return Math.max(inland, cape) * smooth(2, 7, quayDistance(x, z));
  },
  surface(x, z) {
    if (quayDistance(x, z) <= 0) return "stone";
    return deckHeight(x, z) !== null ? "wood" : "grass";
  },
  tint(x, z, y, out) {
    if (x < -90) return riverBankTint(x, z, out);
    if (y > 1.6 && z < -52) {
      const inland = -headlandDistance(x, z);
      out.setHex(CLIFF);
      return (1 - smooth(1, 11, inland)) * smooth(-20, 14, x) * 0.85;
    }
    if (quayDistance(x, z) < 0.5) {
      out.setHex(PAVING_JOINT);
      return 1;
    }
    const d = shoreDistance(x, z);
    const patch = Math.sin(x * 0.31 + Math.sin(z * 0.17) * 2) * 2.4 + Math.sin(z * 0.43 - x * 0.12) * 1.4;
    const sand = 1 - smooth(9, 17, -d + patch);
    const bank = riverBankTint(x, z, out);
    // 모래와 강둑이 끝난 내륙 쪽에만 사구 풀빛을 남긴다.
    if (sand === 0 && bank === 0 && y > 0.1) {
      out.setHex(DUNE_GRASS);
      return smooth(17, 19.5, -d + patch) * (1 - smooth(21, 26, -d)) * 0.32;
    }
    if (sand * 0.96 <= bank) return bank;
    if (y > 0.1) out.setHex(SAND);
    else if (y > -0.3) out.setHex(WET_SAND);
    else mixHex(out, WET_SAND, SEABED, smooth(-24, 4, x)); // 강바닥은 물 밖으로 드러나도 모래로 읽히게 한다.
    return sand * 0.96;
  },
};

export const harborPaths: readonly RegionPath[] = [
  {
    width: 4,
    points: [{ x: -124, z: -30 }, { x: -102, z: -33 }, { x: -76, z: -25 }, { x: -52, z: -26 }, { x: -36, z: -29.5 }],
  },
  {
    width: 3.2,
    points: [
      { x: -25, z: -54 }, { x: -24.5, z: -64 }, { x: -15, z: -76 }, { x: 0, z: -84 }, { x: 20, z: -87 }, { x: 42, z: -86 },
    ],
  },
  { width: 3.2, points: [{ x: -52, z: -26 }, { x: -46, z: -10 }, { x: BRIDGE.x, z: BRIDGE.z0 }] },
  { width: 3.2, points: [{ x: BRIDGE.x, z: BRIDGE.z1 }, { x: -40, z: 34 }, { x: -26, z: 47 }, { x: -13, z: 58 }] },
];

export const harborLandmarks: readonly RegionLandmark[] = [
  { id: "harbor-pier", x: 63, z: -30 },
  { id: "harbor-lighthouse", x: 41.5, z: -86 },
  { id: "harbor-beach", x: -9, z: 60 },
];

/** 등주 자리. 부두 등은 상판 가장자리에 붙여 걷는 폭을 남긴다. */
export const LAMP_POSTS: readonly RegionPoint[] = [
  { x: -88, z: -32 }, { x: -60, z: -22.6 },
  { x: -19, z: -50 }, { x: -19, z: -26 }, { x: -6.4, z: -34.4 }, { x: -6.4, z: -25.6 }, { x: -8, z: -12 },
  { x: 12, z: -31.8 }, { x: 30, z: -28.2 }, { x: 48, z: -31.8 }, { x: 69.4, z: -37.4 }, { x: 69.4, z: -22.6 },
  { x: -47, z: 6.6 }, { x: -47, z: 24 }, { x: -4, z: -79.6 }, { x: 28, z: -83 },
];

export interface RockSpec extends RegionPoint {
  readonly size: number;
}

/** 곶의 벼랑 발치와 앞바다 바위. 물가를 따라 놓아 땅 메쉬의 경사를 덮는다. */
export const ROCKS: readonly RockSpec[] = buildRocks();

export function hash(a: number, b: number): number {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function buildRocks(): RockSpec[] {
  const rocks: RockSpec[] = [];
  for (let i = 0; i < 46; i += 1) {
    const t = i / 45;
    // 곶 둘레: 북쪽 물가 → 끝 → 남쪽 물가.
    const along = t * 160;
    let x: number;
    let z: number;
    if (along < 58) [x, z] = [-5 + along, -105.5];
    else if (along < 102) {
      const a = -Math.PI / 2 + ((along - 58) / 44) * Math.PI;
      [x, z] = [53 + Math.cos(a) * 19.5, -86 + Math.sin(a) * 19.5];
    } else [x, z] = [53 - (along - 102), -66.5];
    const j = hash(i, 3);
    rocks.push({ x: x + (j - 0.5) * 2.4, z: z + (hash(i, 7) - 0.5) * 2.4, size: 1.9 + hash(i, 11) * 2.7 });
  }
  for (let i = 0; i < 13; i += 1) {
    rocks.push({ x: 8 + i * 2.9 + hash(i, 21) * 1.6, z: 100 + hash(i, 23) * 18, size: 1.1 + hash(i, 25) * 2.1 });
  }
  // 앞바다 방파제.
  for (let i = 0; i < 20; i += 1) {
    const t = i / 19;
    rocks.push({ x: 90 + Math.sin(t * Math.PI) * 7 + hash(i, 31), z: -12 + t * 46, size: 2.7 + hash(i, 33) * 1.5 });
  }
  return rocks;
}

export interface TreeSpec extends RegionPoint {
  readonly kind: "tree-pine" | "tree-oak" | "bush";
}

/** 바닷바람을 막는 소나무 숲과 길가 덤불. 바다가 보이는 길목은 비운다. */
export const TREES: readonly TreeSpec[] = buildTrees();

function distanceToPaths(x: number, z: number): number {
  let best = 1e9;
  for (const path of harborPaths) {
    for (let i = 1; i < path.points.length; i += 1) {
      const a = path.points[i - 1]!;
      const b = path.points[i]!;
      best = Math.min(best, capsule(x, z, a.x, a.z, b.x, b.z, path.width * 0.5));
    }
  }
  return best;
}

function buildTrees(): TreeSpec[] {
  const trees: TreeSpec[] = [];
  for (let i = 0; trees.length < 74 && i < 900; i += 1) {
    const x = -122 + hash(i, 81) * 150;
    const z = -122 + hash(i, 83) * 244;
    if (Math.hypot(x, z) > 122 || quayDistance(x, z) < 5 || distanceToPaths(x, z) < 3.2) continue;
    if (-shoreDistance(x, z) < 17) continue;
    if (Math.abs(z - brookProfile(PLACE.x + x).centerZ) < 5) continue;
    // 무리를 짓게 하고, 입구에서 바다 쪽으로 트인 시야는 남긴다.
    if (Math.sin(x * 0.075 + 1.3) + Math.sin(z * 0.062 + x * 0.02) < 0.15 || Math.abs(z + 29) < 14) continue;
    if (capsule(x, z, -124, -30, LIGHTHOUSE.x, LIGHTHOUSE.z, 9) < 0) continue;
    if (trees.some((t) => Math.hypot(t.x - x, t.z - z) < 3.4)) continue;
    const pick = hash(i, 87);
    trees.push({ x, z, kind: pick < 0.5 ? "tree-pine" : pick < 0.72 ? "tree-oak" : "bush" });
  }
  return trees;
}

/** 길섶 들꽃. */
export const FLOWERS: readonly RegionPoint[] = Array.from({ length: 420 }, (_, i) => ({
  x: -122 + hash(i, 91) * 140,
  z: -100 + hash(i, 93) * 190,
})).filter((p) => {
  const path = distanceToPaths(p.x, p.z);
  return path > 0.7 && path < 7 && quayDistance(p.x, p.z) > 1.5 && -shoreDistance(p.x, p.z) > 13
    && Math.hypot(p.x, p.z) < 126 && Math.abs(p.z - brookProfile(PLACE.x + p.x).centerZ) > 3.4;
}).slice(0, 90);

/** 광장 한가운데의 닻 기념물. 바닥 나침반 무늬의 중심이기도 하다. */
export const ANCHOR = { x: -16.5, z: -30 } as const;
/** 광장에 쌓인 짐. */
export const LOADS: readonly RegionCollider[] = [
  { x: -8.0, z: -51.0, r: 1.3 },
  { x: -15.7, z: -10.5, r: 1.1 },
  { x: -21.4, z: -51.4, r: 0.9 },
  { x: -21.4, z: -10.7, r: 0.9 },
  { x: -8.6, z: -21.6, r: 1.2 },
  { x: -24.4, z: -24.4, r: 1.1 },
];

export const harborColliders: readonly RegionCollider[] = [
  { ...ANCHOR, r: 1.5 },
  ...LOADS,
  { x: LIGHTHOUSE.x, z: LIGHTHOUSE.z, r: 4.4 },
  ...LAMP_POSTS.map((p) => ({ x: p.x, z: p.z, r: 0.16 })),
  ...TREES.map((t) => ({ x: t.x, z: t.z, r: t.kind === "bush" ? 0.55 : 0.5 })),
  ...ROCKS.filter((r) => shoreDistance(r.x, r.z) < 2).map((r) => ({ x: r.x, z: r.z, r: r.size * 0.55 })),
];

export const harborOccluders: readonly RegionOccluder[] = [
  { x: LIGHTHOUSE.x, z: LIGHTHOUSE.z, radius: 3.4, height: 24, minY: LIGHTHOUSE.y, kind: "building" },
  ...HOUSES.map((h) => ({
    x: h.x, z: h.z, radius: Math.min(h.width, h.depth) * 0.5, height: h.wall + 2.6, minY: QUAY_Y, kind: "building" as const,
  })),
];
