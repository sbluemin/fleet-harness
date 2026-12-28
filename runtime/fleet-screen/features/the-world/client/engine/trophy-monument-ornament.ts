/**
 * 「더 월드」 마을 3D 전과 기념비(`trophy-statue.glb`) 명판 각인·성과 등급 장식 & 은은한 야간 받침 조명 모듈.
 *
 * - 정규화된 `trophy-statue.glb`(`targetHeight = 2.45m`)의 정면 황동 명판(`X=[-0.163,+0.178], Y=[0.637,0.835], Z=+0.453`)과
 *   팔각 석조 기단(`BaseStep1` r≈0.73m, `PedestalShaft` Y=[0.38,1.06]) 좌표에 밀착 정렬된다.
 * - 마을 완료 목표 수 · PR 수 · 봉인 결과물 수로 1~5단계 성과 등급을 산출해
 *   고해상도 음각 월계관·각인선 황동 명판 + 실제 3D 입체 별표 릴리프(1~5성) + 등급별 상단 문장/기단 장식을 차별화한다.
 * - 야간(`nightFactor`)에는 기단 하단 4모서리의 소형 매립 업라이트 렌즈, 부드러운 바닥 온백 링,
 *   받침 하단을 낮게 감싸는 저강도 프레넬 업라이트 워시만 켜져 과한 빛기둥·블룸 과노출 없이 '은은함'을 유지한다.
 */

import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DoubleSide,
  ExtrudeGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  RingGeometry,
  Path,
  ShaderMaterial,
  Shape,
  SRGBColorSpace,
} from "three";

import { chasedRelief, joinParts } from "./facility-geometry.js";
import { markSharedGeometry, markSharedMaterial } from "./instanced-buckets.js";

export type TrophyMonumentRank = 1 | 2 | 3 | 4 | 5;

export interface TrophyMonumentMetrics {
  readonly completedCount: number;
  readonly prCount: number;
  readonly evidenceCount: number;
  readonly overallTier?: number | undefined;
}

export interface TrophyMonumentOrnamentOptions extends TrophyMonumentMetrics {
  readonly toneHex: number;
}

export interface TrophyMonumentOrnamentHandle {
  readonly root: Group;
  readonly rank: TrophyMonumentRank;
  /** 야간·눈 상태에 맞춰 은은한 하단 업라이트와 명판 미세 반사를 0-GC로 갱신한다. */
  update(elapsed: number, nightFactor: number, snowStrength: number): void;
  /** 전용 머티리얼·캔버스 텍스처를 정리하고 부모에서 분리한다. */
  dispose(): void;
}

/**
 * 마을의 완료 목표 수 · PR 수 · 봉인 결과물 수를 바탕으로 1~5성 기념비 등급을 산출한다.
 *
 * - Rank 1 (1성): 전과관 진입(열린 후속 안건·검토 증거 등) — 단정한 고전 청동·황동 명판 + 잔가지 월계 + 중앙 1성
 * - Rank 2 (2성): 완료 1 + PR 1 (score 4~5) — 따뜻한 새틴 황동 + 대칭 쌍월계관 + 2성 + 상단 크레스트 바
 * - Rank 3 (3성): 완료 1 + PR 1 + 다수 증거(score 6~7) 또는 완료 2+ — 도금 황금 + 이중 월계관 + 3성 + 사령관 톤 문장 보석 + 기단 숄더 월계
 * - Rank 4 (4성): score 8~11 — 4성 아치 + 풍성한 쌍월계 + 상단 문장 보석 + 기단 숄더 장식
 * - Rank 5 (5성): score 12+ — 5성 왕관 아치 + 최상위 월계 + 기단 숄더·하단 금테 장식
 */
