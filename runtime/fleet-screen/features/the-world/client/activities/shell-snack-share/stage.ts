/**
 * 5 조개 줍기 · 7 모닥불 간식 · 16 간식 나누기 공용 3D 스테이지.
 *
 * - 항구 모래밭 물건은 방문당 6개만 띄우고 저폴리 공용 지오메트리·재질만 사용해
 *   항구 진입 시 프레임 저하를 막는다(그림자 비활성, 프레임당 0-GC).
 * - 모래밭 그룹은 항구 해변 반경(115m) 밖에서 자동으로 숨겨 광장·다른 지역 드로우콜을 0으로 유지한다.
 * - 간식 나누기 반응은 틀의 `borrowMonggle`을 사용해 쉬는 몽글만 안전하게 빌리고,
 *   반응 종료·일 시작(`onRevoked`)·해제 시 즉시 반납한다.
 */

import { NAVAL_BASE_ENABLED, NAVAL_BASE_LAYOUT } from "../../engine/regions/naval-base/layout.js";
import {
  BoxGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DodecahedronGeometry,
  Euler,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Quaternion,
  RingGeometry,
  SphereGeometry,
  Vector3,
  type BufferGeometry,
  type Material,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

import type { ActorEmoteKind } from "../../engine/actor-presentation-policy.js";
import { PLAZA_LAYOUT } from "../../engine/plaza-layout.js";
import type {
  WorldActivityEngineContext,
  WorldActivityEngineFrame,
  WorldActivityEngineStage,
  WorldActivitySfxKind,
  WorldMonggleLease,
  WorldRestingMonggleSnapshot,
} from "../activity-contract.js";
import type { ActiveBeachSpawn, BeachVisitTracker } from "./beach-visit.js";
import type { BeachFindMeshKind } from "./catalog.js";

export interface ShareReactionCommandPayload {
  readonly actorId: string;
  readonly actorX: number;
  readonly actorZ: number;
  readonly playerX: number;
  readonly playerZ: number;
  readonly emote: ActorEmoteKind;
  readonly sfx: WorldActivitySfxKind;
  readonly burstColorHex: number;
  readonly burstCount: number;
  readonly starSparkles: boolean;
  readonly speech: string;
}

export interface PickupFxCommandPayload {
  readonly x: number;
  readonly z: number;
  readonly colorHex: number;
}

export interface RoastFxCommandPayload {
  readonly colorHex: number;
  readonly perfect: boolean;
  readonly eat?: boolean | undefined;
}

export interface RestingMonggleCache {
  list: readonly WorldRestingMonggleSnapshot[];
}

interface ActiveLeaseTimer {
  lease: WorldMonggleLease;
  remainingSec: number;
  sparkleX: number;
  sparkleY: number;
  sparkleZ: number;
  sparkleHex: number;
  starSparkles: boolean;
  nextSparkleSec: number;
}

interface BeachSlotVisual {
  readonly mesh: Mesh;
  active: boolean;
  wx: number;
  wy: number;
  wz: number;
  spotId: string;
  phaseOffset: number;
}

const BEACH_CULL_RADIUS_SQ = 115 * 115;

interface MergedPartSpec {
  readonly base: BufferGeometry;
  readonly colorHex: number;
  readonly pos?: readonly [number, number, number] | undefined;
  readonly rot?: readonly [number, number, number] | undefined;
  readonly scale?: readonly [number, number, number] | undefined;
}

/**
 * 조각별 저폴리 파츠를 정점 색상이 구워진 단일 BufferGeometry로 합쳐
 * 항구 모래밭 물건 1개당 드로우콜을 정확히 1회로 유지한다.
 */
function buildColoredMergedGeometry(parts: readonly MergedPartSpec[]): BufferGeometry {
  const prepared: BufferGeometry[] = [];
  const tmpMatrix = new Matrix4();
  const tmpPos = new Vector3();
  const tmpQuat = new Quaternion();
  const tmpEuler = new Euler();
  const tmpScale = new Vector3();
  const tmpColor = new Color();

  for (const part of parts) {
    const raw = part.base.index ? part.base.toNonIndexed() : part.base.clone();
    // UV 속성이 일부 지오메트리에만 있으면 mergeGeometries가 실패하므로 불필요한 uv는 제거한다.
    if (raw.getAttribute("uv")) raw.deleteAttribute("uv");
    tmpPos.set(part.pos?.[0] ?? 0, part.pos?.[1] ?? 0, part.pos?.[2] ?? 0);
    tmpEuler.set(part.rot?.[0] ?? 0, part.rot?.[1] ?? 0, part.rot?.[2] ?? 0);
    tmpQuat.setFromEuler(tmpEuler);
    tmpScale.set(part.scale?.[0] ?? 1, part.scale?.[1] ?? 1, part.scale?.[2] ?? 1);
    tmpMatrix.compose(tmpPos, tmpQuat, tmpScale);
    raw.applyMatrix4(tmpMatrix);

    const posAttr = raw.getAttribute("position");
    const vertCount = posAttr.count;
    tmpColor.setHex(part.colorHex);
    const colors = new Float32Array(vertCount * 3);
    for (let i = 0; i < vertCount; i += 1) {
      const o = i * 3;
      colors[o] = tmpColor.r;
      colors[o + 1] = tmpColor.g;
      colors[o + 2] = tmpColor.b;
    }
    raw.setAttribute("color", new Float32BufferAttribute(colors, 3));
    prepared.push(raw);
  }

  const merged = mergeGeometries(prepared, false);
  for (const g of prepared) g.dispose();
  if (!merged) {
    throw new Error("Failed to merge beach find geometry parts");
  }
  merged.computeBoundingSphere();
  return merged;
}

export function createShellSnackStage(
  ctx: WorldActivityEngineContext,
  tracker: BeachVisitTracker,
  restingCache?: RestingMonggleCache,
): WorldActivityEngineStage {
  const root = new Group();
  root.name = "activity-shell-snack-share";

  const beachGroup = new Group();
  beachGroup.name = "harbor-beach-finds";
  root.add(beachGroup);

  const harbor = ctx.getRegionPlacement("harbor");
  const beachCenterX = NAVAL_BASE_ENABLED ? NAVAL_BASE_LAYOUT.slipway.x : harbor.x - 4;
  const beachCenterZ = NAVAL_BASE_ENABLED ? NAVAL_BASE_LAYOUT.slipway.z : harbor.z + 60;

  // 공용 저폴리 지오메트리 및 재질 (해제 시 일괄 dispose)
  const ownedGeometries: BufferGeometry[] = [];
  const ownedMaterials: Material[] = [];
  const trackGeo = <T extends BufferGeometry>(g: T): T => {
    ownedGeometries.push(g);
    return g;
  };
  const trackMat = <T extends Material>(m: T): T => {
    ownedMaterials.push(m);
    return m;
  };

  // 임시 기본 파츠 지오메트리(병합 직후 즉시 dispose)
  const primDisc = new CylinderGeometry(0.24, 0.21, 0.08, 7);
  const primCone = new ConeGeometry(0.16, 0.42, 7);
  const primSphere = new SphereGeometry(0.18, 7, 5);
  const primPearl = new SphereGeometry(0.065, 6, 5);
  const primStarArm = new BoxGeometry(0.32, 0.06, 0.09);
  const primGlass = new DodecahedronGeometry(0.15, 0);
  const primKelp = new BoxGeometry(0.42, 0.04, 0.14);
  const primStick = new CylinderGeometry(0.04, 0.055, 0.56, 6);
  const primBottle = new CylinderGeometry(0.095, 0.11, 0.34, 7);
  const primCork = new CylinderGeometry(0.05, 0.045, 0.08, 6);

  const COLOR_CREAM = 0xf7e1c4;
  const COLOR_PEACH = 0xf3b89a;
  const COLOR_LAVENDER = 0xe9dff2;
  const COLOR_PEARL = 0xfffaf0;
  const COLOR_CORAL = 0xf27d63;
  const COLOR_SEA_GLASS = 0x5fd0cc;
  const COLOR_KELP = 0x9ca84c;
  const COLOR_WOOD = 0xd9c2a3;
  const COLOR_BOTTLE = 0x8ecae6;
  const COLOR_CORK = 0xb6895b;

  const starParts: MergedPartSpec[] = [];
  for (let i = 0; i < 5; i += 1) {
    const a = (i / 5) * Math.PI * 2;
    starParts.push({
      base: primStarArm,
      colorHex: COLOR_CORAL,
      pos: [Math.cos(a) * 0.12, 0.045, Math.sin(a) * 0.12],
      rot: [0, -a, 0],
    });
  }

  const mergedKindGeos: Readonly<Record<BeachFindMeshKind, BufferGeometry>> = {
    scallop: trackGeo(
      buildColoredMergedGeometry([
        { base: primDisc, colorHex: COLOR_CREAM, pos: [0, 0.06, 0], scale: [1.15, 0.9, 1.0] },
        { base: primSphere, colorHex: COLOR_PEACH, pos: [0, 0.08, -0.15], scale: [0.55, 0.35, 0.45] },
      ]),
    ),
    conch: trackGeo(
      buildColoredMergedGeometry([
        { base: primCone, colorHex: COLOR_PEACH, pos: [0, 0.12, 0], rot: [0, 0, Math.PI * 0.42] },
        { base: primSphere, colorHex: COLOR_CREAM, pos: [0.1, 0.1, 0.04], scale: [0.8, 0.65, 0.85] },
      ]),
    ),
    pearl_clam: trackGeo(
      buildColoredMergedGeometry([
        { base: primDisc, colorHex: COLOR_LAVENDER, pos: [0, 0.05, 0] },
        { base: primDisc, colorHex: COLOR_LAVENDER, pos: [0, 0.17, -0.08], rot: [-0.58, 0, 0] },
        { base: primPearl, colorHex: COLOR_PEARL, pos: [0, 0.12, 0.02] },
      ]),
    ),
    starfish: trackGeo(buildColoredMergedGeometry(starParts)),
    sea_glass: trackGeo(
      buildColoredMergedGeometry([
        { base: primGlass, colorHex: COLOR_SEA_GLASS, pos: [0, 0.09, 0], scale: [1.25, 0.55, 0.95] },
        { base: primGlass, colorHex: COLOR_PEARL, pos: [0.14, 0.06, 0.09], scale: [0.65, 0.4, 0.65] },
      ]),
    ),
    amber_kelp: trackGeo(
      buildColoredMergedGeometry([
        { base: primKelp, colorHex: COLOR_KELP, pos: [0, 0.04, 0], rot: [0, 0.3, 0] },
        { base: primKelp, colorHex: COLOR_KELP, pos: [0.06, 0.065, 0.08], rot: [0, -0.45, 0], scale: [0.85, 1, 0.9] },
      ]),
    ),
    driftwood: trackGeo(
      buildColoredMergedGeometry([
        { base: primStick, colorHex: COLOR_WOOD, pos: [0, 0.06, 0], rot: [0, 0, Math.PI / 2] },
        { base: primStick, colorHex: COLOR_WOOD, pos: [0.08, 0.09, 0.08], rot: [0.35, 0.4, Math.PI * 0.36], scale: [0.65, 0.55, 0.65] },
      ]),
    ),
    message_bottle: trackGeo(
      buildColoredMergedGeometry([
        { base: primBottle, colorHex: COLOR_BOTTLE, pos: [0, 0.1, 0], rot: [0, 0, Math.PI * 0.44] },
        { base: primCork, colorHex: COLOR_CORK, pos: [-0.2, 0.13, 0], rot: [0, 0, Math.PI * 0.44] },
      ]),
    ),
  };

  for (const prim of [
    primDisc,
    primCone,
    primSphere,
    primPearl,
    primStarArm,
    primGlass,
    primKelp,
    primStick,
    primBottle,
    primCork,
  ]) {
    prim.dispose();
  }

  // 물건 6개 전체가 단일 공용 재질 1개만 사용
  const sharedFindMat = trackMat(new MeshLambertMaterial({ vertexColors: true }));

  // 링 6개 전체를 단일 InstancedMesh 1회 드로우콜로 일괄 렌더링
  const geoRing = trackGeo(new RingGeometry(0.32, 0.42, 16));
  geoRing.rotateX(-Math.PI / 2);
  const sharedRingMat = trackMat(
    new MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.38,
      depthWrite: false,
    }),
  );
  const ringInstanced = new InstancedMesh(geoRing, sharedRingMat, 6);
  ringInstanced.frustumCulled = false;
  beachGroup.add(ringInstanced);

  const ringDummyPos = new Vector3();
  const ringDummyQuat = new Quaternion();
  const ringDummyScale = new Vector3();
  const ringDummyMatrix = new Matrix4();
  const ringHiddenMatrix = new Matrix4().makeScale(0, 0, 0);
  const ringColor = new Color();

  // 방문당 최대 6개 단일 메시 슬롯만 구성하고 재사용한다.
  const visuals: BeachSlotVisual[] = [];
  for (let i = 0; i < 6; i += 1) {
    const mesh = new Mesh(mergedKindGeos.scallop, sharedFindMat);
    mesh.visible = false;
    beachGroup.add(mesh);
    ringInstanced.setMatrixAt(i, ringHiddenMatrix);
    ringInstanced.setColorAt(i, ringColor.setHex(0xfff3d6));
    visuals.push({
      mesh,
      active: false,
      wx: 0,
      wy: 0,
      wz: 0,
      spotId: "",
      phaseOffset: i * 1.07,
    });
  }
  ringInstanced.instanceMatrix.needsUpdate = true;
  if (ringInstanced.instanceColor) ringInstanced.instanceColor.needsUpdate = true;

  const syncBeachVisuals = (): void => {
    const spawns: readonly ActiveBeachSpawn[] = tracker.getAllSpawns();
    for (let i = 0; i < visuals.length; i += 1) {
      const visual = visuals[i]!;
      const spawn = spawns[i];
      if (!spawn || tracker.isCollected(spawn.spotId)) {
        visual.mesh.visible = false;
        visual.active = false;
        visual.spotId = "";
        ringInstanced.setMatrixAt(i, ringHiddenMatrix);
        continue;
      }
      const wx = harbor.x + spawn.slot.lx;
      const wz = harbor.z + spawn.slot.lz;
      const wy = ctx.getGroundHeight(wx, wz) + (NAVAL_BASE_ENABLED ? 0.048 : 0);
      visual.wx = wx;
      visual.wy = wy;
      visual.wz = wz;
      visual.active = true;
      visual.spotId = spawn.spotId;
      visual.mesh.geometry = mergedKindGeos[spawn.find.meshKind];
      visual.mesh.position.set(wx, wy, wz);
      visual.mesh.rotation.set(0, spawn.yaw, 0);
      visual.mesh.visible = true;

      ringDummyPos.set(wx, wy + 0.025, wz);
      ringDummyScale.set(1, 1, 1);
      ringDummyMatrix.compose(ringDummyPos, ringDummyQuat, ringDummyScale);
      ringInstanced.setMatrixAt(i, ringDummyMatrix);
      ringInstanced.setColorAt(i, ringColor.setHex(spawn.find.accentHex));
    }
    ringInstanced.instanceMatrix.needsUpdate = true;
    if (ringInstanced.instanceColor) ringInstanced.instanceColor.needsUpdate = true;
  };

  syncBeachVisuals();

  const activeLeases: ActiveLeaseTimer[] = [];
  let nextRestingRefreshSec = 0;

  const releaseActorLease = (actorId: string): void => {
    for (let i = activeLeases.length - 1; i >= 0; i -= 1) {
      const entry = activeLeases[i]!;
      if (entry.lease.actorId === actorId) {
        entry.lease.release();
        activeLeases.splice(i, 1);
      }
    }
  };

  const handleShareReaction = (payload: ShareReactionCommandPayload): void => {
    releaseActorLease(payload.actorId);
    const groundY = ctx.getGroundHeight(payload.actorX, payload.actorZ);

    const lease = ctx.borrowMonggle(payload.actorId, {
      includeCompanions: true,
      onRevoked: (revokedId, reason) => {
        for (let i = activeLeases.length - 1; i >= 0; i -= 1) {
          if (activeLeases[i]!.lease.actorId === revokedId) {
            activeLeases.splice(i, 1);
          }
        }
        if (reason === "duty") {
          ctx.pushToast({
            ko: "몽글이 새 일을 시작해 자리로 돌아갔어요.",
            en: "A Monggle headed back to work.",
          });
        }
      },
    });

    if (lease) {
      const livePos = lease.getPosition();
      const fx = livePos ? livePos.x : payload.actorX;
      const fz = livePos ? livePos.z : payload.actorZ;
      lease.moveTo(fx, fz, {
        faceX: payload.playerX,
        faceZ: payload.playerZ,
      });
      const emoteDuration = payload.starSparkles ? 2.8 : payload.emote === "clap" ? 2.1 : 1.5;
      lease.emote(payload.emote, emoteDuration);
      lease.speak(payload.speech, 4.4);
      activeLeases.push({
        lease,
        remainingSec: 4.3,
        sparkleX: fx,
        sparkleY: ctx.getGroundHeight(fx, fz) + 1.05,
        sparkleZ: fz,
        sparkleHex: payload.burstColorHex,
        starSparkles: payload.starSparkles,
        nextSparkleSec: 0.35,
      });
    }

    ctx.spawnBurst(
      payload.actorX,
      groundY + 0.95,
      payload.actorZ,
      payload.burstColorHex,
      payload.burstCount,
    );
    if (payload.starSparkles) {
      for (let i = 0; i < 4; i += 1) {
        const ang = (i / 4) * Math.PI * 2 + 0.4;
        ctx.spawnTrailSparkle(
          payload.actorX + Math.cos(ang) * 0.45,
          groundY + 1.18 + (i % 2) * 0.16,
          payload.actorZ + Math.sin(ang) * 0.45,
          payload.burstColorHex,
          0.95,
          true,
        );
      }
    }
    ctx.triggerPlayerEmote(ctx.getActiveSeat() ? "sit" : "wave");
    ctx.playSfx(payload.sfx);
  };

  return {
    root,
    update(frame: WorldActivityEngineFrame) {
      // 항구 방문 전환 감지(떠났다가 돌아오면 매번 새 조개·표류물 배치)
      const harborDist = Math.hypot(frame.playerX - harbor.x, frame.playerZ - harbor.z);
      if (tracker.updatePlayerDistanceFromHarbor(harborDist)) {
        syncBeachVisuals();
      }

      // 쉬는 몽글 위치 스냅샷을 저빈도(0.25초)로 갱신해 동적 나누기 자리에 제공한다.
      if (restingCache) {
        nextRestingRefreshSec -= frame.dt;
        if (nextRestingRefreshSec <= 0) {
          nextRestingRefreshSec = 0.25;
          restingCache.list = ctx.getRestingMonggles({ maxDistance: 14 });
        }
      }

      // 항구 해변 밖에서는 모래밭 메시를 숨기고 애니메이션을 건너뛴다.
      const dxBeach = frame.playerX - beachCenterX;
      const dzBeach = frame.playerZ - beachCenterZ;
      const nearBeach = dxBeach * dxBeach + dzBeach * dzBeach <= BEACH_CULL_RADIUS_SQ;
      beachGroup.visible = nearBeach;

      if (nearBeach && !ctx.isReducedMotion()) {
        let anyRingUpdated = false;
        for (let i = 0; i < visuals.length; i += 1) {
          const visual = visuals[i]!;
          if (!visual.active) continue;
          const pulse = 0.5 + 0.5 * Math.sin(frame.elapsed * 2.4 + visual.phaseOffset);
          const scale = 0.9 + pulse * 0.22;
          ringDummyPos.set(visual.wx, visual.wy + 0.025, visual.wz);
          ringDummyScale.set(scale, 1, scale);
          ringDummyMatrix.compose(ringDummyPos, ringDummyQuat, ringDummyScale);
          ringInstanced.setMatrixAt(i, ringDummyMatrix);
          anyRingUpdated = true;
        }
        if (anyRingUpdated) {
          ringInstanced.instanceMatrix.needsUpdate = true;
        }
      }

      // 대여 중인 몽글 반응 타이머 갱신 및 자동 반납
      for (let i = activeLeases.length - 1; i >= 0; i -= 1) {
        const entry = activeLeases[i]!;
        entry.remainingSec -= frame.dt;
        if (entry.starSparkles) {
          entry.nextSparkleSec -= frame.dt;
          if (entry.nextSparkleSec <= 0 && entry.remainingSec > 0.6) {
            entry.nextSparkleSec = 0.55;
            const ang = frame.elapsed * 2.1 + i;
            ctx.spawnTrailSparkle(
              entry.sparkleX + Math.cos(ang) * 0.38,
              entry.sparkleY + 0.15,
              entry.sparkleZ + Math.sin(ang) * 0.38,
              entry.sparkleHex,
              0.8,
              true,
            );
          }
        }
        if (entry.remainingSec <= 0 || !entry.lease.active) {
          entry.lease.release();
          activeLeases.splice(i, 1);
        }
      }
    },
    onCommand(command: string, payload?: unknown) {
      if (command === "sync-beach") {
        syncBeachVisuals();
        return;
      }
      if (command === "pickup-fx" && payload && typeof payload === "object") {
        const p = payload as PickupFxCommandPayload;
        const y = ctx.getGroundHeight(p.x, p.z);
        ctx.spawnBurst(p.x, y + 0.28, p.z, p.colorHex, 10);
        ctx.spawnTrailSparkle(p.x, y + 0.42, p.z, p.colorHex, 0.9, true);
        syncBeachVisuals();
        return;
      }
      if (command === "roast-fx" && payload && typeof payload === "object") {
        const p = payload as RoastFxCommandPayload;
        const cx = PLAZA_LAYOUT.campfire.x;
        const cz = PLAZA_LAYOUT.campfire.z;
        const cy = ctx.getGroundHeight(cx, cz);
        ctx.spawnBurst(cx, cy + 0.85, cz, p.colorHex, p.perfect ? 16 : 10);
        if (p.perfect) {
          ctx.spawnTrailSparkle(cx, cy + 1.15, cz, 0xffe082, 1.05, true);
        }
        if (p.eat) {
          ctx.triggerPlayerEmote(ctx.getActiveSeat() ? "sit" : "cheer");
        }
        return;
      }
      if (command === "share-reaction" && payload && typeof payload === "object") {
        handleShareReaction(payload as ShareReactionCommandPayload);
      }
    },
    dispose() {
      for (const entry of activeLeases) {
        entry.lease.release();
      }
      activeLeases.length = 0;
      ctx.releaseAllBorrowedMonggles();
      ringInstanced.dispose();
      for (const geo of ownedGeometries) geo.dispose();
      for (const mat of ownedMaterials) mat.dispose();
    },
  };
}
