/** 지형 메쉬, 높이·지면 재질 조회, 걷기 판정과 이동 해소. */

import {
  BufferAttribute,
  type BufferAttributeEventMap,
  BufferGeometry,
  Color,
  Mesh,
  MeshStandardMaterial,
} from "three";

import type { WorldVillageSpec, WorldZoneSpec } from "../../../shared/world-types.js";
import { BROOK_SPAN_HALF_X, brookProfile, brookProfileInto, type MutableBrookSample } from "../brook-geometry.js";
import {
  WORLD_PLAY_RADIUS,
  WORLD_RIM_ATMO_END_RADIUS,
  WORLD_RIM_ATMO_START_RADIUS,
  WORLD_RIM_COLOR_END_RADIUS,
  WORLD_RIM_MIST_END_RADIUS,
  WORLD_RIM_MIST_START_RADIUS,
  WORLD_RIM_RIDGE_SHADE_END_RADIUS,
  WORLD_RIM_RISE_END_RADIUS,
  WORLD_RIM_SHOULDER_END_RADIUS,
  WORLD_RIM_SHOULDER_PEAK_RADIUS,
  WORLD_RIM_VALLEY_MIST_END_RADIUS,
  WORLD_TERRAIN_CORRIDOR_HALF_X,
  WORLD_TERRAIN_SIZE,
  worldGlslFloat,
} from "../world-scale.js";
import { BRIDGE_BANK_Y, BRIDGE_CACHE, getBridgeDeckHeight } from "./scene-bridges.js";
import type { SceneContext } from "./scene-context.js";
import { isInBrookChannel, meadowSunPatch, roadRibbonHalfWidth, smoothstep } from "./scene-math.js";
import type { WorldRebuildPass } from "./scene-rebuild.js";
import { minRoadDistance } from "./scene-road-query.js";
import type { MeadowFootstepSurface, MeadowSurfaceType } from "./scene-types.js";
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

