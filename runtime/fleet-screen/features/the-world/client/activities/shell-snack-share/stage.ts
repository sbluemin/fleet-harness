/**
 * 5 조개 줍기 · 7 모닥불 간식 · 16 간식 나누기 공용 3D 스테이지.
 *
 * - 항구 모래밭 물건은 방문당 6개만 띄우고 저폴리 공용 지오메트리·재질만 사용해
 *   항구 진입 시 프레임 저하를 막는다(그림자 비활성, 프레임당 0-GC).
 * - 모래밭 그룹은 항구 해변 반경(115m) 밖에서 자동으로 숨겨 광장·다른 지역 드로우콜을 0으로 유지한다.
 * - 간식 나누기 반응은 틀의 `borrowMonggle`을 사용해 쉬는 몽글만 안전하게 빌리고,
 *   반응 종료·일 시작(`onRevoked`)·해제 시 즉시 반납한다.
 */

import {
  ConeGeometry,
  CylinderGeometry,
  DodecahedronGeometry,
  Group,
  Mesh,
  MeshLambertMaterial,
  MeshBasicMaterial,
  RingGeometry,
  SphereGeometry,
  BoxGeometry,
  type BufferGeometry,
  type Material,
} from "three";

import { PLAZA_LAYOUT } from "../../engine/plaza-layout.js";
import type { ActiveBeachSpawn, BeachVisitTracker } from "./beach-visit.js";
import type { BeachFindMeshKind } from "./catalog.js";

/** 공용 틀 `WorldActivityEngineContext`의 필요한 부분만 좁게 기술한 어댑터 타입. */
export interface ShellSnackEngineContext {
  getGroundHeight(x: number, z: number): number;
  isReducedMotion(): boolean;
  getRegionPlacement(id: "harbor"): { readonly x: number; readonly z: number; readonly radius: number };
  spawnBurst(x: number, y: number, z: number, colorHex: number, count?: number): void;
  spawnTrailSparkle(x: number, y: number, z: number, colorHex: number, scale?: number, star?: boolean): void;
  triggerPlayerEmote(emote: "cheer" | "wave" | "clap" | "twirl" | "stardust" | "sit"): void;
  getRestingMonggles?(filter?: { readonly maxDistance?: number | undefined }): readonly {
    readonly id: string;
    readonly name: string;
    readonly x: number;
    readonly z: number;
    readonly baseId?: number | undefined;
    readonly quaker?: "tori" | "bori" | "dori" | null | undefined;
    readonly shape?: string | undefined;
    readonly tone?: string | undefined;
    readonly isCompanion?: boolean | undefined;
  }[];
  borrowMonggle(
    actorId: string,
    options?: {
      readonly includeCompanions?: boolean | undefined;
      readonly onRevoked?: ((actorId: string, reason: "duty" | "removed" | "disposed") => void) | undefined;
    },
  ): {
    readonly actorId: string;
    readonly active: boolean;
    moveTo(x: number, z: number, options?: { readonly faceX?: number; readonly faceZ?: number }): void;
    emote(kind: "greet" | "cheer" | "highfive"): void;
    speak(text: string, durationSec?: number): void;
    release(): void;
  } | null;
  releaseAllBorrowedMonggles(): void;
  playSfx(kind: "select" | "chime" | "sparkle" | "pop" | "splash" | "echo" | "cheer"): void;
}

export interface ShellSnackEngineFrame {
  readonly dt: number;
  readonly elapsed: number;
  readonly playerX: number;
  readonly playerY: number;
  readonly playerZ: number;
}

