/**
 * 고산 눈썰매 3D 스테이지(출발대 2곳 · 대피소 갈림길 표지 · 서쪽 나무 활강로 · 도착 아치 · 주행용 썰매).
 *
 * - 산장의 나뭇결을 쓰는 출발문 외의 정적 구조물은 `PaintedMeshBuilder`로 한 메쉬에 모은다.
 * - 주행용 썰매는 탑승 중에만 보이며, 매 프레임 할당(0-GC) 없이 위치·기울기를 동기화한다.
 */

import {
  BoxGeometry,
  BufferGeometry,
  ConeGeometry,
  CylinderGeometry,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
  Vector3,
} from "three";

import { applyStorybookAtlas } from "../../engine/storybook.js";
import { disposeObjectTree } from "../../engine/instanced-buckets.js";
import {
  PaintedMeshBuilder,
  SNOW,
  SNOW_SHADE,
  transformOf,
} from "../../engine/regions/alpine/alpine-geometry.js";
import { createAlpineSolidMaterial } from "../../engine/regions/alpine/alpine-materials.js";
import { besideTrail } from "../../engine/regions/alpine/alpine-layout.js";
import { alpineGroundHeight } from "../../engine/regions/alpine/alpine-terrain.js";
import { applyAlpineTimber } from "../../engine/regions/alpine/alpine-timber.js";
import { loadNavalModel } from "../../engine/regions/naval-base/load-model.js";
import { worldAsset } from "../../world-assets.js";
import type {
  WorldActivityEngineContext,
  WorldActivityEngineFrame,
  WorldActivityEngineStage,
  WorldRidePose,
} from "../activity-contract.js";
import type { ChallengeVisual } from "./challenge-stage.js";
import {
  ALPINE_SLED_RIDE_ID,
  CHUTE_HALF_WIDTH,
  CHUTE_LANDING_DIST,
  CHUTE_TOTAL_LENGTH,
  SLED_FORK_S,
  SLED_GATES,
  SLED_SHELTER_DOCK,
  SLED_SUMMIT_DOCK,
  SLED_SUMMIT_START_S,
  sampleChutePoint,
  sampleDownhillTrailPoint,
  sampleTrailCorridor,
} from "./sled-courses.js";

const TIMBER = 0x9a5f3a;
const TIMBER_LIGHT = 0xc98a55;
const TIMBER_DARK = 0x6b4029;
const STEEL = 0xc9d8ec;
const CRIMSON = 0xd9463e;
const CREAM = 0xf4e8d4;
const FLAG_BLUE = 0x2f7de0;
const FLAG_RED = 0xe8433f;
const GOLD = 0xf2b632;

export interface SledStageRideVisualState {
  active: boolean;
  pose: WorldRidePose | null;
  braking: boolean;
  carvingIntensity: number;
  speed: number;
}

/**
 * 목재 고산 눈썰매 1대(앞코가 말린 쌍날 · 살판 데크 · 붉은 방석 · 앞 등불)를 빌더에 추가한다.
 * 로컬 기준: +Z가 진행 방향, y=0이 썰매 날 바닥.
 */
