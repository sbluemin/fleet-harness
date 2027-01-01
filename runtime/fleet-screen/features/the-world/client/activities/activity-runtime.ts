import type { ConsoleLocale } from "@fleet-console/i18n";
import { Group } from "three";

import type { ActorEmoteKind } from "../../../character/motion/actor-presentation-policy.js";
import { disposeObjectTree } from "../engine/instanced-buckets.js";
import type { WorldRegionId } from "../engine/regions/region-contract.js";
import { REGION_PLACEMENTS } from "../engine/regions/region-layout.js";
import type { WorldAssetRegistry } from "../engine/world-asset-registry.js";
import {
  isRestingWorldMonggle,
  resolveWorldSeason,
  type ActivityLocalizedText,
  type WorldActivityDefinition,
  type WorldActivityEngineContext,
  type WorldActivityEngineFrame,
  type WorldActivityEngineStage,
  type WorldActivitySfxKind,
  type WorldActivityStorage,
  type WorldChallengeControls,
  type WorldCameraOverrideSpec,
  type WorldMonggleBorrowOptions,
  type WorldMonggleLease,
  type WorldMonggleSeatPose,
  type WorldRestingMonggleQuery,
  type WorldRestingMonggleSnapshot,
  type WorldRideHandle,
  type WorldSeatSpec,
} from "./activity-contract.js";
import type { ChoreographyDirector } from "../engine/choreography-director.js";

/**
 * 「더 월드」 활동 3D 엔진 매니저.
 *
 * - 등록된 `WORLD_ACTIVITIES`의 3D 스테이지를 단일 그룹에 마운트하고 거리 컬링(`culling`)으로
 *   원거리 활동의 드로우·CPU 부하를 0으로 유지한다.
 * - 쉬는 몽글 독점 대여(`borrowMonggle`)를 관리하며, 대여 중인 몽글이 일·주의 필요 상태로 전환되면
 *   즉시 회수하고 이름표 숨김을 자동 복원한다.
 */

const MIN_PLACE_DISTANCE_FROM_PLAYER_M = 6.0;
const idleChallenge: WorldChallengeControls = { tier: null, open() {}, progress() {}, finish() {}, cancel() {} };

interface ActiveMonggleLeaseRecord {
  readonly actorId: string;
  readonly activityId: string;
  readonly onRevoked?: ((actorId: string, reason: "duty" | "removed" | "disposed") => void) | undefined;
  active: boolean;
  revokingForDuty: boolean;
  labelHidden: boolean;
  seat: { readonly exit?: (() => { readonly x: number; readonly z: number } | null) | undefined; readonly x: number; readonly z: number } | null;
}

interface ActivityStageSlot {
  readonly activityId: string;
  readonly stage: WorldActivityEngineStage;
}

export interface WorldActivityRuntimeBridge {
  readonly village?: WorldActivityEngineContext["village"];
  readonly parent: Group;
  readonly assets: WorldAssetRegistry;
  readonly director: ChoreographyDirector;
  readonly getGroundHeight: (x: number, z: number) => number;
  readonly getWaterLevel: (x: number, z: number) => number | null;
  readonly isWalkable: (x: number, z: number, radius?: number) => boolean;
  readonly resolveMovement: (curX: number, curZ: number, nextX: number, nextZ: number, radius?: number) => { x: number; z: number };
  readonly isReducedMotion: () => boolean;
  readonly getPlayerPosition: () => { readonly x: number; readonly z: number };
  readonly getBusyActorIds: () => ReadonlySet<string>;
  readonly getStorage: () => WorldActivityStorage;
  readonly getChallenge?: (activityId: string) => WorldChallengeControls | undefined;
  readonly getLocale: () => ConsoleLocale | undefined;
  readonly pushToast: (message: string | ActivityLocalizedText) => void;
  readonly triggerPlayerEmote: (emote: "cheer" | "wave" | "clap" | "twirl" | "stardust" | "sit") => void;
  readonly setSeat: (seat: WorldSeatSpec | null) => void;
  readonly getActiveSeat: () => WorldSeatSpec | null;
  readonly startRide: (ride: WorldRideHandle) => boolean;
  readonly stopRide: () => void;
  readonly getActiveRideId: () => string | null;
  readonly setCameraOverride: (spec: WorldCameraOverrideSpec | null) => void;
  readonly setAutoRainbowSuppressed?: ((suppressed: boolean) => void) | undefined;
  readonly playSfx: (kind: WorldActivitySfxKind) => void;
}

