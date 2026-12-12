/**
 * The World — 회화풍 자연물 소품(이끼 바위·전경 들꽃) 및 천 소품(마을 깃발·시장 천막)
 * 경량 곡면 지오메트리·공유 셰이더 빌더.
 *
 * 삼각형·드로콜 예산 준수:
 * - mossy-boulder: ≤ 700 tris (실제 576 tris, 단일 병합 버텍스 컬러 메시, +0 draw call)
 * - wildflower-cluster: ≤ 650 tris (실제 597 tris, 단일 병합 버텍스 컬러 메시, +0 draw call)
 * - village flag cloth (`bannerInstGeo`): ≤ 72 tris (실제 48 tris, 단일 InstancedMesh, +0 draw call)
 * - market awning (`district-tier1-b` RoofTint): ≤ 400 tris (실제 216 tris, +0 draw call)
 * - 깃발·시장 천막 모두 동일 `the-world-painterly-cloth-v1` WebGL 프로그램 공유.
 */

import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Matrix4,
  SphereGeometry,
  Vector3,
  type MeshStandardMaterial,
  type RingGeometry,
} from "three";

interface MeshBuilderData {
  readonly positions: number[];
  readonly normals: number[];
  readonly colors: number[];
  readonly sways: number[];
  readonly indices: number[];
}

function createMeshBuilderData(): MeshBuilderData {
  return {
    positions: [],
    normals: [],
    colors: [],
    sways: [],
    indices: [],
  };
}

function finalizeOrganicGeometry(data: MeshBuilderData): BufferGeometry {
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(data.positions), 3));
  geo.setAttribute("normal", new BufferAttribute(new Float32Array(data.normals), 3));
  geo.setAttribute("color", new BufferAttribute(new Float32Array(data.colors), 3));
  geo.setAttribute("aSway", new BufferAttribute(new Float32Array(data.sways), 1));
  geo.setIndex(data.indices);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

const TMP_COL_A = new Color();
const TMP_COL_B = new Color();
const TMP_COL_C = new Color();
const TMP_COL_MIX = new Color();

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * 부드러운 유기적 돌·이끼 덩어리(연속 정점 법선·수채화 버텍스 컬러 그라데이션)를 빌더에 추가한다.
 */
function appendOrganicBoulderBlob(
  target: MeshBuilderData,
  opts: {
    readonly cx: number;
    readonly cy: number;
    readonly cz: number;
    readonly rx: number;
    readonly ry: number;
    readonly rz: number;
    readonly widthSegs: number;
    readonly heightSegs: number;
    readonly seed: number;
    readonly flattenBottom: number;
    readonly baseHex: number;
    readonly midHex: number;
    readonly topHex: number;
    readonly mossBlendHex?: number;
    readonly mossBlendStrength?: number;
  },
): void {
  const sphere = new SphereGeometry(1, opts.widthSegs, opts.heightSegs);
  const posAttr = sphere.getAttribute("position");
  const idxAttr = sphere.getIndex();
  if (!posAttr || !idxAttr) {
    sphere.dispose();
    return;
  }

  const s = opts.seed;
  for (let i = 0; i < posAttr.count; i += 1) {
    const ux = posAttr.getX(i);
    const uy = posAttr.getY(i);
    const uz = posAttr.getZ(i);

    // 저주파 다중 조화파로 둥글고 자연스러운 강돌·이끼 바위 실루엣 형성(날카로운 능선 없음)
    const w1 = 0.085 * Math.sin(ux * 2.7 + s) * Math.cos(uz * 2.4 - s * 0.7);
    const w2 = 0.055 * Math.cos(uy * 3.1 + ux * 1.9 + s * 1.3);
    const w3 = 0.035 * Math.sin((ux - uz) * 3.6 + uy * 2.2 - s * 0.5);
    const radial = 1.0 + w1 + w2 + w3;

    // 아랫면은 지면에 자연스럽게 안착하도록 부드럽게 납작화
    let yShaped = uy;
    if (yShaped < 0) {
      yShaped = yShaped * (1.0 - opts.flattenBottom * Math.min(1, -yShaped * 1.15));
    }
    // 윗부분을 살짝 비대칭으로 기울여 손으로 빚은 동화풍 실루엣 생성
    const shoulder = 1.0 - 0.08 * Math.max(0, yShaped);

    const px = opts.cx + ux * opts.rx * radial * shoulder;
    const py = Math.max(0.0, opts.cy + yShaped * opts.ry * radial);
    const pz = opts.cz + uz * opts.rz * radial * shoulder;
    posAttr.setXYZ(i, px, py, pz);
  }
  posAttr.needsUpdate = true;
  sphere.computeVertexNormals();
  const normAttr = sphere.getAttribute("normal");

  TMP_COL_A.setHex(opts.baseHex);
  TMP_COL_B.setHex(opts.midHex);
  TMP_COL_C.setHex(opts.topHex);
  const mossCol = opts.mossBlendHex !== undefined ? new Color(opts.mossBlendHex) : null;
  const mossStrength = opts.mossBlendStrength ?? 0;

  const baseVertex = target.positions.length / 3;
  for (let i = 0; i < posAttr.count; i += 1) {
    const px = posAttr.getX(i);
    const py = posAttr.getY(i);
    const pz = posAttr.getZ(i);
    const nx = normAttr.getX(i);
    const ny = normAttr.getY(i);
    const nz = normAttr.getZ(i);

    target.positions.push(px, py, pz);
    // 법선을 약간 위쪽으로 완화해 둥근 회화풍 음영 유지
    const bn = new Vector3(nx, ny + 0.12, nz).normalize();
    target.normals.push(bn.x, bn.y, bn.z);

    // 높이·법선 기반 수채화 그라데이션 + 접지 AO
    const hNorm = clamp01((py - (opts.cy - opts.ry * 0.85)) / Math.max(0.15, opts.ry * 1.75));
    const upMask = smoothstep(-0.25, 0.82, ny);
    const groundAo = smoothstep(0.0, 0.24, py);
    const gradT = clamp01(hNorm * 0.62 + upMask * 0.38);

    if (gradT < 0.5) {
      TMP_COL_MIX.copy(TMP_COL_A).lerp(TMP_COL_B, gradT * 2.0);
    } else {
      TMP_COL_MIX.copy(TMP_COL_B).lerp(TMP_COL_C, (gradT - 0.5) * 2.0);
    }

    if (mossCol && mossStrength > 0) {
      const patch = 0.5 + 0.5 * Math.sin(px * 3.1 + pz * 2.7 + s);
      const blend = smoothstep(0.38, 0.86, ny) * smoothstep(0.32, 0.78, hNorm) * (0.45 + 0.55 * patch) * mossStrength;
      TMP_COL_MIX.lerp(mossCol, clamp01(blend));
    }

    const aoScale = 0.76 + 0.24 * groundAo;
    target.colors.push(TMP_COL_MIX.r * aoScale, TMP_COL_MIX.g * aoScale, TMP_COL_MIX.b * aoScale);
    target.sways.push(0);
  }

  for (let i = 0; i < idxAttr.count; i += 1) {
    target.indices.push(baseVertex + idxAttr.getX(i));
  }
  sphere.dispose();
}

/**
 * 부드럽게 휘어진 잎·고사리 잎사귀 리본(3단 곡면 = 6 tris)을 빌더에 추가한다.
 */
function appendArchedLeafBlade(
  target: MeshBuilderData,
  opts: {
    readonly ox: number;
    readonly oy: number;
    readonly oz: number;
    readonly yaw: number;
    readonly length: number;
    readonly width: number;
    readonly archHeight: number;
    readonly droop: number;
    readonly baseHex: number;
    readonly tipHex: number;
    readonly swayScale: number;
    readonly segs?: number;
  },
): void {
  const segs = opts.segs ?? 2;
  const cosY = Math.cos(opts.yaw);
  const sinY = Math.sin(opts.yaw);
  const perpX = -sinY;
  const perpZ = cosY;

  TMP_COL_A.setHex(opts.baseHex);
  TMP_COL_B.setHex(opts.tipHex);

  const baseVertex = target.positions.length / 3;
  for (let s = 0; s <= segs; s += 1) {
    const t = s / segs;
    const along = t * opts.length;
    const h = Math.sin(t * Math.PI * 0.78) * opts.archHeight - t * t * opts.droop;
    const halfW = opts.width * 0.5 * (t < 0.35 ? 0.55 + (t / 0.35) * 0.45 : Math.max(0.05, 1.0 - ((t - 0.35) / 0.65) * 0.92));

    const cx = opts.ox + cosY * along;
    const cy = Math.max(0.01, opts.oy + h);
    const cz = opts.oz + sinY * along;

    TMP_COL_MIX.copy(TMP_COL_A).lerp(TMP_COL_B, t);
    const sway = t * t * opts.swayScale;

    // 잎 중앙이 살짝 오목·위로 향한 부드러운 회화 법선
    const nBaseX = cosY * (0.28 * t);
    const nBaseZ = sinY * (0.28 * t);
    const leftN = new Vector3(nBaseX - perpX * 0.24, 0.92, nBaseZ - perpZ * 0.24).normalize();
    const rightN = new Vector3(nBaseX + perpX * 0.24, 0.92, nBaseZ + perpZ * 0.24).normalize();

    target.positions.push(cx - perpX * halfW, cy, cz - perpZ * halfW);
    target.normals.push(leftN.x, leftN.y, leftN.z);
    target.colors.push(TMP_COL_MIX.r, TMP_COL_MIX.g, TMP_COL_MIX.b);
    target.sways.push(sway);

    target.positions.push(cx + perpX * halfW, cy, cz + perpZ * halfW);
    target.normals.push(rightN.x, rightN.y, rightN.z);
    target.colors.push(TMP_COL_MIX.r, TMP_COL_MIX.g, TMP_COL_MIX.b);
    target.sways.push(sway);
  }

  for (let s = 0; s < segs; s += 1) {
    const r0 = baseVertex + s * 2;
    const r1 = r0 + 2;
    target.indices.push(r0, r1, r0 + 1, r0 + 1, r1, r1 + 1);
  }
}

/**
 * V2 — 회화풍 부드러운 곡면 이끼 바위 군집 (`mossy-boulder.glb` 대체 지오메트리).
 *
 * 원본 바운딩(`x ∈ [-1.07, 1.07]`, `y ∈ [0, 1.20]`, `z ∈ [-0.73, 0.73]`) 안에
 * 별빛 연못 강돌과 질감·실루엣이 어우러지는 둥근 바위 3덩이 + 부드러운 이끼 쿠션 2개를 구성한다.
 * 삼각형 수: 224 + 144 + 64 + 80 + 64 = 576 tris (예산 ≤ 700 tris).
 */
