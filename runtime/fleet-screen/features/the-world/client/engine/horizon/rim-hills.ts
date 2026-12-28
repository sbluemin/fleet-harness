/** 이동 반경 바로 밖에서 솟는 앞 능선의 모양과 지역색. 먼 산맥(`far-range.ts`)과 같은 방향 배치를 쓴다. */

import type { Color } from "three";

import { hash2, smoothstep } from "../scene/scene-math.js";
import {
  WORLD_PLAY_RADIUS,
  WORLD_RIM_RISE_END_RADIUS,
  WORLD_RIM_SHOULDER_END_RADIUS,
  WORLD_RIM_SHOULDER_PEAK_RADIUS,
} from "../world-scale.js";

type Rgb = readonly [number, number, number];

export interface RimLand {
  /** 중심 방위각(도). x 동쪽이 0, z 남쪽이 90이다. */
  readonly bearing: number;
  /** 능선 높이(m). 뒤의 산맥을 가리지 않을 만큼 낮다. */
  readonly height: number;
  readonly meadow: Rgb;
  readonly slope: Rgb;
  readonly crest: Rgb;
  /** 심은 숲의 잎 색(sRGB hex). 비어 있으면 숲이 없다. */
  readonly leaves: readonly number[];
  /** 침엽 무리의 비율. */
  readonly conifer: number;
}

function linear(hex: number): Rgb {
  const channel = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return [channel(((hex >> 16) & 255) / 255), channel(((hex >> 8) & 255) / 255), channel((hex & 255) / 255)];
}

function land(
  bearing: number, height: number, meadow: number, slope: number, crest: number, conifer: number, leaves: readonly number[],
): RimLand {
  return { bearing, height, meadow: linear(meadow), slope: linear(slope), crest: linear(crest), leaves, conifer };
}

export const RIM_LANDS: readonly RimLand[] = [
  land(180, 34, 0x6fae72, 0x4f8a72, 0x8fa0a8, 0.96, [0x2f6d5c, 0x3c7d66, 0x2a5f57, 0x4b8c70]),
  land(-135, 32, 0x6cae66, 0x47876a, 0x7f9f86, 0.88, [0x2c6b57, 0x3a7f60, 0x4d9068, 0x276052]),
  land(-90, 30, 0x86bf52, 0x4f9650, 0x8fc45a, 0.34, [0x3f8f48, 0x58a54c, 0x74b450, 0x2f7a46]),
  land(-48, 30, 0xb9b04e, 0xb0733a, 0xd09a42, 0.10, [0xe0702c, 0xd14b2c, 0xf0a634, 0xbf3a34, 0xf2c24a, 0x7fa04c]),
  land(48, 17, 0xb7cb52, 0xa8bd4c, 0xe3c544, 0.06, [0x5fa348, 0x7cb44c, 0x4c9046]),
  land(90, 30, 0xd9905a, 0xc0603a, 0xe0a26c, 0, []),
  land(135, 24, 0x7dbd6a, 0x4c9668, 0x86bd72, 0.12, [0x3f9560, 0x5cab62, 0x2f8058, 0x7fbb66]),
];

/** 방위각에서 겹치는 두 땅과 두 번째 땅의 비중. 돌려주는 객체는 다음 호출이 덮어쓴다. */
const spanScratch = { from: RIM_LANDS[0]!, to: RIM_LANDS[0]!, mix: 0 };
const ORDERED = [...RIM_LANDS].sort((a, b) => a.bearing - b.bearing);

export function rimLandAt(x: number, z: number): typeof spanScratch {
  // 지역 경계가 부챗살처럼 곧지 않도록 방위각을 땅 모양에 따라 흔든다.
  const deg = Math.atan2(z, x) * 180 / Math.PI + (noise(x * 0.0061 + 4.3, z * 0.0061 + 9.1) - 0.5) * 26;
  let i = ORDERED.length - 1;
  while (i >= 0 && ORDERED[i]!.bearing > deg) i -= 1;
  const from = ORDERED[(i + ORDERED.length) % ORDERED.length]!;
  const to = ORDERED[(i + 1) % ORDERED.length]!;
  const start = i < 0 ? from.bearing - 360 : from.bearing;
  const end = i === ORDERED.length - 1 ? to.bearing + 360 : to.bearing;
  spanScratch.from = from;
  spanScratch.to = to;
  spanScratch.mix = smoothstep(0.34, 0.66, (deg - start) / (end - start));
  return spanScratch;
}