function addWoodenSled(b: PaintedMeshBuilder, rootMatrix: Matrix4): void {
  const at = (
    x: number,
    y: number,
    z: number,
    yaw = 0,
    pitch = 0,
    roll = 0,
  ): Matrix4 => rootMatrix.clone().multiply(transformOf(x, y, z, yaw, 1, 1, 1, pitch, roll));

  // 좌우 목재 날 + 강철 바닥선 + 위로 말린 앞코
  for (const side of [-1, 1]) {
    const rx = side * 0.34;
    b.add(new BoxGeometry(0.075, 0.09, 1.34), at(rx, 0.06, -0.04), TIMBER_DARK);
    b.add(new BoxGeometry(0.06, 0.025, 1.36), at(rx, 0.012, -0.04), STEEL);
    // 위로 굽은 앞코 2단
    b.add(new BoxGeometry(0.075, 0.085, 0.34), at(rx, 0.14, 0.72, 0, -0.48), TIMBER_DARK);
    b.add(new BoxGeometry(0.075, 0.08, 0.24), at(rx, 0.29, 0.90, 0, -1.05), TIMBER_DARK);
    // 날과 상판 사이 버팀목 3개
    for (const dz of [-0.46, 0.02, 0.44]) {
      b.add(new BoxGeometry(0.07, 0.15, 0.07), at(rx, 0.16, dz), TIMBER);
    }
  }

  // 앞코 가로 손잡이 막대 & 끌줄 고리
  b.add(new CylinderGeometry(0.036, 0.036, 0.84, 7).rotateZ(Math.PI / 2), at(0, 0.36, 0.94), TIMBER_LIGHT);
  b.add(new BoxGeometry(0.76, 0.045, 0.10), at(0, 0.24, 0.44), TIMBER);
  b.add(new BoxGeometry(0.76, 0.045, 0.10), at(0, 0.24, -0.46), TIMBER);

  // 살판 목재 데크 5줄
  for (let i = -2; i <= 2; i += 1) {
    const sx = i * 0.155;
    b.add(new BoxGeometry(0.11, 0.036, 1.24), at(sx, 0.265, -0.02), i % 2 === 0 ? TIMBER_LIGHT : TIMBER);
  }

  // 포근한 붉은 줄무늬 방석과 뒤 등받이 턱
  b.add(new BoxGeometry(0.58, 0.07, 0.68), at(0, 0.31, -0.08), CRIMSON);
  b.add(new BoxGeometry(0.60, 0.04, 0.18), at(0, 0.325, -0.08), CREAM);
  b.add(new BoxGeometry(0.62, 0.12, 0.07), at(0, 0.35, -0.58, 0, -0.22), TIMBER_DARK);

  // 앞쪽 작은 황동 장식 방울/등불
  b.add(new SphereGeometry(0.055, 7, 6), at(0, 0.42, 0.94), GOLD);
}

/** 출발문 파일 안의 원점 기준 부품. 주행과 정지 중인 썰매는 같은 형상을 쓴다. */
type SledParts = Record<"Sled" | "Rack" | "Summit" | "Shelter" | "SummitArrow" | "ShelterArrow", BufferGeometry>;

function sledParts(scene: Group): SledParts {
  const geometry = (name: keyof SledParts): BufferGeometry => {
    const mesh = scene.getObjectByName(name);
    if (!(mesh instanceof Mesh)) throw new Error(`Missing sled part: ${name}`);
    return mesh.geometry;
  };
  return {
    Sled: geometry("Sled"), Rack: geometry("Rack"),
    Summit: geometry("Summit"), Shelter: geometry("Shelter"),
    SummitArrow: geometry("SummitArrow"), ShelterArrow: geometry("ShelterArrow"),
  };
}

/** 썰매 거치대 + 대기 중인 목재 눈썰매 2대. */
function addSledDock(
  b: PaintedMeshBuilder,
  lx: number,
  lz: number,
  yaw: number,
  groundAt: (x: number, z: number) => number,
  accentColor: number,
  parts?: SledParts,
): void {
  const y = groundAt(lx, lz);
  const base = transformOf(lx, y, lz, yaw);
  const at = (x: number, ly: number, z: number, ry = 0, pitch = 0, roll = 0): Matrix4 =>
    base.clone().multiply(transformOf(x, ly, z, ry, 1, 1, 1, pitch, roll));

  if (parts) {
    b.add(parts.Rack.clone(), base, null, true);
    b.add(accentColor === FLAG_BLUE ? parts.Summit : parts.Shelter, base, null, true);
    b.add(parts.Sled.clone(), at(-0.36, 0.12, 0.18, 0.16), null, true);
    b.add(parts.Sled.clone(), at(0.46, 0.42, -0.22, -0.25, -0.82), null, true);
    return;
  }

  // 목재 데크 발판
  b.add(new BoxGeometry(2.4, 0.14, 1.6), at(0, 0.05, 0), TIMBER_DARK);
  // 뒤쪽 썰매 거치대 틀
  for (const sx of [-0.95, 0.95]) {
    b.add(new CylinderGeometry(0.075, 0.085, 1.45, 6), at(sx, 0.72, -0.55), TIMBER);
    b.add(new ConeGeometry(0.11, 0.12, 6), at(sx, 1.48, -0.55), SNOW);
  }
  b.add(new BoxGeometry(2.15, 0.10, 0.10), at(0, 1.18, -0.55), TIMBER_LIGHT);
  // 출발 깃발 표지판
  b.add(new CylinderGeometry(0.06, 0.075, 2.35, 6), at(1.25, 1.15, -0.45), TIMBER_DARK);
  b.add(new BoxGeometry(0.76, 0.42, 0.07), at(1.25, 2.02, -0.45), accentColor);
  b.add(new BoxGeometry(0.62, 0.10, 0.09), at(1.25, 2.02, -0.45), CREAM);

  // 대기 눈썰매 2대 (한 대는 평평히, 한 대는 비스듬히 세워 둠)
  addWoodenSled(b, at(-0.36, 0.12, 0.18, 0.16, 0, 0));
  addWoodenSled(b, at(0.46, 0.42, -0.22, -0.25, -0.82, 0));
}

