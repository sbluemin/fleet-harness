import type { Color } from "three";
import type { RegionCollider, RegionOccluder, RegionPoint, RegionSurface } from "../region-contract.js";
import {
  AVENUE_COLUMNS,
  AVENUE_COLUMN_R,
  BOULDERS,
  FALLEN_GIANT,
  FALLEN_LOGS,
  GATE,
  GATE_PILLAR_OFFSET,
  GATE_PILLAR_R,
  GIANT_TREES,
  GLADE,
  GLOW_MUSHROOMS,
  GUARDIAN,
  SMALL_ARCHES,
  SMALL_ARCH_PILLAR_OFFSET,
  STELES,
  STELE_STONES,
  TOWER,
  TOWER_HILL,
  TOWER_RUBBLE,
  UNDERSTORY_TREES,
  pathEdgeDistance,
  smoothstep,
} from "./forest-layout.js";
import { SWING_COLLIDERS, SWING_SNAG, SWING_START } from "../../../activities/forest-swing/place.js";

/** 숲 땅의 높이·막힘·색·충돌체. 화면 없이도 길찾기가 읽으므로 three는 타입만 가져온다. */

export function forestHeight(lx: number, lz: number, baseY: number): number {
  // 뿌리 둔덕처럼 완만한 굴곡. 마른 땅 하한(0.24)보다 늘 위에 있도록 먼저 0.7 올린다.
  const roll =
    Math.sin(lx * 0.083 + 1.4) * Math.cos(lz * 0.071) * 0.62
    + Math.sin((lx - lz) * 0.047) * 0.44;
  let lift = 0.7 + roll * 0.62;
  lift -= 0.35 * (1 - smoothstep(GLADE.r * 0.5, GLADE.r * 1.35, Math.hypot(lx - GLADE.x, lz - GLADE.z)));
  const hill = 1 - smoothstep(TOWER_HILL.innerR, TOWER_HILL.outerR, Math.hypot(lx - TOWER.x, lz - TOWER.z));
  return baseY * (1 - hill * 0.8) + (0.56 * 0.8 + TOWER_HILL.lift) * hill + lift * (1 - hill);
}

/** 탑 몸통. 큰 원 하나를 충돌체로 넣으면 월드 전체의 충돌 조회 범위가 함께 넓어져 막힘으로 처리한다. */
export function forestBlocked(lx: number, lz: number): boolean {
  const dx = lx - TOWER.x;
  const dz = lz - TOWER.z;
  return dx * dx + dz * dz < TOWER.radius * TOWER.radius;
}

/** sRGB 색을 정점 색이 쓰는 선형 값으로 바꾼다. */
function linearRgb(hex: number): readonly [number, number, number] {
  const channel = (shift: number): number => {
    const c = ((hex >> shift) & 255) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return [channel(16), channel(8), channel(0)];
}
const MOSS_SHADE = linearRgb(0x295224);
const MOSS_DEEP = linearRgb(0x367834);
const MOSS_SUN = linearRgb(0x7ed054);
const LEAF_LITTER = linearRgb(0x8a5222);

/** 이끼 바닥색을 out에 쓰고 초원 색과 섞는 비율을 돌려준다. 가장자리는 틀이 초원과 섞는다. */
export function forestTint(lx: number, lz: number, _y: number, out: Color): number {
  const glade = 1 - smoothstep(GLADE.r * 0.55, GLADE.r * 1.3, Math.hypot(lx - GLADE.x, lz - GLADE.z));
  const patch = Math.sin(lx * 0.21 + Math.cos(lz * 0.17) * 1.8) * 0.5 + 0.5;
  const dapple = Math.cos(lx * 0.13 - lz * 0.19 + Math.sin(lz * 0.09) * 1.3) * 0.5 + 0.5;
  const sun = Math.min(1, patch * 0.34 + dapple * 0.20 + glade);
  // 낙엽은 크기가 다른 두 얼룩이 겹치는 곳에 짙게 쌓인다.
  const drift = Math.sin(lz * 0.19 - lx * 0.11 + Math.sin(lx * 0.31)) * 0.5 + 0.5;
  const fleck = Math.sin(lx * 0.47 + Math.sin(lz * 0.39) * 1.4) * Math.cos(lz * 0.43 - lx * 0.16) * 0.5 + 0.5;
  const litter = smoothstep(0.32, 0.78, drift * 0.55 + fleck * 0.45) * 0.85 * (1 - glade);
  // 거목 밑은 그늘진 이끼색으로 가라앉혀 숲 안이 초원보다 깊어 보이게 한다.
  let shade = 0;
  for (const t of GIANT_TREES) {
    const dx = lx - t.x;
    const dz = lz - t.z;
    const reach = t.height * 0.5;
    const d2 = dx * dx + dz * dz;
    if (d2 < reach * reach) shade += 1 - smoothstep(0.25, 1, Math.sqrt(d2) / reach);
  }
  shade = Math.min(1, shade) * 0.7 * (1 - glade);
  const mix = (i: 0 | 1 | 2): number => {
    let c = MOSS_DEEP[i] + (MOSS_SUN[i] - MOSS_DEEP[i]) * sun;
    c += (LEAF_LITTER[i] - c) * litter;
    return c + (MOSS_SHADE[i] - c) * shade;
  };
  out.setRGB(mix(0), mix(1), mix(2));
  return 0.94;
}

/** 초원의 풀과 들꽃은 빈터와 숲 가장자리에 남기고, 거목 그늘에서는 드물게 둔다. */
export function forestMeadow(lx: number, lz: number): number {
  const glade = 1 - smoothstep(GLADE.r * 0.8, GLADE.r * 1.3, Math.hypot(lx - GLADE.x, lz - GLADE.z));
  const rim = smoothstep(96, 126, Math.hypot(lx, lz));
  return Math.max(0.3, glade, rim);
}

/** 길과 유적 바닥은 돌, 나머지는 풀. */
export function forestSurface(lx: number, lz: number): RegionSurface {
  if (Math.hypot(lx - TOWER.x, lz - TOWER.z) < TOWER_HILL.innerR * 0.62) return "stone";
  return pathEdgeDistance(lx, lz) < 0 ? "stone" : "grass";
}

/** 중심에서 yaw 방향 좌우로 offset만큼 떨어진 두 기둥. */
function pillarPair(x: number, z: number, yaw: number, offset: number, r: number): readonly RegionCollider[] {
  const dx = Math.cos(yaw) * offset;
  const dz = -Math.sin(yaw) * offset;
  return [{ x: x - dx, z: z - dz, r }, { x: x + dx, z: z + dz, r }];
}

function alongFallenGiant(visit: (x: number, z: number, radius: number) => void): void {
  const { ax, az, bx, bz, radiusA, radiusB } = FALLEN_GIANT;
  const steps = 13;
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    visit(ax + (bx - ax) * t, az + (bz - az) * t, radiusA + (radiusB - radiusA) * t);
  }
}

