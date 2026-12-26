import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  Points,
  PointsMaterial,
  RingGeometry,
  SphereGeometry,
  SRGBColorSpace,
  Vector3,
} from "three";
import { createPaintKit, type PaintKit } from "../../engine/regions/harbor/harbor-paint.js";
import { BOAT_WATER_Y } from "./boat-navigation.js";
import type { WetlandBoatState } from "./boat-physics.js";

/**
 * 습지 나룻배 3D 모델 & 수면 잔물결 & 초롱불 반딧불 이펙트 (0-GC, 드로우 콜 ~6개).
 *
 * - `wetland/boardwalk.ts`의 기존 정박 나룻배 외형(어두운 용골·붉은 삼나무 선체·청록 뱃전·
 *   두 개의 나무 벤치)을 그대로 이어받고, 뱃머리 초롱불·관절형 쌍노·정박 밧줄(정박 시만 표시)·
 *   이동 그림자·물결 파문·밤 초롱불 반딧불을 더했다.
 * - 표준 재질만 써서 셰이더 추가 컴파일을 일으키지 않고, 밤이 아닐 때는 반딧불 드로우를 끈다.
 */

const BEAM = 0x733e27;
const HULL_WOOD = 0x99502c;
const TEAL = 0x167879;
const ROOF = 0x234c70;
const GOLD = 0xffb647;
const THWART_WOOD = 0xe4a35a;
const CUSHION_CLOTH = 0xd66b41;
const OAR_SHAFT = 0xf2be73;
const OAR_BLADE = 0xf5b650;
const ROPE_COLOR = 0xf6cb81;
const LANTERN_AMBER = 0xff9d33;

const WAKE_RING_COUNT = 6;
const FIREFLY_COUNT = 20;

interface WakeRingSlot {
  active: boolean;
  x: number;
  z: number;
  age: number;
  maxAge: number;
  baseScale: number;
  maxScale: number;
}

export interface WetlandBoatMeshRig {
  readonly root: Group;
  readonly boatGroup: Group;
  sync(state: WetlandBoatState, dt: number, elapsed: number, night: number, snow: number, reducedMotion: boolean): void;
  spawnChimeRipple(x: number, z: number): void;
  dispose(): void;
}

function stripPaintKitGeometry(kit: PaintKit): BufferGeometry {
  const geometry = kit.build();
  geometry.deleteAttribute("aFx");
  return geometry;
}

function buildHullGeometry(): BufferGeometry {
  const kit = createPaintKit();
  // 기존 boardwalk.ts ferry는 ±x 축으로 길다. -PI/2 회전해 +Z가 뱃머리(bow)가 되게 맞춘다.
  kit.frame(0, 0, 0, -Math.PI / 2, () => {
    const beam = (u: number): number => 1.32 * (1 - (u / 4.1) ** 2);
    for (let i = 0; i < 16; i += 1) {
      const u = (i - 7.5) * 0.5;
      const rise = 0.034 * u * u;
      kit.box(BEAM, [u, rise + 0.03, 0], [0.52, 0.32, beam(u) * 1.6], [0, 0, 0.068 * u]);
      for (const side of [-1, 1] as const) {
        const yaw = Math.atan(side * 0.157 * u);
        kit.box(
          HULL_WOOD,
          [u, 0.35 + rise, side * beam(u) * 0.88],
          [0.64, 0.82, 0.22],
          [side * 0.27, yaw, 0.068 * u],
        );
        kit.box(
          TEAL,
          [u, 0.76 + rise, side * beam(u)],
          [0.63, 0.14, 0.24],
          [0, yaw, 0.068 * u],
        );
      }
    }
    // 앞·뒤 벤치 + 가운데 노 젓는 좌석과 쿠션
    for (const s of [-1, 1] as const) {
      kit.box(THWART_WOOD, [s * 1.55, 0.64, 0], [0.58, 0.12, 2.08]);
    }
    kit.box(THWART_WOOD, [-0.32, 0.62, 0], [0.72, 0.12, 2.38]);
    kit.box(CUSHION_CLOTH, [-0.32, 0.71, 0], [0.52, 0.07, 0.86]);
    kit.box(GOLD, [-0.32, 0.72, 0], [0.56, 0.03, 0.9]);

    // 좌우 놋쇠 노걸이 핀
    for (const side of [-1, 1] as const) {
      kit.cylinder(GOLD, [0.05, 0.86, side * 1.28], 0.045, 0.055, 0.18, 6);
    }

    // 뱃머리 초롱불 걸이 나무대 (+x가 회전 후 +Z 뱃머리)
    kit.rod(BEAM, [3.05, 0.84, 0], [3.48, 2.18, 0], 0.065, 6);
    kit.rod(BEAM, [3.48, 2.18, 0], [3.92, 2.08, 0], 0.052, 6);
    kit.ball(GOLD, [3.92, 2.08, 0], [0.12, 0.12, 0.12], 6);
  });
  return stripPaintKitGeometry(kit);
}

