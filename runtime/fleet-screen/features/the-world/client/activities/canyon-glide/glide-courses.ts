/**
 * 협곡 활공 코스 자료. 좌표는 협곡 지역 중심 기준, y는 월드 절대 높이.
 *
 * 1단계는 골짜기를 따라가 북쪽 고원, 2단계는 남쪽으로 돌아 폭포 웅덩이, 3단계는 바위 바늘과 돌문을 지나 바위 꼭대기에 내린다.
 */

import { GLIDE_LANDING, GLIDE_TOWER } from "../../engine/regions/canyon/canyon-layout.js";

export type GlideStageId = 1 | 2 | 3;

export const GLIDE_ID = "canyon-glide" as const;
export const GLIDE_RIDE_ID = "canyon-glide:ride" as const;

/** 활공대. 도약판이 골짜기 하류를 향한다. */
export const TOWER = { x: GLIDE_TOWER.x, z: GLIDE_TOWER.z, yaw: GLIDE_TOWER.yaw, y: 18, deck: 10 } as const;
/** 활공대 발치의 놀이 자리. 길 끝에서 올려다보는 쪽이다. */
export const TOWER_SPOT = { x: -50.4, z: -21.6 } as const;

export interface GlideRing {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** 지나가는 방향. */
  readonly yaw: number;
  readonly sway?: { readonly x?: number; readonly y?: number; readonly z?: number; readonly period: number; readonly phase: number };
  /** 번개 고리: 주기 안에서 앞쪽 `hot`초 동안 번개가 흐른다. */
  readonly spark?: { readonly period: number; readonly hot: number; readonly phase: number };
}

export interface GlideThermal {
  readonly x: number;
  readonly z: number;
  /** 긴 쪽 반지름과 짧은 쪽 반지름, 긴 쪽이 향하는 방위. */
  readonly a: number;
  readonly b: number;
  readonly yaw: number;
  readonly lift: number;
  readonly top: number;
}

export interface GlideWind {
  readonly x: number;
  readonly z: number;
  readonly r: number;
  readonly wx: number;
  readonly wy: number;
  readonly wz: number;
  /** 바람이 세졌다 잦아드는 주기. 0이면 한결같다. */
  readonly period: number;
  readonly mist?: boolean;
}

export interface GlideTarget {
  readonly x: number;
  readonly z: number;
  readonly y: number;
  readonly r: number;
  /** 내린 뒤 걸어서 설 자리. */
  readonly exit: { readonly x: number; readonly z: number };
}

export interface GlideCourse {
  readonly id: GlideStageId;
  readonly ringScale: number;
  /** 성공에 필요한 고리 수. */
  readonly need: number;
  readonly rings: readonly GlideRing[];
  readonly thermals: readonly GlideThermal[];
  readonly winds: readonly GlideWind[];
  readonly target: GlideTarget;
  /** 늘 부는 돌풍의 세기(m/s). */
  readonly gust: number;
  readonly storm: boolean;
  /** 바위에 스쳐도 버티는 횟수. */
  readonly bumps: number;
}

/** 물에서 솟은 바위 바늘. 3단계에서 사이를 지난다. */
export const NEEDLES: readonly { readonly x: number; readonly z: number; readonly turn: number }[] = [
  { x: 82, z: 3.4, turn: 0.4 },
  { x: 82, z: 15.6, turn: 2.1 },
  { x: 101, z: 4, turn: 4.4 },
];
export const NEEDLE_R = 2.6;
export const NEEDLE_TOP = 17.3;

/** 폭포를 등진 남쪽 바위 꼭대기의 착지단. */
export const PERCH = { x: -31, z: 80, y: 34.9, r: 6 } as const;

/** 안쪽 원. 여기에 내리면 완벽 착지다. */
export const BULLSEYE = 0.36;

