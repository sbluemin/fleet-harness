/**
 * 「더 월드」 마을 `lantern-arch` 벚꽃 등불 아치 프로시저럴 3D 조형·계절/날씨 팔레트 모듈.
 *
 * - 기존 저폴리 GLB(굵은 갈색 막대 + 뭉툭한 분홍 타원구 5개)를 대체해,
 *   조각된 팔각 석재 주춧돌 · 가느다란 곡선 목재 틀(상/하 이중 횡보·격자 살·까치발) ·
 *   어두운 벚나무 줄기와 18개 잔가지 · 200여 송이 5잎 컵형 꽃송이/꽃봉오리/작은 잎 ·
 *   단조 철제 리브가 감싼 3구 걸이 등불을 공유 지오메트리 풀로 구성한다.
 * - `update(elapsed, nightFactor, snowStrength, rainStrength, weatherMode)`로
 *   눈(설화·서리 틴트 + 상단 적설) · 맑음/벚꽃(연분홍) · 가을(단풍) · 비/밤(차분한 등불 온기)을
 *   0-GC로 실시간 전환한다.
 */

import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  CatmullRomCurve3,
  Color,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PlaneGeometry,
  SRGBColorSpace,
  Vector3,
} from "three";

import type { WorldWeatherMode } from "../../shared/world-types.js";
import { markSharedGeometry, markSharedMaterial } from "./instanced-buckets.js";
import { PROP_BATCH_MOVING } from "./scene/scene-prop-batches.js";

export type LanternArchTheme = "meadow" | "sakura" | "autumn" | "snow" | "citadel";

export interface ProceduralLanternArchOptions {
  readonly theme: LanternArchTheme;
  /** 흔들림 위상 시드(선택). */
  readonly phaseSeed?: number | undefined;
}

export interface ProceduralLanternArchHandle {
  readonly root: Group;
  /** 날씨·시간대·등불 미세 흔들림을 0-GC로 갱신한다. */
  update(
    elapsed: number,
    nightFactor: number,
    snowStrength: number,
    rainStrength: number,
    weatherMode?: WorldWeatherMode,
  ): void;
  /** 아치 전용 머티리얼과 공용 지오메트리 참조를 해제한다. */
  dispose(): void;
}

interface MeshAccumulator {
  readonly positions: number[];
  readonly normals: number[];
  readonly colors: number[];
  readonly indices: number[];
}

function createAccumulator(): MeshAccumulator {
  return { positions: [], normals: [], colors: [], indices: [] };
}

function finalizeGeometry(acc: MeshAccumulator): BufferGeometry {
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(acc.positions), 3));
  geo.setAttribute("normal", new BufferAttribute(new Float32Array(acc.normals), 3));
  geo.setAttribute("color", new BufferAttribute(new Float32Array(acc.colors), 3));
  geo.setIndex(acc.indices);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return markSharedGeometry(geo);
}