function noise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const u = fx * fx * (3 - 2 * fx);
  const v = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v;
}

/** 이동 반경 밖에서 더할 높이. 경계에서 높이와 기울기가 함께 0이라 걷는 땅은 그대로다. */
export function rimHillHeight(x: number, z: number, radius: number): number {
  const rise = smoothstep(WORLD_PLAY_RADIUS, WORLD_RIM_RISE_END_RADIUS, radius);
  if (rise <= 0) return 0;
  const { from, to, mix } = rimLandAt(x, z);
  const height = from.height + (to.height - from.height) * mix;
  // 접힌 노이즈의 마루가 능선, 골이 골짜기가 된다.
  const warp = noise(x * 0.011 + 31, z * 0.011 + 7) * 1.5;
  const ridge = 1 - Math.abs(noise(x * 0.0088 + warp * 0.35 + 17, z * 0.0088 + 53) * 2 - 1);
  const spur = 1 - Math.abs(noise(x * 0.024 + 71, z * 0.024 + warp * 0.6 + 29) * 2 - 1);
  const relief = 0.34 + ridge * ridge * 0.96 + spur * spur * 0.30;
  const shoulder = smoothstep(WORLD_PLAY_RADIUS + 12, WORLD_RIM_SHOULDER_PEAK_RADIUS, radius)
    * (1 - smoothstep(WORLD_RIM_SHOULDER_PEAK_RADIUS, WORLD_RIM_SHOULDER_END_RADIUS + 20, radius));
  return height * (rise * rise * relief + shoulder * (0.10 + spur * ridge * 0.42));
}

/** 그 자리에서 자라는 숲의 잎 색. 나무가 없는 땅이면 null이다. `roll`(0..1)이 경계에서 두 땅을 섞는다. */
export function rimLeafPalette(x: number, z: number, roll: number): readonly number[] | null {
  const { from, to, mix } = rimLandAt(x, z);
  const land = roll < mix ? to : from;
  return land.leaves.length > 0 ? land.leaves : null;
}

/** 숲이 덮는 정도(0..1). 심는 나무와 바닥 그늘이 같은 자리를 쓴다. */
export function rimWoodCover(x: number, z: number): number {
  return smoothstep(0.40, 0.58, noise(x * 0.017 + 83, z * 0.017 + 41) * 0.62 + noise(x * 0.049 + 5, z * 0.049 + 67) * 0.38);
}

/** 앞 능선의 정점 색을 지역색으로 옮긴다. */
export function tintRimHill(x: number, z: number, y: number, radius: number, color: Color): void {
  const amount = smoothstep(WORLD_PLAY_RADIUS - 6, WORLD_PLAY_RADIUS + 58, radius);
  if (amount <= 0) return;
  const { from, to, mix } = rimLandAt(x, z);
  const high = smoothstep(8, 34, y + (noise(x * 0.05, z * 0.05) - 0.5) * 12);
  const sweep = smoothstep(0.32, 0.68, noise(x * 0.022 + 11, z * 0.022 + 37));
  const wooded = rimWoodCover(x, z);
  const pick = (channel: 0 | 1 | 2): number => {
    const tone = (land: RimLand) => {
      const base = land.meadow[channel] + (land.slope[channel] - land.meadow[channel]) * sweep;
      const top = base + (land.crest[channel] - base) * high * 0.72;
      // 나무 밑은 그늘진 비탈색이다.
      return land.leaves.length > 0 ? top + (land.slope[channel] * 0.62 - top) * wooded * 0.62 : top;
    };
    const a = tone(from);
    return a + (tone(to) - a) * mix;
  };
  color.r += (pick(0) - color.r) * amount;
  color.g += (pick(1) - color.g) * amount;
  color.b += (pick(2) - color.b) * amount;
}
