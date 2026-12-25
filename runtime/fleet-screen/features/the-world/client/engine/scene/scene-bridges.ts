/** 시냇물 목교 4기의 좌표 변환과 상판 높이. */

import { BROOK_BRIDGES, type BrookBridgeSpec } from "../brook-geometry.js";

// 시냇물 횡단 아치 목교 4기 (중앙 2기 + 동/서 외곽 순환 목교 2기, brook-geometry.ts 단일 진실 공유)
export const BRIDGES: readonly BrookBridgeSpec[] = BROOK_BRIDGES;
export const BRIDGE_EAST = BRIDGES[0]!;
export const BRIDGE_WEST = BRIDGES[1]!;
export const BRIDGE_EAST_OUTER = BRIDGES[2]!;
export const BRIDGE_WEST_OUTER = BRIDGES[3]!;

export const BRIDGE_CACHE = BRIDGES.map((spec) => {
  const maxDeckR = Math.hypot(spec.deckHalfWidth, spec.halfSpan + 0.18);
  const maxTerraceR = Math.hypot(spec.deckHalfWidth + 3.4, spec.halfSpan + 3.8);
  return {
    spec,
    cosYaw: Math.cos(spec.yaw),
    sinYaw: Math.sin(spec.yaw),
    maxDeckR2: maxDeckR * maxDeckR,
    maxTerraceR2: maxTerraceR * maxTerraceR,
  };
});
export const BRIDGE_BANK_Y = 0.44;

export function fromBridgeLocal(bridge: BrookBridgeSpec, localX: number, localZ: number): { x: number; z: number } {
  const c = Math.cos(bridge.yaw);
  const s = Math.sin(bridge.yaw);
  return {
    x: bridge.x + localX * c + localZ * s,
    z: bridge.z - localX * s + localZ * c,
  };
}

export function getBridgeDeckHeight(x: number, z: number): number | null {
  for (let bi = 0; bi < BRIDGE_CACHE.length; bi += 1) {
    const bc = BRIDGE_CACHE[bi]!;
    const bridge = bc.spec;
    const dx = x - bridge.x;
    const dz = z - bridge.z;
    if (dx * dx + dz * dz > bc.maxDeckR2) continue;
    const localX = dx * bc.cosYaw - dz * bc.sinYaw;
    const localZ = dx * bc.sinYaw + dz * bc.cosYaw;
    if (Math.abs(localX) <= bridge.deckHalfWidth && Math.abs(localZ) <= bridge.halfSpan + 0.18) {
      const u = Math.min(1, Math.abs(localZ) / bridge.halfSpan);
      const arch = Math.cos(u * Math.PI * 0.5);
      return BRIDGE_BANK_Y + arch * 0.44;
    }
  }
  return null;
}