function seededRand(seed: number): () => number {
  let state = (Math.floor(seed * 1664525) ^ 0x5f3759df) >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep01(v: number): number {
  const t = clamp01(v);
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

const TMP_V0 = new Vector3();
const TMP_V1 = new Vector3();
const TMP_V2 = new Vector3();
const TMP_TAN = new Vector3();
const TMP_PREV_TAN = new Vector3();
const TMP_B1 = new Vector3();
const TMP_B2 = new Vector3();
const TMP_ROT_AXIS = new Vector3();
const TMP_NRM = new Vector3();
const TMP_E1 = new Vector3();
const TMP_E2 = new Vector3();
const TMP_COL_A = new Color();
const TMP_COL_B = new Color();
const TMP_COL_OUT = new Color();

function pushVertex(
  acc: MeshAccumulator,
  x: number,
  y: number,
  z: number,
  nx: number,
  ny: number,
  nz: number,
  r: number,
  g: number,
  b: number,
): number {
  const idx = acc.positions.length / 3;
  acc.positions.push(x, y, z);
  acc.normals.push(nx, ny, nz);
  acc.colors.push(r, g, b);
  return idx;
}

function pushTriangle(
  acc: MeshAccumulator,
  ax: number,
  ay: number,
  az: number,
  ar: number,
  ag: number,
  ab: number,
  bx: number,
  by: number,
  bz: number,
  br: number,
  bg: number,
  bb: number,
  cx: number,
  cy: number,
  cz: number,
  cr: number,
  cg: number,
  cb: number,
  overrideNormal?: Vector3,
): void {
  let nx: number;
  let ny: number;
  let nz: number;
  if (overrideNormal) {
    nx = overrideNormal.x;
    ny = overrideNormal.y;
    nz = overrideNormal.z;
  } else {
    TMP_E1.set(bx - ax, by - ay, bz - az);
    TMP_E2.set(cx - ax, cy - ay, cz - az);
    TMP_NRM.crossVectors(TMP_E1, TMP_E2);
    const len = TMP_NRM.length();
    if (len > 1e-6) {
      TMP_NRM.multiplyScalar(1 / len);
    } else {
      TMP_NRM.set(0, 1, 0);
    }
    nx = TMP_NRM.x;
    ny = TMP_NRM.y;
    nz = TMP_NRM.z;
  }
  const i0 = pushVertex(acc, ax, ay, az, nx, ny, nz, ar, ag, ab);
  const i1 = pushVertex(acc, bx, by, bz, nx, ny, nz, br, bg, bb);
  const i2 = pushVertex(acc, cx, cy, cz, nx, ny, nz, cr, cg, cb);
  acc.indices.push(i0, i1, i2);
}

/**
 * 평행 이동 프레임(Bishop frame)으로 굵기가 자연스럽게 가늘어지는 곡선 목재·나뭇가지 튜브를 생성한다.
 */
function appendTaperedTube(
  acc: MeshAccumulator,
  points: readonly Vector3[],
  opts: {
    readonly tubularSegs: number;
    readonly radialSegs: number;
    readonly rStart: number;
    readonly rEnd: number;
    readonly colStartHex: number;
    readonly colEndHex: number;
    readonly capStart?: boolean;
    readonly capEnd?: boolean;
    readonly ovalY?: number;
  },
): CatmullRomCurve3 {
  const curve = new CatmullRomCurve3([...points], false, "catmullrom", 0.5);
  const { tubularSegs, radialSegs, rStart, rEnd } = opts;
  const ovalY = opts.ovalY ?? 1.0;

  TMP_COL_A.setHex(opts.colStartHex);
  TMP_COL_B.setHex(opts.colEndHex);

  const ringStarts: number[] = [];

  for (let i = 0; i <= tubularSegs; i += 1) {
    const t = i / tubularSegs;
    curve.getPoint(t, TMP_V0);
    curve.getTangent(t, TMP_TAN).normalize();

    if (i === 0) {
      const ref = Math.abs(TMP_TAN.y) < 0.92 ? TMP_V1.set(0, 1, 0) : TMP_V1.set(1, 0, 0);
      TMP_B1.crossVectors(TMP_TAN, ref).normalize();
      TMP_B2.crossVectors(TMP_TAN, TMP_B1).normalize();
      TMP_PREV_TAN.copy(TMP_TAN);
    } else {
      TMP_ROT_AXIS.crossVectors(TMP_PREV_TAN, TMP_TAN);
      const sinA = TMP_ROT_AXIS.length();
      if (sinA > 1e-5) {
        TMP_ROT_AXIS.multiplyScalar(1 / sinA);
        const cosA = Math.max(-1, Math.min(1, TMP_PREV_TAN.dot(TMP_TAN)));
        const angle = Math.atan2(sinA, cosA);
        TMP_B1.applyAxisAngle(TMP_ROT_AXIS, angle).normalize();
      }
      TMP_B2.crossVectors(TMP_TAN, TMP_B1).normalize();
      TMP_B1.crossVectors(TMP_B2, TMP_TAN).normalize();
      TMP_PREV_TAN.copy(TMP_TAN);
    }

    // 끝부분이 부드럽게 가늘어지는 테이퍼
    const r = lerp(rStart, rEnd, Math.pow(t, 0.85));
    TMP_COL_OUT.copy(TMP_COL_A).lerp(TMP_COL_B, t);

    const ringBase = acc.positions.length / 3;
    ringStarts.push(ringBase);

    for (let j = 0; j < radialSegs; j += 1) {
      const ang = (j / radialSegs) * Math.PI * 2;
      const cs = Math.cos(ang);
      const sn = Math.sin(ang);
      const nx = TMP_B1.x * cs + TMP_B2.x * sn;
      const ny = TMP_B1.y * cs + TMP_B2.y * sn;
      const nz = TMP_B1.z * cs + TMP_B2.z * sn;
      const shade = 0.88 + 0.14 * clamp01(ny * 0.5 + 0.5);
      pushVertex(
        acc,
        TMP_V0.x + nx * r,
        TMP_V0.y + ny * r * ovalY,
        TMP_V0.z + nz * r,
        nx,
        ny,
        nz,
        clamp01(TMP_COL_OUT.r * shade),
        clamp01(TMP_COL_OUT.g * shade),
        clamp01(TMP_COL_OUT.b * shade),
      );
    }
  }

  for (let i = 0; i < tubularSegs; i += 1) {
    const r0 = ringStarts[i]!;
    const r1 = ringStarts[i + 1]!;
    for (let j = 0; j < radialSegs; j += 1) {
      const jNext = (j + 1) % radialSegs;
      const a = r0 + j;
      const b = r0 + jNext;
      const c = r1 + jNext;
      const d = r1 + j;
      acc.indices.push(a, b, d, b, c, d);
    }
  }

  if (opts.capStart) {
    curve.getPoint(0, TMP_V0);
    curve.getTangent(0, TMP_TAN).normalize();
    const tipIdx = pushVertex(
      acc,
      TMP_V0.x - TMP_TAN.x * rStart * 0.35,
      TMP_V0.y - TMP_TAN.y * rStart * 0.35,
      TMP_V0.z - TMP_TAN.z * rStart * 0.35,
      -TMP_TAN.x,
      -TMP_TAN.y,
      -TMP_TAN.z,
      TMP_COL_A.r * 0.9,
      TMP_COL_A.g * 0.9,
      TMP_COL_A.b * 0.9,
    );
    const r0 = ringStarts[0]!;
    for (let j = 0; j < radialSegs; j += 1) {
      const jNext = (j + 1) % radialSegs;
      acc.indices.push(tipIdx, r0 + jNext, r0 + j);
    }
  }

  if (opts.capEnd) {
    curve.getPoint(1, TMP_V0);
    curve.getTangent(1, TMP_TAN).normalize();
    const tipIdx = pushVertex(
      acc,
      TMP_V0.x + TMP_TAN.x * Math.max(0.012, rEnd * 0.7),
      TMP_V0.y + TMP_TAN.y * Math.max(0.012, rEnd * 0.7),
      TMP_V0.z + TMP_TAN.z * Math.max(0.012, rEnd * 0.7),
      TMP_TAN.x,
      TMP_TAN.y,
      TMP_TAN.z,
      TMP_COL_B.r,
      TMP_COL_B.g,
      TMP_COL_B.b,
    );
    const rLast = ringStarts[tubularSegs]!;
    for (let j = 0; j < radialSegs; j += 1) {
      const jNext = (j + 1) % radialSegs;
      acc.indices.push(rLast + j, rLast + jNext, tipIdx);
    }
  }

  return curve;
}

/**
 * 조각된 팔각 석재 주춧돌·단조 철제 칼라·등불 갓 등에 쓰이는 절두체(Frustum) 프리미티브.
 */
function appendFrustum(
  acc: MeshAccumulator,
  cx: number,
  yBot: number,
  cz: number,
  height: number,
  rBot: number,
  rTop: number,
  segs: number,
  colBotHex: number,
  colTopHex: number,
  opts?: { readonly capTop?: boolean; readonly capBot?: boolean; readonly phase?: number },
): void {
  const phase = opts?.phase ?? Math.PI / segs;
  const yTop = yBot + height;
  TMP_COL_A.setHex(colBotHex);
  TMP_COL_B.setHex(colTopHex);

  const slopeY = (rBot - rTop) / Math.max(0.001, height);
  const sideBase = acc.positions.length / 3;

  for (let i = 0; i < segs; i += 1) {
    const a = phase + (i / segs) * Math.PI * 2;
    const cs = Math.cos(a);
    const sn = Math.sin(a);
    const nLen = Math.hypot(cs, slopeY, sn) || 1;
    const nx = cs / nLen;
    const ny = slopeY / nLen;
    const nz = sn / nLen;
    const shadeBot = 0.88 + 0.12 * clamp01(cs * 0.4 + 0.6);
    const shadeTop = 0.94 + 0.08 * clamp01(cs * 0.4 + 0.6);
    pushVertex(
      acc,
      cx + cs * rBot,
      yBot,
      cz + sn * rBot,
      nx,
      ny,
      nz,
      clamp01(TMP_COL_A.r * shadeBot),
      clamp01(TMP_COL_A.g * shadeBot),
      clamp01(TMP_COL_A.b * shadeBot),
    );
    pushVertex(
      acc,
      cx + cs * rTop,
      yTop,
      cz + sn * rTop,
      nx,
      ny,
      nz,
      clamp01(TMP_COL_B.r * shadeTop),
      clamp01(TMP_COL_B.g * shadeTop),
      clamp01(TMP_COL_B.b * shadeTop),
    );
  }

  for (let i = 0; i < segs; i += 1) {
    const iNext = (i + 1) % segs;
    const b0 = sideBase + i * 2;
    const t0 = b0 + 1;
    const b1 = sideBase + iNext * 2;
    const t1 = b1 + 1;
    acc.indices.push(b0, t0, b1, b1, t0, t1);
  }

  if (opts?.capTop !== false && rTop > 0.001) {
    const cIdx = pushVertex(acc, cx, yTop, cz, 0, 1, 0, TMP_COL_B.r, TMP_COL_B.g, TMP_COL_B.b);
    const ringBase = acc.positions.length / 3;
    for (let i = 0; i < segs; i += 1) {
      const a = phase + (i / segs) * Math.PI * 2;
      pushVertex(
        acc,
        cx + Math.cos(a) * rTop,
        yTop,
        cz + Math.sin(a) * rTop,
        0,
        1,
        0,
        TMP_COL_B.r,
        TMP_COL_B.g,
        TMP_COL_B.b,
      );
    }
    for (let i = 0; i < segs; i += 1) {
      const iNext = (i + 1) % segs;
      acc.indices.push(cIdx, ringBase + iNext, ringBase + i);
    }
  }

  if (opts?.capBot && rBot > 0.001) {
    const cIdx = pushVertex(acc, cx, yBot, cz, 0, -1, 0, TMP_COL_A.r * 0.85, TMP_COL_A.g * 0.85, TMP_COL_A.b * 0.85);
    const ringBase = acc.positions.length / 3;
    for (let i = 0; i < segs; i += 1) {
      const a = phase + (i / segs) * Math.PI * 2;
      pushVertex(
        acc,
        cx + Math.cos(a) * rBot,
        yBot,
        cz + Math.sin(a) * rBot,
        0,
        -1,
        0,
        TMP_COL_A.r * 0.85,
        TMP_COL_A.g * 0.85,
        TMP_COL_A.b * 0.85,
      );
    }
    for (let i = 0; i < segs; i += 1) {
      const iNext = (i + 1) % segs;
      acc.indices.push(cIdx, ringBase + i, ringBase + iNext);
    }
  }
}

/**
 * 5잎 컵형 벚꽃·설화 단일 꽃송이(15 tris + 중앙 꽃술 4 tris)를 `dir` 방향으로 펼쳐 추가한다.
 * 백색 정규화 버텍스 컬러로 꽃심 음영·꽃잎 끝 하이라이트를 구워 날씨·계절 팔레트 틴트와 자연스럽게 결합한다.
 */
function appendBlossomFloret(
  acc: MeshAccumulator,
  pos: Vector3,
  dir: Vector3,
  radius: number,
  twist: number,
  toneShift: number,
): void {
  const axis = TMP_TAN.copy(dir).normalize();
  const ref = Math.abs(axis.y) < 0.92 ? TMP_V1.set(0, 1, 0) : TMP_V1.set(1, 0, 0);
  const u = TMP_B1.crossVectors(axis, ref).normalize();
  const v = TMP_B2.crossVectors(axis, u).normalize();

  const petals = 5;
  const centerR = clamp01(0.76 * toneShift);
  const centerG = clamp01(0.71 * toneShift);
  const centerB = clamp01(0.74 * toneShift);

  const midR = clamp01(0.95 * toneShift);
  const midG = clamp01(0.93 * toneShift);
  const midB = clamp01(0.95 * toneShift);

  const tipR = clamp01(1.0 * Math.min(1.04, toneShift + 0.04));
  const tipG = clamp01(0.99 * Math.min(1.04, toneShift + 0.04));
  const tipB = clamp01(1.0 * Math.min(1.04, toneShift + 0.04));

  const cx = pos.x;
  const cy = pos.y;
  const cz = pos.z;

  for (let p = 0; p < petals; p += 1) {
    const aMid = twist + (p / petals) * Math.PI * 2;
    const aL = aMid - 0.36;
    const aR = aMid + 0.36;

    const rShoulder = radius * 0.62;
    const rTip = radius * 1.02;
    const cupShoulder = radius * 0.16;
    const cupTip = radius * 0.25;

    const cosL = Math.cos(aL);
    const sinL = Math.sin(aL);
    const cosM = Math.cos(aMid);
    const sinM = Math.sin(aMid);
    const cosR = Math.cos(aR);
    const sinR = Math.sin(aR);

    const lx = cx + (u.x * cosL + v.x * sinL) * rShoulder + axis.x * cupShoulder;
    const ly = cy + (u.y * cosL + v.y * sinL) * rShoulder + axis.y * cupShoulder;
    const lz = cz + (u.z * cosL + v.z * sinL) * rShoulder + axis.z * cupShoulder;

    const rx = cx + (u.x * cosR + v.x * sinR) * rShoulder + axis.x * cupShoulder;
    const ry = cy + (u.y * cosR + v.y * sinR) * rShoulder + axis.y * cupShoulder;
    const rz = cz + (u.z * cosR + v.z * sinR) * rShoulder + axis.z * cupShoulder;

    // 벚꽃잎 특유의 얕은 갈래 끝(2개 소첨단) 대신 부드러운 라운드 꽃잎 외곽
    const tx = cx + (u.x * cosM + v.x * sinM) * rTip + axis.x * cupTip;
    const ty = cy + (u.y * cosM + v.y * sinM) * rTip + axis.y * cupTip;
    const tz = cz + (u.z * cosM + v.z * sinM) * rTip + axis.z * cupTip;

    // 꽃잎 기저 → 좌/우 어깨 (1 tri) + 좌/우 어깨 → 끝단 (1 tri)
    pushTriangle(
      acc,
      cx, cy, cz, centerR, centerG, centerB,
      lx, ly, lz, midR, midG, midB,
      rx, ry, rz, midR, midG, midB,
    );
    pushTriangle(
      acc,
      lx, ly, lz, midR, midG, midB,
      tx, ty, tz, tipR, tipG, tipB,
      rx, ry, rz, midR, midG, midB,
    );
  }
}

/**
 * 가지 끝에 달리는 작은 타원형 꽃봉오리(8 tris).
 */
function appendBlossomBud(
  acc: MeshAccumulator,
  pos: Vector3,
  dir: Vector3,
  length: number,
  radius: number,
  toneShift: number,
): void {
  const axis = TMP_TAN.copy(dir).normalize();
  const ref = Math.abs(axis.y) < 0.92 ? TMP_V1.set(0, 1, 0) : TMP_V1.set(1, 0, 0);
  const u = TMP_B1.crossVectors(axis, ref).normalize();
  const v = TMP_B2.crossVectors(axis, u).normalize();

  const bR = clamp01(0.82 * toneShift);
  const bG = clamp01(0.77 * toneShift);
  const bB = clamp01(0.80 * toneShift);
  const tR = clamp01(0.98 * toneShift);
  const tG = clamp01(0.96 * toneShift);
  const tB = clamp01(0.98 * toneShift);

  const mx = pos.x + axis.x * (length * 0.45);
  const my = pos.y + axis.y * (length * 0.45);
  const mz = pos.z + axis.z * (length * 0.45);

  const tx = pos.x + axis.x * length;
  const ty = pos.y + axis.y * length;
  const tz = pos.z + axis.z * length;

  const ringPts: [number, number, number][] = [];
  for (let i = 0; i < 4; i += 1) {
    const a = (i / 4) * Math.PI * 2 + 0.4;
    const cs = Math.cos(a);
    const sn = Math.sin(a);
    ringPts.push([
      mx + (u.x * cs + v.x * sn) * radius,
      my + (u.y * cs + v.y * sn) * radius,
      mz + (u.z * cs + v.z * sn) * radius,
    ]);
  }

  for (let i = 0; i < 4; i += 1) {
    const p0 = ringPts[i]!;
    const p1 = ringPts[(i + 1) % 4]!;
    pushTriangle(
      acc,
      pos.x, pos.y, pos.z, bR, bG, bB,
      p0[0], p0[1], p0[2], tR, tG, tB,
      p1[0], p1[1], p1[2], tR, tG, tB,
    );
    pushTriangle(
      acc,
      p0[0], p0[1], p0[2], tR, tG, tB,
      tx, ty, tz, tipClamp(tR * 1.04), tipClamp(tG * 1.04), tipClamp(tB * 1.04),
      p1[0], p1[1], p1[2], tR, tG, tB,
    );
  }
}

function tipClamp(v: number): number {
  return v > 1 ? 1 : v;
}

/**
 * 잔가지 마디에 곁들이는 작은 접힌 잎사귀(4 tris).
 */
function appendLeafBlade(
  acc: MeshAccumulator,
  pos: Vector3,
  dir: Vector3,
  length: number,
  width: number,
  toneShift: number,
): void {
  const axis = TMP_TAN.copy(dir).normalize();
  const ref = Math.abs(axis.y) < 0.92 ? TMP_V1.set(0, 1, 0) : TMP_V1.set(1, 0, 0);
  const side = TMP_B1.crossVectors(axis, ref).normalize();
  const up = TMP_B2.crossVectors(side, axis).normalize();

  const baseC = clamp01(0.80 * toneShift);
  const midC = clamp01(0.94 * toneShift);
  const tipC = clamp01(1.0 * toneShift);

  const midSpineX = pos.x + axis.x * (length * 0.48) + up.x * (length * 0.06);
  const midSpineY = pos.y + axis.y * (length * 0.48) + up.y * (length * 0.06);
  const midSpineZ = pos.z + axis.z * (length * 0.48) + up.z * (length * 0.06);

  const lx = midSpineX - side.x * width + up.x * (width * 0.24);
  const ly = midSpineY - side.y * width + up.y * (width * 0.24);
  const lz = midSpineZ - side.z * width + up.z * (width * 0.24);

  const rx = midSpineX + side.x * width + up.x * (width * 0.24);
  const ry = midSpineY + side.y * width + up.y * (width * 0.24);
  const rz = midSpineZ + side.z * width + up.z * (width * 0.24);

  const tx = pos.x + axis.x * length - up.x * (length * 0.08);
  const ty = pos.y + axis.y * length - up.y * (length * 0.08);
  const tz = pos.z + axis.z * length - up.z * (length * 0.08);

  pushTriangle(
    acc,
    pos.x, pos.y, pos.z, baseC, baseC, baseC,
    lx, ly, lz, midC, midC, midC,
    midSpineX, midSpineY, midSpineZ, midC, midC, midC,
  );
  pushTriangle(
    acc,
    pos.x, pos.y, pos.z, baseC, baseC, baseC,
    midSpineX, midSpineY, midSpineZ, midC, midC, midC,
    rx, ry, rz, midC, midC, midC,
  );
  pushTriangle(
    acc,
    lx, ly, lz, midC, midC, midC,
    tx, ty, tz, tipC, tipC, tipC,
    midSpineX, midSpineY, midSpineZ, midC, midC, midC,
  );
  pushTriangle(
    acc,
    midSpineX, midSpineY, midSpineZ, midC, midC, midC,
    tx, ty, tz, tipC, tipC, tipC,
    rx, ry, rz, midC, midC, midC,
  );
}

/**
 * 상향 표면(횡보·주요 가지·주춧돌 어깨)에 얹히는 얇은 겨울 파우더 적설 리본을 추가한다.
 */
function appendSnowRibbon(
  acc: MeshAccumulator,
  curve: CatmullRomCurve3,
  steps: number,
  halfWidthStart: number,
  halfWidthEnd: number,
  liftY: number,
): void {
  const ringStarts: number[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    curve.getPoint(t, TMP_V0);
    curve.getTangent(t, TMP_TAN).normalize();
    const side = TMP_B1.set(-TMP_TAN.z, 0, TMP_TAN.x);
    if (side.lengthSq() < 1e-4) side.set(0, 0, 1);
    else side.normalize();

    const endFade = Math.sin(t * Math.PI);
    const hw = lerp(halfWidthStart, halfWidthEnd, t) * (0.35 + 0.65 * Math.pow(endFade, 0.55));
    const ridgeH = hw * 0.46;

    const base = acc.positions.length / 3;
    ringStarts.push(base);
    // 좌측 가장자리 · 중앙 능선 · 우측 가장자리 (3정점 아치 리본)
    pushVertex(acc, TMP_V0.x - side.x * hw, TMP_V0.y + liftY - hw * 0.10, TMP_V0.z - side.z * hw, -side.x * 0.4, 0.92, -side.z * 0.4, 0.90, 0.94, 0.98);
    pushVertex(acc, TMP_V0.x, TMP_V0.y + liftY + ridgeH, TMP_V0.z, 0, 1, 0, 0.99, 1.0, 1.0);
    pushVertex(acc, TMP_V0.x + side.x * hw, TMP_V0.y + liftY - hw * 0.10, TMP_V0.z + side.z * hw, side.x * 0.4, 0.92, side.z * 0.4, 0.90, 0.94, 0.98);
  }

  for (let i = 0; i < steps; i += 1) {
    const r0 = ringStarts[i]!;
    const r1 = ringStarts[i + 1]!;
    acc.indices.push(r0, r0 + 1, r1, r0 + 1, r1 + 1, r1);
    acc.indices.push(r0 + 1, r0 + 2, r1 + 1, r0 + 2, r1 + 2, r1 + 1);
  }
}

interface SharedLanternArchGeometries {
  readonly stoneGeo: BufferGeometry;
  readonly woodGeo: BufferGeometry;
  readonly ironGeo: BufferGeometry;
  readonly blossomGeo: BufferGeometry;
  readonly leafGeo: BufferGeometry;
  readonly snowDustGeo: BufferGeometry;
  readonly lanternFrameOuterGeo: BufferGeometry;
  readonly lanternGlassOuterGeo: BufferGeometry;
  readonly lanternSnowOuterGeo: BufferGeometry;
  readonly lanternFrameCenterGeo: BufferGeometry;
  readonly lanternGlassCenterGeo: BufferGeometry;
  readonly lanternSnowCenterGeo: BufferGeometry;
  readonly groundGlowGeo: BufferGeometry;
  readonly groundGlowTex: CanvasTexture | null;
  readonly groundGlowCanvas: HTMLCanvasElement | null;
}

function createArchGroundGlowTexture(): {
  readonly tex: CanvasTexture | null;
  readonly canvas: HTMLCanvasElement | null;
} {
  if (typeof document === "undefined") {
    return { tex: null, canvas: null };
  }
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.clearRect(0, 0, 128, 128);
    const grad = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
    grad.addColorStop(0.0, "rgba(255, 214, 136, 0.94)");
    grad.addColorStop(0.30, "rgba(255, 186, 92, 0.70)");
    grad.addColorStop(0.58, "rgba(248, 154, 60, 0.34)");
    grad.addColorStop(0.82, "rgba(232, 130, 44, 0.11)");
    grad.addColorStop(1.0, "rgba(220, 118, 38, 0.0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
  }
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.needsUpdate = true;
  return { tex, canvas };
}

let sharedGeometries: SharedLanternArchGeometries | null = null;
let sharedGeoRefCount = 0;

function buildSingleLanternGeometries(chainLen: number): {
  readonly frameGeo: BufferGeometry;
  readonly glassGeo: BufferGeometry;
  readonly snowGeo: BufferGeometry;
} {
  const frameAcc = createAccumulator();
  const glassAcc = createAccumulator();
  const snowAcc = createAccumulator();

  const ironDark = 0x3b4049;
  const ironMid = 0x4b515c;

  // 상단 걸이 고리 + 가느다란 철제 사슬 봉
  appendFrustum(frameAcc, 0, -0.022, 0, 0.028, 0.022, 0.018, 6, ironDark, ironMid);
  appendFrustum(frameAcc, 0, -chainLen, 0, chainLen, 0.0085, 0.0085, 6, ironDark, ironMid);

  // 등불 상단 꼭지 & 6각 처마 지붕(갓)
  const capTopY = -chainLen;
  appendFrustum(frameAcc, 0, capTopY - 0.028, 0, 0.030, 0.032, 0.014, 6, ironDark, ironMid);
  appendFrustum(frameAcc, 0, capTopY - 0.082, 0, 0.056, 0.136, 0.034, 6, ironDark, ironMid, { capBot: true });
  appendFrustum(frameAcc, 0, capTopY - 0.096, 0, 0.014, 0.101, 0.136, 6, 0x935127, 0xffce74, { capTop: false });

  // 6각 등불 지붕 위 얇은 겨울 눈모자 (눈 날씨에만 표시)
  appendFrustum(snowAcc, 0, capTopY - 0.074, 0, 0.048, 0.128, 0.028, 6, 0xe8f1fa, 0xffffff, { capTop: true });

  // 6개의 가느다란 수직 단조 철제 케이지 리브
  const cageTopY = capTopY - 0.092;
  const cageBotY = capTopY - 0.285;
  const cageH = cageTopY - cageBotY;
  for (let i = 0; i < 6; i += 1) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    const rx = Math.cos(a) * 0.082;
    const rz = Math.sin(a) * 0.082;
    appendFrustum(frameAcc, rx, cageBotY, rz, cageH, 0.0065, 0.0075, 5, ironDark, ironMid, { capTop: false });
  }

  // 하단 6각 받침 & 물방울 마감 꼭지
  appendFrustum(frameAcc, 0, cageBotY - 0.030, 0, 0.032, 0.068, 0.092, 6, ironDark, ironMid, { capBot: true });
  appendFrustum(frameAcc, 0, cageBotY - 0.087, 0, 0.036, 0.004, 0.034, 6, 0xa85728, 0xffdb8c, { capTop: false });
  appendFrustum(frameAcc, 0, cageBotY - 0.051, 0, 0.022, 0.034, 0.018, 6, 0xffdb8c, 0x9c5a2a, { capTop: false });

  // 내부 반투명 한지/유리 등불 코어 (케이지 안쪽 여백 유지)
  appendFrustum(glassAcc, 0, cageBotY + 0.008, 0, cageH - 0.016, 0.062, 0.074, 6, 0xffe8b5, 0xfff8de, {
    capTop: true,
    capBot: true,
  });

  return {
    frameGeo: finalizeGeometry(frameAcc),
    glassGeo: finalizeGeometry(glassAcc),
    snowGeo: finalizeGeometry(snowAcc),
  };
}

function buildSharedLanternArchGeometries(): SharedLanternArchGeometries {
  const stoneAcc = createAccumulator();
  const woodAcc = createAccumulator();
  const ironAcc = createAccumulator();
  const blossomAcc = createAccumulator();
  const leafAcc = createAccumulator();
  const snowAcc = createAccumulator();
  const rand = seededRand(20261206);

  // 1. 좌/우 팔각 조각 석재 주춧돌 (마을 석조 아치 문과 조형 밀도·톤 일치)
  for (const side of [-1, 1] as const) {
    const px = side * LANTERN_ARCH_FOOT_X;
    appendFrustum(stoneAcc, px, -0.02, 0, 0.13, 0.275, 0.240, 8, 0xbab6ac, 0xcac6bc);
    appendFrustum(stoneAcc, px, 0.11, 0, 0.19, 0.215, 0.172, 8, 0xc8c4ba, 0xd7d3c9);
    appendFrustum(stoneAcc, px, 0.30, 0, 0.055, 0.174, 0.192, 8, 0xd0ccc2, 0xe0dcd2);
    appendFrustum(stoneAcc, px, 0.355, 0, 0.035, 0.148, 0.126, 8, 0xc4c0b6, 0xd2cec4);

    // 주춧돌 어깨 얇은 설화 눈 덮개 (눈 날씨 전용)
    appendFrustum(snowAcc, px, 0.348, 0, 0.026, 0.186, 0.146, 8, 0xe8f1fa, 0xf8fbff);

    // 기둥 하단 단조 철제 신발 칼라
    appendFrustum(ironAcc, px, 0.382, 0, 0.072, 0.105, 0.088, 8, 0x303342, 0x596276, { capTop: false });
    appendFrustum(ironAcc, px, 0.454, 0, 0.026, 0.088, 0.079, 8, 0xab632d, 0xffda84);
  }

  // 2. 가느다랗고 우아한 목재 아치 프레임 (이중 곡선 횡보 + 격자 살 + 곡선 까치발)
  const woodDark = 0x563d2d;
  const woodMid = 0x6c4d38;
  const woodTip = 0x7a5941;

  // 좌/우 가느다란 테이퍼 목재 기둥 (미세 S곡선으로 손작업 정원 아치 감성)
  appendTaperedTube(
    woodAcc,
    [
      new Vector3(-1.12, 0.38, 0.0),
      new Vector3(-1.14, 1.28, 0.02),
      new Vector3(-1.10, 2.04, 0.01),
      new Vector3(-1.05, 2.66, 0.0),
    ],
    { tubularSegs: 14, radialSegs: 9, rStart: 0.072, rEnd: 0.052, colStartHex: woodDark, colEndHex: woodMid, capEnd: true },
  );
  appendTaperedTube(
    woodAcc,
    [
      new Vector3(1.12, 0.38, 0.0),
      new Vector3(1.13, 1.32, -0.02),
      new Vector3(1.10, 2.04, -0.01),
      new Vector3(1.05, 2.66, 0.0),
    ],
    { tubularSegs: 14, radialSegs: 9, rStart: 0.072, rEnd: 0.052, colStartHex: woodDark, colEndHex: woodMid, capEnd: true },
  );

  // 상단 곡선 주 횡보(가사기형 처마 휨) + 눈 리본
  const upperBeamCurve = appendTaperedTube(
    woodAcc,
    [
      new Vector3(-1.46, 2.68, 0.0),
      new Vector3(-1.04, 2.63, 0.0),
      new Vector3(-0.52, 2.75, 0.0),
      new Vector3(0.0, 2.83, 0.0),
      new Vector3(0.52, 2.75, 0.0),
      new Vector3(1.04, 2.63, 0.0),
      new Vector3(1.46, 2.68, 0.0),
    ],
    {
      tubularSegs: 20,
      radialSegs: 8,
      rStart: 0.044,
      rEnd: 0.044,
      colStartHex: woodMid,
      colEndHex: woodMid,
      capStart: true,
      capEnd: true,
      ovalY: 1.15,
    },
  );
  appendSnowRibbon(snowAcc, upperBeamCurve, 18, 0.046, 0.046, 0.045);

  // 하단 보조 곡선 횡보 (등불 3구를 매다는 슬림 목재 띠)
  const lowerBeamCurve = appendTaperedTube(
    woodAcc,
    [
      new Vector3(-1.26, 2.34, 0.0),
      new Vector3(-0.68, 2.40, 0.0),
      new Vector3(0.0, 2.48, 0.0),
      new Vector3(0.68, 2.40, 0.0),
      new Vector3(1.26, 2.34, 0.0),
    ],
    {
      tubularSegs: 14,
      radialSegs: 8,
      rStart: 0.032,
      rEnd: 0.032,
      colStartHex: woodDark,
      colEndHex: woodDark,
      capStart: true,
      capEnd: true,
    },
  );

  // 두 횡보의 실제 곡선에 맞춰 교차 살을 앞뒤로 엇갈려 짠다.
  for (const side of [-1, 1] as const) {
    for (const cross of [-1, 1] as const) {
      const low = lowerBeamCurve.getPoint(0.5 + side * 0.23 + cross * 0.085);
      const high = upperBeamCurve.getPoint(0.5 + side * 0.18 - cross * 0.07);
      low.z = high.z = cross * 0.012;
      appendTaperedTube(woodAcc, [low, high], {
        tubularSegs: 1, radialSegs: 6, rStart: 0.024, rEnd: 0.019, colStartHex: woodMid, colEndHex: 0xb47843,
      });
    }
  }

  // 좌/우 곡선 까치발(코너 브레이스) + 결구 철제 밴드
  for (const side of [-1, 1] as const) {
    appendTaperedTube(
      woodAcc,
      [
        new Vector3(side * 1.10, 1.94, 0.0),
        new Vector3(side * 0.97, 2.22, 0.0),
        new Vector3(side * 0.76, 2.39, 0.0),
      ],
      { tubularSegs: 8, radialSegs: 6, rStart: 0.028, rEnd: 0.024, colStartHex: woodDark, colEndHex: woodMid },
    );
    appendFrustum(ironAcc, side * 1.07, 2.31, 0, 0.064, 0.068, 0.066, 8, 0x3b4049, 0x4b515c);
    appendFrustum(ironAcc, side * 1.05, 2.59, 0, 0.064, 0.066, 0.064, 8, 0x3b4049, 0x4b515c);
  }

  // 3. 아치를 타고 감겨 오르는 주 벚나무 줄기 4가닥 + 18개 가느다란 잔가지
  interface BranchSpec {
    readonly pts: readonly Vector3[];
    readonly rStart: number;
    readonly rEnd: number;
    readonly isPrimary: boolean;
    readonly blossomCount: number;
    readonly budCount: number;
    readonly leafCount: number;
  }

  const branches: readonly BranchSpec[] = [
    // 좌측 상승 주 가지 (기둥 상단 → 좌측 어깨 → 중앙 아치 왕관 너머)
    {
      pts: [
        new Vector3(-1.08, 1.96, 0.05),
        new Vector3(-1.02, 2.48, 0.14),
        new Vector3(-0.66, 2.86, 0.16),
        new Vector3(-0.14, 3.00, 0.09),
        new Vector3(0.42, 2.94, -0.05),
      ],
      rStart: 0.036,
      rEnd: 0.013,
      isPrimary: true,
      blossomCount: 16,
      budCount: 4,
      leafCount: 6,
    },
    // 우측 대칭 상승 주 가지 (기둥 상단 → 우측 어깨 → 중앙 아치 왕관 교차)
    {
      pts: [
        new Vector3(1.08, 2.02, -0.05),
        new Vector3(1.00, 2.52, -0.13),
        new Vector3(0.64, 2.88, -0.14),
        new Vector3(0.14, 3.03, -0.06),
        new Vector3(-0.40, 2.93, 0.08),
      ],
      rStart: 0.035,
      rEnd: 0.013,
      isPrimary: true,
      blossomCount: 16,
      budCount: 4,
      leafCount: 6,
    },
    // 좌측 외곽 드리움 가지
    {
      pts: [
        new Vector3(-1.06, 2.54, -0.04),
        new Vector3(-1.32, 2.66, -0.14),
        new Vector3(-1.52, 2.46, -0.12),
        new Vector3(-1.60, 2.16, -0.05),
      ],
      rStart: 0.028,
      rEnd: 0.009,
      isPrimary: true,
      blossomCount: 12,
      budCount: 4,
      leafCount: 5,
    },
    // 우측 외곽 드리움 가지
    {
      pts: [
        new Vector3(1.06, 2.52, 0.04),
        new Vector3(1.30, 2.64, 0.14),
        new Vector3(1.50, 2.44, 0.11),
        new Vector3(1.58, 2.14, 0.04),
      ],
      rStart: 0.028,
      rEnd: 0.009,
      isPrimary: true,
      blossomCount: 12,
      budCount: 4,
      leafCount: 5,
    },
    // 18개 잔가지(앞·뒤·위로 입체 분기해 3/4 뷰와 정면 모두에서 가느다란 잔가지 실루엣이 살아남)
    {
      pts: [new Vector3(-1.14, 2.56, 0.12), new Vector3(-1.34, 2.82, 0.24), new Vector3(-1.46, 2.94, 0.30)],
      rStart: 0.016, rEnd: 0.006, isPrimary: false, blossomCount: 9, budCount: 3, leafCount: 3,
    },
    {
      pts: [new Vector3(-0.92, 2.74, 0.14), new Vector3(-1.06, 3.00, 0.24), new Vector3(-1.12, 3.12, 0.28)],
      rStart: 0.015, rEnd: 0.0055, isPrimary: false, blossomCount: 9, budCount: 3, leafCount: 3,
    },
    {
      pts: [new Vector3(-0.76, 2.82, -0.06), new Vector3(-0.88, 3.02, -0.24), new Vector3(-0.96, 3.10, -0.32)],
      rStart: 0.015, rEnd: 0.0055, isPrimary: false, blossomCount: 8, budCount: 3, leafCount: 3,
    },
    {
      pts: [new Vector3(-0.54, 2.90, 0.14), new Vector3(-0.62, 3.08, 0.28), new Vector3(-0.64, 3.16, 0.34)],
      rStart: 0.014, rEnd: 0.0055, isPrimary: false, blossomCount: 8, budCount: 3, leafCount: 3,
    },
    {
      pts: [new Vector3(-0.34, 2.96, -0.04), new Vector3(-0.42, 3.12, -0.22), new Vector3(-0.46, 3.18, -0.30)],
      rStart: 0.014, rEnd: 0.0055, isPrimary: false, blossomCount: 8, budCount: 3, leafCount: 2,
    },
    {
      pts: [new Vector3(-0.10, 3.00, 0.08), new Vector3(-0.08, 3.14, 0.24), new Vector3(-0.04, 3.20, 0.31)],
      rStart: 0.014, rEnd: 0.0055, isPrimary: false, blossomCount: 9, budCount: 3, leafCount: 3,
    },
    {
      pts: [new Vector3(0.14, 3.02, -0.06), new Vector3(0.16, 3.16, -0.24), new Vector3(0.20, 3.21, -0.30)],
      rStart: 0.014, rEnd: 0.0055, isPrimary: false, blossomCount: 9, budCount: 3, leafCount: 3,
    },
    {
      pts: [new Vector3(0.40, 2.94, 0.06), new Vector3(0.48, 3.10, 0.24), new Vector3(0.54, 3.16, 0.32)],
      rStart: 0.014, rEnd: 0.0055, isPrimary: false, blossomCount: 8, budCount: 3, leafCount: 2,
    },
    {
      pts: [new Vector3(0.64, 2.88, -0.14), new Vector3(0.76, 3.06, -0.26), new Vector3(0.84, 3.14, -0.32)],
      rStart: 0.015, rEnd: 0.0055, isPrimary: false, blossomCount: 8, budCount: 3, leafCount: 3,
    },
    {
      pts: [new Vector3(0.88, 2.74, 0.08), new Vector3(1.04, 2.98, 0.24), new Vector3(1.14, 3.09, 0.30)],
      rStart: 0.015, rEnd: 0.0055, isPrimary: false, blossomCount: 9, budCount: 3, leafCount: 3,
    },
    {
      pts: [new Vector3(1.12, 2.56, -0.10), new Vector3(1.34, 2.80, -0.24), new Vector3(1.46, 2.91, -0.30)],
      rStart: 0.016, rEnd: 0.006, isPrimary: false, blossomCount: 9, budCount: 3, leafCount: 3,
    },
    {
      pts: [new Vector3(-1.32, 2.58, -0.12), new Vector3(-1.54, 2.66, 0.06), new Vector3(-1.66, 2.54, 0.14)],
      rStart: 0.013, rEnd: 0.0055, isPrimary: false, blossomCount: 7, budCount: 3, leafCount: 2,
    },
    {
      pts: [new Vector3(1.30, 2.56, 0.12), new Vector3(1.52, 2.64, -0.06), new Vector3(1.64, 2.52, -0.14)],
      rStart: 0.013, rEnd: 0.0055, isPrimary: false, blossomCount: 7, budCount: 3, leafCount: 2,
    },
    {
      pts: [new Vector3(-1.08, 2.24, 0.08), new Vector3(-1.28, 2.26, 0.22), new Vector3(-1.38, 2.12, 0.26)],
      rStart: 0.014, rEnd: 0.0055, isPrimary: false, blossomCount: 7, budCount: 2, leafCount: 2,
    },
    {
      pts: [new Vector3(1.08, 2.26, -0.08), new Vector3(1.28, 2.28, -0.22), new Vector3(1.38, 2.14, -0.26)],
      rStart: 0.014, rEnd: 0.0055, isPrimary: false, blossomCount: 7, budCount: 2, leafCount: 2,
    },
    {
      pts: [new Vector3(-0.46, 2.74, -0.04), new Vector3(-0.34, 2.64, -0.20), new Vector3(-0.24, 2.56, -0.24)],
      rStart: 0.012, rEnd: 0.005, isPrimary: false, blossomCount: 5, budCount: 2, leafCount: 2,
    },
    {
      pts: [new Vector3(0.44, 2.74, 0.04), new Vector3(0.34, 2.64, 0.20), new Vector3(0.24, 2.56, 0.24)],
      rStart: 0.012, rEnd: 0.005, isPrimary: false, blossomCount: 5, budCount: 2, leafCount: 2,
    },
    {
      pts: [new Vector3(-0.02, 2.84, -0.04), new Vector3(0.04, 2.98, 0.14), new Vector3(0.10, 3.06, 0.20)],
      rStart: 0.012, rEnd: 0.005, isPrimary: false, blossomCount: 6, budCount: 2, leafCount: 2,
    },
  ];

  const ptScratch = new Vector3();
  const tanScratch = new Vector3();
  const dirScratch = new Vector3();
  const posScratch = new Vector3();

  for (let bi = 0; bi < branches.length; bi += 1) {
    const br = branches[bi]!;
    const curve = appendTaperedTube(woodAcc, br.pts, {
      tubularSegs: br.isPrimary ? 14 : 7,
      radialSegs: br.isPrimary ? 7 : 5,
      rStart: br.rStart,
      rEnd: br.rEnd,
      colStartHex: br.isPrimary ? woodDark : woodMid,
      colEndHex: woodTip,
      capEnd: true,
    });

    if (br.isPrimary && bi < 2) {
      appendSnowRibbon(snowAcc, curve, 12, 0.032, 0.016, 0.024);
    }

    // 잔가지·주 가지 줄기를 따라 여백이 살아있는 섬세한 5잎 꽃송이 군집 배치
    for (let fi = 0; fi < br.blossomCount; fi += 1) {
      const t = br.isPrimary
        ? 0.22 + (fi / Math.max(1, br.blossomCount - 1)) * 0.76
        : 0.18 + (fi / Math.max(1, br.blossomCount - 1)) * 0.80;
      curve.getPoint(clamp01(t), ptScratch);
      curve.getTangent(clamp01(t), tanScratch).normalize();

      const az = rand() * Math.PI * 2;
      const el = -0.15 + rand() * 0.95;
      dirScratch.set(
        Math.cos(az) * Math.cos(el),
        Math.max(-0.22, Math.sin(el)),
        Math.sin(az) * Math.cos(el),
      ).normalize();

      const spread = (br.isPrimary ? 0.085 : 0.072) * (0.45 + rand() * 0.85);
      posScratch.copy(ptScratch).addScaledVector(dirScratch, spread);
      const radius = (br.isPrimary ? 0.086 : 0.078) * (0.76 + rand() * 0.44);
      const toneShift = 0.87 + rand() * 0.16;
      appendBlossomFloret(blossomAcc, posScratch, dirScratch, radius, rand() * Math.PI * 2, toneShift);
    }

    // 잔가지 끝자락 작은 꽃봉오리
    for (let di = 0; di < br.budCount; di += 1) {
      const t = 0.56 + (di / Math.max(1, br.budCount)) * 0.42;
      curve.getPoint(clamp01(t), ptScratch);
      curve.getTangent(clamp01(t), tanScratch).normalize();
      dirScratch
        .copy(tanScratch)
        .add(TMP_V2.set((rand() - 0.5) * 0.9, 0.15 + rand() * 0.65, (rand() - 0.5) * 0.9))
        .normalize();
      posScratch.copy(ptScratch).addScaledVector(dirScratch, 0.03 + rand() * 0.05);
      appendBlossomBud(
        blossomAcc,
        posScratch,
        dirScratch,
        0.048 + rand() * 0.026,
        0.019 + rand() * 0.008,
        0.86 + rand() * 0.14,
      );
    }

    // 꽃송이 뒤에 은은히 받쳐주는 작은 잎사귀
    for (let li = 0; li < br.leafCount; li += 1) {
      const t = 0.24 + (li / Math.max(1, br.leafCount)) * 0.68;
      curve.getPoint(clamp01(t), ptScratch);
      const az = rand() * Math.PI * 2;
      dirScratch.set(Math.cos(az), -0.12 + rand() * 0.58, Math.sin(az)).normalize();
      posScratch.copy(ptScratch).addScaledVector(dirScratch, 0.025 + rand() * 0.04);
      appendLeafBlade(
        leafAcc,
        posScratch,
        dirScratch,
        0.10 + rand() * 0.045,
        0.030 + rand() * 0.012,
        0.86 + rand() * 0.18,
      );
    }
  }

  // 4. 3구 단조 철제 걸이 등불 (중앙은 약간 높고 좌우는 부드러운 곡선 호)
  const outerLantern = buildSingleLanternGeometries(0.145);
  const centerLantern = buildSingleLanternGeometries(0.105);

  // 5. 야간 아치 하부 은은한 호박빛 바닥 라이트 풀 공용 지오메트리·텍스처 (동적 PointLight 미추가)
  const groundGlowGeo = new PlaneGeometry(3.9, 2.7);
  groundGlowGeo.rotateX(-Math.PI / 2);
  markSharedGeometry(groundGlowGeo);
  const { tex: groundGlowTex, canvas: groundGlowCanvas } = createArchGroundGlowTexture();

  return {
    stoneGeo: finalizeGeometry(stoneAcc),
    woodGeo: finalizeGeometry(woodAcc),
    ironGeo: finalizeGeometry(ironAcc),
    blossomGeo: finalizeGeometry(blossomAcc),
    leafGeo: finalizeGeometry(leafAcc),
    snowDustGeo: finalizeGeometry(snowAcc),
    lanternFrameOuterGeo: outerLantern.frameGeo,
    lanternGlassOuterGeo: outerLantern.glassGeo,
    lanternSnowOuterGeo: outerLantern.snowGeo,
    lanternFrameCenterGeo: centerLantern.frameGeo,
    lanternGlassCenterGeo: centerLantern.glassGeo,
    lanternSnowCenterGeo: centerLantern.snowGeo,
    groundGlowGeo,
    groundGlowTex,
    groundGlowCanvas,
  };
}

function acquireSharedLanternArchGeometries(): SharedLanternArchGeometries {
  if (!sharedGeometries) {
    sharedGeometries = buildSharedLanternArchGeometries();
  }
  sharedGeoRefCount += 1;
  return sharedGeometries;
}

function releaseSharedLanternArchGeometries(): void {
  if (sharedGeoRefCount > 0) {
    sharedGeoRefCount -= 1;
  }
  if (sharedGeoRefCount === 0 && sharedGeometries) {
    sharedGeometries.stoneGeo.dispose();
    sharedGeometries.woodGeo.dispose();
    sharedGeometries.ironGeo.dispose();
    sharedGeometries.blossomGeo.dispose();
    sharedGeometries.leafGeo.dispose();
    sharedGeometries.snowDustGeo.dispose();
    sharedGeometries.lanternFrameOuterGeo.dispose();
    sharedGeometries.lanternGlassOuterGeo.dispose();
    sharedGeometries.lanternSnowOuterGeo.dispose();
    sharedGeometries.lanternFrameCenterGeo.dispose();
    sharedGeometries.lanternGlassCenterGeo.dispose();
    sharedGeometries.lanternSnowCenterGeo.dispose();
    sharedGeometries.groundGlowGeo.dispose();
    sharedGeometries.groundGlowTex?.dispose();
    if (sharedGeometries.groundGlowCanvas) {
      sharedGeometries.groundGlowCanvas.width = 0;
      sharedGeometries.groundGlowCanvas.height = 0;
    }
    sharedGeometries = null;
  }
}

interface ThemePalette {
  readonly blossomClearHex: number;
  readonly blossomSnowHex: number;
  readonly blossomRainHex: number;
  readonly blossomNightHex: number;
  readonly blossomSnowNightHex: number;
  readonly leafClearHex: number;
  readonly leafSnowHex: number;
  readonly leafRainHex: number;
  readonly leafNightHex: number;
  readonly baseSnowDust: number;
}

const THEME_PALETTES: Readonly<Record<LanternArchTheme, ThemePalette>> = {
  // 기본(초원/봄)·벚꽃: 맑음엔 은은한 연분홍 벚꽃, 눈엔 차분한 설화·서리 연분홍 백색, 밤엔 달빛 톤
  meadow: {
    blossomClearHex: 0xf6c9d8,
    blossomSnowHex: 0xe6edf5,
    blossomRainHex: 0xdcaab9,
    blossomNightHex: 0x877b95,
    blossomSnowNightHex: 0x7e92ad,
    leafClearHex: 0x7ba768,
    leafSnowHex: 0x8ea4b0,
    leafRainHex: 0x5c8454,
    leafNightHex: 0x42564a,
    baseSnowDust: 0,
  },
  sakura: {
    blossomClearHex: 0xf8c8d9,
    blossomSnowHex: 0xe8ebf4,
    blossomRainHex: 0xdfa7b9,
    blossomNightHex: 0x8d7b98,
    blossomSnowNightHex: 0x8292ae,
    leafClearHex: 0x7ea96b,
    leafSnowHex: 0x90a3b0,
    leafRainHex: 0x5e8656,
    leafNightHex: 0x44564c,
    baseSnowDust: 0,
  },
  autumn: {
    blossomClearHex: 0xe99f54,
    blossomSnowHex: 0xe6e4e1,
    blossomRainHex: 0xcf7c3c,
    blossomNightHex: 0x8e6448,
    blossomSnowNightHex: 0x7d8ea5,
    leafClearHex: 0xa1763d,
    leafSnowHex: 0x8e9699,
    leafRainHex: 0x7d582b,
    leafNightHex: 0x554735,
    baseSnowDust: 0,
  },
  snow: {
    blossomClearHex: 0xdbeaf8,
    blossomSnowHex: 0xe8f1fb,
    blossomRainHex: 0xc1d4e6,
    blossomNightHex: 0x7c92ae,
    blossomSnowNightHex: 0x8097b4,
    leafClearHex: 0x7d99a8,
    leafSnowHex: 0x8ca6b6,
    leafRainHex: 0x627c8c,
    leafNightHex: 0x445968,
    baseSnowDust: 0.45,
  },
  citadel: {
    blossomClearHex: 0xe2ebf6,
    blossomSnowHex: 0xe9f2fb,
    blossomRainHex: 0xc7d5e4,
    blossomNightHex: 0x8092aa,
    blossomSnowNightHex: 0x8298b4,
    leafClearHex: 0x7b96a2,
    leafSnowHex: 0x8ba3b2,
    leafRainHex: 0x607986,
    leafNightHex: 0x445764,
    baseSnowDust: 0.35,
  },
};

const COL_WOOD_DAY = new Color(0xffffff);
const COL_WOOD_SNOW = new Color(0xd6e1ec);
const COL_WOOD_RAIN = new Color(0xc7c0b8);
const COL_WOOD_NIGHT = new Color(0x8892a6);

const COL_STONE_DAY = new Color(0xffffff);
const COL_STONE_SNOW = new Color(0xe7eff7);
const COL_STONE_RAIN = new Color(0xd5d8dc);
const COL_STONE_NIGHT = new Color(0x8c97aa);

const COL_SNOW_DAY = new Color(0xf0f6fc);
const COL_SNOW_NIGHT = new Color(0x637b99);

const COL_LANTERN_DAY = new Color(0xfff1cc);
const COL_LANTERN_WARM = new Color(0xffe19c);

const SCRATCH_A = new Color();
const SCRATCH_B = new Color();
const SCRATCH_C = new Color();

/**
 * 정제된 회화풍 벚꽃·등불 아치 인스턴스를 생성한다.
 * - 높이는 기존 `lantern-arch` 슬롯 기준(`~3.15m`)과 일치하며 접촉 그림자(`1.55×0.72`)와 정합된다.
 */
interface SharedLanternArchThemeMaterials {
  refCount: number;
  readonly palette: ThemePalette;
  readonly stoneMat: MeshStandardMaterial;
  readonly woodMat: MeshStandardMaterial;
  readonly blossomMat: MeshStandardMaterial;
  readonly leafMat: MeshStandardMaterial;
  readonly lanternGlassMat: MeshStandardMaterial;
  readonly snowDustMat: MeshStandardMaterial;
  lastNight: number;
  lastSnow: number;
  lastRain: number;
  lastWeatherKey: string;
  showSnow: boolean;
}

let sharedIronMat: MeshStandardMaterial | null = null;
let sharedIronRefCount = 0;
const sharedThemeMaterials = new Map<LanternArchTheme, SharedLanternArchThemeMaterials>();

function acquireSharedIronMat(): MeshStandardMaterial {
  sharedIronRefCount += 1;
  if (sharedIronMat) return sharedIronMat;
  sharedIronMat = markSharedMaterial(
    new MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.56,
      metalness: 0.38,
      envMapIntensity: 0.52,
    }),
  );
  return sharedIronMat;
}