export function buildSmoothMossyBoulderGeometry(): BufferGeometry {
  const data = createMeshBuilderData();

    // 1. 주 이끼 바위 (둥근 강돌 실루엣, 따뜻한 회갈-연회 수채화 톤 — 연못 돌과 조화)
  appendOrganicBoulderBlob(data, {
    cx: -0.18,
    cy: 0.36,
    cz: -0.02,
    rx: 0.84,
    ry: 0.58,
    rz: 0.64,
    widthSegs: 14,
    heightSegs: 9,
    seed: 1.4,
    flattenBottom: 0.42,
    baseHex: 0x626664,
    midHex: 0x8a8c84,
    topHex: 0xa6a59a,
    mossBlendHex: 0x6c8856,
    mossBlendStrength: 0.34,
  });

  // 2. 옆에 기대앉은 보조 바위 (약간 차분한 쿨그레이 톤으로 명도 층위 형성)
  appendOrganicBoulderBlob(data, {
    cx: 0.56,
    cy: 0.24,
    cz: 0.18,
    rx: 0.48,
    ry: 0.36,
    rz: 0.42,
    widthSegs: 12,
    heightSegs: 7,
    seed: 3.7,
    flattenBottom: 0.45,
    baseHex: 0x54595a,
    midHex: 0x767b78,
    topHex: 0x93958d,
    mossBlendHex: 0x648050,
    mossBlendStrength: 0.28,
  });

  // 3. 전경 낮은 둥근 조약돌 (실루엣 자연스러운 단차)
  appendOrganicBoulderBlob(data, {
    cx: -0.66,
    cy: 0.12,
    cz: 0.36,
    rx: 0.30,
    ry: 0.20,
    rz: 0.25,
    widthSegs: 8,
    heightSegs: 5,
    seed: 5.9,
    flattenBottom: 0.48,
    baseHex: 0x5d615e,
    midHex: 0x80837b,
    topHex: 0x9b9b91,
    mossBlendHex: 0x6c8856,
    mossBlendStrength: 0.2,
  });

  // 4. 주 바위 상단 부드러운 이끼 쿠션 (과한 형광 녹색 없이 차분한 세이지-올리브)
  appendOrganicBoulderBlob(data, {
    cx: -0.14,
    cy: 0.85,
    cz: -0.05,
    rx: 0.48,
    ry: 0.18,
    rz: 0.37,
    widthSegs: 10,
    heightSegs: 5,
    seed: 2.2,
    flattenBottom: 0.58,
    baseHex: 0x4b653d,
    midHex: 0x67854f,
    topHex: 0x819e62,
  });

  // 5. 보조 바위 어깨 이끼 쿠션
  appendOrganicBoulderBlob(data, {
    cx: 0.50,
    cy: 0.52,
    cz: 0.14,
    rx: 0.28,
    ry: 0.12,
    rz: 0.24,
    widthSegs: 8,
    heightSegs: 5,
    seed: 4.8,
    flattenBottom: 0.58,
    baseHex: 0x49613c,
    midHex: 0x64814d,
    topHex: 0x7c995f,
  });

  return finalizeOrganicGeometry(data);
}

/**
 * 부드럽게 휘어진 들꽃 줄기(3각 단면 × 3단 = 18 tris)와 상단 끝 좌표·접선 방향을 생성한다.
 */
function appendCurvedFlowerStem(
  target: MeshBuilderData,
  opts: {
    readonly bx: number;
    readonly bz: number;
    readonly height: number;
    readonly leanAngle: number;
    readonly leanDist: number;
    readonly radiusBase: number;
    readonly radiusTop: number;
    readonly baseHex: number;
    readonly topHex: number;
  },
): { readonly tipX: number; readonly tipY: number; readonly tipZ: number; readonly tiltX: number; readonly tiltZ: number } {
  const segs = 3;
  const sides = 3;
  const cosA = Math.cos(opts.leanAngle);
  const sinA = Math.sin(opts.leanAngle);

  TMP_COL_A.setHex(opts.baseHex);
  TMP_COL_B.setHex(opts.topHex);

  const baseVertex = target.positions.length / 3;
  let tipX = opts.bx;
  let tipY = opts.height;
  let tipZ = opts.bz;

  for (let s = 0; s <= segs; s += 1) {
    const t = s / segs;
    // 부드러운 포물선 아치형 줄기 곡률
    const bend = t * t * opts.leanDist;
    const cx = opts.bx + cosA * bend;
    const cy = t * opts.height;
    const cz = opts.bz + sinA * bend;
    const r = opts.radiusBase + (opts.radiusTop - opts.radiusBase) * t;
    const sway = smoothstep(0.08, 1.0, t);

    if (s === segs) {
      tipX = cx;
      tipY = cy;
      tipZ = cz;
    }

    TMP_COL_MIX.copy(TMP_COL_A).lerp(TMP_COL_B, t);
    for (let k = 0; k < sides; k += 1) {
      const a = (k / sides) * Math.PI * 2 + opts.leanAngle;
      const nx = Math.cos(a);
      const nz = Math.sin(a);
      target.positions.push(cx + nx * r, cy, cz + nz * r);
      const softN = new Vector3(nx, 0.35, nz).normalize();
      target.normals.push(softN.x, softN.y, softN.z);
      target.colors.push(TMP_COL_MIX.r, TMP_COL_MIX.g, TMP_COL_MIX.b);
      target.sways.push(sway);
    }
  }

  for (let s = 0; s < segs; s += 1) {
    const r0 = baseVertex + s * sides;
    const r1 = r0 + sides;
    for (let k = 0; k < sides; k += 1) {
      const kn = (k + 1) % sides;
      target.indices.push(r0 + k, r1 + k, r0 + kn, r0 + kn, r1 + k, r1 + kn);
    }
  }

  const tiltMag = Math.min(0.42, (opts.leanDist / Math.max(0.18, opts.height)) * 0.95);
  return {
    tipX,
    tipY,
    tipZ,
    tiltX: cosA * tiltMag,
    tiltZ: sinA * tiltMag,
  };
}

/**
 * 5장의 둥근 컵형 꽃잎 + 부드러운 중앙 꽃술 돔 + 하단 녹색 꽃받침으로 구성된 회화풍 들꽃 송이(40 tris)를 추가한다.
 */
function appendPainterlyBlossom(
  target: MeshBuilderData,
  opts: {
    readonly cx: number;
    readonly cy: number;
    readonly cz: number;
    readonly radius: number;
    readonly tiltX: number;
    readonly tiltZ: number;
    readonly rotY: number;
    readonly petalInnerHex: number;
    readonly petalOuterHex: number;
    readonly centerHex: number;
    readonly calyxHex: number;
    readonly sway: number;
  },
): void {
  // 줄기 끝 기울기를 반영한 꽃송이 로컬 기저
  const up = new Vector3(opts.tiltX, 1.0, opts.tiltZ).normalize();
  const ref = Math.abs(up.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 0, 1);
  const right = new Vector3().crossVectors(up, ref).normalize();
  const fwd = new Vector3().crossVectors(right, up).normalize();

  const toPos = (lx: number, ly: number, lz: number): Vector3 =>
    new Vector3(
      opts.cx + right.x * lx + up.x * ly + fwd.x * lz,
      opts.cy + right.y * lx + up.y * ly + fwd.y * lz,
      opts.cz + right.z * lx + up.z * ly + fwd.z * lz,
    );

  const toNorm = (nx: number, ny: number, nz: number): Vector3 =>
    new Vector3(
      right.x * nx + up.x * ny + fwd.x * nz,
      right.y * nx + up.y * ny + fwd.y * nz,
      right.z * nx + up.z * ny + fwd.z * nz,
    ).normalize();

  const pushVert = (p: Vector3, n: Vector3, col: Color): number => {
    const idx = target.positions.length / 3;
    target.positions.push(p.x, p.y, p.z);
    target.normals.push(n.x, n.y, n.z);
    target.colors.push(col.r, col.g, col.b);
    target.sways.push(opts.sway);
    return idx;
  };

  // 1. 5장 둥근 컵형 꽃잎 (각 꽃잎 5정점·4삼각형 = 20 tris)
  TMP_COL_A.setHex(opts.petalInnerHex);
  TMP_COL_B.setHex(opts.petalOuterHex);
  const midCol = TMP_COL_A.clone().lerp(TMP_COL_B, 0.55);

  const r = opts.radius;
  const petalCount = 5;
  for (let p = 0; p < petalCount; p += 1) {
    const a = opts.rotY + (p / petalCount) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const px = -sa;
    const pz = ca;

    const rBase = r * 0.15;
    const rMid = r * 0.68;
    const rTip = r * 0.96;
    const halfW = r * 0.56;
    const cupMidY = r * 0.26;
    const cupTipY = r * 0.22;

    const vBase = pushVert(
      toPos(ca * rBase, r * 0.04, sa * rBase),
      toNorm(ca * 0.18, 0.98, sa * 0.18),
      TMP_COL_A,
    );
    const vMidL = pushVert(
      toPos(ca * rMid - px * halfW, cupMidY, sa * rMid - pz * halfW),
      toNorm(ca * 0.32 - px * 0.22, 0.90, sa * 0.32 - pz * 0.22),
      midCol,
    );
    const vMidC = pushVert(
      toPos(ca * rMid, cupMidY + r * 0.06, sa * rMid),
      toNorm(ca * 0.22, 0.97, sa * 0.22),
      midCol,
    );
    const vMidR = pushVert(
      toPos(ca * rMid + px * halfW, cupMidY, sa * rMid + pz * halfW),
      toNorm(ca * 0.32 + px * 0.22, 0.90, sa * 0.32 + pz * 0.22),
      midCol,
    );
    const vTip = pushVert(
      toPos(ca * rTip, cupTipY, sa * rTip),
      toNorm(ca * 0.46, 0.88, sa * 0.46),
      TMP_COL_B,
    );

    target.indices.push(
      vBase, vMidC, vMidL,
      vBase, vMidR, vMidC,
      vMidL, vMidC, vTip,
      vMidC, vMidR, vTip,
    );
  }

  // 2. 부드러운 둥근 꽃술 돔 (12 tris: 6각 2단 볼록 캡)
  TMP_COL_C.setHex(opts.centerHex);
  const centerTopCol = TMP_COL_C.clone().lerp(new Color(0xfff7dc), 0.26);
  const cSides = 6;
  const cRad = r * 0.30;
  const cTop = pushVert(toPos(0, r * 0.30, 0), toNorm(0, 1, 0), centerTopCol);
  const cMidRing: number[] = [];
  const cBaseRing: number[] = [];
  for (let i = 0; i < cSides; i += 1) {
    const a = opts.rotY + (i / cSides) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    cMidRing.push(pushVert(toPos(ca * cRad * 0.72, r * 0.22, sa * cRad * 0.72), toNorm(ca * 0.45, 0.89, sa * 0.45), centerTopCol));
    cBaseRing.push(pushVert(toPos(ca * cRad, r * 0.08, sa * cRad), toNorm(ca * 0.72, 0.69, sa * 0.72), TMP_COL_C));
  }
  for (let i = 0; i < cSides; i += 1) {
    const next = (i + 1) % cSides;
    target.indices.push(cTop, cMidRing[next]!, cMidRing[i]!);
    target.indices.push(cMidRing[i]!, cMidRing[next]!, cBaseRing[i]!);
    target.indices.push(cMidRing[next]!, cBaseRing[next]!, cBaseRing[i]!);
  }

  // 3. 하단 부드러운 녹색 꽃받침 컵 (5 tris — 눈높이 커스터마이저 시점 완성도 확보)
  const calyxCol = new Color(opts.calyxHex);
  const calyxBottom = pushVert(toPos(0, -r * 0.20, 0), toNorm(0, -0.6, 0), calyxCol);
  const calyxRing: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    const a = opts.rotY + ((i + 0.5) / 5) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    calyxRing.push(pushVert(toPos(ca * r * 0.34, r * 0.03, sa * r * 0.34), toNorm(ca * 0.75, 0.25, sa * 0.75), calyxCol));
  }
  for (let i = 0; i < 5; i += 1) {
    const next = (i + 1) % 5;
    target.indices.push(calyxBottom, calyxRing[next]!, calyxRing[i]!);
  }
}

