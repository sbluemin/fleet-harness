/**
 * 돌탑 쌓기 3D 스테이지 (Three.js).
 *
 * `ALPINE_CAIRN` 옆 개인 돌탑 바닥에 9개의 기단 자갈과 최대 36개의 납작한 고산 돌을
 * 렌더링한다. 여섯 모양의 돌 모델을 자리마다 크기와 색을 달리해 인스턴스로 그린다. 새 돌이 확정 저장된 뒤 `animatePlaceStone(newCount)`가 호출되면
 * 0.9m 위에서 부드럽게 내려앉으며 잔잔한 흔들림과 14개의 눈결정·서리 가루 입자를 피운다.
 * `update()` 내부는 프레임당 0-할당을 유지하고 180m 밖에서는 애니메이션을 건너뛴다.
 */

import {
  Color,
  Group,
  InstancedMesh,
  Matrix4,
  MeshStandardMaterial,
  Object3D,
  OctahedronGeometry,
  Quaternion,
  Vector3,
} from "three";
import { createKeepsakeFinish, createKeepsakeModels } from "../snowman/keepsake-finish.js";
import {
  clampStoneTowerCount,
  MAX_STONE_TOWER_STONES,
  readStoneTowerCount,
  STONE_TOWER_BASE_PEBBLES,
  STONE_TOWER_COMMAND_PLACE,
  STONE_TOWER_COMMAND_SYNC,
  STONE_TOWER_DROP_DURATION_SEC,
  STONE_TOWER_PLINTH,
  STONE_TOWER_SLOTS,
  type StoneTowerSlot,
} from "./data.js";
import { worldAsset } from "../../world-assets.js";

const SNOW_CAP_HEX = 0xf4f9ff;
const STONE_NIGHT_TINT = new Color(0x7c96c2);
const STONE_DAY_TINT = new Color(0xffffff);
const PARTICLE_COUNT = 14;
const PARTICLE_DURATION_SEC = 0.72;
const DROP_HEIGHT_M = 0.9;
const MAX_ANIMATION_DISTANCE_SQ = 180 * 180;
const STONE_SHAPES = 6;

export interface StoneTowerStageOptions {
  /** 지역 기준 좌표 `(lx, lz)`의 지면 높이를 반환한다. */
  readonly groundHeight: (lx: number, lz: number) => number;
  readonly initialRecords?: Readonly<Record<string, number>> | undefined;
  /** 월드 좌표계에 직접 붙일 때 고산 지역 오프셋(`REGION_PLACEMENTS.alpine`)을 넘긴다. */
  readonly regionOffset?: { readonly x: number; readonly z: number } | undefined;
}

export interface StoneTowerFrame {
  readonly dt: number;
  readonly elapsed: number;
  readonly night: number;
  readonly cameraX: number;
  readonly cameraZ: number;
  readonly reducedMotion?: boolean | undefined;
}

export interface StoneTowerStage {
  readonly root: Group;
  readonly culling: {
    readonly x: number;
    readonly z: number;
    readonly showDistance: number;
    readonly hideDistance: number;
  };
  syncRecords(records: Readonly<Record<string, number>>): void;
  animatePlaceStone(newCount: number): void;
  onCommand(command: string, payload?: unknown): void;
  update(frame: StoneTowerFrame): void;
  dispose(): void;
}

interface FrostParticleState {
  active: boolean;
  age: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  scale: number;
  rotY: number;
}

/** 돌 하나의 자리. `size`는 모델(반지름 1, 높이 1)을 놓을 크기다. */
interface StoneNode {
  readonly object: Object3D;
  readonly size: Vector3;
  readonly colorHex: number;
  visible: boolean;
}

