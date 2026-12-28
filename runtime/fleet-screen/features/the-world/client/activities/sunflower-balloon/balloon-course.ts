import { BALLOON_PAD, BALLOON_TARGET, point } from "../../engine/regions/sunflower/farm-layout.js";

/**
 * 해바라기 농장 열기구의 단계별 하늘길.
 *
 * 자리는 농장 좌표(u: 이랑을 가로지르는 방향, v: 입구 쪽)와 높이 y(월드 절대값)로 적는다.
 * 줄로 옆으로 움직이는 힘은 바람보다 약하므로, 별등 쪽으로 부는 높이를 찾아 타야 나아간다.
 */

export const SUNFLOWER_BALLOON_ID = "sunflower-balloon";
export type BalloonTier = 1 | 2 | 3;

export interface FarmPoint { readonly u: number; readonly v: number }
export interface SkyPoint extends FarmPoint { readonly y: number }

export interface WindLayer extends FarmPoint {
  /** 이 높이까지 부는 바람. u, v는 m/s. */
  readonly top: number;
}

export interface BalloonCourse {
  readonly tier: BalloonTier;
  /** 낮은 층부터. `shiftEvery`마다 층끼리 바람을 바꾼다. */
  readonly winds: readonly WindLayer[];
  readonly shiftEvery?: number;
  readonly lanterns: readonly SkyPoint[];
  readonly required: number;
  /** 사령관이 불을 올릴 준비를 마치는 간격과, 신호가 맞았다고 보는 오차(초). */
  readonly beat: number;
  readonly window: number;
  readonly fuel: number;
  readonly timeLimit: number;
  /** 과녁 밖에 내려앉아도 되는 횟수를 포함한 착륙 기회. */
  readonly landings: number;
  readonly target: {
    readonly kind: "field" | "wagon";
    readonly radius: number;
    readonly bullseye: number;
    /** 한 점이면 멈춰 있고, 여러 점이면 그 길을 왕복한다. */
    readonly route: readonly FarmPoint[];
    readonly speed: number;
  };
  readonly flocks: readonly { readonly from: SkyPoint; readonly to: SkyPoint; readonly period: number; readonly delay: number }[];
  readonly clouds: readonly (SkyPoint & { readonly r: number; readonly sway: number })[];
  readonly meteors?: { readonly every: number; readonly warning: number; readonly radius: number };
  readonly maxHits: number;
}

export const LAUNCH: FarmPoint = BALLOON_PAD;
export const FIELD_TARGET: FarmPoint = BALLOON_TARGET;
/** 비행 구역. 가장자리에서는 농장 쪽으로 부드럽게 밀린다. */
export const SKY = { u: 0, v: 54, r: 40, ceiling: 31 };