function releaseSharedIronMat(): void {
  if (sharedIronRefCount > 0) sharedIronRefCount -= 1;
  if (sharedIronRefCount === 0 && sharedIronMat) {
    sharedIronMat.dispose();
    sharedIronMat = null;
  }
}

function applySharedThemePalette(
  entry: SharedLanternArchThemeMaterials,
  nightFactor: number,
  snowStrength: number,
  rainStrength: number,
  weatherMode?: WorldWeatherMode,
): void {
  const night = clamp01(nightFactor);
  const snow = clamp01(snowStrength);
  const rain = clamp01(rainStrength);
  const weatherKey = weatherMode ?? "";

  if (
    Math.abs(night - entry.lastNight) < 0.003
    && Math.abs(snow - entry.lastSnow) < 0.003
    && Math.abs(rain - entry.lastRain) < 0.003
    && weatherKey === entry.lastWeatherKey
  ) {
    return;
  }
  entry.lastNight = night;
  entry.lastSnow = snow;
  entry.lastRain = rain;
  entry.lastWeatherKey = weatherKey;

  const { palette, blossomMat, leafMat, woodMat, stoneMat, snowDustMat, lanternGlassMat } = entry;
  const effectiveSnow = Math.max(snow, palette.baseSnowDust * (1 - rain * 0.7));
  const isSakuraWeather = weatherMode === "sakura" && snow < 0.1 && rain < 0.1;

  // 1. 꽃송이 팔레트: 맑음(연분홍/테마) → 눈(설화·서리 틴트) → 비(촉촉한 차분 톤) → 밤(달빛 조화)
  SCRATCH_A.setHex(isSakuraWeather ? 0xf9cddc : palette.blossomClearHex);
  if (effectiveSnow > 0.003) {
    SCRATCH_B.setHex(palette.blossomSnowHex);
    SCRATCH_A.lerp(SCRATCH_B, clamp01(effectiveSnow * 0.94));
  }
  if (rain > 0.003) {
    SCRATCH_B.setHex(palette.blossomRainHex);
    SCRATCH_A.lerp(SCRATCH_B, rain * 0.78);
  }
  if (night > 0.003) {
    SCRATCH_B.setHex(palette.blossomNightHex);
    if (effectiveSnow > 0.003) {
      SCRATCH_C.setHex(palette.blossomSnowNightHex);
      SCRATCH_B.lerp(SCRATCH_C, effectiveSnow);
    }
    SCRATCH_A.lerp(SCRATCH_B, night * 0.86);
  }
  blossomMat.color.copy(SCRATCH_A);
  blossomMat.roughness = 0.88 - rain * 0.14 + effectiveSnow * 0.04;

  // 2. 작은 잎사귀 팔레트
  SCRATCH_A.setHex(palette.leafClearHex);
  if (effectiveSnow > 0.003) {
    SCRATCH_B.setHex(palette.leafSnowHex);
    SCRATCH_A.lerp(SCRATCH_B, effectiveSnow * 0.92);
  }
  if (rain > 0.003) {
    SCRATCH_B.setHex(palette.leafRainHex);
    SCRATCH_A.lerp(SCRATCH_B, rain * 0.75);
  }
  if (night > 0.003) {
    SCRATCH_B.setHex(palette.leafNightHex);
    SCRATCH_A.lerp(SCRATCH_B, night * 0.84);
  }
  leafMat.color.copy(SCRATCH_A);

  // 3. 목재·석재 날씨 반응 (비: 젖은 광택, 눈: 서리 차분 톤, 밤: 달빛 감쇠)
  woodMat.color
    .copy(COL_WOOD_DAY)
    .lerp(COL_WOOD_SNOW, effectiveSnow * 0.36)
    .lerp(COL_WOOD_RAIN, rain * 0.35)
    .lerp(COL_WOOD_NIGHT, night * 0.56);
  woodMat.roughness = 0.86 - rain * 0.28 + effectiveSnow * 0.05;

  stoneMat.color
    .copy(COL_STONE_DAY)
    .lerp(COL_STONE_SNOW, effectiveSnow * 0.34)
    .lerp(COL_STONE_RAIN, rain * 0.28)
    .lerp(COL_STONE_NIGHT, night * 0.52);
  stoneMat.roughness = 0.90 - rain * 0.26 + effectiveSnow * 0.04;

  // 4. 상단 적설(횡보·주 가지·주춧돌·등불 갓): 눈 날씨·설원 테마에서만 은은히 발현
  const showSnow = effectiveSnow > 0.02;
  entry.showSnow = showSnow;
  if (showSnow) {
    snowDustMat.opacity = clamp01(effectiveSnow * 0.92);
    snowDustMat.color.copy(COL_SNOW_DAY).lerp(COL_SNOW_NIGHT, night * 0.82);
  }

  // 5. 3구 걸이 등불 온기: 낮 맑음은 은은한 한지색, 비·노을·밤엔 따뜻한 호박빛 점등 (과노출 금지)
  const nightGlow = smoothstep01((night - 0.14) / 0.68);
  const lanternWarmth = clamp01(rain * 0.58 + night * 1.0 + effectiveSnow * 0.14);
  lanternGlassMat.color.copy(COL_LANTERN_DAY).lerp(COL_LANTERN_WARM, lanternWarmth * 0.72);
  lanternGlassMat.emissiveIntensity = 0.14 + effectiveSnow * 0.08 + rain * 0.58 + night * 1.38;
  // 등불 아래 목재 아치·석재 주춧돌에 밤에만 은은한 호박빛 반사 온기 (낮·이른 노을 0)
  woodMat.emissiveIntensity = nightGlow * 0.22;
  stoneMat.emissiveIntensity = nightGlow * 0.12;
}