export function createStoneTowerStage(opts: StoneTowerStageOptions): StoneTowerStage {
  const offsetX = opts.regionOffset?.x ?? 0;
  const offsetZ = opts.regionOffset?.z ?? 0;
  const plinthWorldX = offsetX + STONE_TOWER_PLINTH.lx;
  const plinthWorldZ = offsetZ + STONE_TOWER_PLINTH.lz;
  const plinthGroundY = opts.groundHeight(STONE_TOWER_PLINTH.lx, STONE_TOWER_PLINTH.lz);

  const root = new Group();
  root.name = "world-activity-stone-tower";
  root.position.set(plinthWorldX, plinthGroundY, plinthWorldZ);
  // 산길 진행 방향에 맞춰 동반 돌무더기가 길섶을 따라 나란히 서도록 정렬한다.
  root.rotation.y = STONE_TOWER_PLINTH.yaw;

  const night = { value: 0 };
  const stoneMaterial = createKeepsakeFinish(night);

  function stoneNode(radiusX: number, height: number, radiusZ: number, colorHex: number, visible: boolean): StoneNode {
    const object = new Object3D();
    object.rotation.order = "YXZ";
    object.scale.set(radiusX, height, radiusZ);
    return { object, size: new Vector3(radiusX, height, radiusZ), colorHex, visible };
  }

  // 1) 항상 보이는 바닥 자갈 고리 (0개일 때도 조용한 돌탑 터가 드러남)
  const pebbleNodes = STONE_TOWER_BASE_PEBBLES.map((pebble) => {
    const node = stoneNode(pebble.radiusX, pebble.height * 1.25, pebble.radiusZ, pebble.colorHex, true);
    node.object.position.set(pebble.x, pebble.height * 0.32, pebble.z);
    node.object.rotation.y = pebble.yaw;
    return node;
  });

  // 2) 최대 36개의 쌓이는 돌
  const stoneNodes = STONE_TOWER_SLOTS.map((slot) => {
    const node = stoneNode(slot.radiusX, slot.height, slot.radiusZ, slot.colorHex, false);
    node.object.position.set(slot.x, slot.y, slot.z);
    node.object.rotation.set(slot.pitch, slot.yaw, slot.roll, "YXZ");
    return node;
  });

  const shapes: InstancedMesh[] = [];
  const nodesByShape: StoneNode[][] = Array.from({ length: STONE_SHAPES }, () => []);
  // 옆 돌과 같은 모양이 겹치지 않게 돌려 쓴다.
  [...stoneNodes, ...pebbleNodes].forEach((node, i) => nodesByShape[(i * 5 + Math.floor(i / STONE_SHAPES)) % STONE_SHAPES]!.push(node));
  const hiddenMatrix = new Matrix4().makeScale(0, 0, 0);

  function writeStones(): void {
    for (let shape = 0; shape < shapes.length; shape += 1) {
      const mesh = shapes[shape]!;
      const nodes = nodesByShape[shape]!;
      for (let i = 0; i < nodes.length; i += 1) {
        const { object, visible } = nodes[i]!;
        if (visible) object.updateMatrix();
        mesh.setMatrixAt(i, visible ? object.matrix : hiddenMatrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  const loader = createKeepsakeModels(worldAsset("activities/stone-tower/stones.glb.gz"), "the alpine stones", (models) => {
    const color = new Color();
    for (let shape = 0; shape < STONE_SHAPES; shape += 1) {
      const geometry = models.get(`Stone${shape}`);
      if (!geometry) throw new Error(`Missing alpine stone ${shape}`);
      const nodes = nodesByShape[shape]!;
      const mesh = new InstancedMesh(geometry, stoneMaterial, nodes.length);
      nodes.forEach((node, i) => mesh.setColorAt(i, color.setHex(node.colorHex)));
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      root.add(mesh);
      shapes.push(mesh);
    }
    writeStones();
  });

  // 3) 14개의 눈결정·서리 가루 입자 풀 (사전 할당, 0-GC)
  const particleGeo = new OctahedronGeometry(0.036, 0);
  const particleMat = new MeshStandardMaterial({
    color: SNOW_CAP_HEX,
    roughness: 0.45,
    metalness: 0.05,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
  });
  const particleMesh = new InstancedMesh(particleGeo, particleMat, PARTICLE_COUNT);
  particleMesh.visible = false;
  particleMesh.frustumCulled = false;
  root.add(particleMesh);

  const particles: FrostParticleState[] = Array.from({ length: PARTICLE_COUNT }, () => ({
    active: false,
    age: 0,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    scale: 0,
    rotY: 0,
  }));

  // 프레임 루프용 스크래치 객체 (0-GC)
  const scratchMatrix = new Matrix4();
  const scratchPos = new Vector3();
  const scratchQuat = new Quaternion();
  const scratchScale = new Vector3();
  const scratchAxisY = new Vector3(0, 1, 0);
  const scratchColor = new Color();

  let visibleCount = 0;
  let animatingIndex = -1; // 0-based index into stoneMeshes
  let animElapsed = 0;
  let burstTriggered = false;
  let activeParticleCount = 0;
  let lastReducedMotion = false;

  function snapStoneToRest(index: number): void {
    const node = stoneNodes[index];
    const slot = STONE_TOWER_SLOTS[index];
    if (!node || !slot) return;
    node.object.position.set(slot.x, slot.y, slot.z);
    node.object.rotation.set(slot.pitch, slot.yaw, slot.roll, "YXZ");
    node.object.scale.copy(node.size);
  }

  function clearParticles(): void {
    activeParticleCount = 0;
    particleMesh.visible = false;
    for (let i = 0; i < PARTICLE_COUNT; i += 1) {
      particles[i]!.active = false;
    }
  }

  function spawnFrostPuff(slot: StoneTowerSlot): void {
    activeParticleCount = PARTICLE_COUNT;
    particleMesh.visible = true;
    const baseY = slot.y - slot.height * 0.35;
    for (let i = 0; i < PARTICLE_COUNT; i += 1) {
      const angle = (i / PARTICLE_COUNT) * Math.PI * 2 + slot.index * 0.7;
      const ringR = Math.max(slot.radiusX, slot.radiusZ) * (0.55 + ((i * 3) % 5) * 0.12);
      const speed = 0.55 + ((i * 7) % 5) * 0.16;
      const p = particles[i]!;
      p.active = true;
      p.age = 0;
      p.x = slot.x + Math.cos(angle) * ringR;
      p.y = baseY + ((i % 3) * 0.03);
      p.z = slot.z + Math.sin(angle) * ringR;
      p.vx = Math.cos(angle) * speed;
      p.vy = 0.48 + ((i * 5) % 4) * 0.16;
      p.vz = Math.sin(angle) * speed;
      p.scale = 0.7 + ((i * 11) % 5) * 0.16;
      p.rotY = angle;
    }
  }

  function applyVisibleCount(targetCount: number): void {
    const clamped = clampStoneTowerCount(targetCount);
    visibleCount = clamped;
    animatingIndex = -1;
    animElapsed = 0;
    burstTriggered = false;
    clearParticles();
    for (let i = 0; i < MAX_STONE_TOWER_STONES; i += 1) {
      stoneNodes[i]!.visible = i < clamped;
      if (i < clamped) snapStoneToRest(i);
    }
    writeStones();
  }

  function syncRecords(records: Readonly<Record<string, number>>): void {
    const nextCount = readStoneTowerCount(records);
    if (nextCount === visibleCount) return;
    applyVisibleCount(nextCount);
  }

  function animatePlaceStone(newCount: number): void {
    const clamped = clampStoneTowerCount(newCount);
    if (clamped <= 0) {
      applyVisibleCount(0);
      return;
    }
    visibleCount = clamped;
    for (let i = 0; i < MAX_STONE_TOWER_STONES; i += 1) {
      stoneNodes[i]!.visible = i < clamped;
      if (i < clamped - 1) snapStoneToRest(i);
    }

    const idx = clamped - 1;
    const slot = STONE_TOWER_SLOTS[idx];
    const node = stoneNodes[idx];
    if (!slot || !node) return;

    if (lastReducedMotion) {
      snapStoneToRest(idx);
      writeStones();
      animatingIndex = -1;
      clearParticles();
      return;
    }

    animatingIndex = idx;
    animElapsed = 0;
    burstTriggered = false;
    node.object.position.set(slot.x, slot.y + DROP_HEIGHT_M, slot.z);
    node.object.rotation.set(slot.pitch, slot.yaw + 0.22, slot.roll, "YXZ");
    node.object.scale.copy(node.size).multiplyScalar(0.94);
    writeStones();
  }

  function onCommand(command: string, payload?: unknown): void {
    if (command === STONE_TOWER_COMMAND_PLACE && payload && typeof payload === "object") {
      const count = (payload as { readonly count?: unknown }).count;
      if (typeof count === "number") animatePlaceStone(count);
      return;
    }
    if (command === STONE_TOWER_COMMAND_SYNC && payload && typeof payload === "object") {
      const records = (payload as { readonly records?: unknown }).records;
      if (records && typeof records === "object") {
        syncRecords(records as Readonly<Record<string, number>>);
      }
    }
  }

  function update(frame: StoneTowerFrame): void {
    lastReducedMotion = Boolean(frame.reducedMotion);

    // 밤빛 반응 (alpine-stage.ts의 TRAIL_NIGHT와 같은 결)
    scratchColor.copy(STONE_DAY_TINT).lerp(STONE_NIGHT_TINT, Math.max(0, Math.min(1, frame.night)) * 0.62);
    stoneMaterial.color.copy(scratchColor);
    night.value = frame.night;

    const dx = frame.cameraX - plinthWorldX;
    const dz = frame.cameraZ - plinthWorldZ;
    if (dx * dx + dz * dz > MAX_ANIMATION_DISTANCE_SQ) {
      if (animatingIndex >= 0) {
        snapStoneToRest(animatingIndex);
        writeStones();
        animatingIndex = -1;
      }
      if (activeParticleCount > 0) clearParticles();
      return;
    }

    loader.request();
    const dt = Math.min(0.05, Math.max(0, frame.dt));

    // 새 돌 내려앉기 + 감쇠 흔들림
    if (animatingIndex >= 0) {
      const slot = STONE_TOWER_SLOTS[animatingIndex]!;
      const { object, size } = stoneNodes[animatingIndex]!;
      animElapsed += dt;
      const t = Math.min(1, animElapsed / STONE_TOWER_DROP_DURATION_SEC);

      if (frame.reducedMotion || t >= 1) {
        snapStoneToRest(animatingIndex);
        if (!burstTriggered && !frame.reducedMotion) {
          spawnFrostPuff(slot);
          burstTriggered = true;
        }
        animatingIndex = -1;
      } else {
        // 앞 62%는 부드러운 가속 낙하, 뒤 38%는 안착 후 잔잔한 감쇠 흔들림
        const dropPhase = Math.min(1, t / 0.62);
        const easedDrop = 1 - Math.pow(1 - dropPhase, 3);
        const yOffset = (1 - easedDrop) * DROP_HEIGHT_M;

        if (dropPhase >= 1 && !burstTriggered) {
          spawnFrostPuff(slot);
          burstTriggered = true;
        }

        const settleT = dropPhase >= 1 ? (t - 0.62) / 0.38 : 0;
        const wobble = dropPhase >= 1 ? Math.sin(settleT * Math.PI * 2.5) * Math.exp(-settleT * 3.8) * 0.08 : 0;
        const squash = dropPhase >= 1 ? Math.sin(settleT * Math.PI) * Math.exp(-settleT * 4.5) * 0.05 : 0;

        object.position.set(slot.x, slot.y + yOffset, slot.z);
        object.rotation.set(slot.pitch + wobble, slot.yaw + (1 - easedDrop) * 0.22, slot.roll - wobble * 0.7, "YXZ");
        object.scale.set(size.x * (1 + squash), size.y * (1 - squash * 1.4), size.z * (1 + squash));
      }
      writeStones();
    }

    // 서리 가루 입자 갱신 (0-GC)
    if (activeParticleCount > 0) {
      let alive = 0;
      for (let i = 0; i < PARTICLE_COUNT; i += 1) {
        const p = particles[i]!;
        if (!p.active) {
          scratchScale.set(0, 0, 0);
          scratchMatrix.compose(scratchPos.set(0, -10, 0), scratchQuat.identity(), scratchScale);
          particleMesh.setMatrixAt(i, scratchMatrix);
          continue;
        }
        p.age += dt;
        if (p.age >= PARTICLE_DURATION_SEC) {
          p.active = false;
          scratchScale.set(0, 0, 0);
          scratchMatrix.compose(scratchPos.set(0, -10, 0), scratchQuat.identity(), scratchScale);
          particleMesh.setMatrixAt(i, scratchMatrix);
          continue;
        }
        alive += 1;
        p.vy -= 1.45 * dt;
        p.vx *= 1 - 1.8 * dt;
        p.vz *= 1 - 1.8 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        p.rotY += 2.6 * dt;

        const life = 1 - p.age / PARTICLE_DURATION_SEC;
        const s = p.scale * life;
        scratchPos.set(p.x, p.y, p.z);
        scratchQuat.setFromAxisAngle(scratchAxisY, p.rotY);
        scratchScale.set(s, s, s);
        scratchMatrix.compose(scratchPos, scratchQuat, scratchScale);
        particleMesh.setMatrixAt(i, scratchMatrix);
      }
      particleMesh.instanceMatrix.needsUpdate = true;
      activeParticleCount = alive;
      if (alive === 0) particleMesh.visible = false;
    }
  }

  function dispose(): void {
    loader.dispose();
    for (const mesh of shapes) mesh.dispose();
    particleMesh.dispose();
    particleGeo.dispose();
    stoneMaterial.dispose();
    particleMat.dispose();
  }

  if (opts.initialRecords) {
    syncRecords(opts.initialRecords);
  }

  return {
    root,
    culling: {
      x: plinthWorldX,
      z: plinthWorldZ,
      showDistance: 165,
      hideDistance: 185,
    },
    syncRecords,
    animatePlaceStone,
    onCommand,
    update,
    dispose,
  };
}
