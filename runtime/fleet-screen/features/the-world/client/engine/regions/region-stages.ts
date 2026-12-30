import { Vector3 } from "three";
import type { Group, Intersection, Raycaster } from "three";
import type { WorldGraphicsQuality } from "../../../shared/world-types.js";
import { disposeObjectTree } from "../instanced-buckets.js";
import type {
  RegionCompile,
  RegionFrame,
  RegionStage,
  RegionStageContext,
} from "./region-contract.js";
import { pendingLandmarkMounts } from "./landmark-model.js";
import { pendingTreeMounts } from "./region-tree-loader.js";
import type { ActiveRegion } from "./region-field.js";

/** 지역 가장자리까지 이 거리 안에 들어오면 근경을 켠다. */
const NEAR_SHOW_DISTANCE = 120;
/** 경계에서 켜짐과 꺼짐이 반복되지 않도록 더 멀어진 뒤에 숨긴다. */
const NEAR_HIDE_DISTANCE = 150;
/** 비행 고도에 도달했을 때 모서리 원경 가시거리에 더하는 여유(m). */
const FLIGHT_FAR_EXTRA_DISTANCE = 270;
/** 원경이 가장자리에서 서서히 솟아오르는 거리 폭(m). */
const FAR_RISE_BAND = 36;

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export interface RegionStagesFrame {
  readonly dt: number;
  readonly elapsed: number;
  readonly night: number;
  readonly snow: number;
  readonly rain: number;
  readonly sunDir: Vector3;
  readonly quality: WorldGraphicsQuality;
  readonly cameraX: number;
  readonly cameraZ: number;
  readonly cameraY?: number;
  readonly flightAlt?: number;
  readonly player?: RegionFrame["player"];
}

export interface RegionStages {
  raycastGround(raycaster: Raycaster, hits: Intersection[]): void;
  update(frame: RegionStagesFrame): void;
  dispose(): void;
}

interface RegionSlot {
  readonly region: ActiveRegion;
  readonly ctx: RegionStageContext;
  far: RegionStage | null;
  near: RegionStage | null;
  nearReady: boolean;
  /** 매 프레임 다시 쓰는 버퍼. */
  readonly frame: { -readonly [K in keyof RegionFrame]: RegionFrame[K] };
}

/** 켜진 지역의 원경은 늘 두고, 근경은 카메라가 처음 다가올 때 만든 뒤 거리로 켜고 끈다. */
export function createRegionStages(
  parent: Group,
  regions: readonly ActiveRegion[],
  contextFor: (region: ActiveRegion) => RegionStageContext,
  compile?: RegionCompile,
): RegionStages {
  let disposed = false;

  function mount(region: ActiveRegion, stage: RegionStage, tier: "far" | "near"): RegionStage {
    stage.root.name = `region-${region.placement.id}-${tier}`;
    stage.root.position.set(region.placement.x, 0, region.placement.z);
    parent.add(stage.root);
    return stage;
  }

  const slots: RegionSlot[] = regions.map((region) => {
    const ctx = contextFor(region);
    const far = region.definition.createFar?.(ctx);
    if (far && region.placement.farHideDistance !== undefined) far.root.visible = false;
    return {
      region,
      ctx,
      far: far ? mount(region, far, "far") : null,
      near: null,
      nearReady: false,
      frame: {
        dt: 0,
        elapsed: 0,
        night: 0,
        snow: 0,
        rain: 0,
        sunDir: new Vector3(),
        quality: "auto",
        cameraX: 0,
        cameraZ: 0,
        edgeDistance: Infinity,
      },
    };
  });

  function buildNear(slot: RegionSlot): void {
    const stage = slot.region.definition.createNear?.(slot.ctx);
    if (!stage) return;
    slot.near = mount(slot.region, stage, "near");
    const pending = [...pendingTreeMounts(stage.root), ...pendingLandmarkMounts(slot.ctx)];
    if (!compile && !pending.length) {
      slot.nearReady = true;
      return;
    }
    // 셰이더 준비가 끝날 때까지 숨겨 첫 접근에서 화면이 멈추지 않게 한다.
    stage.root.visible = false;
    const ready = (): void => {
      if (!disposed) slot.nearReady = true;
    };
    if (pending.length) {
      void Promise.allSettled(pending)
        .then(() => disposed ? undefined : compile?.(stage.root))
        .then(ready, ready);
    } else if (compile) {
      void compile(stage.root).then(ready, ready);
    }
  }

  return {
    raycastGround(raycaster, hits) {
      for (const slot of slots) {
        if (slot.near?.root.visible) slot.near.raycastGround?.(raycaster, hits);
        if (slot.far?.root.visible) slot.far.raycastGround?.(raycaster, hits);
      }
    },
    update(frame) {
      for (let i = 0; i < slots.length; i += 1) {
        const slot = slots[i]!;
        const p = slot.region.placement;
        const regionFrame = slot.frame;
        Object.assign(regionFrame, frame);
        regionFrame.cameraX = frame.cameraX - p.x;
        regionFrame.cameraZ = frame.cameraZ - p.z;
        const edgeDistance = Math.max(0, Math.hypot(regionFrame.cameraX, regionFrame.cameraZ) - p.radius);
        regionFrame.edgeDistance = edgeDistance;
        if (!slot.near && edgeDistance <= NEAR_SHOW_DISTANCE) buildNear(slot);
        if (slot.near && slot.nearReady) {
          const { root } = slot.near;
          root.visible = edgeDistance <= (root.visible ? NEAR_HIDE_DISTANCE : NEAR_SHOW_DISTANCE);
          if (root.visible) slot.near.update?.(regionFrame);
        }
        if (slot.far) {
          if (p.farHideDistance !== undefined) {
            const { root } = slot.far;
            const elevT = Math.max(
              smoothstep(12, 19, frame.cameraY ?? 0),
              smoothstep(1.2, 5.5, frame.flightAlt ?? 0),
            );
            const farLimit = p.farHideDistance + elevT * FLIGHT_FAR_EXTRA_DISTANCE;
            const limit = root.visible ? farLimit + 20 : farLimit;
            root.visible = edgeDistance <= limit;
            if (root.visible) {
              const rise = smoothstep(farLimit, Math.max(0, farLimit - FAR_RISE_BAND), edgeDistance);
              root.scale.y = 0.02 + 0.98 * rise;
              slot.far.update?.(regionFrame);
            } else {
              root.scale.y = 1;
            }
          } else {
            slot.far.update?.(regionFrame);
          }
        }
      }
    },
    dispose() {
      disposed = true;
      for (const slot of slots) {
        for (const stage of [slot.far, slot.near]) {
          if (!stage) continue;
          stage.dispose?.();
          disposeObjectTree(stage.root);
          parent.remove(stage.root);
        }
      }
      slots.length = 0;
    },
  };
}
