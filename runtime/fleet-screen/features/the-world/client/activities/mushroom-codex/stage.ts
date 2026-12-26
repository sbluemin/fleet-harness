import {
  BoxGeometry,
  Color,
  CylinderGeometry,
  Group,
  InstancedMesh,
  LatheGeometry,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  OctahedronGeometry,
  Vector2,
} from "three";
import type { RegionPlacement } from "../../engine/regions/region-contract.js";
import {
  MUSHROOM_CODEX_STAND,
  MUSHROOM_PATCHES,
  MUSHROOM_PATCH_REGROW_MS,
  MUSHROOM_SPECIES_BY_SLUG,
  isMushroomNight,
  type MushroomPatchSpec,
} from "./catalog.js";

export interface MushroomStageHostContext {
  getGroundHeight(x: number, z: number): number;
  getRegionPlacement(id: "springs"): RegionPlacement;
  isReducedMotion(): boolean;
  spawnBurst(x: number, y: number, z: number, colorHex: number, count?: number): void;
}

export interface MushroomStageFrame {
  readonly dt: number;
  readonly elapsed: number;
  readonly night: number;
  readonly timeMode: string;
  readonly cameraX: number;
  readonly cameraZ: number;
}

export interface MushroomStageHandle {
  readonly root: Group;
  readonly culling: {
    readonly x: number;
    readonly z: number;
    readonly showDistance: number;
    readonly hideDistance: number;
  };
  update(frame: MushroomStageFrame): void;
  onCommand(command: string, payload?: unknown): void;
  dispose(): void;
}

interface SubMushroomInstance {
  readonly stemIdx: number;
  readonly capBucket: "day" | "moonlight" | "starlight";
  readonly capIdx: number;
  readonly spotIndices: readonly number[];
  readonly ox: number;
  readonly oz: number;
  readonly baseScale: number;
  readonly ry: number;
}

interface PatchRuntimeNode {
  readonly patch: MushroomPatchSpec;
  readonly worldX: number;
  readonly worldY: number;
  readonly worldZ: number;
  readonly subs: readonly SubMushroomInstance[];
  readonly sporeBucket: "moonlight" | "starlight" | null;
  readonly sporeIndices: readonly number[];
  harvestedAtMs: number;
  currentScale: number;
}

const SPRINGS_CULL_DIST_SQ = 148 * 148;

const CAP_PROFILE: readonly [number, number][] = [
  [0.06, 0.24],
  [0.24, 0.22],
  [0.36, 0.26],
  [0.33, 0.36],
  [0.22, 0.46],
  [0.10, 0.52],
  [0.0, 0.54],
];

const STEM_PROFILE: readonly [number, number][] = [
  [0.10, -0.02],
  [0.12, 0.05],
  [0.085, 0.16],
  [0.075, 0.28],
];

const CLUSTER_OFFSETS: readonly [number, number, number, number][] = [
  [0, 0, 1.15, 0],
  [-0.44, 0.24, 0.78, 1.3],
  [0.39, -0.22, 0.68, 2.7],
];

const CAP_SPOT_OFFSETS: readonly [number, number, number][] = [
  [0.16, 0.42, 0.14],
  [-0.18, 0.39, 0.09],
  [0.02, 0.48, -0.15],
];

const SPORES_PER_NIGHT_PATCH = 4;

