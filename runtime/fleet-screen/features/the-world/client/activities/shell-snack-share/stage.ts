/**
 * 5 조개 줍기 · 7 모닥불 간식 · 16 간식 나누기 공용 3D 스테이지.
 *
 * - 항구 모래밭 물건은 방문당 6개만 띄우고 물건 1개를 한 번에 그린다(프레임당 0-GC).
 * - 조개·간식 모델은 해변이나 모닥불에 다가갔을 때 한 번만 받는다.
 * - 굽는 동안 고른 간식을 불 위에 걸어 돌리고, 완성하거나 나눌 때 그 간식을 보여 준다.
 * - 모래밭 그룹은 항구 해변 반경(115m) 밖에서 자동으로 숨겨 광장·다른 지역 드로우콜을 0으로 유지한다.
 * - 간식 나누기 반응은 틀의 `borrowMonggle`을 사용해 쉬는 몽글만 안전하게 빌리고,
 *   반응 종료·일 시작(`onRevoked`)·해제 시 즉시 반납한다.
 */

import { NAVAL_BASE_ENABLED, NAVAL_BASE_LAYOUT } from "../../engine/regions/naval-base/layout.js";
import {
  Color,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Quaternion,
  RingGeometry,
  Vector3,
  type BufferGeometry,
  type Material,
} from "three";

import type { ActorEmoteKind } from "../../../../character/motion/actor-presentation-policy.js";
import { PLAZA, PLAZA_LAYOUT } from "../../engine/plaza-layout.js";
import type {
  WorldActivityEngineContext,
  WorldActivityEngineFrame,
  WorldActivityEngineStage,
  WorldActivitySfxKind,
  WorldMonggleLease,
  WorldRestingMonggleSnapshot,
} from "../activity-contract.js";
import { MUSHROOM_SPECIES_BY_SLUG } from "../mushroom-codex/catalog.js";
import { createKeepsakeFinish, createKeepsakeModels, type KeepsakeModels } from "../snowman/keepsake-finish.js";
import type { ActiveBeachSpawn, BeachVisitTracker } from "./beach-visit.js";
import { ROAST_CYCLE_DURATION_MS } from "./roast-game.js";
import { worldAsset } from "../../world-assets.js";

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
  readonly snackId?: string | undefined;
}

/** 굽는 동안 불 위에 걸어 둘 간식. `null`이면 거둔다. */
export interface RoastViewCommandPayload {
  readonly snackId: string | null;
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
  readonly snackId?: string | undefined;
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

const ROAST_LOAD_RADIUS_SQ = 14 * 14;
const PRESENT_SEC = 2.6;
const SHARE_SEC = 1.5;

/** 버섯꼬치의 갓은 꽂은 버섯의 색을 따른다. */
const MUSHROOM_SKEWER_HEX: Readonly<Record<string, number>> = {
  smoky: MUSHROOM_SPECIES_BY_SLUG.scarlet.capHex,
  savory: MUSHROOM_SPECIES_BY_SLUG.amber.capHex,
  sweet: MUSHROOM_SPECIES_BY_SLUG.violet.capHex,
};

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

  const night = { value: 0 };
  // 물건 6개 전체가 단일 공용 재질 1개만 사용
  const sharedFindMat = trackMat(createKeepsakeFinish(night));
  let models: KeepsakeModels | null = null;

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
    const mesh = new Mesh(undefined, sharedFindMat);
    mesh.castShadow = mesh.receiveShadow = true;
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
      const geometry = models?.get(spawn.find.meshKind);
      if (geometry) visual.mesh.geometry = geometry;
      visual.mesh.position.set(wx, wy, wz);
      visual.mesh.rotation.set(0, spawn.yaw, 0);
      visual.mesh.visible = geometry !== undefined;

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

  // ── 간식: 불 위에서 굽기 → 완성해 들어 보이기 → 몽글에게 건네기 ──
  const fireX = PLAZA_LAYOUT.campfire.x;
  const fireZ = PLAZA_LAYOUT.campfire.z;
  const fireY = ctx.getGroundHeight(fireX, fireZ);
  // 꼬치 손잡이가 앉은 제독 쪽을 향한다.
  const seatYaw = Math.atan2(PLAZA.campfireSeat.x - fireX, PLAZA.campfireSeat.z - fireZ);
  const roastGroup = new Group();
  roastGroup.name = "campfire-roast";
  roastGroup.position.set(fireX, fireY, fireZ);
  roastGroup.rotation.y = seatYaw;
  roastGroup.visible = false;
  const snackAnchor = new Group();
  snackAnchor.visible = false;
  root.add(roastGroup, snackAnchor);
  const snackMat = trackMat(createKeepsakeFinish(night));
  const snackMesh = new Mesh(undefined, snackMat);
  snackMesh.castShadow = true;
  snackAnchor.add(snackMesh);

  type SnackScene = "roast" | "present" | "share";
  let snackScene: SnackScene | null = null;
  let snackId = "";
  let snackSec = 0;
  let snackSpins = false;
  const shareFrom = new Vector3();
  const shareTo = new Vector3();