/** 두 기둥과 삼각 깃발이 달린 출발/도착/갈림길 아치. */
function addBannerArch(
  b: PaintedMeshBuilder,
  left: { readonly x: number; readonly z: number },
  right: { readonly x: number; readonly z: number },
  height: number,
  groundAt: (x: number, z: number) => number,
  primaryColor: number,
  secondaryColor: number,
  forceY?: number,
): void {
  const yL = forceY ?? groundAt(left.x, left.z);
  const yR = forceY ?? groundAt(right.x, right.z);
  const topY = Math.max(yL, yR) + height;
  b.post(left.x, yL - 0.35, left.z, topY - yL + 0.45, 0.13, TIMBER_DARK);
  b.post(right.x, yR - 0.35, right.z, topY - yR + 0.45, 0.13, TIMBER_DARK);
  b.add(new ConeGeometry(0.20, 0.18, 6), transformOf(left.x, topY + 0.16, left.z), SNOW);
  b.add(new ConeGeometry(0.20, 0.18, 6), transformOf(right.x, topY + 0.16, right.z), SNOW);

  const a = new Vector3(left.x, topY - 0.15, left.z);
  const c = new Vector3(right.x, topY - 0.15, right.z);
  b.beam(a, c, 0.085, TIMBER_LIGHT);

  const yaw = Math.atan2(right.x - left.x, right.z - left.z);
  const count = 7;
  for (let i = 1; i < count; i += 1) {
    const t = i / count;
    const px = left.x + (right.x - left.x) * t;
    const pz = left.z + (right.z - left.z) * t;
    const dip = Math.sin(t * Math.PI) * 0.24;
    b.add(
      new ConeGeometry(0.18, 0.42, 3).rotateX(Math.PI),
      transformOf(px, topY - 0.36 - dip, pz, yaw),
      i % 2 === 0 ? primaryColor : secondaryColor,
    );
  }
}

/** 대피소 갈림길(s=271)의 2방향 화살표 이정표 — 두 길 사이 V자 섬(s=264, side=-4.2)에 세워 어느 길도 가로막지 않는다. */
function addForkSignpost(b: PaintedMeshBuilder, groundAt: (x: number, z: number) => number, parts?: SledParts): void {
  const p = besideTrail(SLED_FORK_S - 7, -4.2);
  const y = groundAt(p.x, p.z);
  b.post(p.x, y - 0.3, p.z, 2.7, 0.11, TIMBER_DARK);
  b.add(new ConeGeometry(0.17, 0.16, 6), transformOf(p.x, y + 2.48, p.z), SNOW);

  // 왼쪽(서쪽 활강로, -X 방향): 붉은 화살표
  const westYaw = Math.atan2(-1, -0.08);
  const west = transformOf(p.x - 0.45, y + 2.02, p.z - 0.03, westYaw);
  if (parts) b.add(parts.ShelterArrow, west, null, true);
  else b.add(new BoxGeometry(0.10, 0.32, 1.05), west, FLAG_RED);
  b.add(new ConeGeometry(0.24, 0.34, 4).rotateX(Math.PI / 2), transformOf(p.x - 1.08, y + 2.02, p.z - 0.08, westYaw), FLAG_RED);

  // 직진/오른쪽(산길 본선, 북쪽 -Z 방향): 파란 화살표
  const north = sampleDownhillTrailPoint(SLED_FORK_S, 0);
  const trailYaw = north.yaw;
  const straight = transformOf(p.x + north.fwdX * 0.45, y + 1.56, p.z + north.fwdZ * 0.45, trailYaw);
  if (parts) b.add(parts.SummitArrow, straight, null, true);
  else b.add(new BoxGeometry(0.10, 0.32, 1.05), straight, FLAG_BLUE);
  b.add(
    new ConeGeometry(0.24, 0.34, 4).rotateX(Math.PI / 2),
    transformOf(p.x + north.fwdX * 1.08, y + 1.56, p.z + north.fwdZ * 1.08, trailYaw),
    FLAG_BLUE,
  );
}