export const COURSES: Readonly<Record<BalloonTier, BalloonCourse>> = {
  1: {
    tier: 1,
    winds: [{ top: 13, u: -2.9, v: -0.4 }, { top: 99, u: 3.1, v: 0.4 }],
    lanterns: [
      { u: 11, v: 57, y: 8.5 }, { u: -5, v: 53, y: 9.5 }, { u: -20, v: 50, y: 10 },
      { u: -10, v: 55, y: 18 }, { u: 7, v: 59, y: 18.5 },
    ],
    required: 4,
    beat: 1.7,
    window: 0.26,
    fuel: 130,
    timeLimit: 150,
    landings: 3,
    target: { kind: "field", radius: BALLOON_TARGET.r, bullseye: 1.6, route: [FIELD_TARGET], speed: 0 },
    flocks: [],
    clouds: [],
    maxHits: 99,
  },
  2: {
    tier: 2,
    winds: [{ top: 11, u: -3.5, v: -1.1 }, { top: 19, u: 0.3, v: 3.4 }, { top: 99, u: 3.8, v: -0.8 }],
    lanterns: [
      { u: 10, v: 56, y: 7.5 }, { u: -8, v: 50, y: 8.5 }, { u: -23, v: 44, y: 9 },
      { u: -22, v: 57, y: 15 }, { u: -19, v: 69, y: 16 },
      { u: -3, v: 66, y: 23 }, { u: 13, v: 60, y: 22 },
    ],
    required: 6,
    beat: 1.5,
    window: 0.2,
    fuel: 100,
    timeLimit: 140,
    landings: 2,
    target: { kind: "wagon", radius: 3.4, bullseye: 1.3, route: [{ u: -5, v: 50.5 }], speed: 0 },
    flocks: [
      { from: { u: -4, v: 84, y: 9.5 }, to: { u: 2, v: 22, y: 9.5 }, period: 15, delay: 3 },
      { from: { u: -44, v: 60, y: 16.5 }, to: { u: 26, v: 66, y: 16.5 }, period: 17, delay: 8 },
    ],
    clouds: [{ u: -16, v: 61.5, y: 17.5, r: 3.8, sway: 3 }, { u: 5, v: 65, y: 26, r: 4.2, sway: 3.5 }],
    maxHits: 99,
  },
  3: {
    tier: 3,
    winds: [{ top: 11, u: -3.3, v: -0.4 }, { top: 19, u: 1.3, v: 3 }, { top: 99, u: 2, v: -2.6 }],
    shiftEvery: 26,
    lanterns: [
      { u: 9, v: 60, y: 8.5 }, { u: -9, v: 64, y: 12.5 }, { u: -25, v: 57, y: 17 }, { u: -20, v: 41, y: 21.5 },
      { u: -4, v: 34, y: 16 }, { u: 13, v: 41, y: 10 }, { u: 24, v: 55, y: 17 }, { u: 9, v: 66, y: 22 },
    ],
    required: 7,
    beat: 1.32,
    window: 0.155,
    fuel: 160,
    timeLimit: 180,
    landings: 2,
    target: {
      kind: "wagon", radius: 3.4, bullseye: 1.3,
      route: [{ u: -7, v: 60 }, { u: -4.4, v: 48.5 }, { u: 0.6, v: 36 }], speed: 1.2,
    },
    flocks: [],
    clouds: [{ u: -16, v: 50, y: 15.5, r: 3.8, sway: 4 }],
    meteors: { every: 4.4, warning: 2.2, radius: 2.4 },
    maxHits: 3,
  },
};

export function toWorld(p: FarmPoint, origin: { readonly x: number; readonly z: number }): { x: number; z: number } {
  const local = point(p.u, p.v);
  return { x: origin.x + local.x, z: origin.z + local.z };
}

/** 농장 좌표 방향(du, dv)의 월드 yaw. */
export function farmYaw(du: number, dv: number): number {
  const d = point(du, dv);
  return Math.atan2(d.x, d.z);
}

export function layerAt(course: BalloonCourse, y: number): number {
  const i = course.winds.findIndex(w => y < w.top);
  return i < 0 ? course.winds.length - 1 : i;
}

/** 지금 그 층에 부는 바람. 3단계는 시간이 지나면 층끼리 바람을 물려준다. */
export function windOf(course: BalloonCourse, layer: number, time: number): FarmPoint {
  const n = course.winds.length;
  const turn = course.shiftEvery ? Math.floor(time / course.shiftEvery) : 0;
  return course.winds[(layer + turn) % n]!;
}

export function targetAt(course: BalloonCourse, time: number): FarmPoint {
  const { route, speed } = course.target;
  if (route.length < 2) return route[0]!;
  const lengths = route.slice(1).map((p, i) => Math.hypot(p.u - route[i]!.u, p.v - route[i]!.v));
  const total = lengths.reduce((a, b) => a + b, 0);
  const phase = (time * speed) % (total * 2);
  let left = phase > total ? total * 2 - phase : phase;
  for (let i = 0; i < lengths.length; i += 1) {
    const len = lengths[i]!;
    if (left <= len || i === lengths.length - 1) {
      const t = Math.min(1, left / len);
      const a = route[i]!;
      const b = route[i + 1]!;
      return { u: a.u + (b.u - a.u) * t, v: a.v + (b.v - a.v) * t };
    }
    left -= len;
  }
  return route[0]!;
}
