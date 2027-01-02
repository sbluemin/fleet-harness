import { Color, DoubleSide, Group, InstancedMesh, Mesh, MeshStandardMaterial } from "three";

import { createInstancedBucketBuilder, disposeObjectTree } from "../../engine/instanced-buckets.js";
import { applyStorybookAtlas } from "../../engine/storybook.js";
import { applyAlpineTimber } from "../../engine/regions/alpine/alpine-timber.js";
import { NAVAL_BASE_ENABLED } from "../../engine/regions/naval-base/layout.js";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import { createSpringsFinish } from "../../engine/regions/springs/springs-finish.js";
import type {
  WorldActivityEngineContext,
  WorldActivityEngineFrame,
  WorldActivityEngineStage,
} from "../activity-contract.js";
import {
  SCENIC_SEATS,
  getScenicWorldCoords,
  resolveScenicTimePhase,
  type ScenicSeatSpecData,
  type ScenicTimePhase,
} from "./scenic-data.js";
import { worldAsset } from "../../world-assets.js";

const SCENIC_CULL_RADIUS_SQ = 96 * 96;

interface MountedScenicBench {
  readonly seat: ScenicSeatSpecData;
  readonly group: Group;
  readonly wx: number;
  readonly wz: number;
  readonly wy: number;
}

const SPARKLE_HEX_BY_PHASE: Readonly<Record<ScenicTimePhase, number>> = {
  day: 0xffe999,
  sunset: 0xffa866,
  night: 0x9be7ff,
};

function buildBenchGroup(
  seat: ScenicSeatSpecData,
  wx: number,
  wy: number,
  wz: number,
  faceYaw: number,
  woodMat: MeshStandardMaterial,
  frameMat: MeshStandardMaterial,
  cushionMat: MeshStandardMaterial,
  lanternMat: MeshStandardMaterial,
): Group {
  const b = createInstancedBucketBuilder();
  b.withFrame(wx, wy, wz, faceYaw, 1, () => {
    // Ground stepping stone / wooden plinth under the seat
    b.addBox(frameMat, [0, 0.04, 0.04], [2.2, 0.08, 1.48], undefined, {
      color: seat.benchFrameColor,
      receiveShadow: true,
    });
    // Left and right carved bench legs
    for (const sx of [-0.78, 0.78]) {
      b.addBox(frameMat, [sx, 0.24, -0.06], [0.16, 0.36, 0.78], undefined, {
        color: seat.benchFrameColor,
        castShadow: true,
        receiveShadow: true,
      });
    }
    // Warm slatted wooden bench seat & rear backrest set back behind the sitting mongle's cape
    b.addBox(woodMat, [0, 0.44, -0.06], [1.92, 0.1, 0.84], undefined, {
      color: seat.benchWoodColor,
      castShadow: true,
      receiveShadow: true,
    });
    b.addBox(woodMat, [0, 0.74, -0.52], [1.9, 0.24, 0.08], [-0.14, 0, 0], {
      color: seat.benchWoodColor,
      castShadow: true,
      receiveShadow: true,
    });
    for (const sx of [-0.78, 0.78]) {
      b.addBox(frameMat, [sx, 0.62, -0.49], [0.1, 0.46, 0.1], [-0.12, 0, 0], {
        color: seat.benchFrameColor,
        castShadow: true,
      });
    }
    // Soft woven seat cushion centered under the sitting mongle
    b.addBox(cushionMat, [0, 0.51, 0.04], [0.96, 0.06, 0.54], undefined, {
      color: seat.cushionColor,
      receiveShadow: true,
    });
    // Small scenic side-lantern post on the right side of the bench
    b.addCylinder(frameMat, [1.22, 0.52, -0.22], [0.1, 1.04, 0.1], undefined, {
      color: seat.benchFrameColor,
      castShadow: true,
    });
    b.addBox(frameMat, [1.22, 1.04, -0.22], [0.34, 0.08, 0.34], undefined, {
      color: seat.benchFrameColor,
    });
    b.addCylinder(lanternMat, [1.22, 1.24, -0.22], [0.24, 0.3, 0.24], undefined, {
      color: seat.lanternColor,
    });
    b.addCone(frameMat, [1.22, 1.48, -0.22], [0.44, 0.2, 0.44], undefined, {
      color: seat.benchFrameColor,
      castShadow: true,
    });
  });
  return b.build(`scenic-bench-${seat.regionId}`);
}