function buildMooringRopesGeometry(): BufferGeometry {
  const kit = createPaintKit();
  // 정박 시 뱃머리가 -u(서쪽)를 향하므로, +v 부두(선체 기준 우현 -X) 쪽 말뚝으로 밧줄을 맨다.
  kit.frame(0, 0, 0, -Math.PI / 2, () => {
    for (const s of [-1, 1] as const) {
      kit.rod(ROPE_COLOR, [s * 3.0, 1.0, 0.6], [s * 2.8, 1.48, 2.16], 0.055, 5);
    }
  });
  return stripPaintKitGeometry(kit);
}

function buildOarGeometry(sideSign: 1 | -1): BufferGeometry {
  const kit = createPaintKit();
  // 노걸이 피벗(0, 0, 0) 기준으로 안쪽 손잡이(-sideSign * 0.85) ~ 바깥 물갈퀴(+sideSign * 2.15)
  kit.rod(OAR_SHAFT, [-sideSign * 0.82, 0, 0], [sideSign * 1.82, 0, 0], 0.052, 6);
  kit.box(OAR_BLADE, [sideSign * 2.18, 0, 0], [0.84, 0.07, 0.28]);
  kit.cylinder(BEAM, [-sideSign * 0.82, 0, 0], 0.06, 0.06, 0.14, 6, [0, 0, Math.PI / 2]);
  return stripPaintKitGeometry(kit);
}