export interface WorldActivityRuntime {
  update(frame: WorldActivityEngineFrame): void;
  reconcileLeases(): void;
  releaseAllLeases(): void;
  getRestingMonggles(filter?: WorldRestingMonggleQuery): readonly WorldRestingMonggleSnapshot[];
  sendCommand(activityId: string, command: string, payload?: unknown): void;
  dispose(): void;
}

export function createWorldActivityRuntime(
  activities: readonly WorldActivityDefinition[],
  bridge: WorldActivityRuntimeBridge,
): WorldActivityRuntime {
  const rootGroup = new Group();
  rootGroup.name = "world-activities-root";
  bridge.parent.add(rootGroup);

  const stageSlots: ActivityStageSlot[] = [];
  const stageByActivityId = new Map<string, WorldActivityEngineStage>();
  const leasesByActorId = new Map<string, ActiveMonggleLeaseRecord>();
  const skyRainbowSuppressors = new Set<string>();

  function syncSkyRainbowSuppression(): void {
    bridge.setAutoRainbowSuppressed?.(skyRainbowSuppressors.size > 0);
  }

  function dismount(rec: ActiveMonggleLeaseRecord, instant = false): void {
    const { seat, actorId } = rec;
    if (!seat) return;
    rec.seat = null;
    const cur = bridge.director.motions.get(actorId);
    let spot: { readonly x: number; readonly z: number } = seat;
    const open = (p: { readonly x: number; readonly z: number } | null | undefined): boolean => {
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z) || !bridge.isWalkable(p.x, p.z)) return false;
      spot = p;
      return true;
    };
    if (!open(seat.exit?.()) && cur) {
      search: for (const radius of [1.3, 2.2, 3.4, 5, 7]) {
        for (let i = 0; i < 8; i += 1) {
          const angle = cur.yaw + Math.PI / 2 + (i * Math.PI) / 4;
          if (open({ x: cur.x + Math.sin(angle) * radius, z: cur.z + Math.cos(angle) * radius })) break search;
        }
      }
    }
    bridge.director.dismountActivityActor(actorId, spot.x, spot.z, instant || bridge.isReducedMotion());
  }

  function revokeLeaseInternal(actorId: string, reason: "duty" | "removed" | "disposed"): void {
    const rec = leasesByActorId.get(actorId);
    if (!rec) return;
    leasesByActorId.delete(actorId);
    rec.active = false;
    dismount(rec, reason !== "duty");
    bridge.director.setActivityLeaseTarget(actorId, null);
    if (rec.labelHidden) {
      rec.labelHidden = false;
      bridge.director.setActorLabelHidden(actorId, false);
    }
    if (reason === "duty") {
      rec.revokingForDuty = true;
      try {
        rec.onRevoked?.(actorId, reason);
      } finally {
        rec.revokingForDuty = false;
      }
      return;
    }
    rec.onRevoked?.(actorId, reason);
  }

  function releaseLeaseInternal(actorId: string): void {
    const rec = leasesByActorId.get(actorId);
    if (!rec) return;
    leasesByActorId.delete(actorId);
    rec.active = false;
    dismount(rec);
    // 동행 몽글은 companionActorIds에 그대로 남아 있어 해제 즉시 동행 산책으로 복귀하며
    // 진행 중인 말풍선·이모트 타이머는 건드리지 않아 끝까지 자연스럽게 이어진다.
    bridge.director.setActivityLeaseTarget(actorId, null);
    if (rec.labelHidden) {
      rec.labelHidden = false;
      bridge.director.setActorLabelHidden(actorId, false);
    }
  }

  function getRestingMonggles(filter?: WorldRestingMonggleQuery): readonly WorldRestingMonggleSnapshot[] {
    const busyIds = bridge.getBusyActorIds();
    const companions = new Set(bridge.director.getCompanionActorIds());
    const playerPos = bridge.getPlayerPosition();
    const refX = filter?.nearX ?? playerPos.x;
    const refZ = filter?.nearZ ?? playerPos.z;
    const maxDist = filter?.maxDistance ?? Number.POSITIVE_INFINITY;
    const includeCompanions = filter?.includeCompanions ?? true;
    const includeLeased = filter?.includeLeased ?? true;
    const out: WorldRestingMonggleSnapshot[] = [];

    for (const m of bridge.director.motions.values()) {
      if (!isRestingWorldMonggle(m.spec, { busyActorIds: busyIds, roles: filter?.roles })) continue;
      const isCompanion = companions.has(m.spec.id);
      if (!includeCompanions && isCompanion) continue;
      const leasedByActivityId = leasesByActorId.get(m.spec.id)?.activityId ?? null;
      if (!includeLeased && leasedByActivityId !== null) continue;
      const distance = Math.hypot(m.x - refX, m.z - refZ);
      if (distance > maxDist) continue;
      out.push({
        id: m.spec.id,
        name: m.spec.name,
        role: m.spec.role,
        tone: m.spec.tone,
        x: m.x,
        z: m.z,
        distance,
        isCompanion,
        leasedByActivityId,
      });
    }

    out.sort((a, b) => a.distance - b.distance);
    return out;
  }

  function borrowMonggleForActivity(
    activityId: string,
    actorId: string,
    options?: WorldMonggleBorrowOptions,
  ): WorldMonggleLease | null {
    if (leasesByActorId.has(actorId)) return null;
    const motion = bridge.director.motions.get(actorId);
    if (!motion) return null;
    const busyIds = bridge.getBusyActorIds();
    if (!isRestingWorldMonggle(motion.spec, { busyActorIds: busyIds })) return null;
    const isCompanion = bridge.director.getCompanionActorIds().includes(actorId);
    if (isCompanion && options?.includeCompanions !== true) return null;

    const rec: ActiveMonggleLeaseRecord = {
      actorId,
      activityId,
      onRevoked: options?.onRevoked,
      active: true,
      revokingForDuty: false,
      labelHidden: false,
      seat: null,
    };
    leasesByActorId.set(actorId, rec);

    const placeAtInternal = (
      x: number,
      z: number,
      placeOpts?: {
        readonly faceX?: number | undefined;
        readonly faceZ?: number | undefined;
        readonly allowNearPlayer?: boolean | undefined;
      },
    ): boolean => {
      if (!rec.active || rec.seat) return false;
      if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
      if (!bridge.isWalkable(x, z)) return false;
      if (placeOpts?.allowNearPlayer !== true) {
        const p = bridge.getPlayerPosition();
        if (Math.hypot(x - p.x, z - p.z) < MIN_PLACE_DISTANCE_FROM_PLAYER_M) {
          return false;
        }
      }
      return bridge.director.placeActivityActor(actorId, x, z, placeOpts?.faceX, placeOpts?.faceZ);
    };

    const lease: WorldMonggleLease = {
      actorId,
      get active() {
        return rec.active;
      },
      get attached() {
        return rec.seat !== null;
      },
      attach(getPose, options) {
        const cur = bridge.director.motions.get(actorId);
        if (!rec.active || !cur) return false;
        const seat = { exit: options?.exit, x: rec.seat?.x ?? cur.x, z: rec.seat?.z ?? cur.z };
        const resolve = (): WorldMonggleSeatPose | null => {
          const pose = rec.seat === seat ? getPose() : null;
          if (pose && [pose.x, pose.y, pose.z, pose.yaw, pose.roll ?? 0, pose.pitch ?? 0].every(Number.isFinite)) return pose;
          if (rec.seat === seat) dismount(rec);
          return null;
        };
        if (!bridge.director.mountActivityActor(actorId, resolve)) return false;
        rec.seat = seat;
        return true;
      },
      detach() {
        dismount(rec);
      },
      getPosition() {
        const cur = bridge.director.motions.get(actorId);
        return cur ? { x: cur.x, z: cur.z } : null;
      },
      moveTo(x, z, moveOpts) {
        if (!rec.active || rec.seat || !Number.isFinite(x) || !Number.isFinite(z)) return false;
        if (moveOpts?.teleport) {
          return placeAtInternal(x, z, { faceX: moveOpts.faceX, faceZ: moveOpts.faceZ });
        }
        if (!bridge.isWalkable(x, z)) return false;
        bridge.director.setActivityLeaseTarget(actorId, {
          tx: x,
          tz: z,
          faceX: moveOpts?.faceX,
          faceZ: moveOpts?.faceZ,
        });
        return true;
      },
      placeAt(x, z, placeOpts) {
        return placeAtInternal(x, z, placeOpts);
      },
      emote(kind: ActorEmoteKind, durationSec?: number) {
        if (!rec.active) return;
        bridge.director.playActivityActorEmote(actorId, kind, durationSec);
      },
      speak(text: string, durationSec?: number) {
        if (!rec.active && !rec.revokingForDuty) return;
        bridge.director.setActivityActorSpeech(actorId, text, durationSec);
      },
      setLabelHidden(hidden: boolean) {
        if (!rec.active) return;
        rec.labelHidden = hidden;
        bridge.director.setActorLabelHidden(actorId, hidden);
      },
      release() {
        if (!rec.active) return;
        releaseLeaseInternal(actorId);
      },
    };
    return lease;
  }

  for (let i = 0; i < activities.length; i += 1) {
    const act = activities[i]!;
    if (!act.createStage) continue;
    const engineCtx: WorldActivityEngineContext = {
      activityId: act.id,
      challenge: bridge.getChallenge?.(act.id) ?? idleChallenge,
      village: bridge.village,
      assets: bridge.assets,
      getGroundHeight: bridge.getGroundHeight,
      getWaterLevel: bridge.getWaterLevel,
      isWalkable: bridge.isWalkable,
      resolveMovement: bridge.resolveMovement,
      isReducedMotion: bridge.isReducedMotion,
      getRegionPlacement: (id: WorldRegionId) => REGION_PLACEMENTS[id],
      getSeason: () => resolveWorldSeason(),
      getCompanionActorIds: () => bridge.director.getCompanionActorIds(),
      getStorage: bridge.getStorage,
      getLocale: bridge.getLocale,
      pushToast: bridge.pushToast,
      spawnBurst: (x, y, z, colorHex, count) => bridge.director.spawnBurst(x, y, z, colorHex, count),
      spawnTrailSparkle: (x, y, z, colorHex, scale, star) =>
        bridge.director.spawnTrailSparkle(x, y, z, colorHex, scale, star),
      triggerPlayerEmote: bridge.triggerPlayerEmote,
      getRestingMonggles,
      borrowMonggle: (actorId, options) => borrowMonggleForActivity(act.id, actorId, options),
      releaseAllBorrowedMonggles() {
        for (const [id, rec] of Array.from(leasesByActorId.entries())) {
          if (rec.activityId === act.id) {
            releaseLeaseInternal(id);
          }
        }
      },
      setSeat: bridge.setSeat,
      getActiveSeat: bridge.getActiveSeat,
      startRide: bridge.startRide,
      stopRide: bridge.stopRide,
      getActiveRideId: bridge.getActiveRideId,
      setCameraOverride: bridge.setCameraOverride,
      setSkyRainbowSuppressed: (suppressed: boolean) => {
        if (suppressed) skyRainbowSuppressors.add(act.id);
        else skyRainbowSuppressors.delete(act.id);
        syncSkyRainbowSuppression();
      },
      playSfx: bridge.playSfx,
    };
    const stage = act.createStage(engineCtx);
    if (stage.culling) {
      stage.root.visible = false;
    }
    rootGroup.add(stage.root);
    stageSlots.push({ activityId: act.id, stage });
    stageByActivityId.set(act.id, stage);
  }

  function reconcileLeases(): void {
    if (leasesByActorId.size === 0) return;
    const busyIds = bridge.getBusyActorIds();
    for (const [actorId] of Array.from(leasesByActorId.entries())) {
      const m = bridge.director.motions.get(actorId);
      if (!m) {
        revokeLeaseInternal(actorId, "removed");
        continue;
      }
      if (!isRestingWorldMonggle(m.spec, { busyActorIds: busyIds })) {
        revokeLeaseInternal(actorId, "duty");
      }
    }
  }

  return {
    update(frame) {
      reconcileLeases();
      for (let i = 0; i < stageSlots.length; i += 1) {
        const { stage } = stageSlots[i]!;
        if (stage.culling) {
          const { x, z, showDistance, hideDistance } = stage.culling;
          const dist = Math.hypot(frame.cameraX - x, frame.cameraZ - z);
          const limit = stage.root.visible ? (hideDistance ?? showDistance + 16) : showDistance;
          stage.root.visible = dist <= limit;
          if (!stage.root.visible) continue;
        }
        stage.update?.(frame);
      }
    },
    reconcileLeases,
    releaseAllLeases() {
      for (let i = 0; i < stageSlots.length; i += 1) {
        stageSlots[i]!.stage.onCommand?.("world-leave");
      }
      for (const actorId of Array.from(leasesByActorId.keys())) {
        revokeLeaseInternal(actorId, "disposed");
      }
    },
    getRestingMonggles,
    sendCommand(activityId, command, payload) {
      stageByActivityId.get(activityId)?.onCommand?.(command, payload);
    },
    dispose() {
      if (skyRainbowSuppressors.size > 0) {
        skyRainbowSuppressors.clear();
        syncSkyRainbowSuppression();
      }
      for (const actorId of Array.from(leasesByActorId.keys())) {
        revokeLeaseInternal(actorId, "disposed");
      }
      for (let i = 0; i < stageSlots.length; i += 1) {
        const { stage } = stageSlots[i]!;
        stage.dispose?.();
        disposeObjectTree(stage.root);
        rootGroup.remove(stage.root);
      }
      stageSlots.length = 0;
      stageByActivityId.clear();
      bridge.parent.remove(rootGroup);
    },
  };
}