/** 서쪽 나무 활강로(고산 목재 트레슬 + 눈 바닥 트로프 + 좌우 목재 가드레일 + 붉은 깃발). */
function addWestTimberChute(b: PaintedMeshBuilder, groundAt: (x: number, z: number) => number): void {
  const steps = 28;
  const hw = CHUTE_HALF_WIDTH;

  for (let i = 0; i < steps; i += 1) {
    const d0 = (i / steps) * CHUTE_LANDING_DIST;
    const d1 = ((i + 1) / steps) * CHUTE_LANDING_DIST;
    const dm = (d0 + d1) * 0.5;
    const p0 = sampleChutePoint(d0, 0);
    const p1 = sampleChutePoint(d1, 0);
    const pm = sampleChutePoint(dm, 0);
    const segLen = Math.hypot(p1.lx - p0.lx, p1.y - p0.y, p1.lz - p0.lz) + 0.18;
    const pitch = Math.atan2(p0.y - p1.y, Math.hypot(p1.lx - p0.lx, p1.lz - p0.lz));
    const yaw = Math.atan2(p1.lx - p0.lx, p1.lz - p0.lz);

    // 목재 받침 상판 + 그 위 다져진 눈 활강 바닥
    const deckMat = transformOf(pm.lx, pm.y - 0.16, pm.lz, yaw, 1, 1, 1, pitch, 0);
    b.add(new BoxGeometry(hw * 2 + 0.36, 0.24, segLen), deckMat, TIMBER_DARK);

    const snowMat = transformOf(pm.lx, pm.y - 0.01, pm.lz, yaw, 1, 1, 1, pitch, 0);
    b.add(
      new BoxGeometry(hw * 2 - 0.08, 0.08, segLen),
      snowMat,
      (_x, _y, _z, _nx, ny, _nz, out) => out.setHex(ny > 0.3 ? SNOW : SNOW_SHADE),
    );

    // 좌우 목재 가드레일(눈이 살짝 얹힌 둔덕 난간)
    for (const side of [-1, 1]) {
      const gx = pm.lx + pm.rightX * side * (hw + 0.06);
      const gz = pm.lz + pm.rightZ * side * (hw + 0.06);
      b.add(
        new BoxGeometry(0.18, 0.44, segLen),
        transformOf(gx, pm.y + 0.18, gz, yaw, 1, 1, 1, pitch, 0),
        i % 2 === 0 ? TIMBER : TIMBER_LIGHT,
      );
      b.add(
        new BoxGeometry(0.20, 0.08, segLen),
        transformOf(gx, pm.y + 0.42, gz, yaw, 1, 1, 1, pitch, 0),
        SNOW,
      );
    }

    // 4구간마다 산비탈까지 내려오는 견고한 목재 트레슬 교각 + X자 가새
    if (i > 1 && i < steps - 1 && i % 4 === 0) {
      const leftX = pm.lx - pm.rightX * (hw - 0.15);
      const leftZ = pm.lz - pm.rightZ * (hw - 0.15);
      const rightX = pm.lx + pm.rightX * (hw - 0.15);
      const rightZ = pm.lz + pm.rightZ * (hw - 0.15);
      const gL = groundAt(leftX, leftZ) - 1.8;
      const gR = groundAt(rightX, rightZ) - 1.8;
      const topY = pm.y - 0.2;
      const hL = Math.max(0.8, topY - gL);
      const hR = Math.max(0.8, topY - gR);
      b.post(leftX, gL, leftZ, hL, 0.16, TIMBER_DARK);
      b.post(rightX, gR, rightZ, hR, 0.16, TIMBER_DARK);
      // 가로 보 + X자 가새(높이가 충분할 때)
      const topL = new Vector3(leftX, topY - 0.25, leftZ);
      const topR = new Vector3(rightX, topY - 0.25, rightZ);
      b.beam(topL, topR, 0.12, TIMBER);
      const braceSpan = Math.min(hL, hR, 5.5);
      if (braceSpan > 2.2) {
        const botL = new Vector3(leftX, topY - braceSpan, leftZ);
        const botR = new Vector3(rightX, topY - braceSpan, rightZ);
        b.beam(topL, botR, 0.08, TIMBER);
        b.beam(topR, botL, 0.08, TIMBER);
      }
    }

    // 붉은/금빛 슬라롬 깃발 기둥(바깥쪽 안내)
    if (i % 5 === 2) {
      for (const side of [-1, 1]) {
        const fx = pm.lx + pm.rightX * side * (hw + 0.14);
        const fz = pm.lz + pm.rightZ * side * (hw + 0.14);
        b.post(fx, pm.y + 0.35, fz, 1.35, 0.045, TIMBER_LIGHT, 5);
        b.add(
          new ConeGeometry(0.18, 0.36, 3).rotateZ(side * -Math.PI / 2),
          transformOf(fx - pm.rightX * side * 0.16, pm.y + 1.52, fz - pm.rightZ * side * 0.16, yaw),
          i % 10 === 2 ? FLAG_RED : GOLD,
        );
      }
    }
  }

  // 서쪽 활강로 입구 붉은 아치
  const entry = sampleChutePoint(2.2, 0);
  addBannerArch(
    b,
    { x: entry.lx - entry.rightX * (hw + 0.18), z: entry.lz - entry.rightZ * (hw + 0.18) },
    { x: entry.lx + entry.rightX * (hw + 0.18), z: entry.lz + entry.rightZ * (hw + 0.18) },
    3.1,
    groundAt,
    FLAG_RED,
    GOLD,
    entry.y,
  );

  // 서쪽 들판 도착 아치
  const finish = sampleChutePoint(CHUTE_TOTAL_LENGTH, 0);
  addBannerArch(
    b,
    { x: finish.lx - finish.rightX * 2.5, z: finish.lz - finish.rightZ * 2.5 },
    { x: finish.lx + finish.rightX * 2.5, z: finish.lz + finish.rightZ * 2.5 },
    3.4,
    groundAt,
    FLAG_RED,
    CREAM,
  );
}

