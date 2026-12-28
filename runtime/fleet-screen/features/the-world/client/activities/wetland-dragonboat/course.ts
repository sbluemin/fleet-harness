import {
  HALF_WIDTH, HALL, JETTY, centerV, shoreDistance, waterWillows,
} from "../../engine/regions/wetland/marsh-layout.js";
import { marshUVToWorld } from "../wetland-boat/boat-navigation.js";

/**
 * 연꽃 용선 물길. 나룻배가 다니지 않는 산책로 북쪽 호수를 한 바퀴 도는 닫힌 길이다.
 * 좌표는 습지 (u, v)이고, 길 폭은 물가·산책로·버드나무 섬까지 실제로 남은 물 폭에 맞춰 좁아진다.
 */

export type RaceTier = 1 | 2 | 3;

export interface Hazard {
  readonly kind: "pad" | "whirl";
  /** 물길을 따라 잰 거리(m)와 중심선에서 벗어난 거리(m, 왼쪽이 +). */
  readonly s: number;
  readonly lat: number;
  readonly radius: number;
}

export interface Course {
  readonly tier: RaceTier;
  readonly length: number;
  readonly laps: number;
  /** 출발선에서 결승 연꽃문까지의 전체 거리(m). */
  readonly distance: number;
  readonly gateS: number;
  readonly hazards: readonly Hazard[];
  sample(s: number, out: CoursePoint): CoursePoint;
}

export interface CoursePoint {
  x: number;
  z: number;
  yaw: number;
  /** 왼쪽으로 굽으면 +. */
  curvature: number;
  /** 배 중심이 갈 수 있는 좌우 폭(m). */
  halfWidth: number;
}

/** 결승 연꽃문. 배는 동쪽(+u)을 보고 지난다. */
export const GATE_UV = { u: -3, v: -22 } as const;
/** 나루 끝에 가로로 댄 용선의 중심. */
export const MOOR_UV = { u: JETTY.u, v: JETTY.end - 2.1 } as const;
/** 함께 산책하기로 데려온 사령관. 산책로가 굽어 뒤처진 동행도 나루 둘레까지는 함께 온 것으로 본다. */
export const CREW_NEED = { min: 1, radius: 24 } as const;
export const EAST_YAW = (3 * Math.PI) / 4;

interface CourseSpec {
  readonly laps: number;
  readonly halfWidth: number;
  readonly points: readonly (readonly [number, number])[];
  readonly hazards: readonly (readonly [kind: Hazard["kind"], at: number, lat: number])[];
}

const SPECS: Record<RaceTier, CourseSpec> = {
  1: {
    laps: 2,
    halfWidth: 5.2,
    points: [
      [8, -22], [14, -23.3], [17.2, -27], [17, -31.8], [12.5, -35.8], [5.5, -38], [-3, -39.8], [-13, -39.6], [-21, -37],
      [-25, -32], [-22.5, -27.2], [-16, -24.2], [-9.5, -22.4], [-3, -22],
    ],
    hazards: [],
  },
  2: {
    laps: 2,
    halfWidth: 4.5,
    points: [
      [8, -21], [15.5, -20.6], [20.4, -24.2], [19.2, -29], [13.2, -31.2], [6.5, -31], [1, -33.4], [-3.5, -38], [-10, -40.8],
      [-17, -39.2], [-22, -34.8], [-24, -29.8], [-19.2, -25.4], [-11, -22.8], [-3, -22],
    ],
    hazards: [
      ["pad", 0.13, 1.8], ["whirl", 0.27, -1.4], ["pad", 0.39, -1.9], ["pad", 0.57, 1.9], ["whirl", 0.71, 1.4], ["pad", 0.9, -1.8],
    ],
  },
  3: {
    laps: 2,
    halfWidth: 3.1,
    points: [
      [3.5, -22.8], [10, -20], [15, -14], [19, -7], [25, -2.8], [32, -2], [38.5, -5.5], [41, -12.5], [37.4, -18.8],
      [30.6, -22.4], [22.6, -24.8], [14.4, -29.6], [7, -36.5], [-3, -40.5], [-12, -38.5], [-20, -33.5], [-29, -30.5], [-36.5, -26],
      [-39, -18.5], [-35.5, -11.2], [-28, -9.5], [-20.6, -12.9], [-12, -18], [-3, -21.6],
    ],
    hazards: [
      ["pad", 0.09, -1.5], ["whirl", 0.38, 1.0], ["pad", 0.47, 1.5], ["whirl", 0.56, -1.0], ["pad", 0.65, -1.5], ["pad", 0.92, 1.5],
    ],
  },
};

const HULL_MARGIN = 1.45;
const STEP = 0.6;