export interface ShareReactionCommandPayload {
  readonly actorId: string;
  readonly actorX: number;
  readonly actorZ: number;
  readonly playerX: number;
  readonly playerZ: number;
  readonly emote: "highfive" | "cheer" | "greet";
  readonly sfx: "cheer" | "sparkle" | "pop";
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

interface ActiveLeaseTimer {
  lease: {
    readonly actorId: string;
    readonly active: boolean;
    release(): void;
  };
  remainingSec: number;
  sparkleX: number;
  sparkleY: number;
  sparkleZ: number;
  sparkleHex: number;
  starSparkles: boolean;
  nextSparkleSec: number;
}

interface BeachSlotVisual {
  readonly container: Group;
  readonly ring: Mesh;
  readonly ringMat: MeshBasicMaterial;
  readonly variants: Readonly<Record<BeachFindMeshKind, Group>>;
  activeKind: BeachFindMeshKind;
  spotId: string;
  phaseOffset: number;
}

const BEACH_CULL_RADIUS_SQ = 115 * 115;

export interface RestingMonggleCache {
  list: readonly {
    readonly id: string;
    readonly name: string;
    readonly x: number;
    readonly z: number;
    readonly baseId?: number | undefined;
    readonly quaker?: "tori" | "bori" | "dori" | null | undefined;
    readonly shape?: string | undefined;
    readonly tone?: string | undefined;
    readonly isCompanion?: boolean | undefined;
  }[];
}

export function createShellSnackStage(
  ctx: ShellSnackEngineContext,
  tracker: BeachVisitTracker,
  restingCache?: RestingMonggleCache,
) {
  const root = new Group();
  root.name = "activity-shell-snack-share";

  const beachGroup = new Group();
  beachGroup.name = "harbor-beach-finds";
  root.add(beachGroup);

  const harbor = ctx.getRegionPlacement("harbor");
  const beachCenterX = harbor.x - 4;
  const beachCenterZ = harbor.z + 60;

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

  const geoDisc = trackGeo(new CylinderGeometry(0.24, 0.21, 0.08, 7));
  const geoCone = trackGeo(new ConeGeometry(0.16, 0.42, 7));
  const geoSphere = trackGeo(new SphereGeometry(0.18, 7, 5));
  const geoPearl = trackGeo(new SphereGeometry(0.065, 6, 5));
  const geoStarArm = trackGeo(new BoxGeometry(0.32, 0.06, 0.09));
  const geoGlass = trackGeo(new DodecahedronGeometry(0.15, 0));
  const geoKelp = trackGeo(new BoxGeometry(0.42, 0.04, 0.14));
  const geoStick = trackGeo(new CylinderGeometry(0.04, 0.055, 0.56, 6));
  const geoBottle = trackGeo(new CylinderGeometry(0.095, 0.11, 0.34, 7));
  const geoCork = trackGeo(new CylinderGeometry(0.05, 0.045, 0.08, 6));
  const geoRing = trackGeo(new RingGeometry(0.32, 0.42, 16));
  geoRing.rotateX(-Math.PI / 2);

  const matCream = trackMat(new MeshLambertMaterial({ color: 0xf7e1c4 }));
  const matPeach = trackMat(new MeshLambertMaterial({ color: 0xf3b89a }));
  const matLavender = trackMat(new MeshLambertMaterial({ color: 0xe9dff2 }));
  const matPearl = trackMat(new MeshLambertMaterial({ color: 0xfffaf0 }));
  const matCoral = trackMat(new MeshLambertMaterial({ color: 0xf27d63 }));
  const matSeaGlass = trackMat(new MeshLambertMaterial({ color: 0x5fd0cc }));
  const matKelp = trackMat(new MeshLambertMaterial({ color: 0x9ca84c }));
  const matWood = trackMat(new MeshLambertMaterial({ color: 0xd9c2a3 }));
  const matBottle = trackMat(new MeshLambertMaterial({ color: 0x8ecae6 }));
  const matCork = trackMat(new MeshLambertMaterial({ color: 0xb6895b }));

  function buildVariant(kind: BeachFindMeshKind): Group {
    const g = new Group();
    switch (kind) {
      case "scallop": {
        const shell = new Mesh(geoDisc, matCream);
        shell.position.y = 0.06;
        shell.scale.set(1.15, 0.9, 1.0);
        const hinge = new Mesh(geoSphere, matPeach);
        hinge.position.set(0, 0.08, -0.15);
        hinge.scale.set(0.55, 0.35, 0.45);
        g.add(shell, hinge);
        break;
      }
      case "conch": {
        const spire = new Mesh(geoCone, matPeach);
        spire.position.set(0, 0.12, 0);
        spire.rotation.z = Math.PI * 0.42;
        const lip = new Mesh(geoSphere, matCream);
        lip.position.set(0.1, 0.1, 0.04);
        lip.scale.set(0.8, 0.65, 0.85);
        g.add(spire, lip);
        break;
      }
      case "pearl_clam": {
        const lower = new Mesh(geoDisc, matLavender);
        lower.position.y = 0.05;
        const upper = new Mesh(geoDisc, matLavender);
        upper.position.set(0, 0.17, -0.08);
        upper.rotation.x = -0.58;
        const pearl = new Mesh(geoPearl, matPearl);
        pearl.position.set(0, 0.12, 0.02);
        g.add(lower, upper, pearl);
        break;
      }
      case "starfish": {
        for (let i = 0; i < 5; i += 1) {
          const arm = new Mesh(geoStarArm, matCoral);
          const a = (i / 5) * Math.PI * 2;
          arm.position.set(Math.cos(a) * 0.12, 0.045, Math.sin(a) * 0.12);
          arm.rotation.y = -a;
          g.add(arm);
        }
        break;
      }
      case "sea_glass": {
        const gemA = new Mesh(geoGlass, matSeaGlass);
        gemA.position.set(0, 0.09, 0);
        gemA.scale.set(1.25, 0.55, 0.95);
        const gemB = new Mesh(geoGlass, matPearl);
        gemB.position.set(0.14, 0.06, 0.09);
        gemB.scale.set(0.65, 0.4, 0.65);
        g.add(gemA, gemB);
        break;
      }
      case "amber_kelp": {
        const leafA = new Mesh(geoKelp, matKelp);
        leafA.position.set(0, 0.04, 0);
        leafA.rotation.y = 0.3;
        const leafB = new Mesh(geoKelp, matKelp);
        leafB.position.set(0.06, 0.065, 0.08);
        leafB.rotation.y = -0.45;
        leafB.scale.set(0.85, 1, 0.9);
        g.add(leafA, leafB);
        break;
      }
      case "driftwood": {
        const main = new Mesh(geoStick, matWood);
        main.position.y = 0.06;
        main.rotation.z = Math.PI / 2;
        const twig = new Mesh(geoStick, matWood);
        twig.position.set(0.08, 0.09, 0.08);
        twig.rotation.set(0.35, 0.4, Math.PI * 0.36);
        twig.scale.set(0.65, 0.55, 0.65);
        g.add(main, twig);
        break;
      }
      case "message_bottle": {
        const body = new Mesh(geoBottle, matBottle);
        body.position.y = 0.1;
        body.rotation.z = Math.PI * 0.44;
        const cork = new Mesh(geoCork, matCork);
        cork.position.set(-0.2, 0.13, 0);
        cork.rotation.z = Math.PI * 0.44;
        g.add(body, cork);
        break;
      }
    }
    return g;
  }

  const allKinds: readonly BeachFindMeshKind[] = [
    "scallop",
    "conch",
    "pearl_clam",
    "starfish",
    "sea_glass",
    "amber_kelp",
    "driftwood",
    "message_bottle",
  ];

  // 방문당 최대 6개 슬롯만 미리 구성하고 재사용한다.
  const visuals: BeachSlotVisual[] = [];
  for (let i = 0; i < 6; i += 1) {
    const container = new Group();
    const ringMat = trackMat(
      new MeshBasicMaterial({
        color: 0xfff3d6,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
      }),
    );
    const ring = new Mesh(geoRing, ringMat);
    ring.position.y = 0.025;
    container.add(ring);

    const variantsRecord = {} as Record<BeachFindMeshKind, Group>;
    for (const kind of allKinds) {
      const meshGroup = buildVariant(kind);
      meshGroup.visible = false;
      container.add(meshGroup);
      variantsRecord[kind] = meshGroup;
    }

    container.visible = false;
    beachGroup.add(container);
    visuals.push({
      container,
      ring,
      ringMat,
      variants: variantsRecord,
      activeKind: "scallop",
      spotId: "",
      phaseOffset: i * 1.07,
    });
  }

  const syncBeachVisuals = (): void => {
    const spawns: readonly ActiveBeachSpawn[] = tracker.getAllSpawns();
    for (let i = 0; i < visuals.length; i += 1) {
      const visual = visuals[i]!;
      const spawn = spawns[i];
      if (!spawn || tracker.isCollected(spawn.spotId)) {
        visual.container.visible = false;
        visual.spotId = "";
        continue;
      }
      const wx = harbor.x + spawn.slot.lx;
      const wz = harbor.z + spawn.slot.lz;
      const wy = ctx.getGroundHeight(wx, wz);
      visual.container.position.set(wx, wy, wz);
      visual.container.rotation.y = spawn.yaw;
      visual.container.visible = true;
      visual.spotId = spawn.spotId;
      for (const kind of allKinds) {
        visual.variants[kind].visible = kind === spawn.find.meshKind;
      }
      visual.activeKind = spawn.find.meshKind;
      visual.ringMat.color.setHex(spawn.find.accentHex);
    }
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
      onRevoked: (revokedId) => {
        for (let i = activeLeases.length - 1; i >= 0; i -= 1) {
          if (activeLeases[i]!.lease.actorId === revokedId) {
            activeLeases.splice(i, 1);
          }
        }
      },
    });