function createSoftGlowTexture(): CanvasTexture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 1, size / 2, size / 2, size / 2);
    grad.addColorStop(0, "rgba(255, 240, 185, 1)");
    grad.addColorStop(0.32, "rgba(255, 182, 72, 0.72)");
    grad.addColorStop(0.68, "rgba(255, 132, 34, 0.22)");
    grad.addColorStop(1, "rgba(255, 110, 20, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function createBoatShadowTexture(): CanvasTexture {
  const size = 64;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
    grad.addColorStop(0, "rgba(9, 36, 43, 0.92)");
    grad.addColorStop(0.55, "rgba(9, 36, 43, 0.62)");
    grad.addColorStop(0.82, "rgba(9, 36, 43, 0.18)");
    grad.addColorStop(1, "rgba(9, 36, 43, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function createFireflyDotTexture(): CanvasTexture {
  const size = 32;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 0.5, size / 2, size / 2, size / 2);
    grad.addColorStop(0, "rgba(255, 255, 220, 1)");
    grad.addColorStop(0.35, "rgba(218, 255, 108, 0.82)");
    grad.addColorStop(0.75, "rgba(176, 232, 54, 0.18)");
    grad.addColorStop(1, "rgba(140, 210, 40, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

export function createWetlandBoatMeshRig(): WetlandBoatMeshRig {
  const root = new Group();
  root.name = "wetland-boat-stage";

  const boatGroup = new Group();
  boatGroup.name = "wetland-boat-vessel";
  root.add(boatGroup);

  const woodMaterial = new MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.78,
    metalness: 0.04,
  });

  // 1) 선체 메시 (1 draw call)
  const hullGeo = buildHullGeometry();
  const hullMesh = new Mesh(hullGeo, woodMaterial);
  hullMesh.castShadow = true;
  hullMesh.receiveShadow = true;
  boatGroup.add(hullMesh);

  // 2) 정박 밧줄 (정박 중에만 표시)
  const ropeGeo = buildMooringRopesGeometry();
  const ropeMesh = new Mesh(ropeGeo, woodMaterial);
  ropeMesh.castShadow = false;
  boatGroup.add(ropeMesh);

  // 3) 관절형 좌·우 노 (port = +X, starboard = -X)
  const leftOarPivot = new Group();
  leftOarPivot.position.set(1.26, 0.86, 0.05);
  const leftOarGeo = buildOarGeometry(1);
  const leftOarMesh = new Mesh(leftOarGeo, woodMaterial);
  leftOarMesh.castShadow = true;
  leftOarPivot.add(leftOarMesh);
  boatGroup.add(leftOarPivot);

  const rightOarPivot = new Group();
  rightOarPivot.position.set(-1.26, 0.86, 0.05);
  const rightOarGeo = buildOarGeometry(-1);
  const rightOarMesh = new Mesh(rightOarGeo, woodMaterial);
  rightOarMesh.castShadow = true;
  rightOarPivot.add(rightOarMesh);
  boatGroup.add(rightOarPivot);

  // 4) 뱃머리 흔들리는 초롱불 + 밤 글로우 헤일로
  const lanternPivot = new Group();
  lanternPivot.position.set(0, 2.08, 3.92);
  boatGroup.add(lanternPivot);

  const cordGeo = new CylinderGeometry(0.018, 0.018, 0.24, 5);
  const cordMat = new MeshStandardMaterial({ color: BEAM, roughness: 0.85 });
  const cordMesh = new Mesh(cordGeo, cordMat);
  cordMesh.position.y = -0.12;
  lanternPivot.add(cordMesh);

  const capGeo = new ConeGeometry(0.24, 0.16, 7);
  const capMat = new MeshStandardMaterial({ color: ROOF, roughness: 0.65 });
  const capMesh = new Mesh(capGeo, capMat);
  capMesh.position.y = -0.26;
  lanternPivot.add(capMesh);

  const lanternBulbGeo = new SphereGeometry(0.21, 9, 7);
  lanternBulbGeo.scale(0.95, 1.24, 0.95);
  const lanternBulbMat = new MeshStandardMaterial({
    color: LANTERN_AMBER,
    emissive: new Color(0xff841c),
    emissiveIntensity: 0.55,
    roughness: 0.35,
  });
  const lanternBulbMesh = new Mesh(lanternBulbGeo, lanternBulbMat);
  lanternBulbMesh.position.y = -0.5;
  lanternPivot.add(lanternBulbMesh);

  const glowTex = createSoftGlowTexture();
  const haloGeo = new PlaneGeometry(2.8, 2.8);
  const haloMat = new MeshBasicMaterial({
    map: glowTex,
    transparent: true,
    opacity: 0.15,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
  });
  const haloMeshA = new Mesh(haloGeo, haloMat);
  haloMeshA.position.y = -0.5;
  const haloMeshB = new Mesh(haloGeo, haloMat);
  haloMeshB.position.y = -0.5;
  haloMeshB.rotation.y = Math.PI / 2;
  lanternPivot.add(haloMeshA, haloMeshB);

  // 5) 이동하는 수면 접촉 그림자 (1 draw call, 부드러운 타원 알파)
  const shadowTex = createBoatShadowTexture();
  const shadowGeo = new PlaneGeometry(3.5, 8.8);
  shadowGeo.rotateX(-Math.PI / 2);
  const shadowMat = new MeshBasicMaterial({
    map: shadowTex,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  });
  const shadowMesh = new Mesh(shadowGeo, shadowMat);
  shadowMesh.position.y = BOAT_WATER_Y + 0.014;
  shadowMesh.renderOrder = 1;
  root.add(shadowMesh);

  // 6) 풀링 수면 파문 링 (1 InstancedMesh draw call)
  const wakeGeo = new RingGeometry(0.76, 1.0, 22);
  wakeGeo.rotateX(-Math.PI / 2);
  const wakeMat = new MeshBasicMaterial({
    color: 0xdff8ff,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
    side: DoubleSide,
  });
  const wakeMesh = new InstancedMesh(wakeGeo, wakeMat, WAKE_RING_COUNT);
  wakeMesh.frustumCulled = false;
  wakeMesh.renderOrder = 2;
  root.add(wakeMesh);

  const wakeSlots: WakeRingSlot[] = Array.from({ length: WAKE_RING_COUNT }, () => ({
    active: false,
    x: 0,
    z: 0,
    age: 0,
    maxAge: 1.5,
    baseScale: 0.4,
    maxScale: 2.2,
  }));
  let nextWakeIndex = 0;

  // 7) 밤 초롱불 주위 반딧불 (1 Points draw call, 낮에는 비활성)
  const fireflyPositions = new Float32Array(FIREFLY_COUNT * 3);
  const fireflySeeds = new Float32Array(FIREFLY_COUNT);
  for (let i = 0; i < FIREFLY_COUNT; i += 1) {
    fireflySeeds[i] = (i * 0.6180339887) % 1;
  }
  const fireflyGeo = new BufferGeometry();
  const fireflyPosAttr = new BufferAttribute(fireflyPositions, 3);
  fireflyGeo.setAttribute("position", fireflyPosAttr);
  const fireflyTex = createFireflyDotTexture();
  const fireflyMat = new PointsMaterial({
    map: fireflyTex,
    color: 0xdfff6b,
    size: 0.44,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  const fireflyPoints = new Points(fireflyGeo, fireflyMat);
  fireflyPoints.frustumCulled = false;
  fireflyPoints.visible = false;
  fireflyPoints.renderOrder = 5;
  root.add(fireflyPoints);

  const instMatrix = new Matrix4();
  const zeroMatrix = new Matrix4().makeScale(0, 0, 0);
  const tmpPos = new Vector3();
  const tmpScale = new Vector3();

  for (let i = 0; i < WAKE_RING_COUNT; i += 1) {
    wakeMesh.setMatrixAt(i, zeroMatrix);
  }
  wakeMesh.instanceMatrix.needsUpdate = true;

  function emitWake(x: number, z: number, baseScale: number, maxScale: number, maxAge: number): void {
    const slot = wakeSlots[nextWakeIndex]!;
    nextWakeIndex = (nextWakeIndex + 1) % WAKE_RING_COUNT;
    slot.active = true;
    slot.x = x;
    slot.z = z;
    slot.age = 0;
    slot.maxAge = maxAge;
    slot.baseScale = baseScale;
    slot.maxScale = maxScale;
  }

  function updateOarPivot(pivot: Group, sideSign: 1 | -1, phase: number, activity: number): void {
    // 정박·휴식 시 노를 선체 옆으로 가지런히 접어 부두 판자와 겹치지 않게 하고, 노를 저으면 타원 궤적으로 물을 가른다.
    const restYaw = sideSign * 1.18;
    const restRoll = -sideSign * 0.08;

    const strokeSweep = Math.sin(phase) * 0.56 * sideSign;
    const strokeDip = Math.cos(phase) * 0.24 - 0.14;
    const strokeFeather = Math.cos(phase) * 0.28;

    pivot.rotation.y = restYaw + (strokeSweep - restYaw) * activity;
    pivot.rotation.z = restRoll + (strokeDip * sideSign - restRoll) * activity;
    pivot.rotation.x = strokeFeather * activity;
  }

  return {
    root,
    boatGroup,
    spawnChimeRipple(x: number, z: number) {
      emitWake(x, z, 1.1, 4.6, 1.9);
      emitWake(x, z, 0.55, 3.3, 1.45);
    },
    sync(state, dt, elapsed, night, snow, reducedMotion) {
      const safeDt = Math.min(0.1, Math.max(0, dt));

      // 선체 배치 & 흔들림
      boatGroup.position.set(state.x, state.y, state.z);
      boatGroup.rotation.set(state.pitch, state.yaw, state.roll, "YXZ");
      ropeMesh.visible = state.moored;

      // 그림자 동기화
      shadowMesh.position.set(state.x, BOAT_WATER_Y + 0.014, state.z);
      shadowMesh.rotation.y = state.yaw;
      shadowMat.opacity = snow > 0.7 ? 0.22 : 0.42;

      // 좌·우 노 애니메이션
      updateOarPivot(leftOarPivot, 1, state.leftOarPhase, state.oarActivity);
      updateOarPivot(rightOarPivot, -1, state.rightOarPhase, state.oarActivity);

      // 초롱불 흔들림 & 밤 밝기
      lanternPivot.rotation.z = state.lanternSway;
      lanternPivot.rotation.x = -state.pitch * 1.4;
      const pulseBoost = state.lanternPulseTimer > 0
        ? Math.min(1, state.lanternPulseTimer / 2.2) * (0.45 + 0.3 * Math.sin(elapsed * 5.2))
        : 0;
      const nightGlow = Math.max(0, Math.min(1, (night - 0.1) / 0.65));
      lanternBulbMat.emissiveIntensity = 0.42 + nightGlow * 1.65 + pulseBoost * 1.3;
      haloMat.opacity = Math.min(0.88, 0.08 + nightGlow * 0.52 + pulseBoost * 0.32);
      const haloScale = 1 + nightGlow * 0.35 + pulseBoost * 0.45;
      haloMeshA.scale.setScalar(haloScale);
      haloMeshB.scale.setScalar(haloScale);

      // 항해 물결 파문 방출 & 갱신
      const speedMag = Math.abs(state.speed);
      if (!state.moored && (speedMag > 0.35 || state.oarActivity > 0.25)) {
        state.wakeCarry += safeDt * (1.2 + speedMag * 0.55);
        if (state.wakeCarry >= 1) {
          state.wakeCarry -= 1;
          const sinY = Math.sin(state.yaw);
          const cosY = Math.cos(state.yaw);
          const sternX = state.x - sinY * 3.1;
          const sternZ = state.z - cosY * 3.1;
          emitWake(sternX, sternZ, 0.55, 2.3 + speedMag * 0.28, 1.55);
        }
      }

      let anyWakeDirty = false;
      for (let i = 0; i < WAKE_RING_COUNT; i += 1) {
        const slot = wakeSlots[i]!;
        if (!slot.active) continue;
        anyWakeDirty = true;
        slot.age += safeDt;
        if (slot.age >= slot.maxAge) {
          slot.active = false;
          wakeMesh.setMatrixAt(i, zeroMatrix);
          continue;
        }
        const p = slot.age / slot.maxAge;
        const radius = slot.baseScale + (slot.maxScale - slot.baseScale) * (1 - (1 - p) * (1 - p));
        tmpPos.set(slot.x, BOAT_WATER_Y + 0.025, slot.z);
        tmpScale.set(radius, 1, radius);
        instMatrix.makeScale(tmpScale.x, tmpScale.y, tmpScale.z);
        instMatrix.setPosition(tmpPos);
        wakeMesh.setMatrixAt(i, instMatrix);
      }
      if (anyWakeDirty) {
        wakeMesh.instanceMatrix.needsUpdate = true;
      }
      wakeMat.opacity = snow > 0.7 ? 0.16 : 0.32;

      // 밤 초롱불 반딧불 군무 (눈 오는 날과 낮에는 꺼서 0 드로우)
      const showFireflies = night > 0.15 && snow < 0.75;
      fireflyPoints.visible = showFireflies;
      if (showFireflies) {
        const attract = state.lanternPulseTimer > 0 ? Math.min(1, state.lanternPulseTimer / 2.5) : 0;
        const sinY = Math.sin(state.yaw);
        const cosY = Math.cos(state.yaw);
        const lanternX = state.x + sinY * 3.7;
        const lanternZ = state.z + cosY * 3.7;
        const motionFactor = reducedMotion ? 0.35 : 1;

        for (let i = 0; i < FIREFLY_COUNT; i += 1) {
          const seed = fireflySeeds[i]!;
          const orbitR = (2.2 + seed * 5.8) * (1 - attract * 0.52);
          const angle = seed * Math.PI * 2 + elapsed * (0.45 + seed * 0.42) * motionFactor * (i % 2 === 0 ? 1 : -1);
          const centerX = state.x * (1 - attract * 0.65) + lanternX * (attract * 0.65);
          const centerZ = state.z * (1 - attract * 0.65) + lanternZ * (attract * 0.65);
          const fx = centerX + Math.cos(angle) * orbitR;
          const fz = centerZ + Math.sin(angle) * orbitR;
          const fy =
            BOAT_WATER_Y +
            1.15 +
            seed * 2.1 +
            Math.sin(elapsed * (1.2 + seed * 1.1) * motionFactor + i) * 0.48;
          fireflyPositions[i * 3] = fx;
          fireflyPositions[i * 3 + 1] = fy;
          fireflyPositions[i * 3 + 2] = fz;
        }
        fireflyPosAttr.needsUpdate = true;
        fireflyMat.opacity = Math.min(0.95, nightGlow * (0.72 + attract * 0.25));
        fireflyMat.size = 0.42 + attract * 0.16;
      }
    },
    dispose() {
      hullGeo.dispose();
      ropeGeo.dispose();
      leftOarGeo.dispose();
      rightOarGeo.dispose();
      cordGeo.dispose();
      capGeo.dispose();
      lanternBulbGeo.dispose();
      haloGeo.dispose();
      shadowGeo.dispose();
      wakeGeo.dispose();
      fireflyGeo.dispose();

      woodMaterial.dispose();
      cordMat.dispose();
      capMat.dispose();
      lanternBulbMat.dispose();
      haloMat.dispose();
      shadowMat.dispose();
      wakeMat.dispose();
      fireflyMat.dispose();

      glowTex.dispose();
      shadowTex.dispose();
      fireflyTex.dispose();
    },
  };
}