export function createScenicStage(ctx: WorldActivityEngineContext): WorldActivityEngineStage {
  const root = new Group();
  root.name = "activity-scenic-seat";

  // Shared across all 8 benches to keep shader and material count minimal.
  const woodMat = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.78, metalness: 0.06 });
  const frameMat = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.84, metalness: 0.14 });
  const cushionMat = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0.0 });
  const lanternMat = new MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xffd27d,
    emissiveIntensity: 0.25,
    roughness: 0.35,
    metalness: 0.0,
  });

  const springsNight = { value: 0 };
  let disposed = false;
  const mounted: MountedScenicBench[] = [];
  const sharedBenches: Array<MountedScenicBench & { faceYaw: number; fallback: () => Group }> = [];
  for (let i = 0; i < SCENIC_SEATS.length; i += 1) {
    const seat = SCENIC_SEATS[i]!;
    const coords = getScenicWorldCoords(seat);
    const wy = ctx.getGroundHeight(coords.x, coords.z);
    const faceYaw = Math.atan2(coords.faceX - coords.x, coords.faceZ - coords.z);
    const standardBench = () => buildBenchGroup(seat, coords.x, wy, coords.z, faceYaw, woodMat, frameMat, cushionMat, lanternMat);
    // 해군기지 주 부두의 의자는 광장 모델과 함께 배치된다.
    const ownModel = seat.regionId === "alpine" || seat.regionId === "springs" || (seat.regionId === "harbor" && NAVAL_BASE_ENABLED);
    const group = new Group();
    const entry = { seat, group, wx: coords.x, wz: coords.z, wy };
    if (!ownModel) {
      group.name = `scenic-bench-${seat.regionId}`;
      sharedBenches.push({ ...entry, faceYaw, fallback: standardBench });
    }
    if (seat.regionId === "springs") {
      void loadNavalModel(worldAsset("activities/scenic-seat/springs-seat.glb.gz")).then(({ scene }) => {
        if (disposed) return disposeObjectTree(scene);
        const bench = scene.getObjectByName("Seat");
        const glass = scene.getObjectByName("SeatGlow");
        if (!(bench instanceof Mesh && glass instanceof Mesh)) {
          disposeObjectTree(scene);
          throw new Error("Missing hot spring bench or lantern");
        }
        bench.material = createSpringsFinish({ uNight: springsNight });
        bench.castShadow = bench.receiveShadow = true;
        glass.material = lanternMat;
        scene.position.set(coords.x, wy, coords.z);
        scene.rotation.y = faceYaw;
        group.add(scene);
      }).catch((error: unknown) => {
        if (disposed) return;
        console.warn("[the-world] Failed to load hot spring bench", error);
        group.add(standardBench());
      });
    }
    if (seat.regionId === "alpine") {
      void loadNavalModel(worldAsset("activities/scenic-seat/alpine-seat.glb.gz")).then(({ scene }) => {
        if (disposed) return disposeObjectTree(scene);
        const bench = scene.getObjectByName("Scenic");
        const glass = scene.getObjectByName("Glass");
        const soft = scene.getObjectByName("Soft");
        if (!(bench instanceof Mesh && glass instanceof Mesh && soft instanceof Mesh)) {
          disposeObjectTree(scene);
          throw new Error("Missing alpine bench, lantern or covers");
        }
        const wood = new MeshStandardMaterial({ vertexColors: true, roughness: 0.78, side: DoubleSide });
        applyAlpineTimber(wood);
        bench.material = wood;
        bench.castShadow = bench.receiveShadow = true;
        // Snow, stone, wool and metal carry their own vertex colors without the timber map.
        soft.castShadow = soft.receiveShadow = true;
        glass.material = lanternMat;
        scene.position.set(coords.x, wy, coords.z);
        scene.rotation.y = faceYaw;
        group.add(scene);
      }).catch((error: unknown) => {
        if (disposed) return;
        console.warn("[the-world] Failed to load alpine bench", error);
        group.add(standardBench());
      });
    }
    group.visible = false;
    root.add(group);
    mounted.push(entry);
  }

  // 공용 벤치는 한 번만 읽는다. 지역마다 별도로 보이거나 숨되 모델과 재질은 공유한다.
  void loadNavalModel(worldAsset("activities/scenic-seat/travel-seat.glb.gz")).then(({ scene }) => {
    if (disposed) return disposeObjectTree(scene);
    const parts = (["Seat", "Frame", "Cushion", "Hardware", "Glass"] as const).map((name) => {
      const part = scene.getObjectByName(name);
      if (!(part instanceof Mesh)) {
        disposeObjectTree(scene);
        throw new Error(`Missing scenic bench part: ${name}`);
      }
      return { name, geometry: part.geometry };
    });
    const finish = new MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0.08 });
    applyStorybookAtlas(finish);
    for (const { seat, group, wx, wy, wz, faceYaw } of sharedBenches) {
      group.position.set(wx, wy, wz);
      group.rotation.y = faceYaw;
      const colors = {
        Seat: seat.benchWoodColor,
        Frame: seat.benchFrameColor,
        Cushion: seat.cushionColor,
        Hardware: 0xffffff,
        Glass: seat.lanternColor,
      };
      for (const { name, geometry } of parts) {
        const glass = name === "Glass";
        const mesh = new InstancedMesh(geometry, glass ? lanternMat : finish, 1);
        mesh.name = name;
        // 나무·돌·천에 아틀라스와 정점 색을 곱해도 지역별 바탕색이 유지되도록 한다.
        const tint = new Color(colors[name]);
        if (!glass && name !== "Hardware") tint.multiplyScalar(1.38);
        mesh.setColorAt(0, tint);
        mesh.castShadow = mesh.receiveShadow = !glass;
        group.add(mesh);
      }
    }
  }).catch((error: unknown) => {
    if (disposed) return;
    console.warn("[the-world] Failed to load scenic benches", error);
    for (const { group, fallback } of sharedBenches) group.add(fallback());
  });

  let sparkleAcc = 0;

  return {
    root,
    update(frame: WorldActivityEngineFrame) {
      const phase = resolveScenicTimePhase(frame.timeMode, frame.night);
      const glowTarget = phase === "night"
        ? 1.15 + Math.sin(frame.elapsed * 2.1) * 0.08
        : phase === "sunset"
          ? 0.68
          : 0.18;
      lanternMat.emissiveIntensity = glowTarget;
      springsNight.value = frame.night;

      const activeSeat = ctx.getActiveSeat();
      const activeSeatId = activeSeat?.kind === "scenic" ? activeSeat.id : null;

      for (let i = 0; i < mounted.length; i += 1) {
        const entry = mounted[i]!;
        const dx = entry.wx - frame.cameraX;
        const dz = entry.wz - frame.cameraZ;
        const near = dx * dx + dz * dz < SCENIC_CULL_RADIUS_SQ;
        entry.group.visible = near;

        if (near && activeSeatId === entry.seat.seatId && !ctx.isReducedMotion()) {
          sparkleAcc += frame.dt;
          if (sparkleAcc >= 0.72) {
            sparkleAcc = 0;
            const angle = frame.elapsed * 1.37 + i;
            const radius = 0.8 + (Math.sin(frame.elapsed * 0.7) * 0.5 + 0.5) * 1.1;
            const sx = entry.wx + Math.cos(angle) * radius;
            const sz = entry.wz + Math.sin(angle) * radius;
            const sy = entry.wy + 1.0 + (Math.cos(frame.elapsed * 1.1) * 0.5 + 0.5) * 1.1;
            ctx.spawnTrailSparkle(sx, sy, sz, SPARKLE_HEX_BY_PHASE[phase], 0.75, phase === "night");
          }
        }
      }
    },
    dispose() {
      disposed = true;
      disposeObjectTree(root);
      woodMat.dispose();
      frameMat.dispose();
      cushionMat.dispose();
      lanternMat.dispose();
    },
  };
}