    if (lease) {
      lease.moveTo(payload.actorX, payload.actorZ, {
        faceX: payload.playerX,
        faceZ: payload.playerZ,
      });
      lease.emote(payload.emote);
      lease.speak(payload.speech, 4.4);
      activeLeases.push({
        lease,
        remainingSec: 4.3,
        sparkleX: payload.actorX,
        sparkleY: groundY + 1.05,
        sparkleZ: payload.actorZ,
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
    ctx.triggerPlayerEmote("wave");
    ctx.playSfx(payload.sfx);
  };

  return {
    root,
    update(frame: ShellSnackEngineFrame) {
      // 항구 방문 전환 감지(떠났다가 돌아오면 매번 새 조개·표류물 배치)
      const harborDist = Math.hypot(frame.playerX - harbor.x, frame.playerZ - harbor.z);
      if (tracker.updatePlayerDistanceFromHarbor(harborDist)) {
        syncBeachVisuals();
      }

      // 쉬는 몽글 위치 스냅샷을 저빈도(0.25초)로 갱신해 동적 나누기 자리에 제공한다.
      if (restingCache && ctx.getRestingMonggles) {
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
        for (let i = 0; i < visuals.length; i += 1) {
          const visual = visuals[i]!;
          if (!visual.container.visible) continue;
          const pulse = 0.5 + 0.5 * Math.sin(frame.elapsed * 2.4 + visual.phaseOffset);
          const scale = 0.9 + pulse * 0.22;
          visual.ring.scale.set(scale, 1, scale);
          visual.ringMat.opacity = 0.22 + pulse * 0.32;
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
          ctx.triggerPlayerEmote("cheer");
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
      for (const geo of ownedGeometries) geo.dispose();
      for (const mat of ownedMaterials) mat.dispose();
    },
  };
}