export function computeTrophyMonumentRank(metrics: TrophyMonumentMetrics): TrophyMonumentRank {
  const completed = Math.max(0, Math.floor(metrics.completedCount));
  const pr = Math.max(0, Math.floor(metrics.prCount));
  const evidence = Math.max(0, Math.floor(metrics.evidenceCount));
  const score = completed * 2 + pr * 2 + Math.min(3, evidence);
  if (score >= 12) return 5;
  if (score >= 8) return 4;
  if (score >= 6) return 3;
  if (score >= 4) return 2;
  return 1;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

// `trophy-statue.glb` 정규화(targetHeight=2.45m) 기준 정면 황동 명판 좌표
const PLAQUE_CX = 0.00765;
const PLAQUE_CY = 0.7359;
const PLAQUE_FRONT_Z = 0.4532;
const PLAQUE_W = 0.336;
const PLAQUE_H = 0.192;
const PUCK_ANGLES = [Math.PI * 0.25, Math.PI * 0.75, -Math.PI * 0.25, -Math.PI * 0.75] as const;
const PUCK_R = 0.735;

interface SharedOrnamentGeos {
  readonly plaquePlate: PlaneGeometry;
  readonly brassByRank: Map<TrophyMonumentRank, BufferGeometry>;
  readonly crestGem: CylinderGeometry;
  readonly baseFillet: RingGeometry;
  readonly masonry: BufferGeometry;
  readonly puckLens: CylinderGeometry;
  readonly groundPool: PlaneGeometry;
  readonly uplightSkirt: BufferGeometry;
}

let sharedGeos: SharedOrnamentGeos | null = null;
let sharedGeoRefCount = 0;

function disposeCanvasTexture(tex: CanvasTexture | null | undefined): void {
  if (!tex) return;
  const img = tex.image as unknown;
  if (typeof HTMLCanvasElement !== "undefined" && img instanceof HTMLCanvasElement) {
    img.width = 0;
    img.height = 0;
  }
  tex.dispose();
}

/** 등급별로 황동 장식 전체를 한 번만 세공한다. 별과 잎의 한가운데 능선이 빛을 받는다. */
function getBrassOrnament(geos: SharedOrnamentGeos, rank: TrophyMonumentRank): BufferGeometry {
  const cached = geos.brassByRank.get(rank);
  if (cached) return cached;
  const w = PLAQUE_W * 0.5;
  const h = PLAQUE_H * 0.5;
  const frame = new Shape();
  frame.moveTo(-w - 0.008, -h - 0.008);
  frame.lineTo(-w - 0.008, h + 0.008);
  if (rank >= 2) {
    const span = rank >= 3 ? 0.09 : 0.069;
    frame.lineTo(-span, h + 0.008);
    frame.lineTo(-span + 0.017, h + 0.022);
    frame.lineTo(0, h + 0.031);
    frame.lineTo(span - 0.017, h + 0.022);
    frame.lineTo(span, h + 0.008);
  }
  frame.lineTo(w + 0.008, h + 0.008);
  frame.lineTo(w + 0.008, -h - 0.008);
  frame.closePath();
  const inset = new Path();
  inset.moveTo(-w, -h);
  inset.lineTo(w, -h);
  inset.lineTo(w, h);
  inset.lineTo(-w, h);
  inset.closePath();
  frame.holes.push(inset);
  const bezel = new ExtrudeGeometry(frame, {
    depth: 0.008, bevelEnabled: true, bevelSize: 0.002, bevelThickness: 0.003, bevelSegments: 1,
  });
  bezel.translate(PLAQUE_CX, PLAQUE_CY, PLAQUE_FRONT_Z - 0.002);
  const parts: BufferGeometry[] = [bezel.deleteAttribute("uv")];
  const star: [number, number][] = [];
  for (let i = 0; i < 10; i += 1) {
    const r = i % 2 === 0 ? 1 : 0.46;
    const a = i * Math.PI / 5 + Math.PI / 2;
    star.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  const spacing = rank >= 5 ? 0.036 : rank === 4 ? 0.041 : rank === 3 ? 0.048 : 0.054;
  for (let i = 0; i < rank; i += 1) {
    const offset = i - (rank - 1) * 0.5;
    const size = rank >= 3 && offset === 0 ? 0.022 : 0.0185;
    const drop = rank >= 3 ? Math.abs(offset) * 0.0055 : 0;
    parts.push(chasedRelief(star, 0.009).scale(size, size, 1).translate(
      PLAQUE_CX + offset * spacing, PLAQUE_CY + 0.026 - drop, PLAQUE_FRONT_Z + 0.002,
    ));
  }
  if (rank >= 3) {
    const count = rank >= 4 ? 4 : 3;
    for (const side of [-1, 1]) {
      for (let i = 0; i < count; i += 1) {
        const angle = side * (0.2 + i * 0.19);
        const size = 1 + (count - i) * 0.07;
        const leaf = chasedRelief([
          [-0.037, 0], [-0.012, -0.011], [0.012, -0.009], [0.037, 0.003], [0.006, 0.011], [-0.015, 0.009],
        ], 0.012);
        leaf.scale(size, size, size).rotateZ(side * (0.28 + i * 0.08)).rotateY(angle);
        parts.push(leaf.translate(PLAQUE_CX + Math.sin(angle) * 0.455, 1.198 + i * 0.012, Math.cos(angle) * 0.455));
      }
    }
  }
  const geo = markSharedGeometry(joinParts(parts));
  geos.brassByRank.set(rank, geo);
  return geo;
}

/**
 * 매끈한 팔각 기단에 얇게 덧댄 다듬돌 켜와 이끼, 업라이트 몸통 4개를 한 메시로 굽는다.
 * 돌은 원래 면에서 1.4cm만 나오고 정면 명판 자리는 비워 둔다. 받침 외곽과 충돌 반경은 그대로다.
 */
function createMasonryGeometry(): BufferGeometry {
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const col = new Color();
  const shade = new Color();
  const push = (x: number, y: number, z: number, c: Color, k = 1): number => {
    positions.push(PLAQUE_CX + x, y, z);
    colors.push(c.r * k, c.g * k, c.b * k);
    return positions.length / 3 - 1;
  };
  const tones = [0xc4bba9, 0xb0aeaa, 0xd0c5b0, 0xa39f98, 0xbcb4a6] as const;
  // [아래 높이, 위 높이, 아래 반경, 위 반경] — GLB 팔각 꼭짓점 반경을 재서 옮긴 값.
  const bands: readonly (readonly [number, number, number, number])[] = [
    [0.012, 0.190, 0.782, 0.688],
    [0.208, 0.366, 0.622, 0.542],
    [0.386, 0.602, 0.444, 0.418],
    [0.610, 0.826, 0.417, 0.392],
    [0.834, 1.020, 0.391, 0.370],
  ];
  bands.forEach(([y0, y1, r0, r1], band) => {
    for (let face = 0; face < 8; face += 1) {
      if (band >= 3 && face === 2) continue;
      const a = face * Math.PI / 4;
      const nx = Math.cos(a);
      const nz = Math.sin(a);
      const pieces = band === 0 && face % 2 === 0 ? 2 : 1;
      for (let piece = 0; piece < pieces; piece += 1) {
        // 줄눈이 위아래 한 줄로 서지 않도록 넓은 돌과 좁은 돌을 면마다 바꾼다.
        const split = face % 4 === 0 ? 0.20 : -0.24;
        const from = piece === 0 ? -1 : split;
        const to = pieces === 1 || piece === 1 ? 1 : split;
        col.setHex(tones[(face * 3 + band * 2 + piece) % tones.length]!);
        const ring = (inset: number, proud: number, k: number): number[] =>
          ([[0, 0], [1, 0], [1, 1], [0, 1]] as const).map(([u, v]) => {
            const h = y1 - y0;
            const y = y0 + (v === 0 ? inset : h - inset);
            const r = r0 + (r1 - r0) * ((y - y0) / h);
            const half = r * Math.sin(Math.PI / 8);
            const lat = (u === 0 ? from * half + inset : to * half - inset);
            const out = r * Math.cos(Math.PI / 8) + proud;
            return push(nx * out - nz * lat, y, nz * out + nx * lat, col, k);
          });
        const back = ring(0.003, 0.002, 0.55);
        const front = ring(0.016, 0.014, 1);
        indices.push(front[0]!, front[2]!, front[1]!, front[0]!, front[3]!, front[2]!);
        for (let i = 0; i < 4; i += 1) {
          const j = (i + 1) % 4;
          indices.push(back[i]!, front[j]!, back[j]!, back[i]!, front[i]!, front[j]!);
        }
      }
    }
  });
  // 그늘진 턱에 얹힌 낮은 이끼
  for (const [angle, r, y, size] of [[2.75, 0.648, 0.196, 0.075], [-0.62, 0.648, 0.196, 0.085], [-1.72, 0.645, 0.196, 0.066], [3.55, 0.495, 0.376, 0.055]] as const) {
    col.setHex(0x86a052);
    shade.setHex(0x5f7d41);
    const cx = Math.cos(angle) * r;
    const cz = Math.sin(angle) * r;
    const top = push(cx, y + size * 0.42, cz, col, 1.06);
    const first = positions.length / 3;
    for (let i = 0; i < 6; i += 1) {
      const t = angle + i * Math.PI / 3;
      const radial = size * (0.62 + (i % 2) * 0.10);
      const along = size * (1.1 + (i % 3) * 0.12);
      const u = Math.cos(t - angle) * radial;
      const w = Math.sin(t - angle) * along;
      push(cx + Math.cos(angle) * u - Math.sin(angle) * w, y - 0.012, cz + Math.sin(angle) * u + Math.cos(angle) * w, shade);
    }
    for (let i = 0; i < 6; i += 1) indices.push(top, first + (i + 1) % 6, first + i);
  }
  const flat = new BufferGeometry();
  flat.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  flat.setAttribute("color", new BufferAttribute(new Float32Array(colors), 3));
  flat.setIndex(indices);
  const parts: BufferGeometry[] = [flat.toNonIndexed()];
  flat.dispose();
  parts[0]!.computeVertexNormals();
  const housing = new Color(0x3b352c);
  for (const a of PUCK_ANGLES) {
    const body = new CylinderGeometry(0.056, 0.068, 0.044, 8).deleteAttribute("uv").toNonIndexed();
    body.translate(PLAQUE_CX + Math.cos(a) * PUCK_R, 0.024, Math.sin(a) * PUCK_R);
    const n = body.getAttribute("position").count;
    body.setAttribute("color", new BufferAttribute(new Float32Array(n * 3).map((_, i) => housing.toArray()[i % 3]!), 3));
    parts.push(body);
  }
  return markSharedGeometry(joinParts(parts));
}

/**
 * 기단 하단(`y=0.03..0.82m`)에 밀착해 위로 부드럽게 사라지는 저프로파일 팔각 업라이트 워시 스커트.
 * 수직 빛기둥이 생기지 않도록 높이를 받침 하단(0.82m)으로 제한하고 UV.y로 0까지 완전 감쇠시킨다.
 */
function createUplightSkirtGeometry(): BufferGeometry {
  const segs = 24;
  const rings = 4;
  const ringHeights = [0.03, 0.20, 0.48, 0.82];
  const ringRadii = [0.785, 0.715, 0.615, 0.505];
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let ri = 0; ri < rings; ri += 1) {
    const y = ringHeights[ri]!;
    const r = ringRadii[ri]!;
    const v = ri / (rings - 1);
    for (let si = 0; si <= segs; si += 1) {
      const u = si / segs;
      const ang = u * Math.PI * 2;
      const cosA = Math.cos(ang);
      const sinA = Math.sin(ang);
      positions.push(cosA * r, y, sinA * r);
      normals.push(cosA, 0.22, sinA);
      uvs.push(u, v);
    }
  }
  const stride = segs + 1;
  for (let ri = 0; ri < rings - 1; ri += 1) {
    for (let si = 0; si < segs; si += 1) {
      const a = ri * stride + si;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute("normal", new BufferAttribute(new Float32Array(normals), 3));
  geo.setAttribute("uv", new BufferAttribute(new Float32Array(uvs), 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return markSharedGeometry(geo);
}

function acquireSharedGeos(): SharedOrnamentGeos {
  sharedGeoRefCount += 1;
  if (sharedGeos) return sharedGeos;
  const groundPool = new PlaneGeometry(2.55, 2.55);
  groundPool.rotateX(-Math.PI * 0.5);
  sharedGeos = {
    plaquePlate: markSharedGeometry(new PlaneGeometry(PLAQUE_W, PLAQUE_H)),
    brassByRank: new Map(),
    baseFillet: markSharedGeometry(new RingGeometry(0.71, 0.76, 8).rotateX(-Math.PI / 2).rotateY(Math.PI / 8)),
    crestGem: markSharedGeometry(new CylinderGeometry(0.018, 0.022, 0.012, 8)),
    masonry: createMasonryGeometry(),
    puckLens: markSharedGeometry(new CylinderGeometry(0.042, 0.044, 0.016, 8)),
    groundPool: markSharedGeometry(groundPool),
    uplightSkirt: createUplightSkirtGeometry(),
  };
  return sharedGeos;
}

function disposeSharedGeosPool(): void {
  if (!sharedGeos) return;
  sharedGeos.plaquePlate.dispose();
  for (const geo of sharedGeos.brassByRank.values()) geo.dispose();
  sharedGeos.crestGem.dispose();
  sharedGeos.baseFillet.dispose();
  sharedGeos.masonry.dispose();
  sharedGeos.puckLens.dispose();
  sharedGeos.groundPool.dispose();
  sharedGeos.uplightSkirt.dispose();
  sharedGeos = null;
}

function releaseSharedGeos(): void {
  if (sharedGeoRefCount > 0) {
    sharedGeoRefCount -= 1;
  }
  if (sharedGeoRefCount === 0) {
    disposeSharedGeosPool();
  }
}

export function disposeSharedTrophyOrnamentGeometries(): void {
  if (sharedGeoRefCount > 0) return;
  disposeSharedGeosPool();
}

function drawLaurelLeaf(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  len: number,
  wid: number,
  fill: string,
  stroke?: string,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(len * 0.48, -wid, len, 0);
  ctx.quadraticCurveTo(len * 0.48, wid, 0, 0);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }
  ctx.restore();
}

function drawEngravedStarOutline(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  fill: string,
  stroke: string,
): void {
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < 10; i += 1) {
    const r = i % 2 === 0 ? outerR : innerR;
    const a = (i * Math.PI) / 5 - Math.PI * 0.5;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 2.0;
  ctx.stroke();
  ctx.restore();
}

function createPlaqueTextures(
  rank: TrophyMonumentRank,
  prCount: number,
  completedCount: number,
): { readonly albedo: CanvasTexture; readonly bump: CanvasTexture } | null {
  if (typeof document === "undefined") return null;
  const W = 512;
  const H = 288;

  const albedoCanvas = document.createElement("canvas");
  albedoCanvas.width = W;
  albedoCanvas.height = H;
  const ctx = albedoCanvas.getContext("2d");

  const bumpCanvas = document.createElement("canvas");
  bumpCanvas.width = W;
  bumpCanvas.height = H;
  const bctx = bumpCanvas.getContext("2d");
  if (!ctx || !bctx) return null;

  // 등급별 황동 팔레트 (Rank 1 고전 청동 → Rank 2 새틴 황동 → Rank 3+ 깊은 도금 황금)
  const bgTop = rank >= 3 ? "#7b5418" : rank === 2 ? "#6e4d1c" : "#5e431f";
  const bgMid = rank >= 3 ? "#9b6d22" : rank === 2 ? "#865f24" : "#735327";
  const bgBot = rank >= 3 ? "#624011" : rank === 2 ? "#573c14" : "#4b3518";
  const reliefBright = rank >= 3 ? "#ffe7a3" : rank === 2 ? "#f6d687" : "#e5c273";
  const reliefMid = rank >= 3 ? "#e4b247" : rank === 2 ? "#d4a23f" : "#c1923d";
  const grooveDark = "#2d1d08";

  // 1. 바탕: 브러시드 황동 그라데이션 + 미세 수평 결
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, bgTop);
  grad.addColorStop(0.42, bgMid);
  grad.addColorStop(1, bgBot);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  bctx.fillStyle = "#767676";
  bctx.fillRect(0, 0, W, H);

  // 은은한 브러시드 결
  ctx.globalAlpha = 0.08;
  for (let y = 6; y < H - 6; y += 5) {
    ctx.fillStyle = y % 10 === 0 ? "#fff3cc" : "#221506";
    ctx.fillRect(10, y, W - 20, 1.5);
  }
  ctx.globalAlpha = 1;

  // 2. 이중 음각/양각 테두리 + 4모서리 리벳
  const drawFrame = (target: CanvasRenderingContext2D, outerCol: string, grooveCol: string, innerCol: string) => {
    target.strokeStyle = outerCol;
    target.lineWidth = 9;
    target.strokeRect(10, 10, W - 20, H - 20);

    target.strokeStyle = grooveCol;
    target.lineWidth = 4;
    target.strokeRect(20, 20, W - 40, H - 40);

    target.strokeStyle = innerCol;
    target.lineWidth = 3;
    target.strokeRect(27, 27, W - 54, H - 54);
  };
  drawFrame(ctx, reliefBright, grooveDark, reliefMid);
  drawFrame(bctx, "#ebebeb", "#242424", "#d6d6d6");

  // 코너 장식 리벳 4개
  const rivets: readonly [number, number][] = [
    [40, 40],
    [W - 40, 40],
    [40, H - 40],
    [W - 40, H - 40],
  ];
  for (const [rx, ry] of rivets) {
    ctx.beginPath();
    ctx.arc(rx, ry, 7, 0, Math.PI * 2);
    ctx.fillStyle = reliefBright;
    ctx.fill();
    ctx.strokeStyle = grooveDark;
    ctx.lineWidth = 2;
    ctx.stroke();

    bctx.beginPath();
    bctx.arc(rx, ry, 7, 0, Math.PI * 2);
    bctx.fillStyle = "#f2f2f2";
    bctx.fill();
  }

  // 3. 좌우 대칭 월계관 가지 릴리프 (등급이 높을수록 잎 수·아치 폭 확장)
  const leafPairs = rank >= 4 ? 7 : rank === 3 ? 6 : rank === 2 ? 5 : 4;
  const cx = W * 0.5;
  const wreathBaseY = H - 56;
  const wreathSpanX = rank >= 3 ? 168 : rank === 2 ? 156 : 142;

  for (const side of [-1, 1] as const) {
    const drawStemAndLeaves = (
      target: CanvasRenderingContext2D,
      stemColor: string,
      leafFill: string,
      leafEdge: string,
    ) => {
      target.save();
      target.strokeStyle = stemColor;
      target.lineWidth = 4.2;
      target.lineCap = "round";
      target.beginPath();
      target.moveTo(cx + side * 14, wreathBaseY + 4);
      target.bezierCurveTo(
        cx + side * (wreathSpanX * 0.65),
        wreathBaseY + 2,
        cx + side * (wreathSpanX * 1.06),
        H * 0.58,
        cx + side * (wreathSpanX * 0.86),
        62,
      );
      target.stroke();

      for (let i = 0; i < leafPairs; i += 1) {
        const t = (i + 0.55) / (leafPairs + 0.35);
        // 3차 베지에 점과 접선 근사
        const u = 1 - t;
        const p0x = cx + side * 14;
        const p0y = wreathBaseY + 4;
        const p1x = cx + side * (wreathSpanX * 0.65);
        const p1y = wreathBaseY + 2;
        const p2x = cx + side * (wreathSpanX * 1.06);
        const p2y = H * 0.58;
        const p3x = cx + side * (wreathSpanX * 0.86);
        const p3y = 62;

        const px = u * u * u * p0x + 3 * u * u * t * p1x + 3 * u * t * t * p2x + t * t * t * p3x;
        const py = u * u * u * p0y + 3 * u * u * t * p1y + 3 * u * t * t * p2y + t * t * t * p3y;
        const tx = 3 * u * u * (p1x - p0x) + 6 * u * t * (p2x - p1x) + 3 * t * t * (p3x - p2x);
        const ty = 3 * u * u * (p1y - p0y) + 6 * u * t * (p2y - p1y) + 3 * t * t * (p3y - p2y);
        const baseAng = Math.atan2(ty, tx);

        const len = 30 - t * 6 + (rank >= 3 ? 3 : 0);
        const wid = 9.5 - t * 1.6;
        // 바깥 잎 + 안쪽 잎 한 쌍
        drawLaurelLeaf(target, px, py, baseAng - side * 0.54, len, wid, leafFill, leafEdge);
        drawLaurelLeaf(target, px, py, baseAng + side * 0.48, len * 0.88, wid * 0.90, leafFill, leafEdge);
      }
      target.restore();
    };

    // 먼저 음각 그림자 살짝 오프셋 → 그 위에 양각 금빛 월계
    ctx.save();
    ctx.translate(0, 2.5);
    drawStemAndLeaves(ctx, grooveDark, grooveDark, grooveDark);
    ctx.restore();
    drawStemAndLeaves(ctx, reliefMid, reliefBright, "#6d480f");
    drawStemAndLeaves(bctx, "#d8d8d8", "#f6f6f6", "#303030");
  }

  // 하단 월계 리본 매듭
  ctx.beginPath();
  ctx.arc(cx, wreathBaseY + 2, 10, 0, Math.PI * 2);
  ctx.fillStyle = reliefBright;
  ctx.fill();
  ctx.strokeStyle = grooveDark;
  ctx.lineWidth = 2.2;
  ctx.stroke();

  bctx.beginPath();
  bctx.arc(cx, wreathBaseY + 2, 10, 0, Math.PI * 2);
  bctx.fillStyle = "#f4f4f4";
  bctx.fill();

  // 4. 중앙 별자리 음각 시트 (실제 3D 별 릴리프 뒤의 얕은 금빛 받침 고리)
  const starCount = rank;
  const starSpacing = starCount >= 5 ? 42 : starCount === 4 ? 48 : starCount === 3 ? 56 : starCount === 2 ? 62 : 0;
  for (let i = 0; i < starCount; i += 1) {
    const centered = i - (starCount - 1) * 0.5;
    const sx = cx + centered * starSpacing;
    const archDrop = Math.abs(centered) * (starCount >= 3 ? 6.5 : 0);
    const sy = 104 + archDrop;
    const isCenterStar = starCount % 2 === 1 && Math.abs(centered) < 0.01;
    const rOut = isCenterStar && starCount >= 3 ? 25 : 21;
    drawEngravedStarOutline(ctx, sx, sy, rOut, rOut * 0.45, "#6b4813", reliefBright);
    drawEngravedStarOutline(bctx, sx, sy, rOut, rOut * 0.45, "#424242", "#e8e8e8");
  }

  // 5. 별 아래 은은한 전과 각인선(완료 목표·PR 수에 따라 1~3줄 문양 각인, 가독 불가 미세 글자 대신 조형 선)
  const lineRows = completedCount > 0 || prCount > 0 ? (rank >= 3 ? 3 : 2) : 1;
  const lineWidths = [164, 122, 86];
  for (let li = 0; li < lineRows; li += 1) {
    const ly = 158 + li * 21;
    const halfW = (lineWidths[li] ?? 90) * 0.5;
    ctx.strokeStyle = grooveDark;
    ctx.lineWidth = 4.5;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(cx - halfW, ly + 2);
    ctx.lineTo(cx + halfW, ly + 2);
    ctx.stroke();

    ctx.strokeStyle = li === 0 ? reliefBright : reliefMid;
    ctx.lineWidth = 3.0;
    ctx.beginPath();
    ctx.moveTo(cx - halfW, ly);
    ctx.lineTo(cx + halfW, ly);
    ctx.stroke();

    bctx.strokeStyle = "#2b2b2b";
    bctx.lineWidth = 4.0;
    bctx.beginPath();
    bctx.moveTo(cx - halfW, ly + 1);
    bctx.lineTo(cx + halfW, ly + 1);
    bctx.stroke();

    bctx.strokeStyle = "#e6e6e6";
    bctx.lineWidth = 2.6;
    bctx.beginPath();
    bctx.moveTo(cx - halfW, ly - 1);
    bctx.lineTo(cx + halfW, ly - 1);
    bctx.stroke();
  }

  // PR 성과 보유 시 중앙 각인선 양옆 다이아몬드 문양 추가
  if (prCount > 0) {
    const dY = 158;
    const dOffset = 94;
    for (const s of [-1, 1] as const) {
      const dx = cx + s * dOffset;
      ctx.beginPath();
      ctx.moveTo(dx, dY - 6);
      ctx.lineTo(dx + 6, dY);
      ctx.lineTo(dx, dY + 6);
      ctx.lineTo(dx - 6, dY);
      ctx.closePath();
      ctx.fillStyle = reliefBright;
      ctx.fill();
      ctx.strokeStyle = grooveDark;
      ctx.lineWidth = 1.6;
      ctx.stroke();

      bctx.beginPath();
      bctx.moveTo(dx, dY - 6);
      bctx.lineTo(dx + 6, dY);
      bctx.lineTo(dx, dY + 6);
      bctx.lineTo(dx - 6, dY);
      bctx.closePath();
      bctx.fillStyle = "#f2f2f2";
      bctx.fill();
    }
  }

  const albedo = new CanvasTexture(albedoCanvas);
  albedo.colorSpace = SRGBColorSpace;
  albedo.anisotropy = 4;
  albedo.needsUpdate = true;

  const bump = new CanvasTexture(bumpCanvas);
  bump.anisotropy = 4;
  bump.needsUpdate = true;

  return { albedo, bump };
}

interface SharedTrophyLightMaterials {
  refCount: number;
  readonly masonryMat: MeshStandardMaterial;
  readonly puckLensMat: MeshStandardMaterial;
  readonly groundPoolMat: ShaderMaterial;
  readonly uplightSkirtMat: ShaderMaterial;
}

interface SharedPlaqueEntry {
  refCount: number;
  readonly albedo: CanvasTexture | null;
  readonly bump: CanvasTexture | null;
  readonly mat: MeshStandardMaterial;
}

interface SharedMaterialEntry {
  refCount: number;
  readonly mat: MeshStandardMaterial;
}

let sharedTrophyLightMats: SharedTrophyLightMaterials | null = null;
const sharedPlaquePool = new Map<string, SharedPlaqueEntry>();
const sharedBrassTrimPool = new Map<number, SharedMaterialEntry>();
const sharedGemPool = new Map<number, SharedMaterialEntry>();

function acquireSharedTrophyLightMats(): SharedTrophyLightMaterials {
  if (sharedTrophyLightMats) {
    sharedTrophyLightMats.refCount += 1;
    return sharedTrophyLightMats;
  }
  sharedTrophyLightMats = {
    refCount: 1,
    masonryMat: markSharedMaterial(
      new MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.88,
        metalness: 0.03,
        emissive: new Color(0x4a3216),
        emissiveIntensity: 0,
      }),
    ),
    puckLensMat: markSharedMaterial(
      new MeshStandardMaterial({
        color: 0xf4ebd8,
        roughness: 0.25,
        metalness: 0.05,
        emissive: new Color(0xffe9c2),
        emissiveIntensity: 0,
      }),
    ),
    groundPoolMat: markSharedMaterial(
      new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        uniforms: {
          uOpacity: { value: 0 },
          uColor: { value: new Color(0xffebd0) },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uOpacity;
          uniform vec3 uColor;
          varying vec2 vUv;
          void main() {
            vec2 p = (vUv - 0.5) * 2.0;
            float r = length(p);
            float innerMask = smoothstep(0.36, 0.56, r);
            float outerFade = pow(max(0.0, 1.0 - smoothstep(0.54, 1.0, r)), 1.9);
            float ang = atan(p.y, p.x);
            float scallop = 0.80 + 0.20 * cos(ang * 4.0 + 3.14159265);
            float alpha = innerMask * outerFade * scallop * uOpacity;
            if (alpha < 0.002) discard;
            gl_FragColor = vec4(uColor * alpha, alpha);
          }
        `,
      }),
    ),
    uplightSkirtMat: markSharedMaterial(
      new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        blending: AdditiveBlending,
        uniforms: {
          uOpacity: { value: 0 },
          uColor: { value: new Color(0xffe9c7) },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vWorldNormal;
          varying vec3 vWorldPos;
          void main() {
            vUv = uv;
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vWorldPos = wp.xyz;
            vWorldNormal = normalize(mat3(modelMatrix) * normal);
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uOpacity;
          uniform vec3 uColor;
          varying vec2 vUv;
          varying vec3 vWorldNormal;
          varying vec3 vWorldPos;
          void main() {
            float h = vUv.y;
            float bottomIn = smoothstep(0.0, 0.14, h);
            float topOut = pow(max(0.0, 1.0 - h), 2.55);
            float ang = vUv.x * 6.2831853;
            float scallop = 0.72 + 0.28 * cos(ang * 4.0 + 3.14159265);
            vec3 viewDir = normalize(cameraPosition - vWorldPos);
            float facing = pow(abs(dot(normalize(vWorldNormal), viewDir)), 1.25);
            float alpha = bottomIn * topOut * scallop * facing * uOpacity;
            if (alpha < 0.002) discard;
            gl_FragColor = vec4(uColor * alpha, alpha);
          }
        `,
      }),
    ),
  };
  return sharedTrophyLightMats;
}