/**
 * V2 — 회화풍 부드러운 전경 들꽃 군락 (`wildflower-cluster.glb` 대체 지오메트리).
 *
 * 원본 바운딩(`x ∈ [-0.29, 0.29]`, `y ∈ [0, 0.55]`, `z ∈ [-0.27, 0.27]`) 안에서
 * 직선 막대·20면체 꽃봉오리를 휘어진 줄기 9개 + 기저 풀잎 12장 + 5잎 컵형 꽃송이 9개로 교체한다.
 * 삼각형 수: 9×18(줄기 162) + 12×4(잎 48) + 9×43(꽃송이 387) = 597 tris (예산 ≤ 650 tris).
 */
export function buildSmoothWildflowerClusterGeometry(): BufferGeometry {
  const data = createMeshBuilderData();

  const blossomPalettes = [
    // 따뜻한 크림 아이보리 들꽃
    { inner: 0xfbf5e2, outer: 0xebe1c4, center: 0xdca944 },
    // 은은한 파스텔 라벤더 들꽃
    { inner: 0xe3d8f6, outer: 0xb19bd6, center: 0xdcb252 },
    // 부드러운 버터컵 옐로 들꽃
    { inner: 0xfdf1be, outer: 0xeac860, center: 0xca8b34 },
  ] as const;

  // 9송이 자연스러운 높이·방위 분포 (중앙 키 큰 꽃 + 외곽 부드럽게 퍼지는 꽃)
  const stemSpecs: readonly {
    readonly bx: number;
    readonly bz: number;
    readonly height: number;
    readonly leanAngle: number;
    readonly leanDist: number;
    readonly radius: number;
    readonly paletteIdx: number;
  }[] = [
    { bx: 0.01, bz: 0.01, height: 0.52, leanAngle: 0.4, leanDist: 0.055, radius: 0.074, paletteIdx: 1 },
    { bx: -0.07, bz: -0.04, height: 0.47, leanAngle: 2.5, leanDist: 0.095, radius: 0.070, paletteIdx: 0 },
    { bx: 0.08, bz: -0.05, height: 0.45, leanAngle: -0.65, leanDist: 0.090, radius: 0.068, paletteIdx: 2 },
    { bx: -0.05, bz: 0.08, height: 0.42, leanAngle: 1.95, leanDist: 0.105, radius: 0.066, paletteIdx: 1 },
    { bx: 0.06, bz: 0.07, height: 0.40, leanAngle: 0.85, leanDist: 0.100, radius: 0.068, paletteIdx: 0 },
    { bx: -0.12, bz: 0.02, height: 0.36, leanAngle: 3.0, leanDist: 0.110, radius: 0.062, paletteIdx: 2 },
    { bx: 0.12, bz: 0.02, height: 0.35, leanAngle: 0.15, leanDist: 0.105, radius: 0.062, paletteIdx: 1 },
    { bx: 0.0, bz: -0.11, height: 0.34, leanAngle: -1.6, leanDist: 0.095, radius: 0.060, paletteIdx: 0 },
    { bx: 0.02, bz: 0.11, height: 0.31, leanAngle: 1.35, leanDist: 0.095, radius: 0.058, paletteIdx: 2 },
  ];

  for (let i = 0; i < stemSpecs.length; i += 1) {
    const sp = stemSpecs[i]!;
    const tip = appendCurvedFlowerStem(data, {
      bx: sp.bx,
      bz: sp.bz,
      height: sp.height,
      leanAngle: sp.leanAngle,
      leanDist: sp.leanDist,
      radiusBase: 0.0115,
      radiusTop: 0.0072,
      baseHex: 0x4b703d,
      topHex: 0x6f9859,
    });
    const pal = blossomPalettes[sp.paletteIdx]!;
    appendPainterlyBlossom(data, {
      cx: tip.tipX,
      cy: tip.tipY,
      cz: tip.tipZ,
      radius: sp.radius,
      tiltX: tip.tiltX,
      tiltZ: tip.tiltZ,
      rotY: sp.leanAngle + i * 0.72,
      petalInnerHex: pal.inner,
      petalOuterHex: pal.outer,
      centerHex: pal.center,
      calyxHex: 0x5c8048,
      sway: 1.0,
    });
  }

  // 12장의 부드러운 기저 초원 잎 (2단 곡면 × 12 = 48 tris) — 잔디 색조와 자연스럽게 어우러지는 완만한 잎
  for (let i = 0; i < 12; i += 1) {
    const yaw = (i / 12) * Math.PI * 2 + (i % 2) * 0.18;
    const radOff = 0.025 + (i % 3) * 0.028;
    appendArchedLeafBlade(data, {
      ox: Math.cos(yaw) * radOff,
      oy: 0.0,
      oz: Math.sin(yaw) * radOff,
      yaw,
      length: 0.125 + (i % 3) * 0.025,
      width: 0.058 + (i % 2) * 0.012,
      archHeight: 0.085 + (i % 3) * 0.018,
      droop: 0.022,
      baseHex: 0x5c8b48,
      tipHex: 0x86b668,
      swayScale: 0.36,
      segs: 2,
    });
  }

  return finalizeOrganicGeometry(data);
}

/**
 * 완만하게 휘어진 회화풍 고사리 잎사귀(3열 4단 + 끝단 뾰족 마감 = 18 tris).
 * 잎맥 중앙을 살짝 오목하게 굽히고 법선을 부드럽게 상향 보정해 flat-shaded 삼각 조각 느낌을 없앤다.
 */
function appendPainterlyFernFrond(
  target: MeshBuilderData,
  opts: {
    readonly ox: number;
    readonly oy: number;
    readonly oz: number;
    readonly yaw: number;
    readonly length: number;
    readonly width: number;
    readonly archHeight: number;
    readonly droop: number;
    readonly curlZ: number;
    readonly baseHex: number;
    readonly midHex: number;
    readonly tipHex: number;
    readonly swayTip: number;
  },
): void {
  const segs = 4;
  const cosY = Math.cos(opts.yaw);
  const sinY = Math.sin(opts.yaw);
  const perpX = -sinY;
  const perpZ = cosY;

  TMP_COL_A.setHex(opts.baseHex);
  TMP_COL_B.setHex(opts.midHex);
  TMP_COL_C.setHex(opts.tipHex);

  const rowStarts: number[] = [];
  for (let s = 0; s < segs; s += 1) {
    const t = s / segs;
    const along = t * opts.length;
    // 부드러운 포물선 아치 + 끝단 완만한 처짐 + 미세한 횡방향 휘어짐
    const h = Math.sin(t * Math.PI * 0.72) * opts.archHeight - t * t * opts.droop;
    const sideBend = t * t * opts.curlZ;
    // 고사리 잎 특유의 가느다란 피침형 폭 분포(밑동 좁고 35% 지점에서 완만히 넓어졌다 끝단으로 가늘게 수렴)
    const env = t < 0.34
      ? 0.34 + (t / 0.34) * 0.66
      : Math.max(0.18, Math.pow(1.0 - (t - 0.34) / 0.66, 0.85));
    const halfW = opts.width * 0.5 * env;
    const cupLift = halfW * 0.24;

    const cx = opts.ox + cosY * along + perpX * sideBend;
    const cy = Math.max(0.015, opts.oy + h);
    const cz = opts.oz + sinY * along + perpZ * sideBend;

    if (t < 0.55) {
      TMP_COL_MIX.copy(TMP_COL_A).lerp(TMP_COL_B, t / 0.55);
    } else {
      TMP_COL_MIX.copy(TMP_COL_B).lerp(TMP_COL_C, (t - 0.55) / 0.45);
    }
    const sway = 0.08 + smoothstep(0.05, 1.0, t) * (opts.swayTip - 0.08);

    const nOutX = cosY * (0.22 * t);
    const nOutZ = sinY * (0.22 * t);
    const nLeft = new Vector3(nOutX - perpX * 0.28, 0.92, nOutZ - perpZ * 0.28).normalize();
    const nMid = new Vector3(nOutX, 0.98, nOutZ).normalize();
    const nRight = new Vector3(nOutX + perpX * 0.28, 0.92, nOutZ + perpZ * 0.28).normalize();

    const rowIdx = target.positions.length / 3;
    rowStarts.push(rowIdx);

    // 좌측 가장자리
    target.positions.push(cx - perpX * halfW, cy + cupLift, cz - perpZ * halfW);
    target.normals.push(nLeft.x, nLeft.y, nLeft.z);
    target.colors.push(TMP_COL_MIX.r, TMP_COL_MIX.g, TMP_COL_MIX.b);
    target.sways.push(sway);

    // 중앙 잎맥 (약간 깊고 은은한 명암)
    target.positions.push(cx, cy, cz);
    target.normals.push(nMid.x, nMid.y, nMid.z);
    target.colors.push(TMP_COL_MIX.r * 0.93, TMP_COL_MIX.g * 0.95, TMP_COL_MIX.b * 0.93);
    target.sways.push(sway);

    // 우측 가장자리
    target.positions.push(cx + perpX * halfW, cy + cupLift, cz + perpZ * halfW);
    target.normals.push(nRight.x, nRight.y, nRight.z);
    target.colors.push(TMP_COL_MIX.r, TMP_COL_MIX.g, TMP_COL_MIX.b);
    target.sways.push(sway);
  }

  // 끝단 뾰족한 단일 정점 (s = segs, t = 1)
  const tipH = Math.sin(Math.PI * 0.72) * opts.archHeight - opts.droop;
  const tipX = opts.ox + cosY * opts.length + perpX * opts.curlZ;
  const tipY = Math.max(0.015, opts.oy + tipH);
  const tipZ = opts.oz + sinY * opts.length + perpZ * opts.curlZ;
  const nTip = new Vector3(cosY * 0.30, 0.92, sinY * 0.30).normalize();
  const tipIdx = target.positions.length / 3;
  target.positions.push(tipX, tipY, tipZ);
  target.normals.push(nTip.x, nTip.y, nTip.z);
  target.colors.push(TMP_COL_C.r, TMP_COL_C.g, TMP_COL_C.b);
  target.sways.push(opts.swayTip);

  for (let s = 0; s < segs - 1; s += 1) {
    const r0 = rowStarts[s]!;
    const r1 = rowStarts[s + 1]!;
    target.indices.push(
      r0, r1, r0 + 1,
      r0 + 1, r1, r1 + 1,
      r0 + 1, r1 + 1, r0 + 2,
      r0 + 2, r1 + 1, r1 + 2,
    );
  }
  const lastRow = rowStarts[segs - 1]!;
  target.indices.push(
    lastRow, tipIdx, lastRow + 1,
    lastRow + 1, tipIdx, lastRow + 2,
  );
}

