/** 지형 메쉬, 높이·지면 재질 조회, 걷기 판정과 이동 해소. */

import { Color, MeshStandardMaterial } from "three";

import type { WorldVillageSpec, WorldZoneSpec } from "../../../shared/world-types.js";
import { BROOK_REACH_MAX_Z, BROOK_REACH_MIN_Z, BROOK_SPAN_HALF_X, brookProfile, brookProfileInto, type MutableBrookSample } from "../brook-geometry.js";
import { NAVAL_BASE_ENABLED } from "../regions/naval-base/layout.js";
import { TERRAIN_COLOR_FRAGMENT, TERRAIN_FOG_FRAGMENT, TERRAIN_FRAGMENT_DECL, TERRAIN_NORMAL_FRAGMENT } from "../meadow-shaders.js";
import {
  WORLD_PLAY_RADIUS,
  WORLD_RIM_COLOR_END_RADIUS,
  WORLD_RIM_MIST_END_RADIUS,
  WORLD_RIM_MIST_START_RADIUS,
  WORLD_RIM_RISE_END_RADIUS,
  WORLD_RIM_SHOULDER_END_RADIUS,
  WORLD_RIM_SHOULDER_PEAK_RADIUS,
  WORLD_TERRAIN_SIZE,
} from "../world-scale.js";
import { BRIDGE_BANK_Y, BRIDGE_CACHE, getBridgeDeckHeight } from "./scene-bridges.js";
import type { SceneContext } from "./scene-context.js";
import { isInBrookChannel, meadowSunPatch, roadRibbonHalfWidth, smoothstep } from "./scene-math.js";
import { sampleMeadowHillOffset } from "./scene-meadow-hills.js";
import type { WorldRebuildPass } from "./scene-rebuild.js";
import { changedBounds, RebuildInputCollector, type RebuildInputs } from "./scene-rebuild-diff.js";
import { sinkGroundUnderRoads } from "./scene-road-bed.js";
import { addRoadInput, minRoadDistance } from "./scene-road-query.js";
import type { MeadowFootstepSurface, MeadowSurfaceType } from "./scene-types.js";
import { createTerrainTiles, type TerrainTiles } from "./scene-terrain-tiles.js";
import type { SceneFrame } from "./scene-update.js";
import { type EffectiveVillageTheme, resolveEffectiveVillageTheme } from "./scene-village-theme.js";

interface TerrainTerraceCache {
  readonly x: number;
  readonly z: number;
  readonly innerR: number;
  readonly outerR: number;
  readonly outerR2: number;
  readonly targetH: number;
}

/** 최근에 구한 땅 높이. 자리마다 칸 하나를 쓰고 겹치면 덮어쓴다. */
interface HeightMemo {
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly y: Float64Array;
  terraceKey: string;
}

/** 마을 바닥판 정점(마을마다 약 1,400개)이 재건 사이에도 남아 있을 만큼 둔다. */
const HEIGHT_MEMO_SIZE = 65536;

export interface TerrainState {
  terrainTiles: TerrainTiles;
  heightMemo: HeightMemo;
  /** `terrainTiles`를 마지막으로 칠할 때의 조건. */
  paintedInputs: RebuildInputs;
  paintVertex: (x: number, z: number, y: number, out: Color) => void;
  terrainMat: MeshStandardMaterial;
  terrainZoneCache: TerrainTerraceCache[];
  terrainVillageCache: TerrainTerraceCache[];
  brookScratchTerrain: MutableBrookSample;
  brookScratchWater: MutableBrookSample;
  brookScratchSurface: MutableBrookSample;
  terrainDayTint: Color;
  terrainNightTint: Color;
  sampleBaseHeight: (x: number, z: number) => number;
}

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initTerrainState(ctx: SceneContext): void {
  ctx.terrain.terrainZoneCache = [];
  ctx.terrain.terrainVillageCache = [];
  ctx.terrain.brookScratchTerrain = { centerZ: 0, halfWidth: 0 };
  ctx.terrain.brookScratchWater = { centerZ: 0, halfWidth: 0 };
  ctx.terrain.brookScratchSurface = { centerZ: 0, halfWidth: 0 };
  ctx.terrain.terrainDayTint = new Color(0xffffff);
  ctx.terrain.terrainNightTint = new Color(0x6d8ab8);
  ctx.terrain.paintVertex = () => {};
  ctx.terrain.heightMemo = {
    x: new Float64Array(HEIGHT_MEMO_SIZE).fill(Number.NaN),
    z: new Float64Array(HEIGHT_MEMO_SIZE),
    y: new Float64Array(HEIGHT_MEMO_SIZE),
    terraceKey: "",
  };
  ctx.terrain.paintedInputs = new Map();
  ctx.terrain.sampleBaseHeight = (x, z) => getTerrainBaseHeight(ctx, x, z);
}

/** 물길 단면과 지역의 길 선반이 뭉개지지 않는 격자 간격. */
const MEADOW_STEP = 2;
const BROOK_STEP = 0.5;