function releaseSharedTrophyLightMats(): void {
  if (!sharedTrophyLightMats) return;
  sharedTrophyLightMats.refCount -= 1;
  if (sharedTrophyLightMats.refCount <= 0) {
    sharedTrophyLightMats.masonryMat.dispose();
    sharedTrophyLightMats.puckLensMat.dispose();
    sharedTrophyLightMats.groundPoolMat.dispose();
    sharedTrophyLightMats.uplightSkirtMat.dispose();
    sharedTrophyLightMats = null;
  }
}

function acquireSharedPlaque(
  rank: TrophyMonumentRank,
  prCount: number,
  completedCount: number,
): { readonly key: string; readonly entry: SharedPlaqueEntry } {
  const hasProgress = completedCount > 0 || prCount > 0 ? 1 : 0;
  const hasPr = prCount > 0 ? 1 : 0;
  const key = `${rank}:${hasProgress}:${hasPr}`;
  const existing = sharedPlaquePool.get(key);
  if (existing) {
    existing.refCount += 1;
    return { key, entry: existing };
  }
  const textures = createPlaqueTextures(rank, prCount, completedCount);
  const mat = markSharedMaterial(
    new MeshStandardMaterial({
      color: textures ? 0xffffff : 0xb8862b,
      map: textures?.albedo ?? null,
      bumpMap: textures?.bump ?? null,
      bumpScale: 0.018,
      roughness: rank >= 3 ? 0.34 : 0.42,
      metalness: rank >= 3 ? 0.72 : 0.62,
      emissive: new Color(0xffe1aa),
      emissiveIntensity: 0,
    }),
  );
  const entry: SharedPlaqueEntry = {
    refCount: 1,
    albedo: textures?.albedo ?? null,
    bump: textures?.bump ?? null,
    mat,
  };
  sharedPlaquePool.set(key, entry);
  return { key, entry };
}