/** 산길 코스 안내용 슬라롬 깃발(눈사람·돌탑 회피 구간에서는 안전 차로 바깥쪽 경계에만 세운다). */
function addTrailSlalomPoles(b: PaintedMeshBuilder, groundAt: (x: number, z: number) => number): void {
  for (const gate of SLED_GATES) {
    if (gate.mode !== "trail") continue;
    // 나무다리·얼음 문 자체에 이미 기둥이 있으므로 별도 기둥을 세우지 않는다.
    if (gate.id === "bridge-gate" || gate.id === "arch-gate") continue;
    const corridor = sampleTrailCorridor(gate.at);
    const poleOffsets =
      gate.id === "cairn-inner-gate"
        ? [corridor.maxSide + 0.55] // 돌탑 바깥 절반을 비워 두고 안쪽 경계 1개만 세운다.
        : gate.id === "snowman-clear-gate"
          ? [corridor.minSide - 0.35] // 눈사람 안쪽과 s=320 등불을 피해 여유 있는 위치에만 깃발 표시.
          : [corridor.minSide - 0.45, corridor.maxSide + 0.45];

    const flagColor = gate.tone === "red" ? FLAG_RED : FLAG_BLUE;
    for (const side of poleOffsets) {
      const p = besideTrail(gate.at, side);
      const y = groundAt(p.x, p.z);
      b.post(p.x, y - 0.25, p.z, 1.9, 0.045, TIMBER_LIGHT, 5);
      b.add(
        new ConeGeometry(0.20, 0.42, 3).rotateZ(Math.PI / 2),
        transformOf(p.x, y + 1.48, p.z, p.yaw),
        flagColor,
      );
    }
  }
}