function requiredTerrainStep(ctx: SceneContext, minX: number, minZ: number, maxX: number, maxZ: number): number {
  let step = MEADOW_STEP;
  for (const { definition, placement } of ctx.regions.regionField.active) {
    const dx = Math.max(minX - placement.x, 0, placement.x - maxX);
    const dz = Math.max(minZ - placement.z, 0, placement.z - maxZ);
    if (Math.hypot(dx, dz) < placement.radius) step = Math.min(step, definition.ground.meshStep ?? MEADOW_STEP);
  }
  const fromX = Math.max(minX, -BROOK_SPAN_HALF_X);
  const toX = Math.min(maxX, BROOK_SPAN_HALF_X);
  for (let x = fromX; x <= toX; x += Math.max(1, (toX - fromX) / 8)) {
    const { centerZ, halfWidth } = brookProfile(x);
    const bank = halfWidth * 1.48 + 1;
    if (centerZ + bank > minZ && centerZ - bank < maxZ) return Math.min(step, BROOK_STEP);
  }
  return step;
}

/** 지형 메쉬와 지형 셰이더를 만든다. */
export function setupTerrainMesh(ctx: SceneContext): void {
  const {
    meadowAtmoColorUniform, meadowAtmoHighColorUniform, meadowNightUniform, meadowSnowUniform, meadowSunsetUniform,
    root, textures,
  } = ctx.core;

  const terrainMat = (ctx.terrain.terrainMat = new MeshStandardMaterial({
    vertexColors: true,
    map: textures.terrainMap,
    roughness: 0.90,
    metalness: 0.02,
  }));
  terrainMat.customProgramCacheKey = () => "the-world-terrain-atmo-v19";
  terrainMat.onBeforeCompile = (shader) => {
    shader.uniforms["uPlazaStone"] = { value: textures.villageFlagstoneMap };
    shader.uniforms["uTurf"] = { value: textures.turfTile };
    shader.uniforms["uEarth"] = { value: textures.earthTile };
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.uniforms["uSunset"] = meadowSunsetUniform;
    shader.uniforms["uAtmoColor"] = meadowAtmoColorUniform;
    shader.uniforms["uAtmoHighColor"] = meadowAtmoHighColorUniform;
    shader.vertexShader = `varying vec3 vTerrainWorldPos;\nvarying vec3 vTerrainWorldNormal;\n` + shader.vertexShader
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vTerrainWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
        `,
      );
    shader.fragmentShader = TERRAIN_FRAGMENT_DECL + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        TERRAIN_COLOR_FRAGMENT,
      )
      .replace(
        "#include <normal_fragment_maps>",
        TERRAIN_NORMAL_FRAGMENT,
      )
      .replace(
        "#include <fog_fragment>",
        TERRAIN_FOG_FRAGMENT,
      );
  };
  ctx.terrain.terrainTiles = createTerrainTiles({
    parent: root,
    material: terrainMat,
    size: WORLD_TERRAIN_SIZE,
    height: ctx.terrain.sampleBaseHeight,
    paint: (x, z, y, out) => ctx.terrain.paintVertex(x, z, y, out),
    requiredStep: (minX, minZ, maxX, maxZ) => requiredTerrainStep(ctx, minX, minZ, maxX, maxZ),
    sink: (grid, drop) => sinkGroundUnderRoads(ctx, grid, drop),
  });
}

/** 카메라 둘레의 지형을 촘촘하게 유지한다. */
export function updateTerrainTiles(ctx: SceneContext, frame: SceneFrame): void {
  const { cameraPos } = frame;
  if (cameraPos) ctx.terrain.terrainTiles.update(cameraPos.x, cameraPos.y, cameraPos.z);
}

export function syncTerrainTerraceCaches(
  ctx: SceneContext,
  zones: readonly WorldZoneSpec[],
  villages: readonly WorldVillageSpec[],
): void {
  const nextZones: TerrainTerraceCache[] = [];
  for (let i = 0; i < zones.length; i += 1) {
    const zone = zones[i]!;
    // 캠프는 길과 지형을 만든 뒤에도 생기고 사라진다. 땅 높이를 바꾸면 이미 깔린 길이 묻힌다.
    if (zone.kind === "village" || zone.kind === "outpost" || (NAVAL_BASE_ENABLED && zone.kind === "plaza")) continue;
    const flatR = zone.kind === "plaza" ? 17.0 : 6.4;
    const outerR = flatR + 5.5;
    nextZones.push({
      x: zone.x,
      z: zone.z,
      innerR: flatR - 1.2,
      outerR,
      outerR2: outerR * outerR,
      targetH: zone.kind === "plaza" ? 0.36 : zone.kind === "garden" ? 0.58 : 0.44,
    });
  }
  ctx.terrain.terrainZoneCache = nextZones;

  const nextVillages: TerrainTerraceCache[] = [];
  for (let i = 0; i < villages.length; i += 1) {
    const village = villages[i]!;
    const flatR = village.radius + 0.9;
    const outerR = flatR + 4.8;
    nextVillages.push({
      x: village.x,
      z: village.z,
      innerR: flatR - 0.8,
      outerR,
      outerR2: outerR * outerR,
      targetH: 0.44 + Math.min(0.24, village.overallTier * 0.045),
    });
  }
  ctx.terrain.terrainVillageCache = nextVillages;
  // 땅 높이가 재건 때 바뀌는 것은 테라스뿐이다. 하나라도 달라지면 기억한 높이를 모두 버린다.
  const terraceKey = [...nextZones, ...nextVillages].map((t) => `${t.x},${t.z},${t.innerR},${t.outerR},${t.targetH}`).join("|");
  if (terraceKey !== ctx.terrain.heightMemo.terraceKey) {
    ctx.terrain.heightMemo.terraceKey = terraceKey;
    ctx.terrain.heightMemo.x.fill(Number.NaN);
  }
}

/** 연속 초원 지형 높이 계산 (마을 테라스 평탄화 + 플레이 반경 이후 산맥 상승 + 마른 골짜기 음수 침하 방지) */
export function getTerrainBaseHeight(ctx: SceneContext, x: number, z: number): number {
  // 물체 하나를 놓을 때 같은 자리를 여러 번 묻는다(놓을지 판단, 접지 그림자, 차폐물).
  const { heightMemo } = ctx.terrain;
  const slot = (Math.imul(Math.trunc(x * 1024), 73856093) ^ Math.imul(Math.trunc(z * 1024), 19349663)) & (HEIGHT_MEMO_SIZE - 1);
  if (heightMemo.x[slot] === x && heightMemo.z[slot] === z) return heightMemo.y[slot]!;
  const y = computeTerrainBaseHeight(ctx, x, z);
  heightMemo.x[slot] = x;
  heightMemo.z[slot] = z;
  heightMemo.y[slot] = y;
  return y;
}

function computeTerrainBaseHeight(ctx: SceneContext, x: number, z: number): number {
  const { brookScratchTerrain } = ctx.terrain;
  const { regionField } = ctx.regions;
  const rCenter2 = x * x + z * z;

  // 기본 초원 높이를 0.56으로 안정화하고 마른 저지대 하한을 0.24m로 클램프 → 오직 시냇물 수로만 0 이하로 파짐
  let h = 0.56
    + Math.sin(x * 0.065) * Math.cos(z * 0.062) * 0.42
    + Math.sin((x + z) * 0.11) * 0.14
    + Math.cos((x - z * 1.2) * 0.045) * 0.22;
  if (h < 0.24) h = 0.24;
  h += sampleMeadowHillOffset(x, z);

  // 원경 목초지 언덕 & 산맥 실루엣 (이동 반경 밖에서 부드럽게 솟아오름)
  if (rCenter2 > WORLD_PLAY_RADIUS * WORLD_PLAY_RADIUS) {
    const rCenter = Math.sqrt(rCenter2);
    const rimT = smoothstep(WORLD_PLAY_RADIUS, WORLD_RIM_RISE_END_RADIUS, rCenter);
    const ang = Math.atan2(z, x);
    const ridge = 1.0 + 0.46 * Math.sin(ang * 5.0 + 0.7) + 0.26 * Math.cos(ang * 9.0);
    // 앞 언덕의 둥근 어깨와 뒤 능선의 안부를 엇갈리게 배치한다. 플레이 반경 안쪽은 그대로 둔다.
    const fold = Math.sin(ang * 13 + Math.cos(ang * 4) * 1.5);
    const shoulder = smoothstep(WORLD_PLAY_RADIUS + 12, WORLD_RIM_SHOULDER_PEAK_RADIUS, rCenter + fold * 12) * (1 - smoothstep(WORLD_RIM_SHOULDER_PEAK_RADIUS, WORLD_RIM_SHOULDER_END_RADIUS, rCenter));
    h += shoulder * (6 + fold * 4) + rimT * rimT * (42 * ridge - fold * 4);
  }

  // 광장 · 정원 · 아웃포스트 평탄화 테라스
  for (let zi = 0; zi < ctx.terrain.terrainZoneCache.length; zi += 1) {
    const zc = ctx.terrain.terrainZoneCache[zi]!;
    const dx = x - zc.x;
    const dz = z - zc.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < zc.outerR2) {
      const w = 1 - smoothstep(zc.innerR, zc.outerR, Math.sqrt(d2));
      h = h * (1 - w) + zc.targetH * w;
    }
  }

  // 사령관별 마을 평탄화 테라스 (발전도가 높을수록 살짝 돋운 기단 테라스)
  for (let vi = 0; vi < ctx.terrain.terrainVillageCache.length; vi += 1) {
    const vc = ctx.terrain.terrainVillageCache[vi]!;
    const dx = x - vc.x;
    const dz = z - vc.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < vc.outerR2) {
      const w = 1 - smoothstep(vc.innerR, vc.outerR, Math.sqrt(d2));
      h = h * (1 - w) + vc.targetH * w;
    }
  }

  h = regionField.height(x, z, h);

  // 4개 목교 양안 교대 진입부 완만 평탄화 (양끝이 BRIDGE_BANK_Y=0.44m 지반과 턱·침수 없이 자연 접합)
  for (let bi = 0; bi < BRIDGE_CACHE.length; bi += 1) {
    const bc = BRIDGE_CACHE[bi]!;
    const br = bc.spec;
    const dxB = x - br.x;
    const dzB = z - br.z;
    if (dxB * dxB + dzB * dzB > bc.maxTerraceR2) continue;
    const absX = Math.abs(dxB * bc.cosYaw - dzB * bc.sinYaw);
    const absZ = Math.abs(dxB * bc.sinYaw + dzB * bc.cosYaw);
    if (absX < br.deckHalfWidth + 3.4 && absZ < br.halfSpan + 3.8) {
      const wx = 1 - smoothstep(br.deckHalfWidth + 0.6, br.deckHalfWidth + 3.4, absX);
      const wz = 1 - smoothstep(br.halfSpan + 0.8, br.halfSpan + 3.8, absZ);
      const w = wx * wz;
      h = h * (1 - w) + BRIDGE_BANK_Y * w;
    }
  }

  // 시냇물 & 연못 수로 조각 (±BROOK_SPAN_HALF_X 전역, 양단 샘물 바위 안쪽까지 연속 굴착 + 수면 알파 페이드와 1:1 정렬)
  if (Math.abs(x) < BROOK_SPAN_HALF_X + 2.5 && z > BROOK_REACH_MIN_Z && z < BROOK_REACH_MAX_Z) {
    const bp = brookProfileInto(x, brookScratchTerrain);
    const centerZ = bp.centerZ;
    const halfWidth = bp.halfWidth;
    const bd = Math.abs(z - centerZ);
    const bankOuter = halfWidth * 1.48 + 0.35;
    if (bd < bankOuter) {
      const bankFactor = 1 - smoothstep(halfWidth * 0.56, bankOuter, bd);
      const waterSubmerge = 1 - smoothstep(halfWidth * 0.78, halfWidth * 1.08, bd);
      const edgeFade = 1 - smoothstep(BROOK_SPAN_HALF_X - 2.5, BROOK_SPAN_HALF_X + 1.5, Math.abs(x));
      const carveW = bankFactor * edgeFade;
      let carved = h * (1 - carveW) + (-0.58) * carveW;
      const subW = waterSubmerge * edgeFade;
      if (subW > 0.001) {
        const shelfCap = -0.11 * subW + carved * (1 - subW);
        carved = Math.min(carved, shelfCap);
      }
      h = carved;
    }
  }

  return h;
}

export function getGroundHeight(ctx: SceneContext, x: number, z: number): number {
  const { regionField } = ctx.regions;
  const bridgeY = getBridgeDeckHeight(x, z) ?? regionField.deckHeight(x, z);
  const terrainY = getTerrainBaseHeight(ctx, x, z);
  return bridgeY !== null ? Math.max(terrainY, bridgeY) : terrainY;
}

export function getWaterLevel(ctx: SceneContext, x: number, z: number): number | null {
  const { brookScratchWater } = ctx.terrain;
  const { regionField } = ctx.regions;
  const regionWater = regionField.waterLevel(x, z);
  if (regionWater !== null) {
    return getTerrainBaseHeight(ctx, x, z) < regionWater ? regionWater : null;
  }
  if (Math.abs(x) < BROOK_SPAN_HALF_X + 2.5 && z > BROOK_REACH_MIN_Z && z < BROOK_REACH_MAX_Z) {
    const bp = brookProfileInto(x, brookScratchWater);
    if (Math.abs(z - bp.centerZ) < bp.halfWidth * 1.48 + 0.35 && getTerrainBaseHeight(ctx, x, z) < -0.02) {
      return -0.045;
    }
  }
  return null;
}

export function isOnDeck(ctx: SceneContext, x: number, z: number): boolean {
  const { regionField } = ctx.regions;
  return getBridgeDeckHeight(x, z) !== null || regionField.deckHeight(x, z) !== null;
}

export function isWaterBlocked(ctx: SceneContext, x: number, z: number): boolean {
  const { brookScratchWater } = ctx.terrain;
  const { regionField } = ctx.regions;
  if (regionField.isBlocked(x, z, ctx.terrain.sampleBaseHeight)) return true;
  if (Math.abs(x) >= BROOK_SPAN_HALF_X + 2.5 || z <= BROOK_REACH_MIN_Z || z >= BROOK_REACH_MAX_Z) return false;
  const bp = brookProfileInto(x, brookScratchWater);
  if (Math.abs(z - bp.centerZ) >= bp.halfWidth * 1.48 + 0.35) return false;
  if (isOnDeck(ctx, x, z)) return false;
  return getTerrainBaseHeight(ctx, x, z) < -0.02;
}

/** 길찾기·직접 조작·미끄러짐이 같은 건물 외곽을 사용한다. */
export function isGroundBlocked(ctx: SceneContext, x: number, z: number, radius = 0.45): boolean {
  if (NAVAL_BASE_ENABLED && ctx.regions.navalFootprints) {
    for (const box of ctx.regions.navalFootprints) {
      const dx = Math.max(box.x0 - x, 0, x - box.x1);
      const dz = Math.max(box.z0 - z, 0, z - box.z1);
      if (dx * dx + dz * dz <= radius * radius) return true;
    }
  }
  return isWaterBlocked(ctx, x, z);
}

export function isWalkable(ctx: SceneContext, x: number, z: number, actorRadius = 0.46): boolean {
  const { colliderGrid, gridQueryScratch } = ctx.spatial;
  const lim = WORLD_PLAY_RADIUS - 0.5;
  if (x * x + z * z > lim * lim) return false;
  if (isGroundBlocked(ctx, x, z, actorRadius)) return false;
  const queryPad = actorRadius + ctx.spatial.maxColliderRadius;
  const hitCount = colliderGrid.queryBox(
    x - queryPad,
    z - queryPad,
    x + queryPad,
    z + queryPad,
    gridQueryScratch,
  );
  for (let k = 0; k < hitCount; k += 1) {
    const col = ctx.spatial.colliders[gridQueryScratch[k]!]!;
    const minR = col.r + actorRadius;
    const dx = x - col.x;
    const dz = z - col.z;
    if (dx * dx + dz * dz < minR * minR) return false;
  }
  return true;
}

export function resolveMovement(ctx: SceneContext, curX: number, curZ: number, nextX: number, nextZ: number, actorRadius = 0.45): { x: number; z: number } {
  const { colliderGrid, gridQueryScratch } = ctx.spatial;
  let rx = nextX;
  let rz = nextZ;

  // 1. 외곽 목장 경계 (플레이 반경 부드러운 원형 클램프)
  const distFromOrigin2 = rx * rx + rz * rz;
  if (distFromOrigin2 > WORLD_PLAY_RADIUS * WORLD_PLAY_RADIUS) {
    const s = WORLD_PLAY_RADIUS / Math.sqrt(distFromOrigin2);
    rx *= s;
    rz *= s;
  }

  // 2. 건물·나무·우물·모닥불 원형 슬라이딩 충돌 해소 (2패스 반복으로 인접 콜라이더 간 끼임·관통 방지, 0-GC 공간 격자 조회)
  const queryPad = actorRadius + ctx.spatial.maxColliderRadius;
  for (let pass = 0; pass < 2; pass += 1) {
    let pushed = false;
    const hitCount = colliderGrid.queryBox(
      rx - queryPad,
      rz - queryPad,
      rx + queryPad,
      rz + queryPad,
      gridQueryScratch,
    );
    for (let k = 0; k < hitCount; k += 1) {
      const col = ctx.spatial.colliders[gridQueryScratch[k]!]!;
      const minR = col.r + actorRadius;
      const dx = rx - col.x;
      const dz = rz - col.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < minR * minR) {
        if (d2 > 0.0001 * 0.0001) {
          const invD = minR / Math.sqrt(d2);
          rx = col.x + dx * invD;
          rz = col.z + dz * invD;
        } else {
          rx = curX;
          rz = curZ;
        }
        pushed = true;
      }
    }
    if (!pushed) break;
  }

  // 3. 시냇물 침수 방지 (양쪽 목교 난간 슬라이딩 + 강변 슬라이딩)
  if (isGroundBlocked(ctx, rx, rz, actorRadius)) {
    let resolvedOnBridge = false;
    for (let bi = 0; bi < BRIDGE_CACHE.length; bi += 1) {
      const bc = BRIDGE_CACHE[bi]!;
      const bridge = bc.spec;
      const curDx = curX - bridge.x;
      const curDz = curZ - bridge.z;
      const curLocalX = curDx * bc.cosYaw - curDz * bc.sinYaw;
      const curLocalZ = curDx * bc.sinYaw + curDz * bc.cosYaw;
      if (Math.abs(curLocalX) <= bridge.deckHalfWidth && Math.abs(curLocalZ) <= bridge.halfSpan + 0.5) {
        const nextDx = rx - bridge.x;
        const nextDz = rz - bridge.z;
        const nextLocalX = nextDx * bc.cosYaw - nextDz * bc.sinYaw;
        const nextLocalZ = nextDx * bc.sinYaw + nextDz * bc.cosYaw;
        const clampedLocalX = Math.max(-bridge.walkHalfWidth, Math.min(bridge.walkHalfWidth, nextLocalX));
        const clampedLocalZ = Math.max(-bridge.halfSpan, Math.min(bridge.halfSpan, nextLocalZ));
        const slidX = bridge.x + clampedLocalX * bc.cosYaw + clampedLocalZ * bc.sinYaw;
        const slidZ = bridge.z - clampedLocalX * bc.sinYaw + clampedLocalZ * bc.cosYaw;
        if (!isGroundBlocked(ctx, slidX, slidZ, actorRadius)) {
          rx = slidX;
          rz = slidZ;
          resolvedOnBridge = true;
          break;
        }
      }
    }
    if (!resolvedOnBridge) {
      if (!isGroundBlocked(ctx, rx, curZ, actorRadius)) {
        rz = curZ;
      } else if (!isGroundBlocked(ctx, curX, rz, actorRadius)) {
        rx = curX;
      } else {
        rx = curX;
        rz = curZ;
      }
    }
  }

  return { x: rx, z: rz };
}

/** 땅의 높이와 색을 정하는 것 가운데 재건 때 바뀔 수 있는 것. */
function collectTerrainInputs(ctx: SceneContext, villages: readonly WorldVillageSpec[]): RebuildInputs {
  const inputs = new RebuildInputCollector();
  for (const v of villages) {
    inputs.addCircle(`v${v.x},${v.z},${v.radius},${v.gateAngle},${v.overallTier},${resolveEffectiveVillageTheme(v)}`, v.x, v.z, v.radius + 6);
  }
  for (const t of ctx.terrain.terrainZoneCache) inputs.addCircle(`t${t.x},${t.z},${t.outerR},${t.targetH}`, t.x, t.z, t.outerR);
  for (const segment of ctx.roads.roadSegments) addRoadInput(inputs, segment);
  return inputs.finish();
}

/** 마을·길에 맞춰 지형 색을 정하고 지형을 다시 만든다. */
export function paintTerrain(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { regionField, regionTintScratch } = ctx.regions;
  const { villages } = pass;

  // 2. 지형 정점 높이 & 정점 컬러 페인팅 (지브리 수채화 초원 패치 + 마을 테라스 바닥 승격)
  const cGrassRich = new Color(0x4bb654);
  const cGrassSun = new Color(0x79dc5d);
  const cGrassGold = (pass.cGrassGold = new Color(0x9ce05a));
  const cGrassDeep = (pass.cGrassDeep = new Color(0x348e48));
  const cPath = new Color(0xdac49b);
  const cGravel = new Color(0xcfc3ab);
  const cCobble = new Color(0xcbc2b0);
  const cCourtyard = new Color(0xd5ccb9);
  const cVillageWarmTint = new Color(0xbfb59b);
  const cSakuraFloor = new Color(0xe4d2d6);
  const cCitadelFloor = new Color(0xcbd3dc);
  const cAutumnFloor = new Color(0xe4cca4);
  const cSnowFloor = new Color(0xeaf4fc);
  const cSnowRim = new Color(0xd6e8f8);
  const cBank = new Color(0xdcc9a4);
  const cBankWet = new Color(0x9a8c72);
  const cHillCrest = new Color(0x78b26a);
  const cHillSlope = new Color(0x529265);
  const cHillHollow = new Color(0x3b715c);
  const cHillMist = new Color(0x5d8b86);
  pass.tmpCol = new Color();
  const villageThemes: readonly EffectiveVillageTheme[] = villages.map((v) => resolveEffectiveVillageTheme(v));
  const villageStonePaved: readonly boolean[] = villages.map((v, idx) => v.overallTier >= 3 || villageThemes[idx] === "citadel");

  ctx.terrain.paintVertex = (vx, vz, vy, tmpCol) => {
    const patch = meadowSunPatch(vx, vz);
    const sunHill = smoothstep(0.54, 1.04, vy);
    const cloverSweep = Math.sin(vx * 0.052 + vz * 0.068 + Math.cos(vz * 0.031) * 1.5) * 0.5 + 0.5;
    tmpCol.copy(cGrassRich).lerp(cGrassSun, patch * (0.68 + cloverSweep * 0.16));
    tmpCol.lerp(cGrassGold, (sunHill * 0.44 + cloverSweep * 0.12) * patch);
    const shadePatch = Math.cos((vx - vz) * 0.075 + Math.sin(vx * 0.04) * 1.4) * 0.5 + 0.5;
    tmpCol.lerp(cGrassDeep, shadePatch * (0.46 - patch * 0.30));

    // 오솔길 & 광장 석재 바닥 블렌딩 (시냇물 수로 외부에서는 저지대 절단 없이 100% 연속 유지; 석재 포장 광장 내부 맨흙 배어남 억제)
    const roadInfo = minRoadDistance(ctx, vx, vz);
    if (roadInfo.dist < roadInfo.halfWidth + 1.05 && !isInBrookChannel(vx, vz, 0.25)) {
      let roadMask = 1;
      for (let vi = 0; vi < villages.length; vi += 1) {
        if (!villageStonePaved[vi]) continue;
        const v = villages[vi]!;
        const dxV = vx - v.x;
        const dzV = vz - v.z;
        const dv = Math.hypot(dxV, dzV);
        if (dv < v.radius + 3.45) {
          let dGate = Math.abs(Math.atan2(dzV, dxV) - v.gateAngle);
          if (dGate > Math.PI) dGate = Math.PI * 2 - dGate;
          const gateBlend = 1 - smoothstep(0.32, 0.62, dGate);
          const innerR = v.radius + (1 - gateBlend) * 0.25 - gateBlend * 0.55;
          const outerR = v.radius + 0.25 + (1 - gateBlend) * 3.20;
          if (dv < outerR) {
            const m = smoothstep(innerR, outerR, dv);
            if (m < roadMask) roadMask = m;
          }
        }
      }
      if (roadMask > 0.004) {
        // 길 색은 리본이 낸다. 정점 간격(2m)으로 번진 황토가 길 밖에 뿌연 띠로 남지 않게 가운데에만 옅게 깐다.
        const edge = roadInfo.dist / roadRibbonHalfWidth(roadInfo.halfWidth);
        const undercoat = 1 - smoothstep(0.10, 0.62, edge);
        const isPlazaCore = !NAVAL_BASE_ENABLED && Math.hypot(vx, vz + 1.6) < 5.0;
        tmpCol.lerp(isPlazaCore ? cCobble : cPath, undercoat * roadMask * (isPlazaCore ? 0.88 : 0.36));
      }
    }

    // 사령관별 마을 테라스 바닥 승격 (실효 테마 + 종합 발전도 연동 · 일반 테마는 울타리 boundaryR=v.radius-0.15 안쪽으로 정합)
    if (!isInBrookChannel(vx, vz, 0.2)) {
      for (let vi = 0; vi < villages.length; vi += 1) {
        const v = villages[vi]!;
        const dxV = vx - v.x;
        const dzV = vz - v.z;
        const maxVR = v.radius + 2.6;
        if (dxV * dxV + dzV * dzV >= maxVR * maxVR) continue;
        const theme = villageThemes[vi]!;
        const dv = Math.sqrt(dxV * dxV + dzV * dzV);
        if (theme === "snow") {
          const outerR = v.radius + 2.6;
          if (dv < outerR) {
            const coreW = 1 - smoothstep(v.radius - 0.6, v.radius + 1.1, dv);
            const rimW = 1 - smoothstep(v.radius - 0.2, outerR, dv);
            tmpCol.lerp(cSnowRim, rimW * 0.72);
            tmpCol.lerp(cSnowFloor, coreW * 0.86);
            break;
          }
        } else if (villageStonePaved[vi] && dv < v.radius + 1.35) {
          // 석재 포장 광장(Tier 3 이상·citadel): 성벽 안쪽은 균일한 석재 기단 색조를 유지하고 바깥 잔디·길 경계만 부드럽게 블렌딩
          const vw = 1 - smoothstep(v.radius - 0.25, v.radius + 1.25, dv);
          if (vw > 0.004) {
            const floorColor =
              theme === "citadel" ? cCitadelFloor
                : theme === "sakura" ? cSakuraFloor
                  : theme === "autumn" ? cAutumnFloor
                    : cCourtyard;
            const strength =
              theme === "citadel" ? 0.56
                : theme === "autumn" ? 0.54
                  : theme === "sakura" ? 0.52
                    : 0.54;
            tmpCol.lerp(floorColor, vw * strength);
          }
          break;
        } else if (dv < v.radius + 0.45) {
          const ang = Math.atan2(vz - v.z, vx - v.x);
          const edgeWave =
            Math.sin(ang * 5.0 + v.x * 0.7) * 0.44
            + Math.cos(ang * 3.0 - v.z * 0.6) * 0.36;
          const innerEdge = v.radius - 2.65 + edgeWave;
          const outerEdge = v.radius + 0.15 + edgeWave;
          const vw = 1 - smoothstep(innerEdge, outerEdge, dv);
          if (vw > 0.004) {
            const floorColor =
              theme === "citadel" ? cCitadelFloor
                : theme === "sakura" ? cSakuraFloor
                  : theme === "autumn" ? cAutumnFloor
                    : v.overallTier >= 4 ? cCourtyard
                      : v.overallTier === 3 ? cCobble
                        : v.overallTier === 2 ? cGravel
                          : cPath;
            const strength =
              theme === "citadel" ? 0.42
                : theme === "autumn" ? 0.44
                  : theme === "sakura" ? 0.40
                    : v.overallTier >= 4 ? 0.40 : v.overallTier === 3 ? 0.36 : v.overallTier === 2 ? 0.34 : 0.30;
            const pebbleVar =
              (Math.sin(vx * 0.65 + vz * 0.48) * Math.cos(vx * 0.42 - vz * 0.74)) * 0.5 + 0.5;
            const radialCore = 1 - smoothstep(1.8, v.radius - 1.2, dv);
            const blendedStrength = vw * strength * (0.80 + radialCore * 0.20) * (0.90 + pebbleVar * 0.12);
            tmpCol.lerp(floorColor, Math.min(0.76, blendedStrength));
            tmpCol.lerp(cVillageWarmTint, vw * pebbleVar * 0.10);
          }
          break;
        }
      }
    }

    // 시냇물 수로 주변 촉촉한 잔자갈·모래톱 수변 블렌딩
    if (Math.abs(vx) < BROOK_SPAN_HALF_X + 2) {
      const bp = brookProfile(vx);
      const bd = Math.abs(vz - bp.centerZ);
      if (bd < bp.halfWidth + 2.6 && vy < 0.34) {
        const sandW = 1 - smoothstep(-0.08, 0.34, vy);
        const wetW = 1 - smoothstep(-0.24, 0.08, vy);
        tmpCol.lerp(cBank, sandW * 0.84);
        tmpCol.lerp(cBankWet, wetW * 0.62);
      }
    }

    // 외곽 언덕: 기슭 그늘·중턱 초원 사면·상부 햇살 능선으로 전체 고도(0..72m)를 3단 변주
    const rDist = Math.hypot(vx, vz);
    if (rDist > WORLD_PLAY_RADIUS - 4) {
      const hillT = smoothstep(WORLD_PLAY_RADIUS - 4, WORLD_RIM_COLOR_END_RADIUS, rDist);
      const slopeWave = Math.sin(vx * 0.026 + Math.cos(vz * 0.024) * 1.6) * 0.5 + 0.5;
      const crestFactor = smoothstep(10.0, 58.0, vy);
      const hollowFactor = 1 - smoothstep(1.2, 18.0, vy);
      tmpCol.lerp(cHillSlope, hillT * 0.50);
      tmpCol.lerp(cHillCrest, hillT * crestFactor * (0.30 + slopeWave * 0.24));
      tmpCol.lerp(cHillHollow, hillT * hollowFactor * 0.34);
      const farMistT = smoothstep(WORLD_RIM_MIST_START_RADIUS, WORLD_RIM_MIST_END_RADIUS, rDist);
      tmpCol.lerp(cHillMist, farMistT * 0.28);
    }

    regionField.tint(vx, vz, vy, tmpCol, regionTintScratch);
  };
  const inputs = collectTerrainInputs(ctx, villages);
  ctx.terrain.terrainTiles.refresh(changedBounds(ctx.terrain.paintedInputs, inputs));
  ctx.terrain.paintedInputs = inputs;
}

export function getSurfaceType(ctx: SceneContext, x: number, z: number): MeadowSurfaceType {
  const { brookScratchSurface } = ctx.terrain;
  const { regionField } = ctx.regions;
  if (getBridgeDeckHeight(x, z) !== null) return "wood";
  const regionSurface = regionField.surface(x, z);
  if (regionSurface) return regionSurface;
  if (Math.abs(x) < BROOK_SPAN_HALF_X) {
    const bp = brookProfileInto(x, brookScratchSurface);
    if (Math.abs(z - bp.centerZ) < bp.halfWidth + 0.25 && getTerrainBaseHeight(ctx, x, z) < 0.06) {
      return "water";
    }
  }
  if (!NAVAL_BASE_ENABLED && Math.hypot(x, z + 1.6) < 4.8) return "stone";
  const rd = minRoadDistance(ctx, x, z);
  if (rd.dist < rd.halfWidth + 0.35) return "stone";
  for (const v of ctx.core.currentVillages) {
    const theme = resolveEffectiveVillageTheme(v);
    if (
      (v.overallTier >= 2 || theme !== "meadow")
      && Math.hypot(x - v.x, z - v.z) < v.radius
    ) {
      return "stone";
    }
  }
  return "grass";
}

export function getSurfaceMaterial(ctx: SceneContext, x: number, z: number): MeadowFootstepSurface {
  const { regionField } = ctx.regions;
  if (getBridgeDeckHeight(x, z) !== null) return "wood";
  const regionSurface = regionField.surface(x, z);
  if (regionSurface) return regionSurface;
  if (!NAVAL_BASE_ENABLED && Math.hypot(x, z + 1.6) <= 6.2) return "stone";
  const rd = minRoadDistance(ctx, x, z);
  if (rd.dist < rd.halfWidth + 0.35) return "stone";
  for (let i = 0; i < ctx.core.currentVillages.length; i += 1) {
    const v = ctx.core.currentVillages[i]!;
    if (Math.hypot(x - v.x, z - v.z) <= v.radius) {
      return "stone";
    }
  }
  return "grass";
}

/** 낮밤·비·눈에 맞춰 지형 색과 광택을 바꾼다. */
export function updateTerrainTint(ctx: SceneContext, frame: SceneFrame): void {
  const { terrainDayTint, terrainMat, terrainNightTint } = ctx.terrain;
  const { nightFactor } = frame;

  terrainMat.color.copy(terrainDayTint).lerp(
    terrainNightTint,
    // 등불이 없는 곳에서도 길과 풀이 달빛에 구별되는 밝기까지만 어두워진다.
    nightFactor * (0.50 - ctx.core.snowStrength * 0.02),
  );
  if (ctx.core.rainStrength > 0.004) {
    // 비에 젖은 초원·흙바닥은 색이 짙어진다.
    terrainMat.color.multiplyScalar(1 - ctx.core.rainStrength * 0.16);
  }
  // 낮에 거칠기를 크게 낮추면 넓은 땅이 흐린 하늘빛을 받아 원색이 희뿌옇게 바랜다. 밤에는 젖은 땅에 등불이 비치도록 낮춘다.
  terrainMat.roughness = 0.90 - ctx.core.rainStrength * (0.08 + nightFactor * 0.26) + ctx.core.snowStrength * 0.06;
}