/** 이 자리에서 가장 가까운 물가·상판·버드나무 섬까지 남은 거리(m). */
function openWater(u: number, v: number): number {
  let room = Math.min(-shoreDistance(u, v) - 1.4, centerV(u) - HALF_WIDTH - v);
  room = Math.min(room, Math.max(Math.abs(u - HALL.u), Math.abs(v - HALL.v)) - HALL.half);
  room = Math.min(room, Math.hypot(Math.max(0, Math.abs(u - JETTY.u) - JETTY.half), Math.max(0, JETTY.end - v)));
  for (const [wu, wv, scale] of waterWillows) {
    room = Math.min(room, Math.hypot(u - wu, v - wv) - 3.85 * scale - 0.6);
  }
  return room;
}

function catmullRom(a: number, b: number, c: number, d: number, t: number): number {
  return 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3);
}

export function wrapAngle(a: number): number {
  return a - Math.PI * 2 * Math.round(a / (Math.PI * 2));
}

function buildCourse(tier: RaceTier): Course {
  const spec = SPECS[tier];
  const n = spec.points.length;
  const dense: [number, number][] = [];
  for (let i = 0; i < n; i += 1) {
    const [a, b, c, d] = [n - 1, 0, 1, 2].map((o) => spec.points[(i + o) % n]!) as [number, number][];
    for (let k = 0; k < 40; k += 1) {
      dense.push([catmullRom(a![0], b![0], c![0], d![0], k / 40), catmullRom(a![1], b![1], c![1], d![1], k / 40)]);
    }
  }
  const lengths = [0];
  for (let i = 0; i < dense.length; i += 1) {
    const a = dense[i]!;
    const b = dense[(i + 1) % dense.length]!;
    lengths.push(lengths[i]! + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const length = lengths[dense.length]!;
  const count = Math.round(length / STEP);
  const step = length / count;
  const uv: [number, number][] = [];
  for (let i = 0, j = 0; i < count; i += 1) {
    while (lengths[j + 1]! < i * step) j += 1;
    const t = (i * step - lengths[j]!) / (lengths[j + 1]! - lengths[j]!);
    const a = dense[j]!;
    const b = dense[(j + 1) % dense.length]!;
    uv.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  const points = uv.map(([u, v]) => marshUVToWorld(u, v, { x: 0, z: 0 }));
  const at = <T>(list: readonly T[], i: number): T => list[((i % count) + count) % count]!;
  const yaws = points.map((_, i) => {
    const a = at(points, i - 1);
    const b = at(points, i + 1);
    return Math.atan2(b.x - a.x, b.z - a.z);
  });
  const curvature = yaws.map((_, i) => wrapAngle(at(yaws, i + 2) - at(yaws, i - 2)) / (4 * step));
  const room = uv.map(([u, v], i) => Math.min(
    spec.halfWidth, openWater(u, v) - HULL_MARGIN, 0.72 / Math.max(0.01, Math.abs(curvature[i]!)),
  ));
  // 폭이 갑자기 꺾이지 않게 앞뒤 좁은 곳에 미리 맞춘다.
  const halfWidth = room.map((_, i) => {
    let w = spec.halfWidth;
    for (let k = -9; k <= 9; k += 1) w = Math.min(w, at(room, i + k) + Math.abs(k) * step * 0.22);
    return w;
  });
  let gateIndex = 0;
  for (let i = 1; i < count; i += 1) {
    const d = (k: number) => Math.hypot(uv[k]![0] - GATE_UV.u, uv[k]![1] - GATE_UV.v);
    if (d(i) < d(gateIndex)) gateIndex = i;
  }
  const gateS = gateIndex * step;
  return {
    tier,
    length,
    laps: spec.laps,
    distance: (spec.laps - 1) * length + gateS,
    gateS,
    hazards: spec.hazards.map(([kind, part, lat]) => ({ kind, s: part * length, lat, radius: kind === "pad" ? 1.5 : 2.3 })),
    sample(s, out) {
      const f = (((s / step) % count) + count) % count;
      const i = Math.floor(f);
      const t = f - i;
      const j = (i + 1) % count;
      out.x = points[i]!.x + (points[j]!.x - points[i]!.x) * t;
      out.z = points[i]!.z + (points[j]!.z - points[i]!.z) * t;
      out.yaw = yaws[i]! + wrapAngle(yaws[j]! - yaws[i]!) * t;
      out.curvature = curvature[i]! + (curvature[j]! - curvature[i]!) * t;
      out.halfWidth = halfWidth[i]! + (halfWidth[j]! - halfWidth[i]!) * t;
      return out;
    },
  };
}

const courses = new Map<RaceTier, Course>();

export function getCourse(tier: RaceTier): Course {
  let course = courses.get(tier);
  if (!course) {
    course = buildCourse(tier);
    courses.set(tier, course);
  }
  return course;
}

export function createCoursePoint(): CoursePoint {
  return { x: 0, z: 0, yaw: 0, curvature: 0, halfWidth: 0 };
}