export function buildAlpineSledCourseGeometry(
  groundAt: (lx: number, lz: number) => number,
  parts?: SledParts,
): BufferGeometry {
  // 공용 그림 오른쪽 아래의 흰 칸. 빙판과 눈에는 나뭇결이 묻지 않는다.
  const b = new PaintedMeshBuilder(parts ? 1008 / 1024 : undefined);

  // 1) 정상 출발대 (s = 440, 전망대 돌바닥 남쪽 들머리)
  const summitStart = sampleDownhillTrailPoint(SLED_SUMMIT_START_S, 0);
  addSledDock(b, SLED_SUMMIT_DOCK.x, SLED_SUMMIT_DOCK.z, summitStart.yaw - 0.55, groundAt, FLAG_BLUE, parts);
  const summitLeft = besideTrail(SLED_SUMMIT_START_S, -2.6);
  const summitRight = besideTrail(SLED_SUMMIT_START_S, 2.6);
  addBannerArch(b, summitLeft, summitRight, 3.2, groundAt, FLAG_BLUE, CREAM);

  // 2) 대피소 출발대 + 갈림길 표지
  const shelterStart = sampleDownhillTrailPoint(SLED_FORK_S + 5, 0);
  addSledDock(b, SLED_SHELTER_DOCK.x, SLED_SHELTER_DOCK.z, shelterStart.yaw + 0.45, groundAt, FLAG_RED, parts);
  addForkSignpost(b, groundAt, parts);

  // 3) 서쪽 나무 활강로 + 서쪽 들판 도착 아치
  addWestTimberChute(b, groundAt);

  // 4) 산길 주요 굽이 슬라롬 깃발
  addTrailSlalomPoles(b, groundAt);

  return b.build();
}

export function buildActiveSledGeometry(): BufferGeometry {
  const b = new PaintedMeshBuilder();
  addWoodenSled(b, new Matrix4());
  return b.build();
}

