import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  OctahedronGeometry,
  Points,
  PointsMaterial,
  Vector3,
} from "three";

import { FRONT, SCOPE } from "../../engine/regions/maple/maple-layout.js";
import {
  getCachedConstellationNotes,
  listSavedConstellations,
  MAX_CONSTELLATION_EDGES,
  MAX_CONSTELLATIONS_PER_SEASON,
  SEASONAL_SKIES,
  type ConstellationSeason,
} from "./constellation-data.js";

const MAX_LINE_SEGMENTS = MAX_CONSTELLATIONS_PER_SEASON * MAX_CONSTELLATION_EDGES;
const MAX_LINE_VERTICES = MAX_LINE_SEGMENTS * 2;
const MAX_STAR_VERTICES = MAX_CONSTELLATIONS_PER_SEASON * 16;

export interface ConstellationStageDeps {
  readonly mapleOrigin: { readonly x: number; readonly z: number };
  readonly getGroundHeight: (x: number, z: number) => number;
  readonly getSeason: () => ConstellationSeason;
}

export interface ConstellationStageFrame {
  readonly elapsed: number;
  readonly night: number;
  readonly season: ConstellationSeason;
}

export interface ConstellationStageHandle {
  readonly group: Group;
  syncNotes(notes: Readonly<Record<string, string>>, season?: ConstellationSeason): void;
  setTelescopeOverlayOpen(open: boolean): void;
  update(frame: ConstellationStageFrame): void;
  dispose(): void;
}

/**
 * 단풍 천문대 망원경 반짝임 + 저장된 계절 별자리의 3D 하늘 투영 스테이지.
 * - 단풍 천문대 지역 밖에서는 틀의 거리 컬링으로 draw call 0.
 * - 천문대에서는 최대 3 draw call(망원경 렌즈 글린트 1 + 별자리 선 1 + 별점 1).
 */