export interface TerrainState {
  terrainGeo: BufferGeometry;
  terrainColorAttr: BufferAttribute<BufferAttributeEventMap>;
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

// 1. 초원 지형 메쉬 (760m x 760m 비균일 적응형 격자 — 시냇물 회랑 x∈[-176,176], z∈[-10,30]에서 0.95×0.62m 고해상도, 1 draw call)
const TERRAIN_SIZE = WORLD_TERRAIN_SIZE;

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initTerrainState(ctx: SceneContext): void {
  ctx.terrain.terrainZoneCache = [];
  ctx.terrain.terrainVillageCache = [];
  ctx.terrain.brookScratchTerrain = { centerZ: 0, halfWidth: 0 };
  ctx.terrain.brookScratchWater = { centerZ: 0, halfWidth: 0 };
  ctx.terrain.brookScratchSurface = { centerZ: 0, halfWidth: 0 };
  ctx.terrain.terrainDayTint = new Color(0xffffff);
  ctx.terrain.terrainNightTint = new Color(0x6d8ab8);
  ctx.terrain.sampleBaseHeight = (x, z) => getTerrainBaseHeight(ctx, x, z);
}

function buildAdaptiveAxis(minVal: number, zones: readonly (readonly [number, number])[]): number[] {
  const coords = [minVal];
  let cur = minVal;
  for (const [endVal, step] of zones) {
    const count = Math.max(1, Math.round((endVal - cur) / step));
    for (let i = 1; i <= count; i += 1) {
      coords.push(cur + ((endVal - cur) * i) / count);
    }
    cur = endVal;
  }
  return coords;
}

function createAdaptiveTerrainGeometry(): { geometry: BufferGeometry; colorAttr: BufferAttribute } {
  const half = TERRAIN_SIZE * 0.5;
  const xs = buildAdaptiveAxis(-half, [
    [-WORLD_TERRAIN_CORRIDOR_HALF_X, 6.8],
    [WORLD_TERRAIN_CORRIDOR_HALF_X, 0.95],
    [half, 6.8],
  ]);
  const zs = buildAdaptiveAxis(-half, [
    [-10, 6.0],
    [30, 0.62],
    [half, 5.8],
  ]);
  const cols = xs.length;
  const rows = zs.length;
  const vertCount = cols * rows;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const colors = new Float32Array(vertCount * 3);

  for (let iz = 0; iz < rows; iz += 1) {
    const vz = zs[iz]!;
    const v = 1 - (vz + half) / TERRAIN_SIZE;
    const rowBase = iz * cols;
    for (let ix = 0; ix < cols; ix += 1) {
      const vx = xs[ix]!;
      const idx = rowBase + ix;
      positions[idx * 3] = vx;
      positions[idx * 3 + 1] = 0;
      positions[idx * 3 + 2] = vz;
      uvs[idx * 2] = (vx + half) / TERRAIN_SIZE;
      uvs[idx * 2 + 1] = v;
    }
  }

  const quadCols = cols - 1;
  const quadRows = rows - 1;
  const indices = new Uint32Array(quadCols * quadRows * 6);
  let ptr = 0;
  for (let iz = 0; iz < quadRows; iz += 1) {
    const r0 = iz * cols;
    const r1 = (iz + 1) * cols;
    for (let ix = 0; ix < quadCols; ix += 1) {
      const a = r0 + ix;
      const b = r0 + ix + 1;
      const c = r1 + ix;
      const d = r1 + ix + 1;
      indices[ptr++] = a;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = d;
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new BufferAttribute(uvs, 2));
  const colorAttr = new BufferAttribute(colors, 3);
  geometry.setAttribute("color", colorAttr);
  geometry.setIndex(new BufferAttribute(indices, 1));
  return { geometry, colorAttr };
}

/** 지형 메쉬와 지형 셰이더를 만든다. */
export function setupTerrainMesh(ctx: SceneContext): void {
  const {
    meadowAtmoColorUniform, meadowAtmoHighColorUniform, meadowNightUniform, meadowSnowUniform, meadowSunsetUniform,
    root, textures,
  } = ctx.core;

  const { geometry: terrainGeo, colorAttr: terrainColorAttr } = createAdaptiveTerrainGeometry();
  ctx.terrain.terrainGeo = terrainGeo;
  ctx.terrain.terrainColorAttr = terrainColorAttr;
  const terrainMat = (ctx.terrain.terrainMat = new MeshStandardMaterial({
    vertexColors: true,
    map: textures.terrainMap,
    bumpMap: textures.terrainBump,
    bumpScale: 0.085,
    roughness: 0.90,
    metalness: 0.02,
  }));
  terrainMat.customProgramCacheKey = () => "the-world-terrain-atmo-v6";
  terrainMat.onBeforeCompile = (shader) => {
    shader.uniforms["uPlazaStone"] = { value: textures.villageFlagstoneMap };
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
    shader.fragmentShader = `uniform sampler2D uPlazaStone;\nuniform float uNight;\nuniform float uSnow;\nuniform float uSunset;\nuniform vec3 uAtmoColor;\nuniform vec3 uAtmoHighColor;\nvarying vec3 vTerrainWorldPos;\nvarying vec3 vTerrainWorldNormal;\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        // 중앙 광장은 별도 바닥 메시 없이 마을 판석을 재사용하고 디딤돌 링에서 흙길로 이어진다.
        vec2 plazaXZ = vTerrainWorldPos.xz - vec2(0.0, -1.6);
        float plazaR2 = dot(plazaXZ, plazaXZ);
        vec2 plazaUV = plazaXZ * 0.20;
        vec2 plazaDx = dFdx(plazaUV);
        vec2 plazaDy = dFdy(plazaUV);
        if (plazaR2 < 5.2 * 5.2) {
          vec3 paving = textureGrad(uPlazaStone, plazaUV, plazaDx, plazaDy).rgb;
          float pavingWeight = 1.0 - smoothstep(3.8 * 3.8, 5.2 * 5.2, plazaR2);
          diffuseColor.rgb *= mix(vec3(1.0), paving * 1.6, pavingWeight);
        }
        // 176m 외곽 언덕: 고도별 3단 능선 음영·주름 변주를 더해 단색 원뿔 벽 느낌을 완화
        float outerDistColor = length(vTerrainWorldPos.xz);
        float hillMask = smoothstep(${worldGlslFloat(WORLD_RIM_ATMO_START_RADIUS)}, ${worldGlslFloat(WORLD_RIM_RIDGE_SHADE_END_RADIUS)}, outerDistColor);
        float hAng = 0.0;
        if (hillMask > 0.001) {
          hAng = atan(vTerrainWorldPos.z, vTerrainWorldPos.x);
          float ridgeFold = sin(hAng * 14.0 + outerDistColor * 0.022 + sin(hAng * 7.0) * 0.8) * 0.5 + 0.5;
          float slopeStrata = sin(vTerrainWorldPos.y * 0.12 + sin(hAng * 9.0 + outerDistColor * 0.015) * 1.4) * 0.5 + 0.5;
          float hPatch1 = sin(vTerrainWorldPos.x * 0.042 + cos(vTerrainWorldPos.z * 0.038) * 1.8) * 0.5 + 0.5;
          float hPatch2 = cos((vTerrainWorldPos.x - vTerrainWorldPos.z) * 0.085) * 0.5 + 0.5;
          float hGrain = (hPatch1 * 0.42 + hPatch2 * 0.23 + ridgeFold * 0.35) * 2.0 - 1.0;
          // 원경 수목(y~15m) 위로 기슭-중턱-능선 3단 고도 대역이 읽히도록 전이 구간 설정
          float foothillBand = 1.0 - smoothstep(12.0, 44.0, vTerrainWorldPos.y);
          float highRidgeBand = smoothstep(34.0, 68.0, vTerrainWorldPos.y);
          float slopeSteep = clamp(1.0 - vTerrainWorldNormal.y, 0.0, 1.0);
          vec3 foothillShade = mix(vec3(0.72, 0.82, 0.83), vec3(0.64, 0.70, 0.86), uNight);
          foothillShade = mix(foothillShade, vec3(0.66, 0.64, 0.78), uSunset * 0.78);
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * foothillShade, hillMask * foothillBand * 0.66);
          vec3 upperRidgeTint = mix(vec3(0.62, 0.76, 0.72), vec3(0.38, 0.50, 0.66), uNight);
          upperRidgeTint = mix(upperRidgeTint, vec3(0.84, 0.64, 0.61), uSunset * 0.76);
          diffuseColor.rgb = mix(diffuseColor.rgb, upperRidgeTint, hillMask * highRidgeBand * (0.40 + slopeStrata * 0.14));
          diffuseColor.rgb *= 1.0 + (hGrain * 0.135 - slopeSteep * 0.18) * hillMask;
        }
        // 눈 날씨 초원·언덕 은은한 서리/설경 틴트 (한여름 짙은 초록을 톤 다운하고 유기적 눈결 베일 적용)
        if (uSnow > 0.005) {
          float sDrift1 = sin(vTerrainWorldPos.x * 0.19 + cos(vTerrainWorldPos.z * 0.37) * 1.6 - 1.2) * 0.5 + 0.5;
          float sDrift2 = cos(vTerrainWorldPos.x * 0.69 - vTerrainWorldPos.z * 0.54 + sin(vTerrainWorldPos.x * 0.53) * 1.6 + 0.7) * 0.5 + 0.5;
          // 지면에서 이미 읽은 붓결을 눈 입자로 재사용한다. 밉맵이 원경의 잔결을 자연스럽게 거른다.
          float grain = 0.0;
          #ifdef USE_MAP
            grain = clamp((sampledDiffuseColor.g - 0.83) * 4.0, -0.5, 0.5);
          #endif
          float sMicro = sin(vTerrainWorldPos.x * 1.48 + vTerrainWorldPos.z * 0.82 + sDrift2 * 3.0 + sDrift1 * 4.0) * 0.5 + 0.5;
          float snowPatch = smoothstep(0.23, 0.77, sDrift1 * 0.38 + sDrift2 * 0.36 + sMicro * 0.26 + grain * 0.14);
          float elevBoost = smoothstep(0.15, 2.2, vTerrainWorldPos.y) * 0.10;
          // 광장 돌바닥·시냇물 수변 경계까지 포근한 겨울 눈이 이어지도록 커버리지 확장 (uSnow=0 완전 불변)
          float plazaSoft = smoothstep(1.8, 5.0, length(vTerrainWorldPos.xz - vec2(0.0, -1.6)));
          float bankMask = smoothstep(-0.10, 0.14, vTerrainWorldPos.y + (sMicro - 0.5) * 0.09);
          float dampEdge = smoothstep(-0.14, 0.06, vTerrainWorldPos.y) * (1.0 - smoothstep(0.05, 0.24, vTerrainWorldPos.y));
          diffuseColor.rgb *= mix(1.0, 0.92 + sMicro * 0.06, dampEdge * 0.35);
          float snowCov = min(0.96, (mix(0.74, 0.94, snowPatch) + elevBoost) * mix(0.78, 1.0, plazaSoft) * bankMask);
          // 바람에 말린 눈턱은 푸른 골과 밝은 마루가 짝을 이루고, 노을 때만 윗면에 살구색이 번진다.
          float lip = smoothstep(0.39, 0.58, snowPatch);
          float hollow = smoothstep(0.12, 0.39, snowPatch) * (1.0 - lip);
          vec3 powder = mix(vec3(0.99, 0.99, 1.0), vec3(0.79, 0.88, 1.0), uNight);
          powder *= mix(vec3(1.0), vec3(1.0, 0.91, 0.86), uSunset);
          vec3 snowTint = mix(vec3(0.65, 0.78, 0.94), powder, 0.27 * snowPatch + 0.73 * lip);
          snowTint *= 1.0 + grain * 0.24 - hollow * 0.085;
          // 짙은 여름 초록의 과채도를 먼저 가라앉힌 뒤 달빛·주간 설경 베일을 합성 (야간 청녹 침강 해소)
          float tLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 cooledBase = mix(
            diffuseColor.rgb,
            vec3(tLuma) * mix(vec3(0.95, 0.98, 1.02), vec3(0.82, 0.88, 0.98), uNight),
            uSnow * mix(0.76, 0.86, uNight)
          );
          // 외곽 언덕 겨울 설선(snowline): 원경 수목 위로 서리 낀 침엽·청회 사면(y<34)에서 설선(y=26..56) 위 맑은 적설 봉우리로 점진 전이
          if (hillMask > 0.001) {
            float snowWave = (sDrift1 * 0.6 + sDrift2 * 0.4 - 0.5) * 9.0 + sin(hAng * 11.0) * 5.2;
            float snowlineT = smoothstep(26.0, 56.0, vTerrainWorldPos.y + snowWave);
            float gentleSlope = smoothstep(0.76, 0.96, vTerrainWorldNormal.y);
            float hillSnowCovDay = clamp(mix(0.14, 0.90, snowlineT) + gentleSlope * 0.09 * snowlineT, 0.12, 0.94);
            float hillSnowCovNight = clamp(mix(0.18, 0.90, snowlineT) + gentleSlope * 0.08 * snowlineT, 0.16, 0.94);
            float hillSnowCov = mix(hillSnowCovDay, hillSnowCovNight, uNight);
            snowCov = mix(snowCov, hillSnowCov, hillMask);
            vec3 winterFoothillDay = vec3(0.40, 0.55, 0.65);
            vec3 winterFoothillNight = vec3(0.18, 0.28, 0.44);
            vec3 winterFoothill = mix(winterFoothillDay, winterFoothillNight, uNight);
            cooledBase = mix(cooledBase, winterFoothill, hillMask * (1.0 - snowlineT) * 0.78);
            vec3 peakSnowDay = mix(vec3(0.88, 0.94, 0.98), vec3(0.97, 0.99, 1.00), snowlineT);
            vec3 peakSnowNight = mix(vec3(0.52, 0.65, 0.81), vec3(0.74, 0.84, 0.96), snowlineT);
            snowTint = mix(snowTint, mix(peakSnowDay, peakSnowNight, uNight), hillMask);
          }
          diffuseColor.rgb = mix(cooledBase, snowTint, snowCov * uSnow);
        }
        `,
      )
      .replace(
        "#include <fog_fragment>",
        /* glsl */ `
        #include <fog_fragment>
        // 176m 외곽 언덕 거리·고도 기반 3단 대기 원근 연무 (기슭 골짜기 안개 · 중턱 설선 명료도 · 상부 능선 하늘 동화)
        float outerDist = length(vTerrainWorldPos.xz);
        float outerT = smoothstep(${worldGlslFloat(WORLD_RIM_ATMO_START_RADIUS)}, ${worldGlslFloat(WORLD_RIM_ATMO_END_RADIUS)}, outerDist);
        if (outerT > 0.001) {
          float valleyMist = smoothstep(22.0, 2.0, vTerrainWorldPos.y) * smoothstep(${worldGlslFloat(WORLD_RIM_ATMO_START_RADIUS)}, ${worldGlslFloat(WORLD_RIM_VALLEY_MIST_END_RADIUS)}, outerDist);
          float crestVeil = smoothstep(40.0, 72.0, vTerrainWorldPos.y) * smoothstep(${worldGlslFloat(WORLD_RIM_MIST_START_RADIUS)}, ${worldGlslFloat(WORLD_RIM_RISE_END_RADIUS)}, outerDist);
          float midAtmo = outerT * mix(0.14, 0.11, uNight);
          float valleyAtmo = valleyMist * mix(0.18, 0.12, uNight);
          float crestAtmo = crestVeil * mix(0.22, 0.16, uNight);
          vec3 layeredAtmoColor = mix(uAtmoColor, uAtmoHighColor, clamp(crestVeil * 0.88, 0.0, 1.0));
          float atmoStrength = clamp(midAtmo + valleyAtmo + crestAtmo, 0.0, 0.36);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, layeredAtmoColor, atmoStrength);
        }
        `,
      );
  };
  const terrainMesh = new Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  terrainMesh.matrixAutoUpdate = false;
  terrainMesh.updateMatrix();
  root.add(terrainMesh);
}

export function syncTerrainTerraceCaches(
  ctx: SceneContext,
  zones: readonly WorldZoneSpec[],
  villages: readonly WorldVillageSpec[],
): void {
  const nextZones: TerrainTerraceCache[] = [];
  for (let i = 0; i < zones.length; i += 1) {
    const zone = zones[i]!;
    if (zone.kind === "village") continue;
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
}

/** 연속 초원 지형 높이 계산 (마을 테라스 평탄화 + 플레이 반경 이후 산맥 상승 + 마른 골짜기 음수 침하 방지) */
export function getTerrainBaseHeight(ctx: SceneContext, x: number, z: number): number {
  const { brookScratchTerrain } = ctx.terrain;
  const { regionField } = ctx.regions;
  const rCenter2 = x * x + z * z;

  // 기본 초원 높이를 0.56으로 안정화하고 마른 저지대 하한을 0.24m로 클램프 → 오직 시냇물 수로만 0 이하로 파짐
  let h = 0.56
    + Math.sin(x * 0.065) * Math.cos(z * 0.062) * 0.42
    + Math.sin((x + z) * 0.11) * 0.14
    + Math.cos((x - z * 1.2) * 0.045) * 0.22;
  if (h < 0.24) h = 0.24;

  // 원경 목초지 언덕 & 산맥 실루엣 (r > 176m 부터 부드럽게 솟아오름)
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
  if (Math.abs(x) < BROOK_SPAN_HALF_X + 2.5) {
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

export function isOnDeck(ctx: SceneContext, x: number, z: number): boolean {
  const { regionField } = ctx.regions;
  return getBridgeDeckHeight(x, z) !== null || regionField.deckHeight(x, z) !== null;
}

export function isWaterBlocked(ctx: SceneContext, x: number, z: number): boolean {
  const { brookScratchWater } = ctx.terrain;
  const { regionField } = ctx.regions;
  if (regionField.isBlocked(x, z, ctx.terrain.sampleBaseHeight)) return true;
  if (Math.abs(x) >= BROOK_SPAN_HALF_X + 2.5) return false;
  const bp = brookProfileInto(x, brookScratchWater);
  if (Math.abs(z - bp.centerZ) >= bp.halfWidth * 1.48 + 0.35) return false;
  if (isOnDeck(ctx, x, z)) return false;
  return getTerrainBaseHeight(ctx, x, z) < -0.02;
}

export function isWalkable(ctx: SceneContext, x: number, z: number, actorRadius = 0.46): boolean {
  const { colliderGrid, gridQueryScratch } = ctx.spatial;
  const lim = WORLD_PLAY_RADIUS - 0.5;
  if (x * x + z * z > lim * lim) return false;
  if (isWaterBlocked(ctx, x, z)) return false;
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
  if (isWaterBlocked(ctx, rx, rz)) {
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
        if (!isWaterBlocked(ctx, slidX, slidZ)) {
          rx = slidX;
          rz = slidZ;
          resolvedOnBridge = true;
          break;
        }
      }
    }
    if (!resolvedOnBridge) {
      if (!isWaterBlocked(ctx, rx, curZ)) {
        rz = curZ;
      } else if (!isWaterBlocked(ctx, curX, rz)) {
        rx = curX;
      } else {
        rx = curX;
        rz = curZ;
      }
    }
  }

  return { x: rx, z: rz };
}

/** 지형 정점 높이와 정점 색을 다시 칠한다. */
export function paintTerrain(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { terrainColorAttr, terrainGeo } = ctx.terrain;
  const { regionField, regionTintScratch } = ctx.regions;
  const { villages } = pass;

  // 2. 지형 정점 높이 & 정점 컬러 페인팅 (지브리 수채화 초원 패치 + 마을 테라스 바닥 승격)
  const posAttr = terrainGeo.attributes["position"] as BufferAttribute;
  const cGrassRich = new Color(0x4eb956);
  const cGrassSun = new Color(0x76d95f);
  const cGrassGold = (pass.cGrassGold = new Color(0x95da5e));
  const cGrassDeep = (pass.cGrassDeep = new Color(0x348f48));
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
  const cHillCrest = new Color(0x74a96c);
  const cHillSlope = new Color(0x528d66);
  const cHillHollow = new Color(0x3b6e5c);
  const cHillMist = new Color(0x5d8b86);
  const tmpCol = (pass.tmpCol = new Color());
  const villageThemes: readonly EffectiveVillageTheme[] = villages.map((v) => resolveEffectiveVillageTheme(v));
  const villageStonePaved: readonly boolean[] = villages.map((v, idx) => v.overallTier >= 3 || villageThemes[idx] === "citadel");

  for (let i = 0; i < posAttr.count; i += 1) {
    const vx = posAttr.getX(i);
    const vz = posAttr.getZ(i);
    const vy = getTerrainBaseHeight(ctx, vx, vz);
    posAttr.setY(i, vy);

    const patch = meadowSunPatch(vx, vz);
    const sunHill = smoothstep(0.56, 1.05, vy);
    tmpCol.copy(cGrassRich).lerp(cGrassSun, patch * 0.78);
    tmpCol.lerp(cGrassGold, sunHill * 0.46 * patch);
    const shadePatch = Math.cos((vx - vz) * 0.075 + Math.sin(vx * 0.04) * 1.4) * 0.5 + 0.5;
    tmpCol.lerp(cGrassDeep, shadePatch * (0.50 - patch * 0.32));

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
        // 리본의 닳은 가장자리 아래로 풀빛이 비치게 하고, 길 바깥에 균일한 황토 띠가 남지 않게 한다.
        const edge = roadInfo.dist / roadRibbonHalfWidth(roadInfo.halfWidth);
        const undercoat = 1 - smoothstep(0.38, 0.90 + patch * 0.12, edge);
        const isPlazaCore = Math.hypot(vx, vz + 1.6) < 5.0;
        tmpCol.lerp(isPlazaCore ? cCobble : cPath, undercoat * roadMask * 0.88);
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

    // 176m 외곽 언덕: 기슭 그늘·중턱 초원 사면·상부 햇살 능선으로 전체 고도(0..72m)를 3단 변주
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

    terrainColorAttr.setXYZ(i, tmpCol.r, tmpCol.g, tmpCol.b);
  }
  posAttr.needsUpdate = true;
  terrainColorAttr.needsUpdate = true;
  terrainGeo.computeVertexNormals();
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
  if (Math.hypot(x, z + 1.6) < 4.8) return "stone";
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
  if (Math.hypot(x, z + 1.6) <= 6.2) return "stone";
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
    nightFactor * (0.72 - ctx.core.snowStrength * 0.24),
  );
  if (ctx.core.rainStrength > 0.004) {
    // 비 올 때 촉촉하게 젖은 초원·흙바닥 색감 및 미세 광택 보정
    terrainMat.color.multiplyScalar(1 - ctx.core.rainStrength * 0.16);
  }
  terrainMat.roughness = 0.90 - ctx.core.rainStrength * 0.34 + ctx.core.snowStrength * 0.06;
  terrainMat.metalness = 0.02 + ctx.core.rainStrength * 0.07;
}