function acquireSharedThemeMaterials(theme: LanternArchTheme): SharedLanternArchThemeMaterials {
  const existing = sharedThemeMaterials.get(theme);
  if (existing) {
    existing.refCount += 1;
    return existing;
  }
  const palette = THEME_PALETTES[theme];
  const entry: SharedLanternArchThemeMaterials = {
    refCount: 1,
    palette,
    stoneMat: markSharedMaterial(
      new MeshStandardMaterial({
        color: 0xffffff,
        emissive: 0x2d1b0a,
        emissiveIntensity: 0,
        vertexColors: true,
        roughness: 0.90,
        metalness: 0.03,
        envMapIntensity: 0.42,
      }),
    ),
    woodMat: markSharedMaterial(
      new MeshStandardMaterial({
        color: 0xffffff,
        emissive: 0x3b240c,
        emissiveIntensity: 0,
        vertexColors: true,
        roughness: 0.86,
        metalness: 0.02,
        envMapIntensity: 0.36,
      }),
    ),
    blossomMat: markSharedMaterial(
      new MeshStandardMaterial({
        color: palette.blossomClearHex,
        vertexColors: true,
        roughness: 0.88,
        metalness: 0.0,
        envMapIntensity: 0.34,
        side: DoubleSide,
      }),
    ),
    leafMat: markSharedMaterial(
      new MeshStandardMaterial({
        color: palette.leafClearHex,
        vertexColors: true,
        roughness: 0.84,
        metalness: 0.0,
        envMapIntensity: 0.34,
        side: DoubleSide,
      }),
    ),
    lanternGlassMat: markSharedMaterial(
      new MeshStandardMaterial({
        color: 0xfff1cc,
        emissive: 0xffb23d,
        emissiveIntensity: 0.16,
        vertexColors: true,
        roughness: 0.32,
        metalness: 0.02,
        envMapIntensity: 0.38,
      }),
    ),
    snowDustMat: markSharedMaterial(
      new MeshStandardMaterial({
        color: 0xf0f6fc,
        vertexColors: true,
        roughness: 0.92,
        metalness: 0.0,
        envMapIntensity: 0.38,
        transparent: true,
        opacity: 0,
        depthWrite: true,
      }),
    ),
    lastNight: -1,
    lastSnow: -1,
    lastRain: -1,
    lastWeatherKey: "",
    showSnow: false,
  };
  applySharedThemePalette(entry, 0, 0, 0, "clear");
  sharedThemeMaterials.set(theme, entry);
  return entry;
}