/**
 * V1 — 회화풍 곡선 고사리 군락 (`fern-cluster.glb` 대체 지오메트리).
 *
 * 원본 바운딩(`x ∈ [-0.67, 0.67]`, `y ∈ [0, 0.72]`, `z ∈ [-0.60, 0.60]`) 안에서
 * 두꺼운 평면 삼각 조각을 부드러운 중앙 이끼 뭉치 + 3단 로제트 18잎 곡면 다발로 교체한다.
 * 삼각형 수: 32(기저 뭉치) + 18×14(잎 252) = 284 tris (원본 290 tris 이하, +0 draw call).
 */
export function buildSmoothFernClusterGeometry(): BufferGeometry {
  const data = createMeshBuilderData();

  // 중앙 저높이 이끼·뿌리 뭉치 (지면 밀착, 4×4 = 32 tris)
  const baseStart = data.positions.length / 3;
  appendOrganicBoulderBlob(data, {
    cx: 0.0,
    cy: 0.045,
    cz: 0.0,
    rx: 0.145,
    ry: 0.085,
    rz: 0.135,
    widthSegs: 6,
    heightSegs: 3,
    seed: 2.3,
    flattenBottom: 0.65,
    baseHex: 0x264427,
    midHex: 0x375d34,
    topHex: 0x4b7440,
  });
  // 중앙 뿌리 뭉치도 식물 셰이더 분기(winter sage + frost)로 부드럽게 연결되도록 약한 aSway 부여
  for (let i = baseStart; i < data.sways.length; i += 1) {
    data.sways[i] = 0.20;
  }

  // 1단: 외곽으로 길고 우아하게 늘어지는 7장의 고사리 잎
  for (let i = 0; i < 7; i += 1) {
    const yaw = (i / 7) * Math.PI * 2 + 0.18 + ((i % 2) - 0.5) * 0.12;
    const rad = 0.04 + (i % 3) * 0.018;
    appendPainterlyFernFrond(data, {
      ox: Math.cos(yaw) * rad,
      oy: 0.04,
      oz: Math.sin(yaw) * rad,
      yaw,
      length: 0.50 + (i % 3) * 0.055,
      width: 0.115 + (i % 2) * 0.018,
      archHeight: 0.29 + (i % 3) * 0.04,
      droop: 0.13 + (i % 2) * 0.03,
      curlZ: ((i % 2) === 0 ? 1 : -1) * 0.045,
      baseHex: 0x2b5530,
      midHex: 0x467b41,
      tipHex: 0x6ea25a,
      swayTip: 0.84,
    });
  }

  // 2단: 중간 높이로 풍성하게 아치를 그리는 6장의 고사리 잎
  for (let i = 0; i < 6; i += 1) {
    const yaw = (i / 6) * Math.PI * 2 + 0.54 + ((i % 2) - 0.5) * 0.10;
    const rad = 0.025 + (i % 2) * 0.015;
    appendPainterlyFernFrond(data, {
      ox: Math.cos(yaw) * rad,
      oy: 0.055,
      oz: Math.sin(yaw) * rad,
      yaw,
      length: 0.42 + (i % 3) * 0.04,
      width: 0.102 + (i % 2) * 0.014,
      archHeight: 0.44 + (i % 2) * 0.05,
      droop: 0.10 + (i % 3) * 0.02,
      curlZ: ((i % 2) === 0 ? -1 : 1) * 0.038,
      baseHex: 0x336236,
      midHex: 0x528b49,
      tipHex: 0x7cb063,
      swayTip: 0.92,
    });
  }

  // 3단: 안쪽에서 산뜻하게 솟아오르는 5장의 어린 새순 잎
  for (let i = 0; i < 5; i += 1) {
    const yaw = (i / 5) * Math.PI * 2 + 0.92;
    const rad = 0.015;
    appendPainterlyFernFrond(data, {
      ox: Math.cos(yaw) * rad,
      oy: 0.07,
      oz: Math.sin(yaw) * rad,
      yaw,
      length: 0.27 + (i % 3) * 0.035,
      width: 0.078 + (i % 2) * 0.010,
      archHeight: 0.52 + (i % 3) * 0.05,
      droop: 0.045,
      curlZ: ((i % 2) === 0 ? 1 : -1) * 0.025,
      baseHex: 0x3b6d3b,
      midHex: 0x609852,
      tipHex: 0x89ba6d,
      swayTip: 1.0,
    });
  }

  return finalizeOrganicGeometry(data);
}

/** 생성 시 한 번만 원래 정점에 윤곽과 물빛 그라데이션을 굽는다. 기존 인덱스와 부드러운 법선은 유지한다. */
export function paintAquaticGeometry(
  geo: BufferGeometry,
  shade: number,
  light: number,
  sculpt: (p: Vector3, normalY: number) => number,
  modelMatrix?: Matrix4,
): void {
  const src = geo.getAttribute("position");
  const normal = geo.getAttribute("normal");
  // GLB의 정규화된 정수 좌표는 원래 바운드 밖의 꽃잎·지느러미 끝을 담을 수 없다.
  const pos = new BufferAttribute(new Float32Array(src.count * 3), 3);
  const colors = new BufferAttribute(new Float32Array(src.count * 3), 3);
  const inv = modelMatrix?.clone().invert();
  const p = new Vector3();
  const low = new Color(shade);
  const high = new Color(light);
  const tint = new Color();
  for (let i = 0; i < src.count; i += 1) {
    p.fromBufferAttribute(src, i);
    if (modelMatrix) p.applyMatrix4(modelMatrix);
    tint.copy(low).lerp(high, clamp01(sculpt(p, normal.getY(i))));
    if (inv) p.applyMatrix4(inv);
    pos.setXYZ(i, p.x, p.y, p.z);
    colors.setXYZ(i, tint.r, tint.g, tint.b);
  }
  geo.setAttribute("position", pos);
  geo.setAttribute("color", colors);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
}

/** 고리 안쪽은 가늘게 사라지고 바깥쪽은 물결을 따라 이어지는 포말. */
export function paintWaterRipple(ring: RingGeometry): void {
  const { innerRadius, outerRadius } = ring.parameters;
  paintAquaticGeometry(ring, 0x142c42, 0xffffff, (p) => {
    const angle = Math.atan2(p.z, p.x);
    const crest = 0.70 + 0.30 * Math.cos(3 * angle + 0.7);
    const outer = p.length() > (innerRadius + outerRadius) * 0.5;
    if (!outer) p.multiplyScalar(1.12 + 0.15 * (1 - crest));
    return outer ? crest : 0.08;
  });
}

/** 고정 낚시터와 찌 주변의 얼음 구멍에 같은 깊이색과 깎인 서리 단면을 입힌다. */
export function paintIceHole(water: BufferGeometry, rim: RingGeometry, ridge: BufferGeometry): void {
  paintAquaticGeometry(water, 0x09304a, 0x307e88, (p) => p.length() > 0 ? 0.78 + 0.22 * Math.sin(12 * p.x) : 0);
  const { innerRadius, outerRadius } = rim.parameters;
  paintAquaticGeometry(rim, 0x87b4c9, 0xeaf8ff, (p) => {
    const a = Math.atan2(p.z, p.x);
    const edge = 0.5 + 0.5 * Math.cos(7 * a + Math.sin(3 * a));
    if (p.length() > (innerRadius + outerRadius) * 0.5) p.multiplyScalar(0.91 + 0.12 * edge);
    return 0.24 + 0.66 * edge;
  });
  paintAquaticGeometry(ridge, 0x699eb8, 0xf5fcff, (p, ny) => {
    p.y *= 0.82 + 0.24 * Math.sin(5 * Math.atan2(p.z, p.x));
    return 0.33 + 0.67 * ny;
  });
}

/** 포획 연출과 방생 풀은 반경·분할 수가 달라도 같은 비율로 다듬는다. 어종 색은 재질에 남긴다. */
export function sculptAquaticFauna(geo: SphereGeometry, kind: "fish" | "jelly"): void {
  const { radius, widthSegments } = geo.parameters;
  if (kind === "fish") {
    paintAquaticGeometry(geo, 0x80a4c4, 0xfff9e6, (p, ny) => {
      const tail = 1 - smoothstep(-1, 0.35, p.z / radius);
      p.x *= 1.06 - 0.51 * tail;
      p.y *= 1.02 - 0.34 * tail;
      return 1 - smoothstep(-0.24, 0.93, ny) * 0.84;
    });
  } else {
    paintAquaticGeometry(geo, 0x9584ea, 0xfffaff, (p, ny) => {
      const rim = 1 - smoothstep(-0.24, 0.38, ny);
      const flute = Math.cos(Math.atan2(p.z, p.x) * widthSegments * 0.5);
      p.x *= 1 + rim * 0.12;
      p.z *= 1 + rim * 0.12;
      p.y += radius * rim * flute * 0.1;
      return 0.24 + smoothstep(0, 0.94, ny) * 0.76 + rim * flute * 0.23;
    });
  }
}