export const GLIDE_COURSES: Record<GlideStageId, GlideCourse> = {
  1: {
    id: 1, ringScale: 1.4, need: 4, bumps: 3, gust: 0, storm: false,
    rings: [
      { x: -34, y: 24.5, z: -7, yaw: 1.13 },
      { x: -14, y: 17.5, z: 0, yaw: 1.4 },
      { x: 8, y: 11.2, z: 1.5, yaw: 1.55 },
      { x: 36, y: 15, z: 2, yaw: 1.65 },
      { x: 59, y: 21.5, z: -10, yaw: 2.75 },
      { x: 38, y: 24.5, z: -31, yaw: 4.35 },
    ],
    thermals: [{ x: 40, z: 2, a: 17, b: 8, yaw: 1.6, lift: 4.2, top: 30 }, { x: 57, z: -18, a: 11, b: 9, yaw: 3, lift: 3.4, top: 30 }],
    winds: [],
    target: { x: GLIDE_LANDING.x, z: GLIDE_LANDING.z, y: 18.3, r: GLIDE_LANDING.r, exit: { x: GLIDE_LANDING.x, z: GLIDE_LANDING.z } },
  },
  2: {
    id: 2, ringScale: 1.15, need: 6, bumps: 1, gust: 0.4, storm: false,
    rings: [
      { x: -34, y: 24, z: -7, yaw: 1.13 },
      { x: -10, y: 13.5, z: 0.5, yaw: 1.42, sway: { z: 3, period: 5, phase: 0 } },
      { x: 16, y: 8.5, z: 1.5, yaw: 1.55 },
      { x: 42, y: 12, z: 8, yaw: 1.35, sway: { y: 2.6, period: 4.6, phase: 1 } },
      { x: 64, y: 19, z: 16, yaw: 1.0 },
      { x: 50, y: 27, z: 37, yaw: 4.6, sway: { z: 3.2, period: 5.4, phase: 2 } },
      { x: 14, y: 26, z: 37, yaw: 4.7, sway: { y: 2, z: 2, period: 5, phase: 0.5 } },
      { x: -20, y: 21.5, z: 21, yaw: 4.4 },
    ],
    thermals: [{ x: 48, z: 10, a: 18, b: 8, yaw: 1.3, lift: 4.8, top: 32 }, { x: 68, z: 28, a: 14, b: 12, yaw: 0.2, lift: 5, top: 33 }],
    winds: [
      { x: 22, z: 38, r: 24, wx: 0, wy: 0, wz: 2.4, period: 5.2 },
      { x: -64, z: 9, r: 17, wx: 0.8, wy: -0.7, wz: 0, period: 3.4, mist: true },
    ],
    target: { x: -63, z: 9, y: 0.72, r: 5.2, exit: { x: -58, z: 30.5 } },
  },
  3: {
    id: 3, ringScale: 1, need: 7, bumps: 0, gust: 0.9, storm: true,
    rings: [
      { x: -34, y: 22.5, z: -7, yaw: 1.13 },
      { x: -8, y: 9.5, z: 1, yaw: 1.5, spark: { period: 3.6, hot: 1.1, phase: 1.4 } },
      { x: 24, y: 6.5, z: 3, yaw: 1.5 },
      { x: 54, y: 9, z: 8, yaw: 1.45, spark: { period: 3.4, hot: 1.15, phase: 1.8 } },
      { x: 82, y: 11, z: 9.5, yaw: 1.57 },
      { x: 105, y: 21, z: 25, yaw: 0.2, sway: { y: 2, period: 4.6, phase: 0 } },
      { x: 84, y: 29, z: 90, yaw: 5.0, spark: { period: 3.2, hot: 1.15, phase: 0.9 } },
      { x: 28, y: 25, z: 61, yaw: 3.57 },
      { x: 5, y: 25.5, z: 45, yaw: 4.8, spark: { period: 3.2, hot: 1.2, phase: 2.2 } },
      { x: -14, y: 40, z: 66, yaw: 5.6, sway: { y: 1.8, period: 4.2, phase: 1 } },
    ],
    thermals: [
      { x: 48, z: 7, a: 26, b: 9, yaw: 1.5, lift: 2.6, top: 16 },
      { x: 101, z: 18, a: 16, b: 12, yaw: 0.4, lift: 7, top: 40 },
      { x: 101, z: 60, a: 28, b: 12, yaw: 0, lift: 4.6, top: 40 },
      { x: -3, z: 52, a: 21, b: 14, yaw: 5.4, lift: 9.5, top: 48 },
    ],
    winds: [
      { x: 60, z: 90, r: 22, wx: 0, wy: -0.6, wz: -1.8, period: 4.2 },
      { x: 10, z: 50, r: 18, wx: 1.4, wy: 0, wz: 0, period: 3.8 },
    ],
    target: { x: PERCH.x, z: PERCH.z, y: PERCH.y + 0.06, r: 3.4, exit: { x: -50.4, z: -21.6 } },
  },
};