function releaseSharedThemeMaterials(theme: LanternArchTheme): void {
  const entry = sharedThemeMaterials.get(theme);
  if (!entry) return;
  entry.refCount -= 1;
  if (entry.refCount <= 0) {
    entry.stoneMat.dispose();
    entry.woodMat.dispose();
    entry.blossomMat.dispose();
    entry.leafMat.dispose();
    entry.lanternGlassMat.dispose();
    entry.snowDustMat.dispose();
    sharedThemeMaterials.delete(theme);
  }
}

/** 아치 중심에서 양쪽 주춧돌까지의 거리(m). */
export const LANTERN_ARCH_FOOT_X = 1.12;

export function createProceduralLanternArch(
  options: ProceduralLanternArchOptions,
): ProceduralLanternArchHandle {
  const geos = acquireSharedLanternArchGeometries();
  const theme = options.theme;
  const themeMats = acquireSharedThemeMaterials(theme);
  const ironMat = acquireSharedIronMat();
  const { stoneMat, woodMat, blossomMat, leafMat, lanternGlassMat, snowDustMat } = themeMats;
  const phaseSeed = options.phaseSeed ?? 0;

  const groundGlowMat = markSharedMaterial(
    new MeshBasicMaterial({
      color: 0xffc066,
      map: geos.groundGlowTex,
      transparent: true,
      opacity: 0,
      blending: AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    }),
  );

  const root = new Group();
  root.name = "procedural-lantern-arch";

  const stoneMesh = new Mesh(geos.stoneGeo, stoneMat);
  stoneMesh.castShadow = true;
  stoneMesh.receiveShadow = true;
  root.add(stoneMesh);

  const woodMesh = new Mesh(geos.woodGeo, woodMat);
  woodMesh.castShadow = true;
  woodMesh.receiveShadow = true;
  root.add(woodMesh);

  const ironMesh = new Mesh(geos.ironGeo, ironMat);
  ironMesh.castShadow = true;
  ironMesh.receiveShadow = true;
  root.add(ironMesh);

  const blossomMesh = new Mesh(geos.blossomGeo, blossomMat);
  blossomMesh.castShadow = true;
  blossomMesh.receiveShadow = true;
  root.add(blossomMesh);

  const leafMesh = new Mesh(geos.leafGeo, leafMat);
  leafMesh.castShadow = false;
  leafMesh.receiveShadow = true;
  root.add(leafMesh);

  const snowDustMesh = new Mesh(geos.snowDustGeo, snowDustMat);
  snowDustMesh.castShadow = false;
  snowDustMesh.receiveShadow = true;
  snowDustMesh.visible = false;
  root.add(snowDustMesh);

  const groundGlowMesh = new Mesh(geos.groundGlowGeo, groundGlowMat);
  groundGlowMesh.position.y = 0.066;
  groundGlowMesh.castShadow = false;
  groundGlowMesh.receiveShadow = false;
  groundGlowMesh.renderOrder = 2;
  groundGlowMesh.visible = false;
  root.add(groundGlowMesh);

  // 3구 걸이 등불 피벗 (하단 횡보 곡선 위에 정확히 부착)
  const lanternMounts: readonly { readonly x: number; readonly y: number; readonly center: boolean }[] = [
    { x: -0.68, y: 2.395, center: false },
    { x: 0.0, y: 2.475, center: true },
    { x: 0.68, y: 2.395, center: false },
  ];

  const lanternPivots: Group[] = [];
  const lanternSnowMeshes: Mesh[] = [];
  for (let i = 0; i < lanternMounts.length; i += 1) {
    const m = lanternMounts[i]!;
    const pivot = new Group();
    pivot.position.set(m.x, m.y, 0);
    pivot.userData[PROP_BATCH_MOVING] = true;

    const frame = new Mesh(
      m.center ? geos.lanternFrameCenterGeo : geos.lanternFrameOuterGeo,
      ironMat,
    );
    frame.castShadow = true;
    frame.receiveShadow = true;
    pivot.add(frame);

    const glass = new Mesh(
      m.center ? geos.lanternGlassCenterGeo : geos.lanternGlassOuterGeo,
      lanternGlassMat,
    );
    glass.castShadow = false;
    glass.receiveShadow = false;
    pivot.add(glass);

    const snowCap = new Mesh(
      m.center ? geos.lanternSnowCenterGeo : geos.lanternSnowOuterGeo,
      snowDustMat,
    );
    snowCap.castShadow = false;
    snowCap.receiveShadow = true;
    snowCap.visible = false;
    pivot.add(snowCap);

    root.add(pivot);
    lanternPivots.push(pivot);
    lanternSnowMeshes.push(snowCap);
  }

  let lastAppliedSnow = !themeMats.showSnow;
  let disposed = false;

  const syncSnowVisibility = (): void => {
    const showSnow = themeMats.showSnow;
    if (showSnow === lastAppliedSnow) return;
    lastAppliedSnow = showSnow;
    snowDustMesh.visible = showSnow;
    for (let i = 0; i < lanternSnowMeshes.length; i += 1) {
      lanternSnowMeshes[i]!.visible = showSnow;
    }
  };
  syncSnowVisibility();

  return {
    root,
    update(elapsed, nightFactor, snowStrength, rainStrength, weatherMode) {
      if (disposed) return;
      applySharedThemePalette(themeMats, nightFactor, snowStrength, rainStrength, weatherMode);
      syncSnowVisibility();
      // 야간 아치 하부 은은한 호박빛 바닥 라이트 풀 (노을 후반~밤 자연 점등, 낮 완전 비노출)
      const nightGlow = smoothstep01((clamp01(nightFactor) - 0.14) / 0.68);
      const showGroundGlow = nightGlow > 0.02 && geos.groundGlowTex !== null;
      groundGlowMesh.visible = showGroundGlow;
      if (showGroundGlow) {
        groundGlowMat.opacity = Math.min(0.36, nightGlow * (0.34 + Math.sin(elapsed * 2.6 + phaseSeed) * 0.012));
      } else {
        groundGlowMat.opacity = 0;
      }
      // 바람·비·눈에 따라 3구 등불이 미세하게 흔들리는 생활감 (과장 없음)
      const windAmp = 0.022 + rainStrength * 0.018 + snowStrength * 0.008;
      for (let i = 0; i < lanternPivots.length; i += 1) {
        const pivot = lanternPivots[i]!;
        const ph = phaseSeed + i * 1.37;
        pivot.rotation.z = Math.sin(elapsed * 1.45 + ph) * windAmp;
        pivot.rotation.x = Math.cos(elapsed * 1.12 + ph * 0.8) * (windAmp * 0.55);
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      groundGlowMat.dispose();
      releaseSharedThemeMaterials(theme);
      releaseSharedIronMat();
      releaseSharedLanternArchGeometries();
    },
  };
}