function releaseSharedPlaque(key: string): void {
  const entry = sharedPlaquePool.get(key);
  if (!entry) return;
  entry.refCount -= 1;
  if (entry.refCount <= 0) {
    entry.mat.dispose();
    disposeCanvasTexture(entry.albedo);
    disposeCanvasTexture(entry.bump);
    sharedPlaquePool.delete(key);
  }
}

function acquireSharedBrassTrim(rank: TrophyMonumentRank): { readonly key: number; readonly mat: MeshStandardMaterial } {
  const key = rank >= 3 ? 3 : rank === 2 ? 2 : 1;
  const existing = sharedBrassTrimPool.get(key);
  if (existing) {
    existing.refCount += 1;
    return { key, mat: existing.mat };
  }
  const mat = markSharedMaterial(
    new MeshStandardMaterial({
      color: key === 3 ? 0xf5cc62 : key === 2 ? 0xe4b54a : 0xc89a3e,
      roughness: 0.28,
      metalness: 0.80,
      emissive: new Color(0xffdfa0),
      emissiveIntensity: 0,
    }),
  );
  sharedBrassTrimPool.set(key, { refCount: 1, mat });
  return { key, mat };
}

function releaseSharedBrassTrim(key: number): void {
  const entry = sharedBrassTrimPool.get(key);
  if (!entry) return;
  entry.refCount -= 1;
  if (entry.refCount <= 0) {
    entry.mat.dispose();
    sharedBrassTrimPool.delete(key);
  }
}