const gatePillars = pillarPair(GATE.x, GATE.z, GATE.yaw, GATE_PILLAR_OFFSET, GATE_PILLAR_R);
const archPillars = SMALL_ARCHES.flatMap((a) =>
  pillarPair(a.x, a.z, a.yaw, SMALL_ARCH_PILLAR_OFFSET * a.scale, 0.42 * a.scale));

function buildColliders(): readonly RegionCollider[] {
  const out: RegionCollider[] = [...gatePillars, ...archPillars];
  for (const t of GIANT_TREES) out.push({ x: t.x, z: t.z, r: t.trunkR * 1.2 });
  for (const t of UNDERSTORY_TREES) out.push({ x: t.x, z: t.z, r: 0.42 * t.scale });
  for (const b of BOULDERS) out.push({ x: b.x, z: b.z, r: 0.95 * b.scale });
  for (const c of AVENUE_COLUMNS) out.push({ x: c.x, z: c.z, r: AVENUE_COLUMN_R * 1.15 });
  for (const s of STELE_STONES) out.push({ x: s.x, z: s.z, r: 0.28 * s.scale + 0.12 });
  for (const l of FALLEN_LOGS) {
    // fallen-log.glb는 길이 2.76, 두께 0.6이라 원 세 개로 덮는다.
    for (const k of [-0.9, 0, 0.9]) {
      out.push({ x: l.x + Math.cos(l.yaw) * k * l.scale, z: l.z - Math.sin(l.yaw) * k * l.scale, r: 0.5 * l.scale });
    }
  }
  for (const t of TOWER_RUBBLE) if (t.scale > 0.6) out.push({ x: t.x, z: t.z, r: t.scale });
  alongFallenGiant((x, z, radius) => out.push({ x, z, r: radius }));
  out.push({ x: GUARDIAN.x, z: GUARDIAN.z, r: 2.6 });
  out.push(...SWING_COLLIDERS);
  return out;
}

export const FOREST_COLLIDERS: readonly RegionCollider[] = buildColliders();

function buildOccluders(): readonly RegionOccluder[] {
  const out: RegionOccluder[] = [
    { x: TOWER.x, z: TOWER.z, radius: TOWER.radius, height: TOWER.height, kind: "wall" },
    { x: GUARDIAN.x, z: GUARDIAN.z, radius: 2.5, height: 5.2, kind: "prop" },
    { x: SWING_SNAG.x, z: SWING_SNAG.z, radius: 2.4, height: SWING_SNAG.deckY, kind: "tree" },
  ];
  for (const g of gatePillars) out.push({ x: g.x, z: g.z, radius: g.r, height: 8, kind: "wall" });
  for (const c of AVENUE_COLUMNS) out.push({ x: c.x, z: c.z, radius: AVENUE_COLUMN_R * 1.2, height: c.scale + 0.8, kind: "prop" });
  for (const c of STELE_STONES) out.push({ x: c.x, z: c.z, radius: c.scale * 0.3, height: c.scale, kind: "prop" });
  // 거목의 수관은 카메라(거리 10 안팎)보다 훨씬 위라 줄기만 등록한다.
  for (const t of GIANT_TREES) {
    out.push({ x: t.x, z: t.z, radius: t.trunkR * 1.05, height: t.height * 0.6, kind: "tree" });
  }
  for (const t of UNDERSTORY_TREES) {
    out.push({ x: t.x, z: t.z, radius: 1.4 * t.scale, minY: 0.95 * t.scale, height: 4.3 * t.scale, kind: "tree" });
  }
  alongFallenGiant((x, z, radius) => out.push({ x, z, radius: radius * 0.95, height: radius * 1.8, kind: "prop" }));
  return out;
}

export const FOREST_OCCLUDERS: readonly RegionOccluder[] = buildOccluders();

/** 밤 등불: 돌문 양쪽과 탑 문 앞, 길가의 빛버섯. */
export const FOREST_LAMPS: readonly RegionPoint[] = [
  ...gatePillars.map((g) => ({ x: g.x, z: g.z + 2.1 })),
  { x: -4.6, z: TOWER.z + 9 },
  { x: 4.6, z: TOWER.z + 9 },
  ...GLOW_MUSHROOMS.map(({ x, z }) => ({ x, z })),
  { x: SWING_START.x, z: SWING_START.z },
];