function createCodexSignpost(
  wx: number,
  wy: number,
  wz: number,
  geometries: { dispose(): void }[],
  materials: { dispose(): void }[],
): Group {
  const group = new Group();
  group.position.set(wx, wy, wz);
  group.rotation.y = -0.35;

  const woodMat = new MeshStandardMaterial({ color: 0x7b4c2d, roughness: 0.85 });
  const boardMat = new MeshStandardMaterial({ color: 0xf4e3be, roughness: 0.72 });
  const capAccentMat = new MeshStandardMaterial({ color: 0xff5a48, roughness: 0.55 });
  materials.push(woodMat, boardMat, capAccentMat);

  const postGeo = new CylinderGeometry(0.08, 0.1, 1.42, 8);
  const boardGeo = new BoxGeometry(0.92, 0.62, 0.09);
  const roofGeo = new BoxGeometry(1.06, 0.12, 0.24);
  const emblemGeo = new OctahedronGeometry(0.14, 1);
  geometries.push(postGeo, boardGeo, roofGeo, emblemGeo);

  const post = new Mesh(postGeo, woodMat);
  post.position.y = 0.71;
  post.castShadow = true;

  const board = new Mesh(boardGeo, boardMat);
  board.position.set(0, 1.18, 0.04);
  board.castShadow = true;

  const roof = new Mesh(roofGeo, woodMat);
  roof.position.set(0, 1.54, 0.03);

  const emblem = new Mesh(emblemGeo, capAccentMat);
  emblem.scale.set(1.2, 0.72, 1.2);
  emblem.position.set(0, 1.66, 0.03);

  group.add(post, board, roof, emblem);
  return group;
}