function acquireSharedGemMat(toneHex: number): MeshStandardMaterial {
  const existing = sharedGemPool.get(toneHex);
  if (existing) {
    existing.refCount += 1;
    return existing.mat;
  }
  const enamelCol = new Color(toneHex).lerp(new Color(0xf6d379), 0.36);
  const mat = markSharedMaterial(
    new MeshStandardMaterial({
      color: enamelCol,
      roughness: 0.24,
      metalness: 0.32,
      emissive: enamelCol.clone(),
      emissiveIntensity: 0.06,
    }),
  );
  sharedGemPool.set(toneHex, { refCount: 1, mat });
  return mat;
}

function releaseSharedGemMat(toneHex: number): void {
  const entry = sharedGemPool.get(toneHex);
  if (!entry) return;
  entry.refCount -= 1;
  if (entry.refCount <= 0) {
    entry.mat.dispose();
    sharedGemPool.delete(toneHex);
  }
}

export function createTrophyMonumentOrnament(
  options: TrophyMonumentOrnamentOptions,
): TrophyMonumentOrnamentHandle {
  const rank = computeTrophyMonumentRank(options);
  const geos = acquireSharedGeos();
  const root = new Group();
  root.name = `trophy-monument-ornament:rank-${rank}`;

  // 1. 각인 황동 명판 본체 (동일 등급·성과 플래그 조합은 512×288 캔버스·재질 공유)
  const plaquePoolHandle = acquireSharedPlaque(rank, options.prCount, options.completedCount);
  const plaqueMat = plaquePoolHandle.entry.mat;

  const plaqueMesh = new Mesh(geos.plaquePlate, plaqueMat);
  plaqueMesh.position.set(PLAQUE_CX, PLAQUE_CY, PLAQUE_FRONT_Z + 0.0018);
  plaqueMesh.castShadow = false;
  plaqueMesh.receiveShadow = true;
  root.add(plaqueMesh);

  // 2. 입체 황동 테두리 몰딩 + 3D 양각 별표 릴리프 (1~5성)
  const brassPoolHandle = acquireSharedBrassTrim(rank);
  const brassTrimMat = brassPoolHandle.mat;

  root.add(new Mesh(getBrassOrnament(geos, rank), brassTrimMat));

  // 3. 사령관 톤 법랑 문장
  let gemMat: MeshStandardMaterial | null = null;
  let gemToneKey: number | null = null;
  if (rank >= 3) {
    gemToneKey = options.toneHex;
    gemMat = acquireSharedGemMat(gemToneKey);
    const gemMesh = new Mesh(geos.crestGem, gemMat);
    gemMesh.rotation.x = Math.PI * 0.5;
    gemMesh.position.set(PLAQUE_CX, PLAQUE_CY + PLAQUE_H * 0.5 + 0.019, PLAQUE_FRONT_Z + 0.008);
    root.add(gemMesh);
  }

  if (rank >= 5) {
    // 수평 금테만 바닥 그림자를 받는다. 정면 양각과는 별개의 공유 팔각 띠.
    const baseFillet = new Mesh(geos.baseFillet, brassTrimMat);
    baseFillet.position.set(PLAQUE_CX, 0.204, 0);
    baseFillet.receiveShadow = true;
    root.add(baseFillet);
  }

  // 4. 은은한 야간 받침 업라이트 (전 기념비 공통 공유 머티리얼 풀)
  const lightMats = acquireSharedTrophyLightMats();
  const { masonryMat, puckLensMat, groundPoolMat, uplightSkirtMat } = lightMats;

  const masonry = new Mesh(geos.masonry, masonryMat);
  masonry.receiveShadow = true;
  root.add(masonry);
  for (const a of PUCK_ANGLES) {
    const lens = new Mesh(geos.puckLens, puckLensMat);
    lens.position.set(PLAQUE_CX + Math.cos(a) * PUCK_R, 0.048, Math.sin(a) * PUCK_R);
    root.add(lens);
  }

  const groundPoolMesh = new Mesh(geos.groundPool, groundPoolMat);
  groundPoolMesh.position.set(PLAQUE_CX, 0.026, 0);
  groundPoolMesh.renderOrder = 2;
  groundPoolMesh.visible = false;
  root.add(groundPoolMesh);

  const uplightSkirtMesh = new Mesh(geos.uplightSkirt, uplightSkirtMat);
  uplightSkirtMesh.position.set(PLAQUE_CX, 0, 0);
  uplightSkirtMesh.renderOrder = 3;
  uplightSkirtMesh.visible = false;
  root.add(uplightSkirtMesh);

  let disposed = false;

  return {
    root,
    rank,
    update(elapsed, nightFactor, snowStrength) {
      if (disposed) return;
      const nightFade = smoothstep(0.14, 0.82, nightFactor);
      const snowSoften = 1.0 - clamp01(snowStrength) * 0.16;
      // 아주 미세한 숨결(±4%)만 주어 정적인 플라스틱 발광을 피하고 은은함을 유지
      const breath = 0.96 + 0.04 * Math.sin(elapsed * 1.15);

      const active = nightFade > 0.01;
      // 블룸 임계값(1.08)보다 충분히 낮게 유지해 과노출·백색 빛기둥 원천 차단
      puckLensMat.emissiveIntensity = active ? nightFade * 0.64 * breath : 0;
      masonryMat.emissiveIntensity = active ? nightFade * 0.22 * snowSoften : 0;
      plaqueMat.emissiveIntensity = active ? nightFade * 0.20 * snowSoften : 0;
      brassTrimMat.emissiveIntensity = active ? nightFade * 0.26 * snowSoften : 0;
      if (gemMat) {
        gemMat.emissiveIntensity = 0.05 + nightFade * 0.26;
      }

      groundPoolMesh.visible = active;
      uplightSkirtMesh.visible = active;
      if (active) {
        groundPoolMat.uniforms["uOpacity"]!.value = nightFade * 0.19 * snowSoften * breath;
        uplightSkirtMat.uniforms["uOpacity"]!.value = nightFade * 0.12 * snowSoften * breath;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      root.removeFromParent();
      releaseSharedPlaque(plaquePoolHandle.key);
      releaseSharedBrassTrim(brassPoolHandle.key);
      if (gemToneKey !== null) {
        releaseSharedGemMat(gemToneKey);
      }
      releaseSharedTrophyLightMats();
      releaseSharedGeos();
    },
  };
}