export function createConstellationStage(deps: ConstellationStageDeps): ConstellationStageHandle {
  const group = new Group();
  group.name = "activity-maple-constellation";

  const scopeWorldX = deps.mapleOrigin.x + SCOPE.x;
  const scopeWorldZ = deps.mapleOrigin.z + SCOPE.z;
  const scopeGroundY = deps.getGroundHeight(scopeWorldX, scopeWorldZ);

  // 1. 망원경 위 은은한 별빛 표식 (1 draw call)
  const glintGeo = new OctahedronGeometry(0.14, 0);
  const glintMat = new MeshBasicMaterial({
    color: 0xffe8a3,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  const glintMesh = new Mesh(glintGeo, glintMat);
  glintMesh.position.set(scopeWorldX, scopeGroundY + 3.05, scopeWorldZ);
  group.add(glintMesh);

  // 2. 천문대 하늘에 떠 있는 저장 별자리 선 + 별점 (사전 할당 버퍼, 0-GC)
  const linePositions = new Float32Array(MAX_LINE_VERTICES * 3);
  const lineGeo = new BufferGeometry();
  const linePosAttr = new BufferAttribute(linePositions, 3);
  lineGeo.setAttribute("position", linePosAttr);
  lineGeo.setDrawRange(0, 0);
  const lineMat = new LineBasicMaterial({
    color: 0xffe69c,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  const skyLines = new LineSegments(lineGeo, lineMat);
  skyLines.frustumCulled = false;
  skyLines.renderOrder = 2;
  group.add(skyLines);

  const starPositions = new Float32Array(MAX_STAR_VERTICES * 3);
  const starGeo = new BufferGeometry();
  const starPosAttr = new BufferAttribute(starPositions, 3);
  starGeo.setAttribute("position", starPosAttr);
  starGeo.setDrawRange(0, 0);
  const starMat = new PointsMaterial({
    color: 0xfff5d6,
    size: 2.8,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  const skyStars = new Points(starGeo, starMat);
  skyStars.frustumCulled = false;
  skyStars.renderOrder = 3;
  group.add(skyStars);

  // 망원경 시선축 기준 직교 기저(forward, right, up)
  const scopeYaw = FRONT - 0.38;
  const forward = new Vector3(Math.sin(scopeYaw) * 0.76, 0.65, Math.cos(scopeYaw) * 0.76).normalize();
  const worldUp = new Vector3(0, 1, 0);
  const right = new Vector3().crossVectors(forward, worldUp).normalize();
  const skyUp = new Vector3().crossVectors(right, forward).normalize();
  const centerX = scopeWorldX + forward.x * 135;
  const centerY = scopeGroundY + 2.55 + forward.y * 135;
  const centerZ = scopeWorldZ + forward.z * 135;
  const SPAN = 92;

  function projectStar(nx: number, ny: number, out: Float32Array, offset: number): void {
    const u = (nx - 0.5) * SPAN;
    const v = (0.5 - ny) * SPAN;
    out[offset] = centerX + right.x * u + skyUp.x * v;
    out[offset + 1] = centerY + right.y * u + skyUp.y * v;
    out[offset + 2] = centerZ + right.z * u + skyUp.z * v;
  }

  let hasSkyGeometry = false;
  let telescopeOverlayOpen = false;
  let lastSeason: ConstellationSeason = deps.getSeason();
  let lastNotesRef: Readonly<Record<string, string>> = {};

  function syncSkyVisibility(): void {
    const show = hasSkyGeometry && !telescopeOverlayOpen;
    skyLines.visible = show;
    skyStars.visible = show;
  }

  function rebuildSkyGeometry(notes: Readonly<Record<string, string>>, season: ConstellationSeason): void {
    lastNotesRef = notes;
    lastSeason = season;

    const saved = listSavedConstellations(notes, season);
    const sky = SEASONAL_SKIES[season];
    let lineVertexCount = 0;
    let starVertexCount = 0;
    const usedStars = new Set<number>();

    for (const item of saved) {
      for (const [a, b] of item.edges) {
        if (lineVertexCount + 2 > MAX_LINE_VERTICES) break;
        const sa = sky.stars[a];
        const sb = sky.stars[b];
        if (!sa || !sb) continue;
        projectStar(sa.x, sa.y, linePositions, lineVertexCount * 3);
        projectStar(sb.x, sb.y, linePositions, (lineVertexCount + 1) * 3);
        lineVertexCount += 2;
        usedStars.add(a);
        usedStars.add(b);
      }
    }

    for (const idx of usedStars) {
      if (starVertexCount >= MAX_STAR_VERTICES) break;
      const star = sky.stars[idx];
      if (!star) continue;
      projectStar(star.x, star.y, starPositions, starVertexCount * 3);
      starVertexCount += 1;
    }

    linePosAttr.needsUpdate = true;
    starPosAttr.needsUpdate = true;
    lineGeo.setDrawRange(0, lineVertexCount);
    starGeo.setDrawRange(0, starVertexCount);
    hasSkyGeometry = lineVertexCount > 0;
    syncSkyVisibility();
  }

  return {
    group,
    syncNotes(notes, season) {
      rebuildSkyGeometry(notes, season ?? lastSeason);
    },
    setTelescopeOverlayOpen(open) {
      if (telescopeOverlayOpen === open) return;
      telescopeOverlayOpen = open;
      syncSkyVisibility();
    },
    update(frame) {
      const cachedNotes = getCachedConstellationNotes();
      if (frame.season !== lastSeason || cachedNotes !== lastNotesRef) {
        rebuildSkyGeometry(cachedNotes, frame.season);
      }

      // 망원경 위 별빛 글린트
      glintMesh.rotation.y = frame.elapsed * 1.1;
      glintMesh.position.y = scopeGroundY + 3.05 + Math.sin(frame.elapsed * 2.2) * 0.08;
      glintMat.opacity = 0.45 + 0.35 * (0.5 + 0.5 * Math.sin(frame.elapsed * 2.8)) + frame.night * 0.18;

      if (!hasSkyGeometry) return;

      // 밤·노을에는 또렷하게, 낮에도 천문대 하늘에 아주 은은히 별선이 남는다.
      const nightBoost = 0.22 + frame.night * 0.72;
      const twinkle = 0.88 + 0.12 * Math.sin(frame.elapsed * 1.7);
      lineMat.opacity = nightBoost * 0.68 * twinkle;
      starMat.opacity = nightBoost * 0.92 * twinkle;
    },
    dispose() {
      glintGeo.dispose();
      glintMat.dispose();
      lineGeo.dispose();
      lineMat.dispose();
      starGeo.dispose();
      starMat.dispose();
    },
  };
}