export function createMushroomCodexStage(ctx: MushroomStageHostContext): MushroomStageHandle {
  const root = new Group();
  root.name = "activity-mushroom-codex";

  const placement = ctx.getRegionPlacement("springs");
  const ownedGeometries: { dispose(): void }[] = [];
  const ownedMaterials: { dispose(): void }[] = [];

  const capGeo = new LatheGeometry(
    CAP_PROFILE.map(([r, y]) => new Vector2(r, y)),
    14,
  );
  const stemGeo = new LatheGeometry(
    STEM_PROFILE.map(([r, y]) => new Vector2(r, y)),
    10,
  );
  const spotGeo = new OctahedronGeometry(0.048, 0);
  const sporeGeo = new OctahedronGeometry(0.042, 0);
  ownedGeometries.push(capGeo, stemGeo, spotGeo, sporeGeo);

  const stemMat = new MeshStandardMaterial({ color: 0xfff0d4, roughness: 0.8 });
  const dayCapMat = new MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xffe4c4,
    emissiveIntensity: 0.05,
    roughness: 0.52,
  });
  const daySpotMat = new MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xfff4dd,
    emissiveIntensity: 0.05,
    roughness: 0.45,
  });
  const moonlightSpec = MUSHROOM_SPECIES_BY_SLUG.moonlight;
  const starlightSpec = MUSHROOM_SPECIES_BY_SLUG.starlight;

  const moonCapMat = new MeshStandardMaterial({
    color: moonlightSpec.capHex,
    emissive: moonlightSpec.glowHex,
    emissiveIntensity: 0.02,
    roughness: 0.35,
  });
  const moonSpotMat = new MeshStandardMaterial({
    color: moonlightSpec.spotHex,
    emissive: moonlightSpec.glowHex,
    emissiveIntensity: 0.02,
    roughness: 0.4,
  });
  const moonSporeMat = new MeshStandardMaterial({
    color: moonlightSpec.spotHex,
    emissive: moonlightSpec.glowHex,
    emissiveIntensity: 1.6,
    roughness: 0.2,
    transparent: true,
    opacity: 0.88,
  });

  const starCapMat = new MeshStandardMaterial({
    color: starlightSpec.capHex,
    emissive: starlightSpec.glowHex,
    emissiveIntensity: 0.02,
    roughness: 0.35,
  });
  const starSpotMat = new MeshStandardMaterial({
    color: starlightSpec.spotHex,
    emissive: starlightSpec.glowHex,
    emissiveIntensity: 0.02,
    roughness: 0.4,
  });
  const starSporeMat = new MeshStandardMaterial({
    color: starlightSpec.spotHex,
    emissive: starlightSpec.glowHex,
    emissiveIntensity: 1.6,
    roughness: 0.2,
    transparent: true,
    opacity: 0.88,
  });

  ownedMaterials.push(
    stemMat,
    dayCapMat,
    daySpotMat,
    moonCapMat,
    moonSpotMat,
    moonSporeMat,
    starCapMat,
    starSpotMat,
    starSporeMat,
  );

  // 도감 안내판 배치
  const standWx = placement.x + MUSHROOM_CODEX_STAND.lx;
  const standWz = placement.z + MUSHROOM_CODEX_STAND.lz;
  const standWy = ctx.getGroundHeight(standWx, standWz);
  root.add(createCodexSignpost(standWx, standWy, standWz, ownedGeometries, ownedMaterials));

  // 인스턴스 슬롯 수 사전 집계 (12군락 * 3송이 -> 소수 InstancedMesh로 draw call 절감)
  let totalStems = 0;
  let dayCaps = 0;
  let moonCaps = 0;
  let starCaps = 0;
  let moonSpores = 0;
  let starSpores = 0;
  for (const patch of MUSHROOM_PATCHES) {
    totalStems += CLUSTER_OFFSETS.length;
    if (patch.slug === "moonlight") {
      moonCaps += CLUSTER_OFFSETS.length;
      moonSpores += SPORES_PER_NIGHT_PATCH;
    } else if (patch.slug === "starlight") {
      starCaps += CLUSTER_OFFSETS.length;
      starSpores += SPORES_PER_NIGHT_PATCH;
    } else {
      dayCaps += CLUSTER_OFFSETS.length;
    }
  }

  const stemInst = new InstancedMesh(stemGeo, stemMat, Math.max(1, totalStems));
  stemInst.castShadow = true;
  stemInst.frustumCulled = false;

  const dayCapInst = new InstancedMesh(capGeo, dayCapMat, Math.max(1, dayCaps));
  dayCapInst.castShadow = true;
  dayCapInst.frustumCulled = false;
  const daySpotInst = new InstancedMesh(
    spotGeo,
    daySpotMat,
    Math.max(1, dayCaps * CAP_SPOT_OFFSETS.length),
  );
  daySpotInst.frustumCulled = false;

  const moonCapInst = new InstancedMesh(capGeo, moonCapMat, Math.max(1, moonCaps));
  moonCapInst.castShadow = true;
  moonCapInst.frustumCulled = false;
  const moonSpotInst = new InstancedMesh(
    spotGeo,
    moonSpotMat,
    Math.max(1, moonCaps * CAP_SPOT_OFFSETS.length),
  );
  moonSpotInst.frustumCulled = false;
  const moonSporeInst = new InstancedMesh(sporeGeo, moonSporeMat, Math.max(1, moonSpores));
  moonSporeInst.frustumCulled = false;
  moonSporeInst.visible = false;

  const starCapInst = new InstancedMesh(capGeo, starCapMat, Math.max(1, starCaps));
  starCapInst.castShadow = true;
  starCapInst.frustumCulled = false;
  const starSpotInst = new InstancedMesh(
    spotGeo,
    starSpotMat,
    Math.max(1, starCaps * CAP_SPOT_OFFSETS.length),
  );
  starSpotInst.frustumCulled = false;
  const starSporeInst = new InstancedMesh(sporeGeo, starSporeMat, Math.max(1, starSpores));
  starSporeInst.frustumCulled = false;
  starSporeInst.visible = false;

  root.add(
    stemInst,
    dayCapInst,
    daySpotInst,
    moonCapInst,
    moonSpotInst,
    moonSporeInst,
    starCapInst,
    starSpotInst,
    starSporeInst,
  );

  const nodes: PatchRuntimeNode[] = [];
  const nodeById = new Map<string, PatchRuntimeNode>();
  const scratchColor = new Color();

  let nextStem = 0;
  let nextDayCap = 0;
  let nextDaySpot = 0;
  let nextMoonCap = 0;
  let nextMoonSpot = 0;
  let nextMoonSpore = 0;
  let nextStarCap = 0;
  let nextStarSpot = 0;
  let nextStarSpore = 0;

  for (const patch of MUSHROOM_PATCHES) {
    const species = MUSHROOM_SPECIES_BY_SLUG[patch.slug];
    const wx = placement.x + patch.lx;
    const wz = placement.z + patch.lz;
    const wy = ctx.getGroundHeight(wx, wz);

    const bucket: "day" | "moonlight" | "starlight" =
      patch.slug === "moonlight"
        ? "moonlight"
        : patch.slug === "starlight"
          ? "starlight"
          : "day";

    const subs: SubMushroomInstance[] = [];
    for (const [ox, oz, s, ry] of CLUSTER_OFFSETS) {
      const stemIdx = nextStem++;
      let capIdx = 0;
      const spotIndices: number[] = [];
      if (bucket === "day") {
        capIdx = nextDayCap++;
        scratchColor.setHex(species.capHex);
        dayCapInst.setColorAt(capIdx, scratchColor);
        scratchColor.setHex(species.spotHex);
        for (let k = 0; k < CAP_SPOT_OFFSETS.length; k += 1) {
          const spIdx = nextDaySpot++;
          daySpotInst.setColorAt(spIdx, scratchColor);
          spotIndices.push(spIdx);
        }
      } else if (bucket === "moonlight") {
        capIdx = nextMoonCap++;
        for (let k = 0; k < CAP_SPOT_OFFSETS.length; k += 1) {
          spotIndices.push(nextMoonSpot++);
        }
      } else {
        capIdx = nextStarCap++;
        for (let k = 0; k < CAP_SPOT_OFFSETS.length; k += 1) {
          spotIndices.push(nextStarSpot++);
        }
      }
      subs.push({
        stemIdx,
        capBucket: bucket,
        capIdx,
        spotIndices,
        ox,
        oz,
        baseScale: s * patch.scale * 1.45,
        ry,
      });
    }

    const sporeIndices: number[] = [];
    let sporeBucket: "moonlight" | "starlight" | null = null;
    if (bucket === "moonlight") {
      sporeBucket = "moonlight";
      for (let i = 0; i < SPORES_PER_NIGHT_PATCH; i += 1) sporeIndices.push(nextMoonSpore++);
    } else if (bucket === "starlight") {
      sporeBucket = "starlight";
      for (let i = 0; i < SPORES_PER_NIGHT_PATCH; i += 1) sporeIndices.push(nextStarSpore++);
    }

    const node: PatchRuntimeNode = {
      patch,
      worldX: wx,
      worldY: wy,
      worldZ: wz,
      subs,
      sporeBucket,
      sporeIndices,
      harvestedAtMs: 0,
      currentScale: species.nightOnly ? 0.3 : 1,
    };
    nodes.push(node);
    nodeById.set(patch.id, node);
  }

  if (dayCapInst.instanceColor) dayCapInst.instanceColor.needsUpdate = true;
  if (daySpotInst.instanceColor) daySpotInst.instanceColor.needsUpdate = true;

  const anchorObj = new Object3D();
  const subObj = new Object3D();
  const spotObj = new Object3D();
  const sporeObj = new Object3D();
  const subMatrix = new Matrix4();
  const spotMatrix = new Matrix4();
  const zeroMatrix = new Matrix4().makeScale(0, 0, 0);

  function writeNodeTransforms(
    node: PatchRuntimeNode,
    scaleXZ: number,
    scaleY: number,
    nightOpen: boolean,
    regrowing: boolean,
    elapsed: number,
    reduced: boolean,
  ): void {
    anchorObj.position.set(node.worldX, node.worldY, node.worldZ);
    anchorObj.rotation.set(0, node.patch.yaw, 0);
    anchorObj.scale.set(scaleXZ, scaleY, scaleXZ);
    anchorObj.updateMatrix();

    for (let s = 0; s < node.subs.length; s += 1) {
      const sub = node.subs[s]!;
      subObj.position.set(sub.ox, 0, sub.oz);
      subObj.rotation.set(0, sub.ry, 0);
      subObj.scale.setScalar(sub.baseScale);
      subObj.updateMatrix();

      subMatrix.multiplyMatrices(anchorObj.matrix, subObj.matrix);
      stemInst.setMatrixAt(sub.stemIdx, subMatrix);

      const capInst =
        sub.capBucket === "day"
          ? dayCapInst
          : sub.capBucket === "moonlight"
            ? moonCapInst
            : starCapInst;
      const spotInst =
        sub.capBucket === "day"
          ? daySpotInst
          : sub.capBucket === "moonlight"
            ? moonSpotInst
            : starSpotInst;

      capInst.setMatrixAt(sub.capIdx, subMatrix);

      for (let k = 0; k < CAP_SPOT_OFFSETS.length; k += 1) {
        const [sx, sy, sz] = CAP_SPOT_OFFSETS[k]!;
        spotObj.position.set(sx, sy, sz);
        spotObj.rotation.set(0, 0, 0);
        spotObj.scale.setScalar(1);
        spotObj.updateMatrix();
        spotMatrix.multiplyMatrices(subMatrix, spotObj.matrix);
        spotInst.setMatrixAt(sub.spotIndices[k]!, spotMatrix);
      }
    }

    if (node.sporeBucket) {
      const sporeInst = node.sporeBucket === "moonlight" ? moonSporeInst : starSporeInst;
      const showSpores = nightOpen && !regrowing;
      const cosY = Math.cos(node.patch.yaw);
      const sinY = Math.sin(node.patch.yaw);
      for (let i = 0; i < node.sporeIndices.length; i += 1) {
        const spIdx = node.sporeIndices[i]!;
        if (!showSpores) {
          sporeInst.setMatrixAt(spIdx, zeroMatrix);
          continue;
        }
        const phase = (reduced ? 0 : elapsed * 0.85) + i * 1.57 + node.patch.yaw;
        const radius = 0.42 + 0.14 * Math.sin(phase * 1.3);
        const lx = Math.cos(phase) * radius;
        const lz = Math.sin(phase) * radius;
        const ly = 0.55 + ((phase * 0.32) % 1.05);
        sporeObj.position.set(
          node.worldX + lx * cosY + lz * sinY,
          node.worldY + ly,
          node.worldZ - lx * sinY + lz * cosY,
        );
        sporeObj.rotation.set(0, 0, 0);
        sporeObj.scale.setScalar(1);
        sporeObj.updateMatrix();
        sporeInst.setMatrixAt(spIdx, sporeObj.matrix);
      }
    }
  }

  // 초기 매트릭스 채우기
  for (const node of nodes) {
    writeNodeTransforms(node, node.currentScale, node.currentScale, false, false, 0, true);
  }
  stemInst.instanceMatrix.needsUpdate = true;
  dayCapInst.instanceMatrix.needsUpdate = true;
  daySpotInst.instanceMatrix.needsUpdate = true;
  moonCapInst.instanceMatrix.needsUpdate = true;
  moonSpotInst.instanceMatrix.needsUpdate = true;
  starCapInst.instanceMatrix.needsUpdate = true;
  starSpotInst.instanceMatrix.needsUpdate = true;

  let lastNightOpen = false;
  let lastReduced = ctx.isReducedMotion();

  return {
    root,
    culling: {
      x: placement.x,
      z: placement.z,
      showDistance: 145,
      hideDistance: 162,
    },
    update(frame) {
      const dx = frame.cameraX - placement.x;
      const dz = frame.cameraZ - placement.z;
      const inRange = dx * dx + dz * dz <= SPRINGS_CULL_DIST_SQ;
      root.visible = inRange;
      if (!inRange) return;

      const nightOpen = isMushroomNight(frame.night, frame.timeMode);
      const reduced = ctx.isReducedMotion();
      const nowMs = Date.now();
      const nightPulse = reduced ? 1 : 0.85 + 0.15 * Math.sin(frame.elapsed * 2.6);

      // 밤 전용 종의 발광 강도 갱신
      dayCapMat.emissiveIntensity = 0.05 + frame.night * 0.18;
      daySpotMat.emissiveIntensity = 0.05 + frame.night * 0.24;
      moonCapMat.emissiveIntensity = nightOpen ? 1.15 * nightPulse : 0.02;
      moonSpotMat.emissiveIntensity = nightOpen ? 1.45 * nightPulse : 0.02;
      starCapMat.emissiveIntensity = nightOpen ? 1.15 * nightPulse : 0.02;
      starSpotMat.emissiveIntensity = nightOpen ? 1.45 * nightPulse : 0.02;

      moonSporeInst.visible = nightOpen;
      starSporeInst.visible = nightOpen;

      const modeChanged = nightOpen !== lastNightOpen || reduced !== lastReduced;
      lastNightOpen = nightOpen;
      lastReduced = reduced;

      const blend = Math.min(1, frame.dt * 7);
      let anyBodyDirty = false;
      let anySporeDirty = false;

      for (const node of nodes) {
        const species = MUSHROOM_SPECIES_BY_SLUG[node.patch.slug];
        const elapsedSinceHarvest = node.harvestedAtMs > 0 ? nowMs - node.harvestedAtMs : Infinity;
        const regrowing = elapsedSinceHarvest < MUSHROOM_PATCH_REGROW_MS;
        let targetScale = 1;
        if (species.nightOnly && !nightOpen) {
          targetScale = 0.28;
        } else if (regrowing) {
          const t = Math.max(0, Math.min(1, elapsedSinceHarvest / MUSHROOM_PATCH_REGROW_MS));
          targetScale = 0.24 + 0.76 * (t * t);
        }

        const scaleDiff = Math.abs(targetScale - node.currentScale);
        const needsBodyUpdate = modeChanged || regrowing || scaleDiff > 0.002;
        const needsSporeUpdate =
          node.sporeBucket !== null && (modeChanged || (nightOpen && !regrowing && !reduced));

        if (!needsBodyUpdate && !needsSporeUpdate) continue;

        if (needsBodyUpdate) {
          node.currentScale =
            scaleDiff <= 0.002 ? targetScale : node.currentScale + (targetScale - node.currentScale) * blend;
          anyBodyDirty = true;
        }
        if (needsSporeUpdate) {
          anySporeDirty = true;
        }
        writeNodeTransforms(
          node,
          node.currentScale,
          node.currentScale,
          nightOpen,
          regrowing,
          frame.elapsed,
          reduced,
        );
      }

      if (anyBodyDirty) {
        stemInst.instanceMatrix.needsUpdate = true;
        dayCapInst.instanceMatrix.needsUpdate = true;
        daySpotInst.instanceMatrix.needsUpdate = true;
        moonCapInst.instanceMatrix.needsUpdate = true;
        moonSpotInst.instanceMatrix.needsUpdate = true;
        starCapInst.instanceMatrix.needsUpdate = true;
        starSpotInst.instanceMatrix.needsUpdate = true;
      }
      if (anySporeDirty) {
        moonSporeInst.instanceMatrix.needsUpdate = true;
        starSporeInst.instanceMatrix.needsUpdate = true;
      }
    },
    onCommand(command, payload) {
      if (command !== "harvest" || !payload || typeof payload !== "object") return;
      const patchId = (payload as { readonly patchId?: unknown }).patchId;
      if (typeof patchId !== "string") return;
      const node = nodeById.get(patchId);
      if (!node) return;
      node.harvestedAtMs = Date.now();
      node.currentScale = 0.22;
      const species = MUSHROOM_SPECIES_BY_SLUG[node.patch.slug];
      ctx.spawnBurst(node.worldX, node.worldY + 0.65, node.worldZ, species.capHex, 14);
    },
    dispose() {
      for (const geo of ownedGeometries) geo.dispose();
      for (const mat of ownedMaterials) mat.dispose();
    },
  };
}