/** 기존 7각 절두체와 같은 28개 삼각형으로 진주를 받치는 일곱 갈래 부챗살을 만든다. */
export function buildStarShellGeometry(radius: number, depth: number): BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  for (const side of [1, -1]) {
    const center = positions.length / 3;
    positions.push(0, side * depth * 0.5, -radius * 0.36);
    colors.push(1, 0.53, 0.36);
    for (let i = 0; i < 14; i += 1) {
      const angle = i * Math.PI / 7;
      const ridge = i % 2 === 0;
      const r = radius * (ridge ? 1 : 0.86);
      const z = Math.cos(angle);
      positions.push(Math.sin(angle) * r * (1 + 0.24 * z), depth * (ridge ? 0.23 : -0.07), z * r);
      colors.push(1, ridge ? 1 : 0.7, ridge ? 1 : 0.5);
      const a = center + 1 + i;
      const b = center + 1 + (i + 1) % 14;
      if (side === 1) indices.push(center, a, b);
      else indices.push(center, b, a);
    }
  }
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute("color", new BufferAttribute(new Float32Array(colors), 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** 수변 GLB의 원본 모델 좌표 기준. 정적 색상 병합과 연못 전용 날씨 재질 모두 같은 채색을 쓴다. */
export function polishAquaticProp(geo: BufferGeometry, mat: MeshStandardMaterial, modelMatrix: Matrix4): void {
  if (mat.map || geo.hasAttribute("color") || !geo.hasAttribute("normal")) return;
  const paint = (shade: number, light: number, sculpt: (p: Vector3, normalY: number) => number): void => {
    paintAquaticGeometry(geo, shade, light, sculpt, modelMatrix);
    mat.color.setHex(0xffffff);
    mat.vertexColors = true;
  };
  switch (mat.name) {
    case "KoiWhite":
    case "KoiOrange": {
      // 흰 배와 주홍 무늬가 만나는 경계도 똑같이 부풀려 이음새가 벌어지지 않게 한다.
      const red = mat.name === "KoiOrange";
      paint(red ? 0xc73229 : 0x93bbc4, red ? 0xff8538 : 0xfff6dc, (p) => {
        const shoulder = 1 - smoothstep(0.02, 0.14, Math.abs(p.z - 0.12));
        p.x *= 1 + 0.15 * shoulder;
        p.y += 0.009 * shoulder * smoothstep(-0.02, 0.04, p.y);
        return smoothstep(red ? -0.035 : -0.09, red ? 0.06 : 0.005, p.y);
      });
      break;
    }
    case "KoiFin":
      paint(0xe07842, 0xffefbe, (p) => {
        const fan = smoothstep(0.08, 0.16, Math.abs(p.x));
        const fork = smoothstep(0.25, 0.355, -p.z);
        p.x *= 1 + 0.15 * fan;
        p.z -= 0.036 * fan + 0.03 * fork;
        p.y += 0.024 * fan + (p.y + 0.021) * fork * 0.23;
        return Math.max(fan, fork, smoothstep(0.035, 0.1, p.y));
      });
      break;
    case "LeafOakMid":
    case "LeafOakTop": {
      const small = mat.name === "LeafOakTop";
      paint(0x23675b, small ? 0xb2d66a : 0x8fc855, (p, ny) => {
        const x = p.x - (small ? 0.291 : -0.19);
        const z = p.z - (small ? 0.138 : -0.049);
        const rim = smoothstep(0.04, 0.17, Math.hypot(x, z));
        const curl = Math.sin(3 * Math.atan2(z, x) + 0.7);
        p.y += rim * (0.009 + 0.012 * curl);
        return (0.36 + 0.5 * rim + 0.13 * curl) * smoothstep(-0.45, 0.95, ny);
      });
      break;
    }
    case "BlossomMid":
    case "BlossomLight":
      paint(0xc44476, mat.name === "BlossomLight" ? 0xfff2e3 : 0xffb5c2, (p) => {
        const tip = smoothstep(0.04, 0.18, p.y);
        p.x += (p.x + 0.21) * tip * 0.2;
        p.z += (p.z + 0.069) * tip * 0.2;
        return tip;
      });
      break;
    case "StoneMid":
    case "StoneLight":
    case "StoneDark":
    case "PondStoneDark":
    case "PondStoneWarm":
    case "PondStoneCool": {
      const pond = mat.name.startsWith("Pond");
      const top = mat.color.clone().lerp(new Color(0xffeed0), 0.16);
      paint(0x455866, top.getHex(), (p, ny) => {
        const grain = Math.sin(p.x * 11 + p.z * 6) * Math.cos(p.z * 9 - p.x * 3);
        // 돌 테두리 위쪽의 석등은 변형하지 않는다.
        const crown = smoothstep(0.07, pond ? 0.32 : 0.42, p.y);
        p.y += 0.026 * grain * crown * (1 - smoothstep(0.32, 0.52, p.y));
        return 0.56 * crown + 0.44 * smoothstep(-0.5, 0.81, ny) + 0.09 * grain;
      });
      break;
    }
    case "Moss":
    case "PondMoss":
      paint(0x34634a, 0xa6c85f, (_p, ny) => smoothstep(-0.4, 1, ny));
      break;
    case "LilyPadGreen":
      paint(0x207060, 0xa2ce65, (p, ny) => {
        p.y += 0.008 * Math.sin(p.x * 18 + p.z * 11);
        return smoothstep(-0.22, 1, ny);
      });
      break;
    case "LotusInner":
    case "LotusPink":
    case "LotusGold":
      paint(mat.name === "LotusGold" ? 0xe48a24 : 0xd85d90, mat.name === "LotusGold" ? 0xffed82 : 0xffe2e4, (p) => {
        const tip = smoothstep(0.175, 0.25, p.y);
        p.y += 0.028 * tip;
        return tip;
      });
      break;
  }
}

/**
 * 수변 갈대 잎 리본(4단 가느다란 곡선 + 뾰족한 끝 = 7 tris)을 빌더에 추가한다.
 */
function appendCurvedReedBlade(
  target: MeshBuilderData,
  opts: {
    readonly bx: number;
    readonly bz: number;
    readonly yaw: number;
    readonly height: number;
    readonly leanDist: number;
    readonly width: number;
    readonly baseHex: number;
    readonly tipHex: number;
    readonly swayTip: number;
  },
): void {
  const segs = 4;
  const cosY = Math.cos(opts.yaw);
  const sinY = Math.sin(opts.yaw);
  const perpX = -sinY;
  const perpZ = cosY;

  TMP_COL_A.setHex(opts.baseHex);
  TMP_COL_B.setHex(opts.tipHex);

  const rowStarts: number[] = [];
  for (let s = 0; s < segs; s += 1) {
    const t = s / segs;
    const bend = Math.pow(t, 1.9) * opts.leanDist;
    const curl = Math.sin(opts.yaw * 3) * Math.sin(t * Math.PI) * 0.041;
    const cx = opts.bx + cosY * bend + perpX * curl;
    const cy = Math.sin(t * Math.PI * 0.59) * opts.height;
    const cz = opts.bz + sinY * bend + perpZ * curl;
    const halfW = opts.width * 0.5 * (0.8 + 0.33 * Math.sin(Math.PI * t) - 0.61 * t);
    const sway = 0.08 + smoothstep(0.05, 1.0, t) * (opts.swayTip - 0.08);

    TMP_COL_MIX.copy(TMP_COL_A).lerp(TMP_COL_B, t);
    const nL = new Vector3(cosY * 0.25 - perpX * 0.35, 0.86, sinY * 0.25 - perpZ * 0.35).normalize();
    const nR = new Vector3(cosY * 0.25 + perpX * 0.35, 0.86, sinY * 0.25 + perpZ * 0.35).normalize();

    const rowIdx = target.positions.length / 3;
    rowStarts.push(rowIdx);

    // 잎 한쪽을 비틀고 반대쪽에 가는 햇빛 띠를 남긴다.
    const roll = halfW * Math.sin(t * 3.8 + opts.yaw) * t;
    target.positions.push(cx - perpX * halfW, cy - roll, cz - perpZ * halfW);
    target.normals.push(nL.x, nL.y, nL.z);
    target.colors.push(TMP_COL_MIX.r * 0.66, TMP_COL_MIX.g * 0.78, TMP_COL_MIX.b * 0.9);
    target.sways.push(sway);

    target.positions.push(cx + perpX * halfW, cy + roll, cz + perpZ * halfW);
    target.normals.push(nR.x, nR.y, nR.z);
    target.colors.push(TMP_COL_MIX.r, TMP_COL_MIX.g, TMP_COL_MIX.b);
    target.sways.push(sway);
  }

  // 끝단 가느다란 포인트 (약간 아래로 부드럽게 고개 숙임)
  const tipX = opts.bx + cosY * (opts.leanDist * 1.18);
  const tipY = Math.max(0.12, opts.height * 0.94);
  const tipZ = opts.bz + sinY * (opts.leanDist * 1.18);
  const nTip = new Vector3(cosY * 0.32, 0.88, sinY * 0.32).normalize();
  const tipIdx = target.positions.length / 3;
  target.positions.push(tipX, tipY, tipZ);
  target.normals.push(nTip.x, nTip.y, nTip.z);
  target.colors.push(TMP_COL_B.r, TMP_COL_B.g, TMP_COL_B.b);
  target.sways.push(opts.swayTip);

  for (let s = 0; s < segs - 1; s += 1) {
    const r0 = rowStarts[s]!;
    const r1 = rowStarts[s + 1]!;
    target.indices.push(r0, r1, r0 + 1, r0 + 1, r1, r1 + 1);
  }
  const lastRow = rowStarts[segs - 1]!;
  target.indices.push(lastRow, tipIdx, lastRow + 1);
}

/**
 * 부드러운 둥근 부들 이삭(6각 캡슐 = 36 tris) + 상단 가는 침 끝을 줄기 끝단에 추가한다.
 */
function appendCattailSpike(
  target: MeshBuilderData,
  opts: {
    readonly cx: number;
    readonly cy: number;
    readonly cz: number;
    readonly tiltX: number;
    readonly tiltZ: number;
    readonly radius: number;
    readonly length: number;
    readonly baseHex: number;
    readonly topHex: number;
    readonly sway: number;
  },
): void {
  const up = new Vector3(opts.tiltX, 1.0, opts.tiltZ).normalize();
  const ref = Math.abs(up.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 0, 1);
  const right = new Vector3().crossVectors(up, ref).normalize();
  const fwd = new Vector3().crossVectors(right, up).normalize();

  const toPos = (lx: number, ly: number, lz: number): Vector3 =>
    new Vector3(
      opts.cx + right.x * lx + up.x * ly + fwd.x * lz,
      opts.cy + right.y * lx + up.y * ly + fwd.y * lz,
      opts.cz + right.z * lx + up.z * ly + fwd.z * lz,
    );
  const toNorm = (nx: number, ny: number, nz: number): Vector3 =>
    new Vector3(
      right.x * nx + up.x * ny + fwd.x * nz,
      right.y * nx + up.y * ny + fwd.y * nz,
      right.z * nx + up.z * ny + fwd.z * nz,
    ).normalize();

  TMP_COL_A.setHex(opts.baseHex);
  TMP_COL_B.setHex(opts.topHex);

  const sides = 6;
  const rings: readonly { readonly yFrac: number; readonly rFrac: number; readonly ny: number; readonly colT: number }[] = [
    { yFrac: -0.50, rFrac: 0.35, ny: -0.65, colT: 0.0 },
    { yFrac: -0.37, rFrac: 1.09, ny: -0.15, colT: 0.12 },
    { yFrac: 0.32, rFrac: 1.14, ny: 0.15, colT: 0.46 },
    { yFrac: 0.44, rFrac: 0.35, ny: 0.72, colT: 1.0 },
  ];

  const ringStarts: number[] = [];
  for (let ri = 0; ri < rings.length; ri += 1) {
    const ring = rings[ri]!;
    const ly = ring.yFrac * opts.length;
    const rad = ring.rFrac * opts.radius;
    TMP_COL_MIX.copy(TMP_COL_A).lerp(TMP_COL_B, ring.colT);
    const start = target.positions.length / 3;
    ringStarts.push(start);
    for (let k = 0; k < sides; k += 1) {
      const a = (k / sides) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const p = toPos(ca * rad, ly, sa * rad);
      const n = toNorm(ca * 0.85, ring.ny + 0.25, sa * 0.85);
      target.positions.push(p.x, p.y, p.z);
      target.normals.push(n.x, n.y, n.z);
      target.colors.push(TMP_COL_MIX.r, TMP_COL_MIX.g, TMP_COL_MIX.b);
      target.sways.push(opts.sway);
    }
  }

  for (let ri = 0; ri < rings.length - 1; ri += 1) {
    const r0 = ringStarts[ri]!;
    const r1 = ringStarts[ri + 1]!;
    for (let k = 0; k < sides; k += 1) {
      const kn = (k + 1) % sides;
      target.indices.push(r0 + k, r1 + k, r0 + kn, r0 + kn, r1 + k, r1 + kn);
    }
  }

  // 상단 둥근 마감 캡 + 아주 가는 뾰족 침
  const topCapIdx = target.positions.length / 3;
  const topP = toPos(0, opts.length * 0.62, 0);
  const topN = toNorm(0, 1, 0);
  target.positions.push(topP.x, topP.y, topP.z);
  target.normals.push(topN.x, topN.y, topN.z);
  target.colors.push(TMP_COL_B.r, TMP_COL_B.g, TMP_COL_B.b);
  target.sways.push(opts.sway);
  const topRing = ringStarts[rings.length - 1]!;
  for (let k = 0; k < sides; k += 1) {
    const kn = (k + 1) % sides;
    target.indices.push(topRing + k, topCapIdx, topRing + kn);
  }
}

/**
 * V1 — 회화풍 곡선 수변 갈대·부들 다발 (`reeds.glb` 대체 지오메트리).
 *
 * 원본 바운딩(`x ∈ [-0.39, 0.39]`, `y ∈ [0, 1.12]`, `z ∈ [-0.36, 0.36]`) 안에서
 * 각진 갈대 조각을 16장의 가느다란 곡선 갈대 잎 + 5개의 완만히 휘어진 부들 줄기·이삭 단일 메시로 교체한다.
 * 삼각형 수: 16×7(잎 112) + 5×18(줄기 90) + 5×42(이삭 210) = 412 tris (원본 3서브메시 → 1서브메시 통합, 드로우콜 절감).
 */
export function buildSmoothReedsGeometry(): BufferGeometry {
  const data = createMeshBuilderData();

  // 16장의 가느다란 곡선 수변 갈대 잎 (사방으로 우아하게 휘어지는 잎 다발)
  for (let i = 0; i < 16; i += 1) {
    const yaw = (i / 16) * Math.PI * 2 + (i % 3) * 0.14;
    const ring = i < 9 ? 0.12 + (i % 3) * 0.045 : 0.04 + (i % 2) * 0.035;
    const isOuter = i < 9;
    appendCurvedReedBlade(data, {
      bx: Math.cos(yaw) * ring,
      bz: Math.sin(yaw) * ring,
      yaw,
      height: isOuter ? 0.46 + (i % 4) * 0.085 : 0.66 + (i % 3) * 0.095,
      leanDist: isOuter ? 0.18 + (i % 3) * 0.05 : 0.11 + (i % 2) * 0.04,
      width: isOuter ? 0.064 : 0.052,
      baseHex: i % 2 === 0 ? 0x23594c : 0x316744,
      tipHex: i % 2 === 0 ? 0x86b961 : 0xb0c966,
      swayTip: isOuter ? 0.86 : 0.96,
    });
  }

  // 5개의 부드럽게 휘어진 부들 줄기 + 벨벳 브라운 이삭
  const stalkSpecs: readonly {
    readonly bx: number;
    readonly bz: number;
    readonly height: number;
    readonly leanAngle: number;
    readonly leanDist: number;
    readonly spikeLen: number;
    readonly spikeRad: number;
  }[] = [
    { bx: 0.02, bz: 0.01, height: 0.98, leanAngle: 0.55, leanDist: 0.09, spikeLen: 0.21, spikeRad: 0.032 },
    { bx: -0.09, bz: 0.06, height: 0.88, leanAngle: 2.35, leanDist: 0.12, spikeLen: 0.19, spikeRad: 0.030 },
    { bx: 0.10, bz: -0.07, height: 0.84, leanAngle: -0.82, leanDist: 0.11, spikeLen: 0.18, spikeRad: 0.029 },
    { bx: -0.05, bz: -0.10, height: 0.78, leanAngle: -2.05, leanDist: 0.13, spikeLen: 0.17, spikeRad: 0.028 },
    { bx: 0.08, bz: 0.09, height: 0.72, leanAngle: 1.25, leanDist: 0.12, spikeLen: 0.16, spikeRad: 0.027 },
  ];

  for (let i = 0; i < stalkSpecs.length; i += 1) {
    const sp = stalkSpecs[i]!;
    const stalkStart = data.sways.length;
    const tip = appendCurvedFlowerStem(data, {
      bx: sp.bx,
      bz: sp.bz,
      height: sp.height,
      leanAngle: sp.leanAngle,
      leanDist: sp.leanDist,
      radiusBase: 0.014,
      radiusTop: 0.009,
      baseHex: 0x355c39,
      topHex: 0x5c844a,
    });
    // 뿌리 쪽도 식물 셰이더 분기로 부드럽게 이어지도록 최소 sway 하한 적용
    for (let si = stalkStart; si < data.sways.length; si += 1) {
      data.sways[si] = Math.max(0.16, data.sways[si]!);
    }
    appendCattailSpike(data, {
      cx: tip.tipX,
      cy: tip.tipY - sp.spikeLen * 0.22,
      cz: tip.tipZ,
      tiltX: tip.tiltX,
      tiltZ: tip.tiltZ,
      radius: sp.spikeRad,
      length: sp.spikeLen,
      baseHex: 0x603324,
      topHex: i % 2 === 0 ? 0xd18a47 : 0xbe7544,
      sway: 0.96,
    });
  }

  return finalizeOrganicGeometry(data);
}

/**
 * V-추가1 — 마을 깃발용 경량 분할 천 메시 (`bannerInstGeo` 대체).
 *
 * 깃대(`x = 0`)에서 꼬리(`x = 1`)까지 8×3 분할(48 tris, 예산 ≤ 72 tris).
 * `uv` 및 `aClothFlex`(깃대 0 → 꼬리 1)를 내장해 단일 `InstancedMesh`(+0 draw call)로
 * 부드러운 직조·주름·바람 펄럭임을 표현한다.
 */
export function createFlagClothGeometry(): BufferGeometry {
  const segX = 8;
  const segY = 3;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const clothFlex: number[] = [];
  const indices: number[] = [];

  for (let iy = 0; iy <= segY; iy += 1) {
    const v = iy / segY;
    for (let ix = 0; ix <= segX; ix += 1) {
      const u = ix / segX;
      // 깃대 쪽은 직선 고정, 바깥쪽으로 갈수록 살짝 부드러운 페넌트 테이퍼 + 은은한 중력 처짐
      const taper = 1.0 - 0.10 * Math.pow(u, 1.45);
      const droop = -0.042 * u * u;
      // 끝단 중앙이 아주 미세하게 오목한 동화풍 천 마감
      const tailNotch = u > 0.86 ? -0.035 * ((u - 0.86) / 0.14) * (1.0 - Math.abs(v * 2.0 - 1.0)) : 0;
      const x = u + tailNotch;
      const y = (v - 0.5) * taper + droop;
      // 기본 미세한 정지 주름 곡률
      const z = Math.sin(u * Math.PI * 1.4) * 0.018 * smoothstep(0.0, 0.25, u);

      positions.push(x, y, z);
      normals.push(0, 0, 1);
      uvs.push(u, v);
      clothFlex.push(smoothstep(0.0, 0.20, u) * (0.32 + 0.68 * u));
    }
  }

  const rowStride = segX + 1;
  for (let iy = 0; iy < segY; iy += 1) {
    for (let ix = 0; ix < segX; ix += 1) {
      const a = iy * rowStride + ix;
      const b = a + 1;
      const c = a + rowStride;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute("normal", new BufferAttribute(new Float32Array(normals), 3));
  geo.setAttribute("uv", new BufferAttribute(new Float32Array(uvs), 2));
  geo.setAttribute("aClothFlex", new BufferAttribute(new Float32Array(clothFlex), 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * V-추가1 — `district-tier1-b` 시장 노점의 평면 단색 천막을
 * 부드러운 늘어짐 곡면 + 스캘럽 처마 플랩 + 펄럭이는 모서리 깃발(총 264 tris, 예산 ≤ 400 tris)로 교체한다.
 *
 * 좌표는 `district-tier1-b` 루트 월드 기준(`x ∈ [-1.35, 1.35]`, `z ∈ [-1.13, 1.13]`,
 * 뒤 `y = 1.62` → 앞 `y = 2.00`, 모서리 깃발 `x ∈ [-1.14, -0.60], y ∈ [2.38, 2.66], z = 0.95`)으로 생성한 뒤
 * 대상 노드의 역행렬(`invNodeMatrix`)로 변환해 기존 `sub.localMatrix`와 정확히 정합한다.
 */
export function buildMarketAwningGeometry(invNodeMatrix: Matrix4): BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const clothFlex: number[] = [];
  const indices: number[] = [];

  const minX = -1.36;
  const maxX = 1.36;
  const minZ = -1.14;
  const maxZ = 1.14;
  // district-tier1-b 전체 메시가 바닥판 제거 보정으로 -0.055 하강한 기둥 높이에 정확히 밀착
  const backY = 1.57;
  const frontY = 1.96;

  const slopeY = (tz: number): number => backY + tz * (frontY - backY);

  // 1. 천막 지붕 본체 (12 × 5 = 120 tris): 서까래 사이 미세한 처짐 + 앞뒤 완만한 천 곡선
  const segX = 12;
  const segZ = 5;
  const roofBase = 0;
  for (let iz = 0; iz <= segZ; iz += 1) {
    const tz = iz / segZ;
    const z = minZ + tz * (maxZ - minZ);
    const beamWeight = Math.sin(tz * Math.PI); // 앞뒤 보(tz=0,1)에서는 0, 중앙에서 1
    for (let ix = 0; ix <= segX; ix += 1) {
      const tx = ix / segX;
      const x = minX + tx * (maxX - minX);
      const sideWeight = Math.sin(tx * Math.PI);
      // 6개 스트라이프 베이 사이 부드러운 천 늘어짐
      const ribWave = Math.sin(tx * Math.PI * 6.0);
      const ribSag = -0.024 * ribWave * ribWave * (0.35 + 0.65 * beamWeight);
      const catenarySag = -0.032 * beamWeight * (0.45 + 0.55 * sideWeight);
      const y = slopeY(tz) + ribSag + catenarySag;

      positions.push(x, y, z);
      uvs.push(tx, tz * 0.84);
      clothFlex.push(0.18 + 0.34 * beamWeight * sideWeight);
    }
  }
  const strideX = segX + 1;
  for (let iz = 0; iz < segZ; iz += 1) {
    for (let ix = 0; ix < segX; ix += 1) {
      const a = roofBase + iz * strideX + ix;
      const b = a + 1;
      const c = a + strideX;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  // 2. 4면 부드러운 스캘럽 천막 처마(Valance skirt) — 총 (12+12+6+6)*2 = 72 tris? 12*2*2 + 6*2*2 = 72 -> 2단 분할 없이 1단 스캘럽 72 tris + 측면 보강 = 120 tris
  const appendSkirt = (
    steps: number,
    scallops: number,
    sampleEdge: (t: number) => { x: number; y: number; z: number; nx: number; nz: number; u: number },
  ): void => {
    const base = positions.length / 3;
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const e = sampleEdge(t);
      const scallopDrop = 0.14 + 0.048 * Math.abs(Math.sin(t * Math.PI * scallops));
      const flare = 0.028;

      // 상단 부착선 (지붕 가장자리)
      positions.push(e.x, e.y, e.z);
      uvs.push(e.u, 0.85);
      clothFlex.push(0.12);

      // 하단 스캘럽 끝선 (바람에 잔잔히 흔들림)
      positions.push(e.x + e.nx * flare, e.y - scallopDrop, e.z + e.nz * flare);
      uvs.push(e.u, 1.0);
      clothFlex.push(0.88);
    }
    for (let i = 0; i < steps; i += 1) {
      const a = base + i * 2;
      const b = a + 2;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  };

  // 앞쪽(높은 처마 z = maxZ, 12분할 = 24 tris)
  appendSkirt(12, 6, (t) => {
    const ribWave = Math.sin(t * Math.PI * 6.0);
    return {
      x: minX + t * (maxX - minX),
      y: frontY - 0.008 * ribWave * ribWave,
      z: maxZ,
      nx: 0,
      nz: 1,
      u: t,
    };
  });
  // 뒤쪽(낮은 처마 z = minZ, 12분할 = 24 tris)
  appendSkirt(12, 6, (t) => {
    const u = 1.0 - t;
    const ribWave = Math.sin(u * Math.PI * 6.0);
    return {
      x: maxX - t * (maxX - minX),
      y: backY - 0.008 * ribWave * ribWave,
      z: minZ,
      nx: 0,
      nz: -1,
      u,
    };
  });
  // 오른쪽(x = maxX, 6분할 = 12 tris)
  appendSkirt(6, 4, (t) => ({
    x: maxX,
    y: slopeY(t) - 0.014 * Math.sin(t * Math.PI),
    z: minZ + t * (maxZ - minZ),
    nx: 1,
    nz: 0,
    u: t,
  }));
  // 왼쪽(x = minX, 6분할 = 12 tris)
  appendSkirt(6, 4, (t) => {
    const tz = 1.0 - t;
    return {
      x: minX,
      y: slopeY(tz) - 0.014 * Math.sin(tz * Math.PI),
      z: maxZ - t * (maxZ - minZ),
      nx: -1,
      nz: 0,
      u: tz,
    };
  });

  // 3. 노점 모서리 미니 깃발 (6 × 2 = 24 tris): 기존 깃대(-1.14, 2.38..2.66, 0.95)에 부착
  const flagSegX = 6;
  const flagSegY = 2;
  const flagBase = positions.length / 3;
  for (let iy = 0; iy <= flagSegY; iy += 1) {
    const v = iy / flagSegY;
    for (let ix = 0; ix <= flagSegX; ix += 1) {
      const u = ix / flagSegX;
      const fx = -1.14 + u * 0.56;
      const taper = 1.0 - 0.14 * u;
      const fy = 2.465 + (v - 0.5) * 0.28 * taper - 0.02 * u * u;
      const fz = 0.95 + Math.sin(u * Math.PI * 1.5) * 0.018 * smoothstep(0.0, 0.25, u);
      positions.push(fx, fy, fz);
      // uv.y >= 1.2 구간은 모서리 단색 페넌트로 표식(천막 줄무늬 제외, 마을 깃발과 동일한 단색 천 마감)
      uvs.push(u, 1.2 + v);
      clothFlex.push(smoothstep(0.0, 0.18, u) * (0.45 + 0.55 * u));
    }
  }
  const fStride = flagSegX + 1;
  for (let iy = 0; iy < flagSegY; iy += 1) {
    for (let ix = 0; ix < flagSegX; ix += 1) {
      const a = flagBase + iy * fStride + ix;
      const b = a + 1;
      const c = a + fStride;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  // 루트 공간 → 대상 메시 로컬 공간으로 변환
  const tmpV = new Vector3();
  for (let i = 0; i < positions.length; i += 3) {
    tmpV.set(positions[i]!, positions[i + 1]!, positions[i + 2]!).applyMatrix4(invNodeMatrix);
    positions[i] = tmpV.x;
    positions[i + 1] = tmpV.y;
    positions[i + 2] = tmpV.z;
  }

  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute("uv", new BufferAttribute(new Float32Array(uvs), 2));
  geo.setAttribute("aClothFlex", new BufferAttribute(new Float32Array(clothFlex), 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * `district-tier1`·`district-tier1-c` 등 기존 천막 GLB 메시가 `uv`·`aClothFlex` 속성을
 * 갖추도록 로컬 바운드 기준으로 안전하게 보강한다(공유 천 셰이더 프로그램 호환).
 */
export function ensurePlanarClothAttributes(geo: BufferGeometry): void {
  const posAttr = geo.getAttribute("position");
  if (!posAttr || posAttr.count === 0) return;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < posAttr.count; i += 1) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const spanX = Math.max(0.001, maxX - minX);
  const spanY = Math.max(0.001, maxY - minY);
  const spanZ = Math.max(0.001, maxZ - minZ);

  const uvs = new Float32Array(posAttr.count * 2);
  const flex = new Float32Array(posAttr.count);
  for (let i = 0; i < posAttr.count; i += 1) {
    const tx = (posAttr.getX(i) - minX) / spanX;
    const ty = (posAttr.getY(i) - minY) / spanY;
    const tz = (posAttr.getZ(i) - minZ) / spanZ;
    uvs[i * 2] = tx;
    uvs[i * 2 + 1] = tz * 0.65 + (1.0 - ty) * 0.35;
    // 하단 천 가장자리일수록 잔잔한 바람 흔들림, 상단 용마루/지지대는 고정
    const edgeFactor = 1.0 - smoothstep(0.18, 0.82, ty);
    const spanFactor = Math.sin(clamp01(tx) * Math.PI);
    flex[i] = 0.08 + 0.42 * edgeFactor * (0.4 + 0.6 * spanFactor);
  }
  geo.setAttribute("uv", new BufferAttribute(uvs, 2));
  geo.setAttribute("aClothFlex", new BufferAttribute(flex, 1));
}

export interface PainterlyClothWeatherUniforms {
  readonly uNight: { value: number };
  readonly uSnow: { value: number };
}

export interface PainterlyClothShaderOptions {
  readonly mode: "flag" | "awning";
  readonly timeUniform: { value: number };
  readonly weather?: PainterlyClothWeatherUniforms | undefined;
}

const DEFAULT_CLOTH_NIGHT_UNIFORM = { value: 0 };
const DEFAULT_CLOTH_SNOW_UNIFORM = { value: 0 };

/**
 * 마을 깃발(`bannerInstanced`)과 시장 천막(`district-tier1*` `RoofTint`)이
 * **단일 WebGL 셰이더 프로그램(`the-world-painterly-cloth-v2`)**을 공유하도록 주입하는 회화풍 천 셰이더.
 *
 * - 무광 린넨 직조·수채화 명암·은은한 줄무늬/테두리 마감(번들거림 없는 `roughness >= 0.90`).
 * - `aClothFlex` 기반 잔잔한 바람 펄럭임 + 법선 기울기 보정으로 낮·밤 조명 모두에 부드러운 천 주름 표현.
 * - 눈 날씨(`uSnow > 0`)에서는 천막 상향 면(`uClothMode > 0.5`)에 파우더 적설·달빛 설경 알베도를 통일 적용한다.
 */
export function applyPainterlyClothShader(
  mat: MeshStandardMaterial,
  options: PainterlyClothShaderOptions,
): void {
  const isAwning = options.mode === "awning";
  mat.side = DoubleSide;
  mat.roughness = isAwning ? 0.92 : 0.90;
  mat.metalness = 0.0;
  mat.envMapIntensity = isAwning ? 0.44 : 0.42;
  mat.customProgramCacheKey = () => "the-world-painterly-cloth-v2";
  mat.onBeforeCompile = (shader) => {
    shader.uniforms["uClothTime"] = options.timeUniform;
    shader.uniforms["uClothMode"] = { value: isAwning ? 1.0 : 0.0 };
    shader.uniforms["uClothStripeMix"] = { value: isAwning ? 0.25 : 0.0 };
    shader.uniforms["uClothWaveAmp"] = { value: isAwning ? 0.022 : 0.074 };
    shader.uniforms["uClothWaveFreq"] = { value: isAwning ? 4.4 : 5.4 };
    shader.uniforms["uClothSpeed"] = { value: isAwning ? 2.0 : 3.0 };
    shader.uniforms["uNight"] = options.weather?.uNight ?? DEFAULT_CLOTH_NIGHT_UNIFORM;
    shader.uniforms["uSnow"] = options.weather?.uSnow ?? DEFAULT_CLOTH_SNOW_UNIFORM;

    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        /* glsl */ `
        #include <common>
        attribute float aClothFlex;
        uniform float uClothTime;
        uniform float uClothMode;
        uniform float uClothWaveAmp;
        uniform float uClothWaveFreq;
        uniform float uClothSpeed;
        varying vec2 vClothUv;
        varying vec3 vClothWorldPos;
        varying vec3 vClothWorldNorm;
        varying float vClothWave;
        varying float vClothFlex;
        mat3 twClothNormalMat3(mat3 m) {
          mat3 cof = mat3(
            cross(m[1], m[2]),
            cross(m[2], m[0]),
            cross(m[0], m[1])
          );
          return dot(m[0], cof[0]) < 0.0 ? -cof : cof;
        }
        `,
      )
      .replace(
        "#include <beginnormal_vertex>",
        /* glsl */ `
        #include <beginnormal_vertex>
        vec3 clothOrigin = vec3(modelMatrix[3][0], modelMatrix[3][1], modelMatrix[3][2]);
        #ifdef USE_INSTANCING
          vec4 instOrig = modelMatrix * vec4(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2], 1.0);
          clothOrigin = instOrig.xyz;
        #endif
        float clothPhase = clothOrigin.x * 0.73 + clothOrigin.z * 0.61 + clothOrigin.y * 1.17;
        float clothArg1 = uv.x * uClothWaveFreq - uClothTime * uClothSpeed + clothPhase;
        float clothArg2 = uv.x * (uClothWaveFreq * 1.82) + uv.y * 2.5 - uClothTime * (uClothSpeed * 1.38) + clothPhase * 1.3;
        float clothW1 = sin(clothArg1);
        float clothW2 = sin(clothArg2);
        float clothWaveVal = clothW1 * 0.76 + clothW2 * 0.24;
        float clothSlope = (cos(clothArg1) * uClothWaveFreq * 0.76 + cos(clothArg2) * uClothWaveFreq * 1.82 * 0.24) * uClothWaveAmp * aClothFlex;
        if (uClothMode < 0.5) {
          objectNormal = normalize(objectNormal + vec3(-clothSlope * 0.55, 0.0, 0.0));
        } else {
          objectNormal = normalize(objectNormal + vec3(-clothSlope * 0.32, 0.0, -clothSlope * 0.22));
        }
        `,
      )
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        float clothDisp = clothWaveVal * uClothWaveAmp * aClothFlex;
        if (uClothMode < 0.5) {
          transformed.z += clothDisp;
          transformed.y -= 0.028 * aClothFlex * uv.x;
        } else {
          transformed.y += clothDisp * 0.52;
          transformed.z += clothDisp * 0.68;
        }
        vClothUv = uv;
        vClothWave = clothWaveVal * aClothFlex;
        vClothFlex = aClothFlex;
        vec4 cwp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          cwp = instanceMatrix * cwp;
        #endif
        cwp = modelMatrix * cwp;
        vClothWorldPos = cwp.xyz;
        #ifdef USE_INSTANCING
          mat3 cNormMat = mat3(modelMatrix) * mat3(instanceMatrix);
        #else
          mat3 cNormMat = mat3(modelMatrix);
        #endif
        vClothWorldNorm = normalize(twClothNormalMat3(cNormMat) * objectNormal);
        `,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        /* glsl */ `
        #include <common>
        uniform float uClothMode;
        uniform float uClothStripeMix;
        uniform float uNight;
        uniform float uSnow;
        varying vec2 vClothUv;
        varying vec3 vClothWorldPos;
        varying vec3 vClothWorldNorm;
        varying float vClothWave;
        varying float vClothFlex;
        float twClothHash(vec3 p) {
          p = fract(p * 0.1031);
          p += dot(p, p.yzx + 33.33);
          return fract((p.x + p.y) * p.z);
        }
        float twClothNoise(vec3 x) {
          vec3 i = floor(x);
          vec3 f = fract(x);
          f = f * f * (3.0 - 2.0 * f);
          float n000 = twClothHash(i + vec3(0.0, 0.0, 0.0));
          float n100 = twClothHash(i + vec3(1.0, 0.0, 0.0));
          float n010 = twClothHash(i + vec3(0.0, 1.0, 0.0));
          float n110 = twClothHash(i + vec3(1.0, 1.0, 0.0));
          float n001 = twClothHash(i + vec3(0.0, 0.0, 1.0));
          float n101 = twClothHash(i + vec3(1.0, 0.0, 1.0));
          float n011 = twClothHash(i + vec3(0.0, 1.0, 1.0));
          float n111 = twClothHash(i + vec3(1.0, 1.0, 1.0));
          return mix(
            mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
            mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
            f.z
          );
        }
        `,
      )
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        {
          vec3 warmLinen = vec3(0.86, 0.80, 0.68);
          float wash = (twClothNoise(vClothWorldPos * 3.4) - 0.5) * 0.085;
          float warp = sin(vClothUv.x * 92.0) * 0.5 + 0.5;
          float weft = sin(vClothUv.y * 58.0) * 0.5 + 0.5;
          float weave = ((warp * 0.55 + weft * 0.45) - 0.5) * 0.055;
          float foldShade = 1.0 + vClothWave * 0.085;
          vec3 wn = normalize(vClothWorldNorm);
          float hemi = mix(0.90, 1.05, clamp(wn.y * 0.5 + 0.5, 0.0, 1.0));

          if (uClothMode < 0.5 || vClothUv.y > 1.1) {
            // 마을 깃발 및 노점 모서리 페넌트: 단색 린넨 톤 + 은은한 상하 봉제선·크림 장식선 + 깃대 주름 음영
            float flagV = vClothUv.y > 1.1 ? (vClothUv.y - 1.2) : vClothUv.y;
            diffuseColor.rgb = mix(diffuseColor.rgb, warmLinen, 0.07);
            float poleShadow = mix(0.84, 1.0, smoothstep(0.0, 0.16, vClothUv.x));
            float borderY = min(flagV, 1.0 - flagV);
            float hemDark = mix(0.88, 1.0, smoothstep(0.0, 0.075, borderY));
            float trimBand = smoothstep(0.08, 0.105, borderY) * (1.0 - smoothstep(0.135, 0.16, borderY));
            diffuseColor.rgb = mix(diffuseColor.rgb, warmLinen, trimBand * 0.18);
            diffuseColor.rgb *= poleShadow * hemDark * foldShade * (1.0 + wash + weave) * hemi;
          } else {
            // 시장 천막: 은은한 크림 린넨 줄무늬 + 서까래 사이 천 골 음영 + 스캘럽 처마 마감
            diffuseColor.rgb = mix(diffuseColor.rgb, warmLinen, 0.12);
            float stripeCoord = vClothUv.x * 6.0;
            float stripeFrac = fract(stripeCoord);
            float stripeMask = smoothstep(0.05, 0.16, stripeFrac) * (1.0 - smoothstep(0.45, 0.56, stripeFrac));
            float ribCrease = mix(0.93, 1.04, 0.5 + 0.5 * cos(stripeFrac * 6.2831853));
            float valanceBand = smoothstep(0.82, 0.90, vClothUv.y);
            float hemEdge = mix(1.0, 0.88, smoothstep(0.93, 1.0, vClothUv.y));
            diffuseColor.rgb = mix(diffuseColor.rgb, warmLinen, stripeMask * uClothStripeMix);
            diffuseColor.rgb *= ribCrease * mix(1.0, 0.94, valanceBand) * hemEdge * foldShade * (1.0 + wash + weave) * hemi;
            // 눈 날씨 T1 천막/노점 지붕 상향 면 파우더 적설·서리 통일 (맑음·노을·비 uSnow=0 완전 불변)
            if (uSnow > 0.005) {
              float topY = gl_FrontFacing ? wn.y : -wn.y;
              float awningUp = smoothstep(0.24, 0.68, topY) * (1.0 - valanceBand * 0.75);
              float drift = 0.80 + 0.20 * twClothNoise(vClothWorldPos * 1.45);
              float frostHi = smoothstep(0.55, 0.90, topY) * 0.10;
              float cLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
              vec3 cooledAwning = mix(diffuseColor.rgb, vec3(cLuma) * mix(vec3(0.96, 0.98, 1.02), vec3(0.84, 0.90, 0.98), uNight), awningUp * uSnow * 0.42);
              vec3 snowCol = mix(vec3(0.91, 0.95, 0.99), vec3(0.76, 0.84, 0.95), uNight);
              float snowAmt = clamp((awningUp * drift * 0.74 + frostHi) * uSnow, 0.0, 0.82);
              diffuseColor.rgb = mix(cooledAwning, snowCol, snowAmt);
            }
          }
        }
        `,
      );
  };
  mat.needsUpdate = true;
}
