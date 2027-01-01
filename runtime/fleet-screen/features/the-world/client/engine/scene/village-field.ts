import type { WorldRideHandle } from "../../activities/activity-contract.js";
import type { SceneContext } from "./scene-context.js";
import { settleAnimal, type Animal, type Species } from "./scene-fauna-models.js";
import { ringParadeBell } from "./scene-plaza.js";
import { rebuildColliderSpatialIndex } from "./scene-spatial.js";
import { isWalkable } from "./scene-terrain.js";
import type { CircleCollider } from "./scene-types.js";

type Point = { readonly x: number; readonly z: number };

export interface VillageActions {
  readonly field: VillageField;
  readonly pick: (clientX: number, clientY: number) => Point | null;
  readonly visit: (point: Point, label: string, lookAt: Point, decorLot?: string) => void;
}

/** 마을의 동물과 가구는 현재 씬에서만 참조한다. */
export function createVillageField(ctx: SceneContext) {
  const fauna = ctx.fauna;
  let furniture = new Set<CircleCollider>();

  function nearest(p: Point, species?: Species) {
    let distance = Infinity;
    let found: Animal | undefined;
    for (const a of fauna.animals) {
      if (species && a.species !== species) continue;
      const d = (p.x - a.x) ** 2 + (p.z - a.z) ** 2;
      if (d < distance) { found = a; distance = d; }
    }
    return found;
  }

  function approach(p: Point, radius: number): Point | null {
    for (let i = 0; i < 16; i++) {
      const x = p.x + Math.sin(i * Math.PI / 8) * radius;
      const z = p.z + Math.cos(i * Math.PI / 8) * radius;
      if (isWalkable(ctx, x, z, .62)) return { x, z };
    }
    return null;
  }

  function follow(a: Animal | null) {
    const previous = fauna.friend;
    if (previous && previous !== a) {
      previous.x = previous.homeX;
      previous.z = previous.homeZ;
      previous.moving = false;
      settleAnimal(ctx, previous);
    }
    fauna.friend = a ? fauna.animals.find(entry => entry === a) ?? null : null;
  }

  function ride(deer: Animal): WorldRideHandle {
    return {
      id: "village-deer",
      bannerLabel: { ko: "사슴 타기 · WASD 이동 · Shift 달리기 · E 내리기", en: "Ride · WASD move · Shift gallop · E dismount" },
      step(input, env) {
        if (fauna.friend !== deer) return null;
        fauna.rider = true;
        deer.yaw -= input.turn * input.dt * 2.7;
        const speed = input.forward * (input.boost ? 11 : 5);
        const p = env.resolveMovement(deer.x, deer.z,
          deer.x + Math.sin(deer.yaw) * speed * input.dt, deer.z + Math.cos(deer.yaw) * speed * input.dt, .75);
        deer.moving = Math.hypot(p.x - deer.x, p.z - deer.z) > .001;
        deer.x = p.x;
        deer.z = p.z;
        deer.graze = 0;
        deer.stride += Math.abs(speed) * input.dt * 2.2;
        settleAnimal(ctx, deer);
        return { ...p, y: deer.y, yaw: deer.yaw, speed, seatHeight: deer.scale * 1.36, playerPose: "sit" };
      },
      onDismount() {
        fauna.rider = false;
        return approach(deer, 1.85) ?? { x: deer.x, z: deer.z };
      },
    };
  }

  return {
    nearest, approach, follow, ride,
    get nearby() { return fauna.nearby; },
    get companion() { return fauna.friend; },
    get villages() { return fauna.villages; },
    get version() { return ctx.spatial.colliders; },
    canBuild: (x: number, z: number, radius: number) => isWalkable(ctx, x, z, radius),
    ring: () => ringParadeBell(ctx),
    replaceFurniture(next: readonly CircleCollider[]) {
      if (!furniture.size && !next.length) return;
      const list = ctx.spatial.colliders;
      if (furniture.size) {
        let count = 0;
        for (const c of list) if (!furniture.has(c)) list[count++] = c;
        list.length = count;
      }
      furniture = new Set(next);
      list.push(...next);
      rebuildColliderSpatialIndex(ctx);
    },
  };
}
export type VillageField = ReturnType<typeof createVillageField>;