  const applySnackModel = (): void => {
    const [, name = "", flavor = ""] = snackId.split(":");
    const geometry = models?.get(name);
    if (geometry) snackMesh.geometry = geometry;
    snackMesh.visible = geometry !== undefined;
    snackMat.dye.setHex(MUSHROOM_SKEWER_HEX[flavor] ?? MUSHROOM_SPECIES_BY_SLUG.jade.capHex);
    snackSpins = name !== "butter_scallop" && name !== "starlight_mushroom";
  };
  const showSnack = (scene: SnackScene, id: string): void => {
    loader.request();
    snackScene = scene;
    snackId = id;
    snackSec = 0;
    snackAnchor.visible = true;
    roastGroup.visible = scene !== "share";
    snackMat.color.setScalar(1);
    applySnackModel();
  };
  const hideSnack = (): void => {
    snackScene = null;
    snackAnchor.visible = false;
    roastGroup.visible = false;
  };
  const updateSnack = (dt: number): void => {
    if (!snackScene) return;
    snackSec += dt;
    const reduced = ctx.isReducedMotion();
    snackMesh.rotation.x = snackSpins && !reduced ? snackSec * 1.5 : 0;
    if (snackScene === "share") {
      const t = Math.min(1, snackSec / SHARE_SEC);
      const ease = t * t * (3 - 2 * t);
      snackAnchor.position.lerpVectors(shareFrom, shareTo, ease);
      snackAnchor.position.y += Math.sin(ease * Math.PI) * 0.45;
      snackAnchor.rotation.y = snackSec * (reduced ? 0 : 2.2);
      snackAnchor.scale.setScalar(1.15 * (t > 0.86 ? Math.max(0.01, (1 - t) / 0.14) : 1));
      if (t >= 1) hideSnack();
      return;
    }
    const lift = snackScene === "present" ? Math.min(1, snackSec / 0.5) : 0;
    const reach = 0.24 + lift * 0.34;
    snackAnchor.position.set(fireX + Math.sin(seatYaw) * reach, fireY + 0.79 + lift * 0.3, fireZ + Math.cos(seatYaw) * reach);
    snackAnchor.rotation.y = seatYaw + Math.PI / 2 + (snackScene === "present" && !reduced ? Math.sin(snackSec * 2.2) * 0.5 : 0);
    snackAnchor.scale.setScalar(1.15 + lift * 0.2);
    if (snackScene === "roast") {
      // 굽기 게이지와 같은 박자로 노릇해지다가 끝에서 그을린다.
      const phase = Math.min(1, (snackSec % (ROAST_CYCLE_DURATION_MS * 0.00112)) / (ROAST_CYCLE_DURATION_MS * 0.001));
      const char = Math.max(0, (phase - 0.74) / 0.26);
      snackMat.color.setRGB(1 - char * 0.68, 1 - phase * 0.12 - char * 0.66, 1 - phase * 0.26 - char * 0.6);
    } else if (snackSec >= PRESENT_SEC) {
      hideSnack();
    }
  };

  const loader = createKeepsakeModels(worldAsset("activities/shell-snack-share/finds.glb.gz"), "the shore finds and snacks", (loaded) => {
    models = loaded;
    for (const name of ["RoastRest", "Embers"]) {
      const geometry = loaded.get(name);
      if (!geometry) continue;
      const mesh = new Mesh(geometry, sharedFindMat);
      mesh.castShadow = name === "RoastRest";
      if (name === "Embers") mesh.position.y = 0.2;
      roastGroup.add(mesh);
    }
    syncBeachVisuals();
    applySnackModel();
  });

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
    if (payload.snackId) {
      showSnack("share", payload.snackId);
      shareFrom.set(payload.playerX, ctx.getGroundHeight(payload.playerX, payload.playerZ) + 0.95, payload.playerZ);
      shareTo.set(payload.actorX, groundY + 0.8, payload.actorZ);
      snackAnchor.position.copy(shareFrom);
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
      night.value = frame.night;
      const dxFire = frame.playerX - fireX;
      const dzFire = frame.playerZ - fireZ;
      const nearFire = dxFire * dxFire + dzFire * dzFire <= ROAST_LOAD_RADIUS_SQ;
      if (nearBeach || nearFire) loader.request();
      if (!nearFire && snackScene && snackScene !== "share") hideSnack();
      updateSnack(frame.dt);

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
      if (command === "roast-view" && payload && typeof payload === "object") {
        const { snackId: id } = payload as RoastViewCommandPayload;
        if (id) showSnack("roast", id);
        else if (snackScene === "roast") hideSnack();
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
        if (p.snackId) showSnack("present", p.snackId);
        if (p.eat) {
          hideSnack();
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
      loader.dispose();
      for (const geo of ownedGeometries) geo.dispose();
      for (const mat of ownedMaterials) mat.dispose();
    },
  };
}