export function createAlpineSledStage(
  ctx: WorldActivityEngineContext,
  rideVisual: SledStageRideVisualState,
  challenge: Readonly<ChallengeVisual>,
): WorldActivityEngineStage {
  const alpine = ctx.getRegionPlacement("alpine");
  const root = new Group();
  root.name = "activity:alpine-sled";

  const solidMat: MeshStandardMaterial = createAlpineSolidMaterial();
  const groundAt = (lx: number, lz: number): number =>
    alpineGroundHeight(lx, lz, 0.56);

  // 정적 코스 메쉬 (고산 지역 원점에 1개 메쉬로 고정 배치)
  const courseGeo = buildAlpineSledCourseGeometry(groundAt);
  const courseMesh = new Mesh(courseGeo, solidMat);
  courseMesh.position.set(alpine.x, 0, alpine.z);
  courseMesh.castShadow = true;
  courseMesh.receiveShadow = true;
  courseMesh.matrixAutoUpdate = false;
  courseMesh.updateMatrix();
  root.add(courseMesh);

  // 대피소 아래 산길 출발문. 두 기둥의 중심은 원래 자리인 산길 260m 지점의 양옆 2.6m다.
  const gate = besideTrail(260, 0);
  const gateRoot = new Group();
  gateRoot.position.set(alpine.x + gate.x, groundAt(gate.x, gate.z), alpine.z + gate.z);
  gateRoot.rotation.y = gate.yaw;
  root.add(gateRoot);
  // 주행용 썰매 메쉬 (탑승 시에만 표시, 0-GC)
  const sledGeo = buildActiveSledGeometry();
  const sledMesh = new Mesh(sledGeo, solidMat);
  sledMesh.castShadow = true;
  sledMesh.receiveShadow = true;
  sledMesh.rotation.order = "YXZ";
  sledMesh.visible = false;
  root.add(sledMesh);

  let detail: { course: BufferGeometry; sled: BufferGeometry; material: MeshStandardMaterial } | undefined;
  let disposed = false;
  void loadNavalModel(worldAsset("activities/alpine-sled/start-gate.glb.gz")).then(({ scene }) => {
    if (disposed) {
      disposeObjectTree(scene);
      return;
    }
    const arch = scene.getObjectByName("StartGate");
    if (!(arch instanceof Mesh)) throw new Error("Missing sled start gate");
    const parts = sledParts(scene);
    const course = buildAlpineSledCourseGeometry(groundAt, parts);
    const material = createAlpineSolidMaterial();
    applyStorybookAtlas(material);
    detail = { course, sled: parts.Sled, material };
    // 원본 파트에서 필요한 형상만 남기고 나머지는 정리한다.
    disposeObjectTree(scene, { skipGeometries: new Set([parts.Sled, arch.geometry]) });
    arch.material = createAlpineSolidMaterial();
    applyAlpineTimber(arch.material);
    arch.castShadow = arch.receiveShadow = true;
    gateRoot.add(arch);
    sledMesh.geometry = parts.Sled;
    sledMesh.material = material;
  }).catch((error: unknown) => console.warn("[the-world] Failed to load sled gate", error));

  const fork = besideTrail(SLED_FORK_S - 7, -4.2);
  const nearDock = (x: number, z: number, limit: number): boolean =>
    (x - SLED_SUMMIT_DOCK.x) ** 2 + (z - SLED_SUMMIT_DOCK.z) ** 2 < limit
    || (x - SLED_SHELTER_DOCK.x) ** 2 + (z - SLED_SHELTER_DOCK.z) ** 2 < limit
    || (x - fork.x) ** 2 + (z - fork.z) ** 2 < limit;
  let sprayCooldown = 0;

  return {
    root,
    culling: {
      x: alpine.x,
      z: alpine.z,
      showDistance: alpine.radius + 70,
      hideDistance: alpine.radius + 95,
    },
    update(frame: WorldActivityEngineFrame) {
      // 근경과 원경이 메쉬 하나를 공유한다. 경계에 5m의 여유를 둬 전환이 반복되지 않게 한다.
      if (detail) {
        const detailed = courseMesh.geometry === detail.course;
        const near = nearDock(frame.cameraX - alpine.x, frame.cameraZ - alpine.z, detailed ? 50 ** 2 : 45 ** 2);
        if (near !== detailed) {
          courseMesh.geometry = near ? detail.course : courseGeo;
          courseMesh.material = near ? detail.material : solidMat;
        }
      }
      const riding = rideVisual.active && ctx.getActiveRideId() === ALPINE_SLED_RIDE_ID && rideVisual.pose !== null;
      const dared = challenge.sim !== null ? challenge.pose : null;
      sledMesh.visible = riding || dared !== null;
      if (dared) {
        // 도전의 눈보라는 `challenge-stage.ts`가 그린다.
        sledMesh.position.set(dared.x, dared.y, dared.z);
        sledMesh.rotation.set(dared.pitch ?? 0, dared.yaw, dared.roll ?? 0, "YXZ");
        return;
      }
      if (!riding || !rideVisual.pose) return;

      const pose = rideVisual.pose;
      sledMesh.position.set(pose.x, pose.y, pose.z);
      sledMesh.rotation.set(pose.pitch ?? 0, pose.yaw, pose.roll ?? 0, "YXZ");

      // 눈보라 파티클 (할당 없이 공용 spawnTrailSparkle 호출, 주행·제동·카빙 강도에 맞춰 빈도 조절)
      sprayCooldown -= frame.dt;
      const reduced = ctx.isReducedMotion();
      if (!reduced && sprayCooldown <= 0 && pose.speed > 2.4) {
        const intense = rideVisual.braking || rideVisual.carvingIntensity > 0.35 || pose.speed > 13;
        sprayCooldown = intense ? 0.055 : 0.11;
        const backX = pose.x - Math.sin(pose.yaw) * 0.65;
        const backZ = pose.z - Math.cos(pose.yaw) * 0.65;
        const snowHex = rideVisual.braking ? 0xf6fbff : 0xdbf0ff;
        ctx.spawnTrailSparkle(backX, pose.y + 0.12, backZ, snowHex, intense ? 0.85 : 0.55, false);
      }
    },
    dispose() {
      disposed = true;
      disposeObjectTree(gateRoot);
      detail?.course.dispose();
      detail?.sled.dispose();
      detail?.material.dispose();
      courseGeo.dispose();
      sledGeo.dispose();
      solidMat.dispose();
    },
  };
}
