/** 씬 모듈이 공유하는 순수 계산과 Object3D 도우미. */

import type { CanvasTexture, Object3D } from "three";

import { BROOK_SPAN_HALF_X, brookProfile } from "../brook-geometry.js";

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function hash2(x: number, z: number): number {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

// 멀리서 풀잎이 작아져도 군락의 밝은 면과 그늘이 같은 자리에 남도록 지면과 포기가 공유한다.
export function meadowSunPatch(x: number, z: number): number {
  const drift = Math.cos(z * 0.10) * 1.6;
  const sweep = Math.sin(x * 0.12 + drift);
  const fringe = Math.sin(x * 0.36 - z * 0.17 + drift * 2.4);
  return smoothstep(-0.85, 0.92, sweep * 0.72 + fringe * 0.38);
}

export function roadRibbonHalfWidth(width: number): number {
  return Math.max(1.52, width * 1.16);
}

export function isInBrookChannel(x: number, z: number, margin = 0): boolean {
  if (Math.abs(x) >= BROOK_SPAN_HALF_X + 1.5) return false;
  const bp = brookProfile(x);
  return Math.abs(z - bp.centerZ) < bp.halfWidth + margin;
}

export function disposeCanvasTexture(tex: CanvasTexture | null | undefined): void {
  if (!tex) return;
  const img = tex.image as unknown;
  if (typeof HTMLCanvasElement !== "undefined" && img instanceof HTMLCanvasElement) {
    img.width = 0;
    img.height = 0;
  }
  tex.dispose();
}

export function freezeStaticObjectTree(obj: Object3D): void {
  obj.traverse((child) => {
    child.updateMatrix();
    child.matrixAutoUpdate = false;
  });
  obj.updateMatrixWorld(true);
}
