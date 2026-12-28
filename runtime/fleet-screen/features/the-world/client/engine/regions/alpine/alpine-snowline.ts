/** 들머리의 눈 끝선(three 없음). Blender에서 만든 `foothill.glb.gz`의 눈밭이 이 선을 따라 끊긴다. */
import { alpineNoise } from "./alpine-terrain.js";

function smoothstep(a: number, b: number, v: number): number {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** 눈밭을 따로 빚은 동쪽 산기슭이면 1, 나머지 기슭은 0. */
export function alpineFoothill(x: number, z: number): number {
  return smoothstep(60, 66, x) * smoothstep(-78, -72, z) * (1 - smoothstep(12, 18, z));
}

/** 쌓인 눈의 여유. 0이 눈의 끝선이고 음수면 녹은 땅이다. 산길과 물가는 부르는 쪽에서 뺀다. */
export function alpineSnowCover(x: number, z: number, y: number): number {
  const climb = (116 - Math.hypot(x, z)) / 20 + Math.min(1.2, Math.max(0, y - 0.7) * 0.14);
  const broad = alpineNoise(x * 0.13 + 61, z * 0.13 + 23) - 0.5;
  const lobes = alpineNoise(x * 0.37 + 5, z * 0.37 + 71) - 0.5;
  return climb - 0.46 + broad * 1.3 + lobes * 0.85;
}
