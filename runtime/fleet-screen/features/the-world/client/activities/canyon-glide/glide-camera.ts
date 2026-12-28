/**
 * 활공 카메라. 진행 방향 뒤를 스스로 따라가 화면을 돌릴 필요가 없다.
 * 골짜기 벽·바위·다리 밑에서는 당겨지거나 낮아진다.
 */
import type { WorldCameraOverrideSpec } from "../activity-contract.js";
import { TOWER } from "./glide-courses.js";
import type { GlideState } from "./glide-sim.js";
import { glideBlocked, glideFloor, glideWall } from "./glide-space.js";
import { BRIDGE_DECK_HALF, BRIDGE_END_Z, bridgeDeckY } from "../../engine/regions/canyon/canyon-shape.js";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
/** 틀이 카메라를 부드럽게 따라 붙이느라 생기는 늦음(초). */
const CATCH_UP = 0.11;

/** 바로 뒤가 막혔을 때 돌아가 볼 각도. */
const SWINGS = [0.4, -0.4, 0.8, -0.8, 1.25, -1.25, 1.8, -1.8, 2.5, -2.5];
const CLOSEST = 1.6;

/** 이 방향으로 카메라가 바위에 닿지 않고 물러날 수 있는 거리. */
function openReach(s: GlideState, yaw: number, want: number, rise: number): number {
  for (let d = CLOSEST; d <= want + 0.5; d += 0.8) {
    const x = s.x - Math.sin(yaw) * d;
    const z = s.z - Math.cos(yaw) * d;
    const y = s.y + 1.4 + rise * (d / want);
    if (glideBlocked(x, y - 0.3, z, 0.8, 0.6) || glideWall(x, y, z, 1.7, 0.6)) return Math.max(CLOSEST, d - 0.8);
  }
  return want;
}

export function createGlideCamera(offsetX: number, offsetZ: number) {
  const spec: Mutable<WorldCameraOverrideSpec> = {
    id: "canyon-glide", posX: 0, posY: 0, posZ: 0, lookAtX: 0, lookAtY: 0, lookAtZ: 0, fov: 54, hidePlayer: false,
  };
  let yaw: number | null = null;
  let reach = 5;
  let rise = 2.6;
  let swing = 0;

  return {
    spec,
    update(s: GlideState, dt: number, reduced: boolean): void {
      yaw ??= s.yaw;
      const turn = Math.atan2(Math.sin(s.yaw - yaw), Math.cos(s.yaw - yaw));
      yaw += turn * (1 - Math.exp(-dt * 4.2));
      const settled = s.outcome !== null;
      const wantReach = settled ? 7 : 7.6 + (s.speed - 11) * 0.12;
      const wantRise = settled ? 3.2 : 2.5 - clamp(s.slope, -0.7, 0.5) * 2.4;
      rise += (wantRise - rise) * (1 - Math.exp(-dt * 3));

      // 뛰어내리는 동안에는 활공대의 차양 앞에 머문다.
      const off = (s.x - TOWER.x) * Math.sin(TOWER.yaw) + (s.z - TOWER.z) * Math.cos(TOWER.yaw);
      const limit = s.time < 3 ? Math.min(wantReach, Math.max(4, off)) : wantReach;
      // 바로 뒤가 바위면 가장 트인 옆으로 돌아간다.
      let best = 0;
      let room = openReach(s, yaw, limit, rise);
      if (room < limit * 0.75) {
        let score = room;
        for (const turnAside of SWINGS) {
          const reachable = openReach(s, yaw + turnAside, limit, rise);
          const value = reachable - Math.abs(turnAside) * 1.3 - Math.abs(turnAside - swing) * 0.4;
          if (value > score) {
            score = value;
            best = turnAside;
          }
        }
      }
      swing += (best - swing) * (1 - Math.exp(-dt * (best === 0 ? 1.8 : 6)));
      const view = yaw + swing;
      const fx = Math.sin(view);
      const fz = Math.cos(view);
      room = openReach(s, view, limit, rise);
      // 막힐 때는 바로 당기고 풀릴 때는 천천히 물러난다.
      reach += (room - reach) * (1 - Math.exp(-dt * (room < reach ? 18 : 2.2)));

      const lead = reduced ? 0 : s.speed * CATCH_UP * (settled ? 0 : 1);
      const cx = s.x - fx * reach;
      const cz = s.z - fz * reach;
      let cy = s.y + 1.4 + rise;
      // 벼랑 가장자리는 메쉬가 튀어나와 둘레까지 본다.
      let floor = -Infinity;
      for (const [ox, oz] of [[0, 0], [1.4, 0], [-1.4, 0], [0, 1.4], [0, -1.4]] as const) floor = Math.max(floor, glideFloor(cx + ox, cz + oz));
      cy = Math.max(cy, floor + 1.3);
      if (Math.abs(cx) < BRIDGE_DECK_HALF + 1.6 && Math.abs(cz) < BRIDGE_END_Z) {
        const deck = bridgeDeckY(cz);
        if (s.y < deck - 1.5) cy = Math.min(cy, deck - 1.1);
        else cy = Math.max(cy, deck + 1.9);
      }
      spec.posX = offsetX + cx + Math.sin(s.yaw) * lead;
      spec.posY = cy + Math.sin(s.slope) * lead;
      spec.posZ = offsetZ + cz + Math.cos(s.yaw) * lead;
      const ahead = settled ? 0 : 5 * Math.max(0, Math.cos(swing));
      spec.lookAtX = offsetX + s.x + fx * ahead;
      spec.lookAtY = s.y + 1.2 + Math.sin(s.slope) * ahead * 0.7;
      spec.lookAtZ = offsetZ + s.z + fz * ahead;
      spec.fov = reduced ? 54 : 54 + clamp(s.speed - 12, 0, 11) * 1.1;
    },
  };
}
