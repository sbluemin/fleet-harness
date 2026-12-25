/** 나무·덤불·숲 군락·풀잎·들꽃·원경 수목 띠. */

import {
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  type Group,
  InstancedMesh,
  MeshStandardMaterial,
  Object3D,
  type Vector4,
} from "three";

import { BROOK_SPAN_HALF_X, brookProfile } from "../brook-geometry.js";
import type { InstancedBucketBuilder } from "../instanced-buckets.js";
import {
  WORLD_FLOWER_TILE_SPAN,
  WORLD_FOOTHILL_GROVE_COUNT,
  WORLD_FOOTHILL_GROVE_MIN_RADIUS,
  WORLD_GRASS_TILE_SPAN,
  WORLD_GROVE_BIOME_CELL,
  WORLD_GROVE_CELL,
  WORLD_GROVE_MIN_RADIUS,
  WORLD_HORIZON_ATMO_END_RADIUS,
  WORLD_HORIZON_ATMO_START_RADIUS,
  WORLD_HORIZON_BACK_COUNT,
  WORLD_HORIZON_BACK_MAX_RADIUS,
  WORLD_HORIZON_BACK_MIN_RADIUS,
  WORLD_HORIZON_FRONT_COUNT,
  WORLD_HORIZON_FRONT_MAX_RADIUS,
  WORLD_HORIZON_FRONT_MIN_RADIUS,
  WORLD_MAX_FLOWERS,
  WORLD_MAX_FLOWERS_PER_CHUNK,
  WORLD_MAX_GRASS,
  WORLD_MAX_GRASS_PER_CHUNK,
  WORLD_MEADOW_CORE_RADIUS,
  WORLD_OUTER_FLOWER_DENSITY,
  WORLD_OUTER_GRASS_DENSITY,
  WORLD_PLAY_RADIUS,
  worldGlslFloat,
} from "../world-scale.js";
import { BRIDGES } from "./scene-bridges.js";
import type { SceneContext } from "./scene-context.js";
import { PASTEL_BLOSSOM_PALETTE } from "./scene-flowerbeds.js";
import { ownMat } from "./scene-materials.js";
import { hash2, isInBrookChannel, meadowSunPatch } from "./scene-math.js";
import { addContactShadow, addFenceRun } from "./scene-props.js";
import type { WorldRebuildPass } from "./scene-rebuild.js";
import { changedBounds, RebuildInputCollector, type RebuildInputs, touchesAny } from "./scene-rebuild-diff.js";
import { isMeadowGround, isThinnedByRegion } from "./scene-regions.js";
import { minRoadDistance } from "./scene-road-query.js";
import {
  createFoliageLayer,
  type FoliageLayer,
  invalidateFoliage,
  isFoliageTileFull,
  pushFoliage,
  replantFoliage,
} from "./scene-foliage-tiles.js";
import { addFarTree, type FarTree } from "./scene-instance-range.js";
import { createSliceJob, type SliceJob } from "./scene-slice-job.js";
import { queueInstancedSlot } from "./scene-slot-queue.js";
import {
  addCameraOccluder,
  addGrassClearZone,
  hasPropOverlap,
  hitsAnyGrassClearZone,
  hitsStaticCollider,
  isClearPropSpot,
  isInsideAnyVillage,
  isInVillageEntranceSightCorridor,
  isPointInGrassClearBoxes,
} from "./scene-spatial.js";
import { getTerrainBaseHeight } from "./scene-terrain.js";
import { OUTER_GAZEBO_POS, OUTER_LIGHTHOUSE_POS } from "./scene-types.js";
import type { SceneFrame } from "./scene-update.js";

type VillageList = Pick<WorldRebuildPass, "villages">;

// 4a-7. 176m 대초원 다층 자연 숲 군락 (내곽·중곽·외곽·산기슭 전역 68개 군락, 자작·측백 포함 5수종 유기 배치)
type GroveTreeKind = "oak" | "pine" | "blossom" | "birch" | "cypress";

export interface VegetationState {
  grassBladeGeo: BufferGeometry;
  grassMat: MeshStandardMaterial;
  grassTiles: FoliageLayer;
  flowerHeadGeo: BufferGeometry;
  flowerMat: MeshStandardMaterial;
  flowerTiles: FoliageLayer;
  /** 중심 초원 밖 들꽃 군락. 그 구획을 처음 채울 때 심는다. */
  outerFlowerAnchors: WorldRebuildPass["gladeFlowerAnchors"];
  /** 풀과 들꽃을 나눠 다시 심는 일. */
  replanting: SliceJob;
  /** 화면의 구획이 마지막으로 모두 맞춰진 때의 심는 조건. */
  settledFoliageInputs: RebuildInputs;
  forestAudioAnchors: { readonly x: number; readonly z: number }[];
  horizonTrunkGeo: CylinderGeometry;
  horizonCanopyGeo: BufferGeometry;
  horizonConiferGeo: BufferGeometry;
  horizonTrunkDayTint: Color;
  horizonTrunkNightTint: Color;
  horizonCanopyDayTint: Color;
  horizonCanopyRainTint: Color;
  horizonCanopySnowTint: Color;
  horizonCanopyNightTint: Color;
  horizonTrunkMat: MeshStandardMaterial;
  horizonCanopyMat: MeshStandardMaterial;
  horizonTrunkInst: InstancedMesh<CylinderGeometry, MeshStandardMaterial>;
  horizonCanopyInst: InstancedMesh<BufferGeometry, MeshStandardMaterial>;
  horizonConiferInst: InstancedMesh<BufferGeometry, MeshStandardMaterial>;
  matGladeRock: MeshStandardMaterial;
}

// 5. GPU 바람 파동(Wind Gust) 8×8 프러스텀 컬링 청크 인스탄싱 풀잎(28,000개, 12-tri 2단 곡선 터프트) & 6×6 청크 들꽃(5,400개) & 야간 반딧불이(128개)
export /** 구획 중심이 이보다 멀면 그리지 않는다(지상). 비행 중에는 `scene-lod.ts`가 더 줄인다. */
const GRASS_HIDE_DISTANCE = 114;
const FLOWER_HIDE_DISTANCE = 102;
/** 이 원 안의 구획은 리빌드 때 다 심긴다. 이동 반경이 중심 초원과 같으면 바깥에 심을 것이 없다. */
const CORE_COMPLETE_RADIUS = WORLD_PLAY_RADIUS > WORLD_MEADOW_CORE_RADIUS ? WORLD_MEADOW_CORE_RADIUS - 2 : Infinity;
const MAX_GRASS = WORLD_MAX_GRASS;
const MAX_FLOWERS = WORLD_MAX_FLOWERS;
/** 들꽃 모델을 두 다발씩 놓는 군락 수. */
const MAX_WILDFLOWER_MODEL_SPOTS = 68;
/** 초원 색에 섞는 풀잎 색. */
const GRASS_COLORS = [0x52c258, 0x6bd460, 0x42aa4e, 0x80dc67, 0x5db954] as const;
const FLOWER_COLORS = [
  0xf5f0e2, // 데이지 크림
  0xf0e3b0, // 미나리아재비 파스텔 골드
  0xebc6d4, // 은은한 코스모스 핑크
  0xc2ddec, // 연한 물망초 하늘
  0xe7b6be, // 차분한 로즈 블러시
  0xd2c7e6, // 들라벤더 연보라
] as const;
const HORIZON_FRONT_COUNT = WORLD_HORIZON_FRONT_COUNT;
const HORIZON_BACK_COUNT = WORLD_HORIZON_BACK_COUNT;
const HORIZON_TREE_COUNT = HORIZON_FRONT_COUNT + HORIZON_BACK_COUNT;
const horizonPaletteNear = [0x285a3d, 0x326a46, 0x3d754c, 0x224e37, 0x44784a, 0x2c6047] as const;
const horizonPaletteFar = [0x3f7a52, 0x4a8860, 0x387049, 0x569468, 0x447f58, 0x3c755a] as const;

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initVegetationState(ctx: SceneContext): void {
  ctx.vegetation.outerFlowerAnchors = [];
  ctx.vegetation.replanting = createSliceJob();
  ctx.vegetation.settledFoliageInputs = new Map();
  ctx.vegetation.forestAudioAnchors = [];
  ctx.vegetation.horizonTrunkDayTint = new Color(0x6b5140);
  ctx.vegetation.horizonTrunkNightTint = new Color(0x273245);
  ctx.vegetation.horizonCanopyDayTint = new Color(0xdcece2);
  ctx.vegetation.horizonCanopyRainTint = new Color(0x9fb5be);
  ctx.vegetation.horizonCanopySnowTint = new Color(0xf0f6fc);
  ctx.vegetation.horizonCanopyNightTint = new Color(0x476186);
}

function createGrassTuftGeometry(): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const bladeData: number[] = [];
  const indices: number[] = [];
  // 잎끝 x·높이·z, 반폭, 밑동 방향, 잎허리 비틀림. 바깥 잎은 낮게 젖히고 속잎은 길게 세운다.
  const blades = [
    [-0.24, 0.24, -0.08, 0.053, -0.62, 0.44],
    [-0.11, 0.41, 0.15, 0.044, 0.76, -0.35],
    [0.04, 0.50, -0.04, 0.047, -0.28, 0.52],
    [0.16, 0.36, 0.13, 0.052, -1.08, -0.42],
    [0.23, 0.21, -0.12, 0.057, 0.48, 0.38],
    [-0.05, 0.32, -0.21, 0.040, 1.32, -0.56],
  ] as const;
  for (const [tipX, tipY, tipZ, halfW, yaw, twist] of blades) {
    const first = positions.length / 3;
    // 밑동과 허리의 양쪽 모서리가 법선을 달리 받아, 정면에서도 접힌 잎의 빛과 그늘이 갈린다.
    for (const h of [0, 0.62]) {
      const angle = yaw + (h === 0 ? 0 : twist);
      const dx = Math.cos(angle);
      const dz = Math.sin(angle);
      const spread = h === 0 ? 0.23 : 0.49;
      const width = h === 0 ? halfW : halfW * 0.68;
      for (const side of [-1, 1]) {
        positions.push(tipX * spread + side * dx * width, tipY * h, tipZ * spread + side * dz * width);
        normals.push(side * dx * 0.32, 1, side * dz * 0.32);
        bladeData.push(h, twist);
      }
    }
    positions.push(tipX, tipY, tipZ);
    normals.push(tipX, 1, tipZ);
    bladeData.push(1, twist);
    // 잎마다 정점 5개를 공유하며 기존 3삼각형을 유지한다.
    indices.push(first, first + 1, first + 3, first, first + 3, first + 2, first + 2, first + 3, first + 4);
  }
  const geo = new BufferGeometry();
  geo.setIndex(indices);
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute("normal", new BufferAttribute(new Float32Array(normals), 3));
  geo.setAttribute("aBlade", new BufferAttribute(new Float32Array(bladeData), 2));
  geo.computeBoundingSphere();
  return geo;
}

/** 풀잎·들꽃 구획 인스턴스를 만든다. */
export function setupGrassAndFlowers(ctx: SceneContext): void {
  const {
    customizerClearActiveUniform, customizerClearSegUniform, meadowNightUniform, meadowSnowUniform, root,
    windTimeUniform,
  } = ctx.core;

  const grassBladeGeo = (ctx.vegetation.grassBladeGeo = createGrassTuftGeometry());
  const grassMat = (ctx.vegetation.grassMat = new MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.84,
    metalness: 0.0,
    side: DoubleSide,
  }));
  grassMat.customProgramCacheKey = () => "the-world-grass-v5";
  grassMat.onBeforeCompile = (shader) => {
    shader.uniforms["uWindTime"] = windTimeUniform;
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.uniforms["uCustClearSeg"] = customizerClearSegUniform;
    shader.uniforms["uCustClearActive"] = customizerClearActiveUniform;
    shader.vertexShader = /* glsl */ `
      attribute vec2 aBlade;
      uniform float uWindTime;
      uniform float uSnow;
      uniform vec4 uCustClearSeg;
      uniform float uCustClearActive;
      varying float vBladeH;
      varying float vGust;
    ` + shader.vertexShader.replace(
      "#include <begin_vertex>",
      /* glsl */ `
      #include <begin_vertex>
      vBladeH = aBlade.x;
      vGust = 0.0;
      if (uSnow > 0.005) {
        // 눈에 눌려 차분히 가라앉은 설원 풀 포기 실루엣 (맑음·비 uSnow=0 완전 불변)
        transformed.y *= mix(1.0, 0.42, uSnow);
      }
      #ifdef USE_INSTANCING
        vec3 instPos = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        // 초원 전역을 대각선으로 훑고 지나가는 지브리풍 바람 파동(wind gust wave)
        float gustWave = sin(uWindTime * 1.15 - instPos.x * 0.085 - instPos.z * 0.065) * 0.5 + 0.5;
        float gust = smoothstep(0.28, 0.96, gustWave);
        vGust = gust;
        // 포기마다 무작위로 회전한 로컬 축에 같은 월드 바람을 투영한다. 잎끝만 조금씩 뒤늦게 따라온다.
        vec2 wind = vec2(0.8, 0.6);
        vec2 localWind = normalize(vec2(dot(instanceMatrix[0].xz, wind), dot(instanceMatrix[2].xz, wind)));
        float flutter = sin(uWindTime * 2.6 - dot(instPos.xz, wind) * 0.74 + aBlade.y - vBladeH * 0.65);
        float sway = 0.06 + gust * 0.32 + flutter * 0.12;
        float bend = position.y * vBladeH * mix(1.0, 0.25, uSnow);
        transformed.xz += localWind * (sway * bend);
        transformed.y -= 0.5 * sway * sway * bend;
        if (uCustClearActive > 0.005) {
          vec2 subjXZ = uCustClearSeg.xy;
          vec2 camXZ = uCustClearSeg.zw;
          vec2 seg = camXZ - subjXZ;
          float segLenSq = max(0.0001, dot(seg, seg));
          float projT = clamp(dot(instPos.xz - subjXZ, seg) / segLenSq, 0.0, 1.35);
          vec2 closest = subjXZ + seg * projT;
          float dCorridor = length(instPos.xz - closest);
          float dSubj = length(instPos.xz - subjXZ);
          float clearMask = max(smoothstep(1.45, 0.78, dCorridor), smoothstep(1.22, 0.68, dSubj)) * uCustClearActive;
          transformed *= (1.0 - clearMask);
        }
      #endif
      `,
    );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying float vBladeH;\nvarying float vGust;\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        vec3 bladeGrad = mix(vec3(0.50, 0.69, 0.62), vec3(1.04, 1.08, 0.94), vBladeH);
        bladeGrad += vec3(0.50, 0.20, 0.04) * smoothstep(0.52, 1.0, vBladeH);
        // 바람이 스칠 때 잎끝이 햇살을 머금고 연둣빛으로 반짝이는 효과 (밤에는 차분하게 억제)
        bladeGrad *= mix(1.0, 1.10, vGust * vBladeH * (1.0 - uNight * 0.75));
        diffuseColor.rgb *= bladeGrad;
        // 야간 무드 대비: 밤에 형광 녹색 채도를 차분한 지브리 미드나잇 블루/슬레이트로 톤 다운
        float gLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
        vec3 midnightBlade = mix(vec3(0.16, 0.27, 0.42), vec3(0.24, 0.38, 0.56), vBladeH) * max(0.35, gLuma * 1.45);
        diffuseColor.rgb = mix(diffuseColor.rgb, midnightBlade, uNight * 0.72);
        // 눈 날씨 풀 포기 전체 눈 덮임 (연한 초록 기운 제거 · 지면 설경과 자연스럽게 일체화, uSnow=0 불변)
        if (uSnow > 0.005) {
          float tipFrost = smoothstep(0.08, 0.95, vBladeH);
          float sBladeLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          diffuseColor.rgb = mix(
            diffuseColor.rgb,
            vec3(sBladeLuma) * mix(vec3(0.95, 0.98, 1.02), vec3(0.76, 0.85, 0.96), uNight),
            uSnow * 0.92
          );
          vec3 frostBlade = mix(
            mix(vec3(0.87, 0.92, 0.97), vec3(0.95, 0.98, 1.00), tipFrost),
            mix(vec3(0.60, 0.70, 0.84), vec3(0.74, 0.83, 0.95), tipFrost),
            uNight
          );
          diffuseColor.rgb = mix(diffuseColor.rgb, frostBlade, mix(0.76, 0.95, tipFrost) * uSnow);
        }
        `,
      )
      .replace(
        "#include <normal_fragment_begin>",
        /* glsl */ `
        #include <normal_fragment_begin>
        normal = normalize(vNormal);
        `,
      );
  };
  const grassTiles = (ctx.vegetation.grassTiles = createFoliageLayer({
    parent: root,
    geometry: grassBladeGeo,
    material: grassMat,
    playRadius: WORLD_PLAY_RADIUS,
    span: WORLD_GRASS_TILE_SPAN,
    capacity: WORLD_MAX_GRASS_PER_CHUNK,
    hideDistance: GRASS_HIDE_DISTANCE,
    receiveShadow: true,
    clearPad: 0.16,
  }));
  grassTiles.grow = (minX, minZ, span) => growOuterGrass(ctx, minX, minZ, span);

  const flowerHeadGeo = (ctx.vegetation.flowerHeadGeo = createWildflowerGeometry());
  const flowerMat = (ctx.vegetation.flowerMat = new MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.82,
    side: DoubleSide,
  }));
  flowerMat.customProgramCacheKey = () => "the-world-wildflower-v3";
  flowerMat.onBeforeCompile = (shader) => {
    shader.uniforms["uWindTime"] = windTimeUniform;
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.uniforms["uCustClearSeg"] = customizerClearSegUniform;
    shader.uniforms["uCustClearActive"] = customizerClearActiveUniform;
    shader.vertexShader = `uniform float uWindTime;\nuniform float uSnow;\nuniform vec4 uCustClearSeg;\nuniform float uCustClearActive;\nattribute float aPart;\nvarying float vPart;\n` + shader.vertexShader.replace(
      "#include <begin_vertex>",
      /* glsl */ `
      #include <begin_vertex>
      vPart = aPart;
      if (uSnow > 0.005) {
        transformed.y *= mix(1.0, 0.28, uSnow);
      }
      #ifdef USE_INSTANCING
        vec3 instPos = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        float bend = clamp(position.y / 0.25, 0.0, 1.0);
        float sway = sin(uWindTime * 2.1 + instPos.x * 0.42 + instPos.z * 0.33) * 0.09 * bend * mix(1.0, 0.2, uSnow);
        transformed.x += sway;
        transformed.z += sway * 0.5;
        if (uCustClearActive > 0.005) {
          vec2 subjXZ = uCustClearSeg.xy;
          vec2 camXZ = uCustClearSeg.zw;
          vec2 seg = camXZ - subjXZ;
          float segLenSq = max(0.0001, dot(seg, seg));
          float projT = clamp(dot(instPos.xz - subjXZ, seg) / segLenSq, 0.0, 1.35);
          vec2 closest = subjXZ + seg * projT;
          float dCorridor = length(instPos.xz - closest);
          float dSubj = length(instPos.xz - subjXZ);
          float clearMask = max(smoothstep(1.35, 0.72, dCorridor), smoothstep(1.15, 0.62, dSubj)) * uCustClearActive;
          transformed *= (1.0 - clearMask);
        }
      #endif
      `,
    );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying float vPart;\n` + shader.fragmentShader
      .replace(
        "#include <normal_fragment_begin>",
        /* glsl */ `
        #include <normal_fragment_begin>
        normal = normalize(vNormal);
        `,
      )
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        if (vPart < 0.5) {
          diffuseColor.rgb = vec3(0.28, 0.68, 0.28);
        } else if (vPart > 1.5) {
          diffuseColor.rgb = vec3(0.95, 0.82, 0.34);
        }
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.32, 0.42, 0.62), uNight * 0.76);
        if (uSnow > 0.005) {
          vec3 wfSnow = mix(vec3(0.91, 0.95, 0.99), vec3(0.66, 0.76, 0.89), uNight);
          diffuseColor.rgb = mix(diffuseColor.rgb, wfSnow, uSnow * 0.92);
        }
        `,
      );
  };
  const flowerTiles = (ctx.vegetation.flowerTiles = createFoliageLayer({
    parent: root,
    geometry: flowerHeadGeo,
    material: flowerMat,
    playRadius: WORLD_PLAY_RADIUS,
    span: WORLD_FLOWER_TILE_SPAN,
    capacity: WORLD_MAX_FLOWERS_PER_CHUNK,
    hideDistance: FLOWER_HIDE_DISTANCE,
    receiveShadow: false,
    clearPad: 0.20,
  }));
  flowerTiles.grow = (minX, minZ, span) => growOuterFlowers(ctx, minX, minZ, span);
}

// 경량 18-tri 2단 곡선 터프트 지오메트리를 그대로 유지해 70-tri GLB 대비 잔디 삼각형 부하를 74% 절감한다.

function createWildflowerGeometry(): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const partTags: number[] = [];
  const pushTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    tag: number,
  ) => {
    positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
    partTags.push(tag, tag, tag);
  };
  const sw = 0.016;
  pushTri(-sw, 0, 0, sw, 0, 0, 0, 0.24, 0, 0);
  pushTri(0, 0, -sw, 0, 0, sw, 0, 0.24, 0, 0);

  const petals = 5;
  const pR = 0.115;
  for (let i = 0; i < petals; i += 1) {
    const a = (i / petals) * Math.PI * 2;
    const aL = a - 0.47;
    const aR = a + 0.47;
    const tip = pR * (1 + 0.14 * Math.sin(2 * a));
    pushTri(
      0, 0.238, 0,
      Math.cos(aR) * tip, 0.268 + 0.014 * Math.cos(a), Math.sin(aR) * tip,
      Math.cos(aL) * tip, 0.257, Math.sin(aL) * tip,
      1,
    );
  }
  const cR = 0.042;
  for (let i = 0; i < 5; i += 1) {
    const a0 = (i / 5) * Math.PI * 2;
    const a1 = ((i + 1) / 5) * Math.PI * 2;
    pushTri(
      0, 0.258, 0,
      Math.cos(a1) * cR, 0.252, Math.sin(a1) * cR,
      Math.cos(a0) * cR, 0.252, Math.sin(a0) * cR,
      2,
    );
  }

  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute("normal", new BufferAttribute(new Float32Array(normals), 3));
  geo.setAttribute("aPart", new BufferAttribute(new Float32Array(partTags), 1));
  return geo;
}

// 외곽 지평선 원경 수목 띠 (r = 182..248m, 앞층 132·뒤층 104 = 최대 236그루, 충돌체 0, 공유 InstancedMesh 3 draw calls, 0-GC)
/** 원경 침엽수: 아래로 벌어진 세 단의 치마. 둥근 수관과 같은 크기 틀(높이 약 2.5, 반경 약 1.1)을 쓴다. */
function createHorizonConiferGeometry(): BufferGeometry {
  // 톱니가 한 칸씩 번갈아 나오므로 짝수여야 둘레의 처음과 끝이 맞는다.
  const segs = 8;
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const tiers = [[0.0, 1.12, 1.12], [0.62, 1.78, 0.84], [1.24, 2.56, 0.56]] as const;
  for (let t = 0; t < tiers.length; t += 1) {
    const [y0, y1, r] = tiers[t]!;
    const skirt = positions.length / 3;
    // 옆면: 톱니 진 밑단에서 꼭대기로 모인다.
    for (let i = 0; i <= segs; i += 1) {
      const a = (i / segs) * Math.PI * 2 + t * 0.35;
      const rim = r * (i % 2 === 0 ? 1.0 : 0.84);
      const rimY = y0 + (i % 2 === 0 ? -0.07 : 0.05);
      positions.push(Math.cos(a) * rim, rimY, Math.sin(a) * rim, Math.cos(a) * 0.04, y1, Math.sin(a) * 0.04);
      normals.push(Math.cos(a) * 0.96, 0.28, Math.sin(a) * 0.96, Math.cos(a) * 0.80, 0.60, Math.sin(a) * 0.80);
    }
    for (let i = 0; i < segs; i += 1) {
      const a = skirt + i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    // 밑면: 아래 단 위로 그늘이 진다.
    const hub = positions.length / 3;
    positions.push(0, y0 + 0.16, 0);
    normals.push(0, -1, 0);
    for (let i = 0; i <= segs; i += 1) {
      const src = (skirt + i * 2) * 3;
      positions.push(positions[src]!, positions[src + 1]!, positions[src + 2]!);
      normals.push(0, -1, 0);
    }
    for (let i = 0; i < segs; i += 1) indices.push(hub, hub + 1 + i, hub + 2 + i);
  }
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute("normal", new BufferAttribute(new Float32Array(normals), 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

function createHorizonCanopyGeometry(): BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  let vertCursor = 0;

  // 둥글고 비대칭적인 동화풍 다층 수관(오프셋 3단 클러스터) — 원뿔 실루엣 탈피
  const pushRoundedCluster = (
    ox: number,
    oz: number,
    baseY: number,
    topY: number,
    maxR: number,
    segs: number,
  ) => {
    const rings: readonly [number, number][] = [
      [0.0, 0.52],
      [0.26, 1.0],
      [0.58, 0.90],
      [0.84, 0.54],
      [1.0, 0.0],
    ];
    const ringStarts: number[] = [];
    for (let ri = 0; ri < rings.length; ri += 1) {
      const [t, rFrac] = rings[ri]!;
      const y = baseY + (topY - baseY) * t;
      const r = maxR * rFrac;
      ringStarts.push(vertCursor);
      for (let i = 0; i <= segs; i += 1) {
        const a = (i / segs) * Math.PI * 2;
        const c = Math.cos(a);
        const s = Math.sin(a);
        const lobe = 1.0 + 0.10 * Math.sin(a * 3.0 + ox * 4.0) + 0.06 * Math.cos(a * 5.0 - oz * 3.0);
        const fringe = (1 - t) * Math.cos(3 * a + baseY * 4);
        positions.push(ox + c * r * lobe + t * 0.12, y - fringe * 0.14, oz + s * r * lobe);
        const ny = 0.28 + t * 0.70;
        const nr = Math.max(0.18, 1.0 - t * 0.68);
        const nLen = Math.hypot(nr, ny);
        normals.push((c * nr) / nLen, ny / nLen, (s * nr) / nLen);
        vertCursor += 1;
      }
    }
    for (let ri = 0; ri < rings.length - 1; ri += 1) {
      const a0 = ringStarts[ri]!;
      const b0 = ringStarts[ri + 1]!;
      for (let i = 0; i < segs; i += 1) {
        indices.push(a0 + i, b0 + i + 1, a0 + i + 1);
        indices.push(a0 + i, b0 + i, b0 + i + 1);
      }
    }
  };

  // 부드러운 다층 유기 수관 클러스터 (원경 경량 3단 · 1 draw call)
  pushRoundedCluster(0.0, 0.0, 0.0, 1.56, 1.14, 6);
  pushRoundedCluster(0.39, -0.18, 0.61, 1.92, 0.91, 6);
  pushRoundedCluster(-0.24, 0.16, 1.08, 2.52, 0.69, 6);

  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute("normal", new BufferAttribute(new Float32Array(normals), 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/** 원경 수목 띠 메쉬를 만든다. */
export function setupHorizonForest(ctx: SceneContext): void {
  const { meadowAtmoColorUniform, meadowNightUniform, meadowSnowUniform } = ctx.core;
  const { horizonCanopyDayTint, horizonTrunkDayTint } = ctx.vegetation;
  const horizonTrunkGeo = (ctx.vegetation.horizonTrunkGeo = new CylinderGeometry(0.22, 0.42, 1.0, 5));
  horizonTrunkGeo.translate(0, 0.5, 0);
  const horizonCanopyGeo = (ctx.vegetation.horizonCanopyGeo = createHorizonCanopyGeometry());
  const horizonConiferGeo = (ctx.vegetation.horizonConiferGeo = createHorizonConiferGeometry());

  const horizonTrunkMat = (ctx.vegetation.horizonTrunkMat = ownMat(ctx, new MeshStandardMaterial({
    color: horizonTrunkDayTint.clone(),
    roughness: 0.94,
    metalness: 0.0,
  })));
  const horizonCanopyMat = (ctx.vegetation.horizonCanopyMat = ownMat(ctx, new MeshStandardMaterial({
    color: horizonCanopyDayTint.clone(),
    roughness: 0.92,
    metalness: 0.0,
  })));
  horizonCanopyMat.customProgramCacheKey = () => "the-world-horizon-canopy-v4";
  horizonCanopyMat.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.uniforms["uAtmoColor"] = meadowAtmoColorUniform;
    shader.vertexShader = `varying vec3 vHorizonWorldPos;\nvarying float vHorizonNormalY;\n` + shader.vertexShader
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          vec4 hwPos = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
          vec3 hwNorm = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
        #else
          vec4 hwPos = modelMatrix * vec4(transformed, 1.0);
          vec3 hwNorm = normalize(mat3(modelMatrix) * objectNormal);
        #endif
        vHorizonWorldPos = hwPos.xyz;
        vHorizonNormalY = hwNorm.y;
        `,
      );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nuniform vec3 uAtmoColor;\nvarying vec3 vHorizonWorldPos;\nvarying float vHorizonNormalY;\n
      // 잎 뭉치 크기의 명암(-1..1). 텍스처 없이 월드 좌표로 만들고 멀어지면 화면 미분으로 잦아든다.
      float horizonLeaf(vec3 p) {
        float w = sin(p.x * 3.1 + sin(p.y * 2.3) * 1.7) * sin(p.y * 3.7 + sin(p.z * 2.9) * 1.5) * sin(p.z * 3.3 + p.x * 1.1);
        return clamp(w * 2.2, -1.0, 1.0) * (1.0 - smoothstep(0.5, 1.6, length(fwidth(p)) * 3.0));
      }\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        float hLeaf = horizonLeaf(vHorizonWorldPos);
        diffuseColor.rgb *= mix(0.52, 1.16, smoothstep(-0.45, 0.90, vHorizonNormalY)) * (1.0 + hLeaf * 0.17);
        if (uSnow > 0.005) {
          float hLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 frostedCanopy = mix(
            diffuseColor.rgb,
            vec3(hLuma) * mix(vec3(0.93, 0.97, 1.01), vec3(0.54, 0.66, 0.84), uNight),
            0.40
          );
          diffuseColor.rgb = mix(diffuseColor.rgb, frostedCanopy, uSnow * 0.55);
          // 눈은 위를 향한 잎에만 얹혀 아래쪽 초록과 나무 모양이 남는다.
          float hSnowCap = smoothstep(0.42, 0.92, vHorizonNormalY + hLeaf * 0.24) * uSnow * 0.82;
          vec3 hSnowCol = mix(vec3(0.92, 0.96, 0.99), vec3(0.36, 0.49, 0.68), uNight);
          diffuseColor.rgb = mix(diffuseColor.rgb, hSnowCol, clamp(hSnowCap, 0.0, 0.90));
        }
        `,
      )
      .replace(
        "#include <fog_fragment>",
        /* glsl */ `
        #include <fog_fragment>
        float hDist = length(vHorizonWorldPos.xz);
        float hT = smoothstep(${worldGlslFloat(WORLD_HORIZON_ATMO_START_RADIUS)}, ${worldGlslFloat(WORLD_HORIZON_ATMO_END_RADIUS)}, hDist);
        float hAtmo = clamp(hT * mix(0.30, 0.26, uNight), 0.0, 0.40);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, uAtmoColor, hAtmo);
        `,
      );
  };

  const horizonTrunkInst = (ctx.vegetation.horizonTrunkInst = new InstancedMesh(horizonTrunkGeo, horizonTrunkMat, HORIZON_TREE_COUNT));
  const horizonCanopyInst = (ctx.vegetation.horizonCanopyInst = new InstancedMesh(horizonCanopyGeo, horizonCanopyMat, HORIZON_TREE_COUNT));
  horizonTrunkInst.frustumCulled = true;
  horizonCanopyInst.frustumCulled = true;
  const horizonConiferInst = (ctx.vegetation.horizonConiferInst = new InstancedMesh(horizonConiferGeo, horizonCanopyMat, HORIZON_TREE_COUNT));
  horizonConiferInst.frustumCulled = true;
}

/** 원경 수목 띠를 심는다. */
export function plantHorizonForest(ctx: SceneContext): void {
  const { root } = ctx.core;
  const { horizonColorScratch } = ctx.pond;
  const { horizonCanopyInst, horizonConiferInst, horizonTrunkInst } = ctx.vegetation;
  const horizonDummy = new Object3D();
  // 기존 예산(240그루 이하 · 3 draw calls) 안에서 앞층(산기슭 132) · 뒤층(능선 104)으로 크기·간격·명암 분리
  let horizonPlanted = 0;
  let broadPlanted = 0;
  let coniferPlanted = 0;
  for (let i = 0; i < HORIZON_TREE_COUNT; i += 1) {
    const isBackLayer = i >= HORIZON_FRONT_COUNT;
    const layerIdx = isBackLayer ? i - HORIZON_FRONT_COUNT : i;
    const layerCount = isBackLayer ? HORIZON_BACK_COUNT : HORIZON_FRONT_COUNT;
    const baseAngle = (isBackLayer ? Math.PI / layerCount : 0) + (layerIdx / layerCount) * Math.PI * 2;
    const angleJitter = (hash2(i * 1.91, 3.73) - 0.5) * (isBackLayer ? 0.052 : 0.036);
    const minR = isBackLayer ? WORLD_HORIZON_BACK_MIN_RADIUS : WORLD_HORIZON_FRONT_MIN_RADIUS;
    const maxR = isBackLayer ? WORLD_HORIZON_BACK_MAX_RADIUS : WORLD_HORIZON_FRONT_MAX_RADIUS;
    const waveAmp = isBackLayer ? 5.0 : 3.4;
    const groveWave =
      Math.sin(baseAngle * (isBackLayer ? 5.0 : 7.0) + (isBackLayer ? 1.7 : 0.6)) * waveAmp
      + Math.cos(baseAngle * (isBackLayer ? 9.0 : 13.0)) * (waveAmp * 0.55);
    const rawR = minR + hash2(i * 4.37, 11.29) * (maxR - minR) + groveWave * 0.42;
    const distR = Math.max(minR, Math.min(maxR, rawR));
    const ang = baseAngle + angleJitter;
    const tx = Math.cos(ang) * distR;
    const tz = Math.sin(ang) * distR;
    const groundY = getTerrainBaseHeight(ctx, tx, tz);
    if (groundY < 0.2) continue;
    // 외곽 언덕 랜드마크 2곳(서쪽 등대 · 동쪽 정자) 정상 시야 확보
    if (
      Math.hypot(tx - OUTER_LIGHTHOUSE_POS.x, tz - OUTER_LIGHTHOUSE_POS.z) < 12.0
      || Math.hypot(tx - OUTER_GAZEBO_POS.x, tz - OUTER_GAZEBO_POS.z) < 12.0
    ) {
      continue;
    }

    // 침엽 첨탑 · 중간 가문비 · 둥근 활엽 3종 실루엣을 근경 수목과 어울리는 크기로 축소하고 앞뒤 층 스케일 분리
    const shapeRoll = hash2(i * 7.13, 2.17);
    const isBroad = shapeRoll > 0.64;
    const isSlenderSpire = shapeRoll < 0.28;
    const sizeBoost = isBackLayer
      ? 0.68 + hash2(i * 3.19, 8.41) * 0.22
      : 0.90 + hash2(i * 3.19, 8.41) * 0.32;
    const widthJitter = 0.88 + hash2(i * 9.41, 4.73) * 0.24;
    const heightJitter = 0.88 + hash2(i * 6.83, 1.97) * 0.24;
    const trunkH = (isBroad ? 1.15 : isSlenderSpire ? 1.65 : 1.40) * sizeBoost;
    const trunkR = (isBroad ? 0.42 : 0.30) * sizeBoost;
    const yaw = hash2(tx * 0.3, tz * 0.3) * Math.PI * 2;
    const tiltX = (hash2(i * 5.1, 1.3) - 0.5) * 0.09;
    const tiltZ = (hash2(i * 2.7, 9.1) - 0.5) * 0.09;

    horizonDummy.position.set(tx, groundY - 0.52, tz);
    horizonDummy.rotation.set(tiltX, yaw, tiltZ);
    horizonDummy.scale.set(trunkR, trunkH, trunkR);
    horizonDummy.updateMatrix();
    horizonTrunkInst.setMatrixAt(horizonPlanted, horizonDummy.matrix);

    const baseW = isBroad ? 1.85 : isSlenderSpire ? 1.10 : 1.45;
    const baseH = isBroad ? 1.80 : isSlenderSpire ? 2.55 : 2.18;
    const canopyW = baseW * sizeBoost * widthJitter;
    const canopyH = baseH * sizeBoost * heightJitter;
    const canopyDepth = canopyW * (0.88 + hash2(i * 2.19, 7.31) * 0.24);
    horizonDummy.position.set(tx, groundY - 0.52 + trunkH * 0.70, tz);
    horizonDummy.rotation.set(tiltX, yaw, tiltZ);
    horizonDummy.scale.set(canopyW, canopyH, canopyDepth);
    horizonDummy.updateMatrix();
    const crownInst = isBroad ? horizonCanopyInst : horizonConiferInst;
    const crownIdx = isBroad ? broadPlanted : coniferPlanted;
    crownInst.setMatrixAt(crownIdx, horizonDummy.matrix);

    const pal = isBackLayer ? horizonPaletteFar : horizonPaletteNear;
    horizonColorScratch.setHex(pal[Math.floor(hash2(i * 8.17, 5.29) * pal.length) % pal.length]!);
    // 앞층(짙고 선명) · 뒤층(밝고 서늘) 명암 대비가 섞이지 않도록 절제된 미세 변주 적용
    horizonColorScratch.offsetHSL(
      (hash2(i * 1.37, 9.91) - 0.5) * 0.025,
      (hash2(i * 3.81, 2.47) - 0.5) * 0.05,
      (hash2(i * 6.13, 7.09) - 0.5) * 0.035,
    );
    crownInst.setColorAt(crownIdx, horizonColorScratch);
    if (isBroad) broadPlanted += 1;
    else coniferPlanted += 1;
    horizonPlanted += 1;
  }
  horizonTrunkInst.count = horizonPlanted;
  horizonTrunkInst.instanceMatrix.needsUpdate = true;
  horizonTrunkInst.computeBoundingSphere();
  horizonTrunkInst.matrixAutoUpdate = false;
  horizonTrunkInst.updateMatrix();
  for (const [inst, planted] of [[horizonCanopyInst, broadPlanted], [horizonConiferInst, coniferPlanted]] as const) {
    inst.count = planted;
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.computeBoundingSphere();
    inst.matrixAutoUpdate = false;
    inst.updateMatrix();
  }
  root.add(horizonTrunkInst, horizonCanopyInst, horizonConiferInst);
}

/** 단순 모델로 바뀔 때 윤곽과 색이 튀지 않도록 `addTree`가 만드는 수관의 높이와 가운데 색에 맞춘다. */
const FAR_TREE_LOOKS = {
  oak: { shape: "round", height: 3.05, color: 0x559e58 },
  blossom: { shape: "round", height: 2.95, color: 0xebb0c5 },
  autumn: { shape: "round", height: 3.1, color: 0xd97a32 },
  birch: { shape: "round", height: 3.45, color: 0x72ad6e },
  willow: { shape: "round", height: 2.85, color: 0x73ab6e },
  pine: { shape: "pointed", height: 3.95, color: 0x3e7e53 },
  "snow-pine": { shape: "pointed", height: 3.95, color: 0x528890 },
  cypress: { shape: "pointed", height: 3.85, color: 0x4c885f },
} as const satisfies Record<string, Pick<FarTree, "shape" | "height" | "color">>;

export function addTree(
  ctx: SceneContext,
  b: InstancedBucketBuilder,
  _parent: Group,
  tx: number,
  tz: number,
  scale: number,
  kind: "oak" | "pine" | "blossom" | "autumn" | "snow-pine" | "birch" | "cypress" | "willow",
  addCollider = true,
): void {
  const { matBarkBirch, matCrown, matSnowCap, matTreeBark } = ctx.materials;
  const gy = getTerrainBaseHeight(ctx, tx, tz);
  if (gy < 0.08) return;
  const rotY = hash2(tx, tz) * Math.PI * 2;
  const toneSeed = hash2(tx * 1.91 + 7.3, tz * 2.17 - 3.1);
  const crownTiltX = (hash2(tx * 0.73, tz * 1.13) - 0.5) * 0.08;
  const crownTiltZ = (hash2(tz * 0.89, tx * 1.41) - 0.5) * 0.08;

  // 위치 시드로 생장 방향과 수관 폭을 따로 정해 같은 숲 안에서도 윤곽이 겹치지 않게 한다.
  const lean = crownTiltZ * 4.5;
  const fullness = 0.91 + 0.18 * hash2(tz + 4.1, tx - 8.8);
  // 176m 확장 초원 전 수종을 하나의 은은한 동화풍 회화 질감(부드러운 다층 수관·자연 수피·야간 감광)으로 통일
  b.withRange("tree", () => b.withFrame(tx, gy, tz, rotY, scale, () => {
    if (kind === "pine" || kind === "snow-pine") {
      const isSnowPine = kind === "snow-pine";
      // 뿌리 플레어 + 자연 테이퍼링 수피 기둥
      b.add("treeBough", matTreeBark, [0, 0.18, 0], [0.56, 0.42, 0.56], undefined, { castShadow: true, receiveShadow: true });
      b.add("treeBough", matTreeBark, [0, 0.92, 0], [0.36, 1.72, 0.36], [crownTiltX * 0.5, 0, crownTiltZ * 0.5], { castShadow: true, receiveShadow: true });

      // 단색 원뿔 대신 다층 유기적 잎 클러스터로 겹쳐 쌓은 부드러운 침엽 수관 (삼각형·그림자 예산 절제)
      const basePal = isSnowPine
        ? [0x35646c, 0x42757e, 0x528890, 0x679ca4] as const
        : toneSeed > 0.5
          ? [0x326b49, 0x3e7e53, 0x4e915e, 0x62a46b] as const
          : [0x2f6448, 0x3b7854, 0x4c8b60, 0x5e9d6c] as const;

      const pineClusters: readonly [number, number, number, number, number, number, number, boolean][] = [
        [0.0, 1.34, 0.0, 2.08, 1.10, 2.00, 0, true],
        [0.34, 1.82, 0.22, 1.56, 0.94, 1.50, 1, false],
        [-0.24, 2.18, -0.18, 1.54, 0.96, 1.48, 1, true],
        [0.10, 2.86, 0.08, 1.18, 0.88, 1.14, 2, false],
        [0.0, 3.46, 0.0, 0.74, 0.86, 0.74, 3, true],
      ];
      for (let ci = 0; ci < pineClusters.length; ci += 1) {
        const [px, py, pz, sx, sy, sz, palIdx, castS] = pineClusters[ci]!;
        b.add("pineSkirt", matCrown,
          [px + lean * ci * 0.25, py, pz],
          [sx * fullness, sy * 1.23, sz],
          [px * 0.25, ci * 0.85 + toneSeed, pz * 0.25 - lean * 0.5],
          { color: basePal[palIdx]!, castShadow: castS, receiveShadow: true },
        );
        if (isSnowPine && (ci === 0 || ci === 2 || ci === 4)) {
          b.addDodeca(
            matSnowCap,
            [px + lean * ci * 0.25, py + sy * 0.32, pz],
            [sx * fullness * 0.58, sy * 0.47, sz * 0.58],
            [px * 0.25, ci * 0.7, pz * 0.25 - lean * 0.5],
            { flat: true, receiveShadow: true },
          );
        }
      }
    } else if (kind === "cypress") {
      // 부드러운 화염형 다층 사이프러스 (경량 3단 클러스터)
      b.add("treeBough", matTreeBark, [0, 0.18, 0], [0.42, 0.40, 0.42], undefined, { castShadow: true, receiveShadow: true });
      b.add("treeBough", matTreeBark, [0, 0.72, 0], [0.26, 1.15, 0.26], undefined, { castShadow: true, receiveShadow: true });
      const cPal = toneSeed > 0.5
        ? [0x35644a, 0x4c885f, 0x66a170] as const
        : [0x3b694c, 0x528d63, 0x6ea676] as const;
      const stacks: readonly [number, number, number, number, number, number, boolean][] = [
        [0.0, 1.32, 0.0, 1.24, 1.32, 0, true],
        [0.06, 2.34, -0.05, 1.00, 1.26, 1, true],
        [0.0, 3.30, 0.0, 0.62, 0.96, 2, false],
      ];
      for (const [px, py, pz, rXZ, rY, ci, castS] of stacks) {
        b.add("pineSkirt", matCrown, [px + lean * ci * 0.45, py, pz], [rXZ * fullness, rY * 1.26, rXZ * 0.94], [px * 1.2, ci * 0.9, pz * 1.2], {
          color: cPal[ci]!,
          castShadow: castS,
          receiveShadow: true,
        });
      }
    } else if (kind === "willow") {
      // 시냇가 수양버들: 살짝 기울어진 수피 기둥 + 둥근 상단 수관 + 부드럽게 늘어진 버들잎 커튼
      b.add("treeBough", matTreeBark, [0, 0.18, 0], [0.68, 0.42, 0.68], undefined, { castShadow: true, receiveShadow: true });
      b.add("treeBough", matTreeBark, [0.06, 0.84, 0.02], [0.44, 1.56, 0.44], [0.06, 0, -0.09], { castShadow: true, receiveShadow: true });
      b.add("treeBough", matTreeBark, [0.36, 1.42, 0.10], [0.20, 0.88, 0.20], [0.08, 0, -0.58]);
      b.add("treeBough", matTreeBark, [-0.28, 1.38, -0.14], [0.18, 0.82, 0.18], [-0.08, 0, 0.56]);

      const topCrowns: readonly [number, number, number, number, number, number][] = [
        [0.08, 2.28, 0.02, 1.88, 1.12, 0x82b87a],
        [0.52, 2.02, 0.26, 1.40, 0.92, 0x73ab6e],
        [-0.46, 2.00, -0.26, 1.38, 0.92, 0x6ca468],
      ];
      for (const [px, py, pz, rXZ, rY, hex] of topCrowns) {
        b.add("leafCrown", matCrown, [px, py, pz], [rXZ * fullness, rY, rXZ * 0.96], [px, pz, 0], {
          color: hex,
          castShadow: true,
          receiveShadow: true,
        });
      }
      // 늘어진 버들가지 잎 커튼 3줄
      for (let di = 0; di < 3; di += 1) {
        const ang = (di / 3) * Math.PI * 2 + 0.42;
        const dx = 0.08 + Math.cos(ang) * 0.86;
        const dz = 0.02 + Math.sin(ang) * 0.84;
        const drapeH = 1.35 + 0.46 * hash2(tx + di, tz);
        b.add("leafCrown", matCrown,
          [dx, 2.18 - drapeH * 0.5, dz],
          [0.58 * fullness, drapeH, 0.52],
          [Math.sin(ang) * 0.12, ang, -Math.cos(ang) * 0.12],
          { color: di % 2 === 0 ? 0x6ba56a : 0x7cb476, receiveShadow: true },
        );
      }
    } else {
      // 벚나무(blossom) · 활엽수(oak) · 자작나무(birch) · 단풍나무(autumn) 통합 동화풍 다층 수관
      const isBirch = kind === "birch";
      const isBlossom = kind === "blossom";
      const isAutumn = kind === "autumn";
      const trunkMat = isBirch ? matBarkBirch : matTreeBark;

      const trunkW = isBirch ? 0.34 : 0.48;
      const rootW = isBirch ? 0.50 : 0.72;
      const trunkH = isBirch ? 1.66 : 1.48;
      b.add("treeBough", trunkMat, [0, 0.18, 0], [rootW, 0.42, rootW], undefined, { castShadow: true, receiveShadow: true });
      b.add("treeBough", trunkMat, [0, trunkH * 0.52, 0], [trunkW, trunkH, trunkW], [crownTiltX, 0, crownTiltZ], { castShadow: true, receiveShadow: true });
      b.add("treeBough", trunkMat, [0.30, trunkH * 0.84, 0.11], [trunkW * 0.38, 0.98, trunkW * 0.38], [0.22, 0, -0.72 + lean * 0.5]);
      b.add("treeBough", trunkMat, [-0.27, trunkH * 0.81, -0.13], [trunkW * 0.36, 0.93, trunkW * 0.36], [-0.26, 0, 0.63 + lean * 0.5]);
      b.add("treeBough", trunkMat, [0.04, trunkH * 0.80, -0.22], [trunkW * 0.32, 0.64, trunkW * 0.32], [-0.58, 0, 0.08]);

      // 은은한 회화 3단 수관 톤 (하단 깊은 음영 → 중간 본색 → 상단 햇살 하이라이트)
      let baseHex: number;
      let midHex: number;
      let topHex: number;
      if (isBlossom) {
        baseHex = toneSeed > 0.5 ? 0xda8ea9 : 0xd689a4;
        midHex = toneSeed > 0.5 ? 0xebb0c5 : 0xe9aac0;
        topHex = toneSeed > 0.5 ? 0xf6d3df : 0xf4cddb;
      } else if (isAutumn) {
        baseHex = toneSeed > 0.5 ? 0xb54b2c : 0xbd5330;
        midHex = toneSeed > 0.5 ? 0xd97a32 : 0xdd8538;
        topHex = toneSeed > 0.5 ? 0xebae4a : 0xefb956;
      } else if (isBirch) {
        baseHex = toneSeed > 0.5 ? 0x558f5a : 0x5e9860;
        midHex = toneSeed > 0.5 ? 0x72ad6e : 0x7bb474;
        topHex = toneSeed > 0.5 ? 0x94c686 : 0x9bcc8d;
      } else {
        // oak
        baseHex = toneSeed > 0.5 ? 0x3e8249 : 0x45884d;
        midHex = toneSeed > 0.5 ? 0x559e58 : 0x5ca45c;
        topHex = toneSeed > 0.5 ? 0x77ba6c : 0x80c072;
      }

      const squashY = (isBlossom ? 0.58 : isBirch ? 1.02 : isAutumn ? 0.82 : 0.74) / fullness;
      const spreadXZ = (isBlossom ? 1.12 : isBirch ? 0.76 : isAutumn ? 0.96 : 1.02) * fullness;
      const crownLift = isBirch ? 0.20 : 0.0;

      // 4개 비대칭 겹침 유기 클러스터로 풍성하고 부드러운 동화풍 다층 수관 구성 (삼각형·그림자 패스 경량화)
      const puffs: readonly [number, number, number, number, number, boolean][] = [
        [lean, 2.36 + crownLift + (toneSeed - 0.5) * 0.28, 0.0, 1.78, topHex, true],
        [0.67 * spreadXZ, 1.82 + crownLift - lean, 0.24 * spreadXZ, 1.42, midHex, true],
        [-0.61 * spreadXZ, 1.91 + crownLift + lean, -0.29 * spreadXZ, 1.52, midHex, false],
        [-0.14 * spreadXZ, 1.71 + crownLift, 0.56 * spreadXZ, 1.32, baseHex, false],
      ];
      for (const [px, py, pz, diam, hex, castS] of puffs) {
        b.add("leafCrown", matCrown,
          [px, py, pz],
          [diam * 1.12 * spreadXZ, diam * squashY, diam * 1.06 * spreadXZ],
          [pz * 0.42, pz * 1.5 + toneSeed * 2, px * 0.27 + lean],
          { color: hex, castShadow: castS, receiveShadow: true },
        );
      }
    }
  }));
  addFarTree(ctx, { ...FAR_TREE_LOOKS[kind], x: tx, y: gy, z: tz, rotationY: rotY, height: FAR_TREE_LOOKS[kind].height * scale });

  addContactShadow(ctx, b, tx, tz, 1.44 * scale, 1.44 * scale);
  addGrassClearZone(ctx, tx, tz, 1.22 * scale);
  // 줄기 + 실측 다층 수관(하단 수관 치마~상단 왕관) 전체를 차폐 대상으로 등록해 카메라 수관 침범 원천 차단
  addCameraOccluder(ctx, tx, tz, 0.44 * scale, 1.65 * scale, 0, "tree");
  const canopyR = (kind === "pine" || kind === "snow-pine" || kind === "cypress" ? 1.38 : 1.72) * scale;
  const canopyMinY = (kind === "pine" || kind === "snow-pine" || kind === "willow" ? 0.72 : 0.95) * scale;
  const canopyMaxY = (kind === "pine" || kind === "snow-pine" || kind === "cypress" ? 4.85 : 4.65) * scale;
  addCameraOccluder(ctx, tx, tz, canopyR, canopyMaxY, canopyMinY, "tree");
  if (addCollider) {
    ctx.spatial.colliders.push({ x: tx, z: tz, r: 0.42 * scale });
  }
}

/** 쉼터 바위 머티리얼을 만든다. */
export function setupGladeRock(ctx: SceneContext): void {
  const { textures } = ctx.core;
  const { matStone } = ctx.materials;

  // 덤불 곁 자연석은 석조물의 줄눈 대신 잔이끼 결을 입힌다. 적설 처리는 기존 돌과 같다.
  const matGladeRock = (ctx.vegetation.matGladeRock = ownMat(ctx, matStone.clone()));
  matGladeRock.map = textures.foliageMap;
  matGladeRock.bumpMap = textures.foliageBump;
  matGladeRock.bumpScale = 0.035;
  matGladeRock.customProgramCacheKey = matStone.customProgramCacheKey;
  matGladeRock.onBeforeCompile = matStone.onBeforeCompile;
}

export function addBushFrame(ctx: SceneContext, b: InstancedBucketBuilder, bx: number, gy: number, bz: number, scale: number): void {
  const { matBushBlossom, matBushCrown } = ctx.materials;
  const { matGladeRock } = ctx.vegetation;
  const rotY = hash2(bx, bz) * Math.PI * 2;
  const seed = hash2(bx * 2.13, bz * 1.79);
  const rise = (seed - 0.5) * 0.16;
  // 연두색 고무 덩어리 + 원색 사탕 구슬 제거 → 부드러운 다층 잎 덤불 + 표면에 또렷이 핀 파스텔 꽃송이(야간 감광 연동)
  b.withRange("detail", () => b.withFrame(bx, gy, bz, rotY, scale, () => {
    b.add("leafCrown", matBushCrown, [0.0, 0.27 + rise * 0.5, 0.0], [0.98, 0.58 + rise, 0.92], [0.1, 0.3, 0], { color: 0x4b8f51, receiveShadow: true });
    b.add("leafCrown", matBushCrown, [0.34, 0.23 - rise * 0.5, 0.16], [0.74, 0.50 - rise, 0.62], [0.2, 1.1, -0.1], { color: 0x66a860, receiveShadow: true });
    b.add("leafCrown", matBushCrown, [-0.26, 0.21, -0.20], [0.64 + rise, 0.48, 0.62], [-0.1, 2.2, 0.1], { color: 0x417f48, receiveShadow: true });

    // 잎 돔 상단·측면 표면에 은은하고 또렷이 핀 파스텔 꽃송이 5송이 (낮 가시성 확보 · 야간 감광 연동)
    const blossomPts: readonly [number, number, number, number][] = [
      [0.06, 0.55 + rise, 0.08, 0.22],
      [0.42, 0.47 - rise, 0.22, 0.20],
      [-0.26, 0.44, -0.18, 0.17],
      [-0.14, 0.46 + rise * 0.65, 0.32, 0.17],
      [0.24, 0.45 + rise * 0.65, -0.26, 0.16],
    ];
    for (let bi = 0; bi < blossomPts.length; bi += 1) {
      const [fx, fy, fz, bs] = blossomPts[bi]!;
      const colHex = PASTEL_BLOSSOM_PALETTE[(bi + Math.floor(seed * PASTEL_BLOSSOM_PALETTE.length)) % PASTEL_BLOSSOM_PALETTE.length]!;
      b.add("bushBloom", matBushBlossom, [fx, fy, fz], [bs * 1.24, bs * 0.66, bs * 1.24], [fz * 1.6, bi + seed, -fx * 1.4], {
        color: colHex,
        receiveShadow: true,
      });
    }

    // 풍화 이끼 강돌 악센트
    b.addDodeca(matGladeRock, [-0.42, 0.13, 0.20], [0.68 + rise, 0.38 - rise, 0.52], [0.22, 0.8 + seed, 0.14], {
      flat: true, receiveShadow: true, color: seed > 0.5 ? 0xe2eab8 : 0xffedd7,
    });
    b.addDodeca(matGladeRock, [-0.60, 0.07, 0.34], [0.32, 0.18 + rise * 0.6, 0.26], [0.1, 1.4 - seed, 0.08], {
      flat: true, receiveShadow: true, color: 0xbfc9c1,
    });
  }));
}

export function addBushAndRockCluster(ctx: SceneContext, b: InstancedBucketBuilder, bx: number, bz: number, scale = 1.0): void {
  const gy = getTerrainBaseHeight(ctx, bx, bz);
  if (gy < 0.05) return;
  addBushFrame(ctx, b, bx, gy, bz, scale);
  addContactShadow(ctx, b, bx, bz, 0.88 * scale, 0.78 * scale);
  addGrassClearZone(ctx, bx, bz, 0.96 * scale);
}

export function tryAddMeadowTree(
  ctx: SceneContext,
  pass: WorldRebuildPass,
  tx: number,
  tz: number,
  sc: number,
  kind: "oak" | "pine" | "blossom" | "birch" | "cypress" | "willow",
  minRoadClear = 1.85,
  minTreeSpacing = 2.65,
): boolean {
  const { bucketBuilder, placedTrees, villages, worldEpochGroup, zones } = pass;
  const rCenter = Math.hypot(tx, tz);
  if (rCenter < 16.5 || rCenter > WORLD_PLAY_RADIUS - 1.5 || !isMeadowGround(ctx, tx, tz)) return false;
  if (isInBrookChannel(tx, tz, 1.85)) return false;
  const gy = getTerrainBaseHeight(ctx, tx, tz);
  if (gy < 0.16) return false;
  if (zones.some((z) => z.kind !== "plaza" && Math.hypot(tx - z.x, tz - z.z) < z.radius + 2.5)) return false;
  if (villages.some((v) => Math.hypot(tx - v.x, tz - v.z) < v.radius + 2.7)) return false;
  // 모든 사령관 마을 정문·착지 후방 카메라 시야 회랑 내 수목 배치 차단
  if (isInVillageEntranceSightCorridor(ctx, tx, tz)) return false;
  const rd = minRoadDistance(ctx, tx, tz);
  if (rd.dist < rd.halfWidth + minRoadClear) return false;
  const spacingSq = minTreeSpacing * minTreeSpacing;
  if (placedTrees.some((p) => (tx - p.x) * (tx - p.x) + (tz - p.z) * (tz - p.z) < spacingSq)) return false;
  // 가을 단풍 마을 인근에 배치되는 벚나무는 자동으로 가을 단풍수로 조화 통일
  const resolvedKind =
    kind === "blossom"
      && villages.some((v) => v.biome === "autumn" && Math.hypot(tx - v.x, tz - v.z) < v.radius + 6.5)
      ? "autumn"
      : kind;
  addTree(ctx, bucketBuilder, worldEpochGroup, tx, tz, sc, resolvedKind, true);
  placedTrees.push({ x: tx, z: tz });
  return true;
}

/** 나무 겹침 방지 목록과 들꽃 군락 앵커를 새로 연다. */
export function beginScatterTracking(pass: WorldRebuildPass): void {
  // 나무·덤불 겹침 방지 트래커 + 들꽃 군락 앵커 풀
  pass.placedTrees = [];
  pass.gladeFlowerAnchors = [];
}

/** 강변 산책로 나무를 심는다. */
export function plantRiversideTrees(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { bucketBuilder, gladeFlowerAnchors } = pass;

  // 4a-5. 강변 수양버들·벚꽃·참나무·소나무 산책 풍경 (±BROOK_SPAN_HALF_X 시냇물 양안 전역 유기 분포)
  const riversideTreeKinds: readonly ("willow" | "blossom" | "oak" | "birch" | "pine")[] = [
    "willow",
    "blossom",
    "oak",
    "willow",
    "birch",
    "pine",
  ];
  const riverMaxX = Math.max(80, BROOK_SPAN_HALF_X - 6);
  for (let rx = -riverMaxX, rIdx = 0; rx <= riverMaxX; rx += 9.2, rIdx += 1) {
    const jitterX = rx + (hash2(rx * 1.1, rIdx) - 0.5) * 3.4;
    if (BRIDGES.some((br) => Math.abs(jitterX - br.x) < 4.8)) continue;
    const bankSide = rIdx % 2 === 0 ? -1 : 1;
    const kind = riversideTreeKinds[rIdx % riversideTreeKinds.length]!;
    const bp = brookProfile(jitterX);
    const tx = jitterX + (hash2(jitterX, bankSide) - 0.5) * 1.4;
    const tz = bp.centerZ + bankSide * (bp.halfWidth + 2.5 + hash2(bankSide, jitterX) * 2.0);
    const sc = 1.04 + hash2(tx, tz) * 0.42;
    if (tryAddMeadowTree(ctx, pass, tx, tz, sc, kind, 1.7, 2.8)) {
      const bx = tx + (hash2(tz, tx) - 0.5) * 2.4;
      const bz = tz + bankSide * 1.35;
      if (!isInBrookChannel(bx, bz, 1.2) && minRoadDistance(ctx, bx, bz).dist > 2.4) {
        addBushAndRockCluster(ctx, bucketBuilder, bx, bz, 0.88 + hash2(bx, bz) * 0.30);
      }
      gladeFlowerAnchors.push({ x: tx, z: tz, count: 10, minR: 1.5, spread: 2.5 });
    }
  }
}

/** 중앙 광장 외곽 풍경림을 심는다. */
export function plantPlazaTrees(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { bucketBuilder, placedTrees, villages, worldEpochGroup, zones } = pass;

  // 4a-6. 넓힌 중앙 광장 외곽 시그니처 풍경림 (파고라·가로등·목책 울타리·시야 완전 이격)
  const plazaTrees: readonly [number, number, number, "oak" | "pine" | "blossom" | "birch" | "cypress"][] = [
    [-16.4, -13.6, 1.22, "oak"],
    [-17.8, 3.6, 1.12, "birch"],
    [-13.4, 8.2, 1.12, "blossom"],
    [17.6, -14.2, 1.18, "cypress"],
    [18.6, 2.8, 1.06, "birch"],
    [16.8, -1.6, 1.08, "blossom"],
    [-19.5, -24.5, 1.26, "cypress"],
    [19.5, -24.5, 1.24, "oak"],
  ];
  for (const [tx, tz, sc, kind] of plazaTrees) {
    const overlapsZone = zones.some((z) => z.kind !== "plaza" && Math.hypot(tx - z.x, tz - z.z) < z.radius + 2.4);
    const overlapsVillage = villages.some((v) => Math.hypot(tx - v.x, tz - v.z) < v.radius + 2.6);
    const rd = minRoadDistance(ctx, tx, tz);
    if (overlapsZone || overlapsVillage || isInVillageEntranceSightCorridor(ctx, tx, tz) || rd.dist < rd.halfWidth + 1.55) continue;
    addTree(ctx, bucketBuilder, worldEpochGroup, tx, tz, sc, kind);
    placedTrees.push({ x: tx, z: tz });
  }
}

/** 대초원 숲 군락과 하층 덤불·고목·바위·고사리를 심는다. */
export function plantForestGroves(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { assetRegistry } = ctx.core;
  const { bucketBuilder, gladeFlowerAnchors, villages, zones } = pass;
  const forestGroves: {
    readonly x: number;
    readonly z: number;
    readonly radius: number;
    readonly count: number;
    readonly primary: GroveTreeKind;
    readonly secondary: GroveTreeKind;
  }[] = [
    // 내곽 광장~1링 마을 사이 공원형 풍경림 (r = 22..44m 빈 초원 쐐기 보강 — 비행·지상 시야 풍성함 핵심)
    { x: -18.0, z: -31.0, radius: 6.2, count: 4, primary: "birch", secondary: "blossom" },
    { x: 18.0, z: -31.0, radius: 6.2, count: 4, primary: "oak", secondary: "blossom" },
    { x: -33.0, z: -17.0, radius: 6.8, count: 5, primary: "pine", secondary: "birch" },
    { x: 33.0, z: -17.0, radius: 6.8, count: 5, primary: "cypress", secondary: "oak" },
    { x: -31.0, z: 23.0, radius: 6.5, count: 4, primary: "blossom", secondary: "birch" },
    { x: 31.0, z: 23.0, radius: 6.5, count: 4, primary: "oak", secondary: "blossom" },
    { x: -16.0, z: 35.0, radius: 6.4, count: 4, primary: "birch", secondary: "oak" },
    { x: 16.0, z: 35.0, radius: 6.4, count: 4, primary: "blossom", secondary: "cypress" },
    { x: -42.0, z: -3.0, radius: 7.0, count: 5, primary: "oak", secondary: "pine" },
    { x: 42.0, z: -3.0, radius: 7.0, count: 5, primary: "birch", secondary: "cypress" },
    { x: -24.0, z: -22.0, radius: 5.5, count: 3, primary: "blossom", secondary: "oak" },
    { x: 24.0, z: -22.0, radius: 5.5, count: 3, primary: "cypress", secondary: "birch" },
    { x: -22.0, z: 28.0, radius: 5.8, count: 3, primary: "pine", secondary: "blossom" },
    { x: 22.0, z: 28.0, radius: 5.8, count: 3, primary: "oak", secondary: "birch" },
    // 1링 마을 사이 풍경림 (r = 46..68m)
    { x: -26.0, z: -42.0, radius: 7.5, count: 5, primary: "birch", secondary: "oak" },
    { x: 28.0, z: -41.0, radius: 7.5, count: 5, primary: "oak", secondary: "cypress" },
    { x: -58.0, z: -18.0, radius: 8.0, count: 6, primary: "pine", secondary: "birch" },
    { x: 60.0, z: -19.0, radius: 8.0, count: 6, primary: "cypress", secondary: "oak" },
    { x: -54.0, z: 32.0, radius: 8.2, count: 6, primary: "birch", secondary: "blossom" },
    { x: 56.0, z: 34.0, radius: 8.2, count: 6, primary: "blossom", secondary: "oak" },
    { x: -24.0, z: 58.0, radius: 7.8, count: 5, primary: "blossom", secondary: "birch" },
    { x: 26.0, z: 59.0, radius: 7.8, count: 5, primary: "oak", secondary: "cypress" },
    { x: -56.0, z: -56.0, radius: 8.2, count: 6, primary: "pine", secondary: "oak" },
    { x: 58.0, z: -55.0, radius: 8.2, count: 6, primary: "cypress", secondary: "blossom" },
    { x: 0.0, z: -66.0, radius: 8.5, count: 6, primary: "birch", secondary: "pine" },
    { x: 0.0, z: 46.0, radius: 7.5, count: 5, primary: "blossom", secondary: "oak" },
  ];
  // 넓은 들판의 숲 군락(격자마다 흩뿌림) + 산기슭을 두르는 울창한 숲 띠
  const groveSpecies: readonly [GroveTreeKind, GroveTreeKind][] = [
    ["pine", "birch"],
    ["oak", "cypress"],
    ["birch", "blossom"],
    ["cypress", "pine"],
    ["blossom", "oak"],
    ["pine", "oak"],
  ];
  const groveCells = Math.floor(WORLD_PLAY_RADIUS / WORLD_GROVE_CELL);
  for (let cz = -groveCells; cz < groveCells; cz += 1) {
    for (let cx = -groveCells; cx < groveCells; cx += 1) {
      if (hash2(cx * 3.7, cz * 5.3) > 0.72) continue;
      const x = (cx + 0.18 + hash2(cx * 2.1, cz * 7.9) * 0.64) * WORLD_GROVE_CELL;
      const z = (cz + 0.18 + hash2(cz * 2.3, cx * 6.7) * 0.64) * WORLD_GROVE_CELL;
      const rad = Math.hypot(x, z);
      if (rad < WORLD_GROVE_MIN_RADIUS || rad > WORLD_FOOTHILL_GROVE_MIN_RADIUS || !isMeadowGround(ctx, x, z)) continue;
      const species = hash2(Math.floor(x / WORLD_GROVE_BIOME_CELL) * 4.1, Math.floor(z / WORLD_GROVE_BIOME_CELL) * 9.7);
      const [primary, secondary] = groveSpecies[Math.floor(species * groveSpecies.length)]!;
      forestGroves.push({
        x,
        z,
        radius: 9 + hash2(cx * 1.9, cz * 4.7) * 6,
        count: 6 + Math.floor(hash2(cz * 8.3, cx * 1.3) * 5),
        primary,
        secondary,
      });
    }
  }
  const foothillCount = WORLD_FOOTHILL_GROVE_COUNT;
  for (let fi = 0; fi < foothillCount; fi += 1) {
    const baseAng = (fi / foothillCount) * Math.PI * 2 + 0.07;
    const ang = baseAng + (hash2(fi * 4.9, 17.3) - 0.5) * 0.16;
    const rad = WORLD_FOOTHILL_GROVE_MIN_RADIUS + hash2(fi * 6.1, 13.7) * 21.0;
    const [primary, secondary] = groveSpecies[(fi + 2) % groveSpecies.length]!;
    forestGroves.push({
      x: Math.cos(ang) * rad,
      z: Math.sin(ang) * rad,
      radius: 9.5 + hash2(fi * 3.3, 8.9) * 4.0,
      count: 6 + (fi % 3),
      primary,
      secondary,
    });
  }
  // 소품 간 상호 접촉/겹침 방지 트래커 (파고라·바위·고목·아치·이정표·건초·고사리)
  const placedMicroProps: { readonly x: number; readonly z: number; readonly r: number }[] = (pass.placedMicroProps = []);
  for (let gi = 0; gi < forestGroves.length; gi += 1) {
    const g = forestGroves[gi]!;
    let planted = 0;
    for (let ti = 0; ti < g.count; ti += 1) {
      const ang = (ti / g.count) * Math.PI * 2 + hash2(g.x + ti * 3.1, g.z) * 0.9;
      const rad = ti === 0 ? hash2(g.x, g.z) * 1.6 : (0.36 + hash2(g.z + ti * 2.3, g.x) * 0.64) * g.radius;
      const tx = g.x + Math.cos(ang) * rad;
      const tz = g.z + Math.sin(ang) * rad;
      const sc = 1.02 + hash2(tx * 1.3, tz * 1.7) * 0.58;
      const kind = ti % 3 === 1 ? g.secondary : g.primary;
      if (tryAddMeadowTree(ctx, pass, tx, tz, sc, kind, 1.9, 2.85)) {
        planted += 1;
      }
    }
    if (planted > 0) {
      ctx.vegetation.forestAudioAnchors.push({ x: g.x, z: g.z });
      // 숲 아래 하층 덤불·이끼 바위 2~3기 + 들꽃 링
      const bushCount = Math.min(3, 1 + Math.floor(planted / 2));
      for (let bi = 0; bi < bushCount; bi += 1) {
        const bang = (bi / bushCount) * Math.PI * 2 + hash2(g.z, g.x + bi) * 1.4;
        const brad = 1.8 + hash2(g.x + bi, g.z) * (g.radius * 0.72);
        const bx = g.x + Math.cos(bang) * brad;
        const bz = g.z + Math.sin(bang) * brad;
        if (
          !isInBrookChannel(bx, bz, 1.5)
          && isMeadowGround(ctx, bx, bz)
          && Math.hypot(bx, bz) < WORLD_PLAY_RADIUS - 2.0
          && !zones.some((z) => z.kind !== "plaza" && Math.hypot(bx - z.x, bz - z.z) < z.radius + 1.8)
          && !villages.some((v) => Math.hypot(bx - v.x, bz - v.z) < v.radius + 2.0)
          && minRoadDistance(ctx, bx, bz).dist > 2.4
          && !hasPropOverlap(ctx, pass, bx, bz, 0.9)
        ) {
          addBushAndRockCluster(ctx, bucketBuilder, bx, bz, 0.88 + hash2(bx, bz) * 0.36);
          placedMicroProps.push({ x: bx, z: bz, r: 0.9 });
        }
      }
      gladeFlowerAnchors.push({ x: g.x, z: g.z, count: 14, minR: 2.0, spread: g.radius * 0.88 });
      // 4a-7b. 숲속 바닥 이끼 고목(fallen-log.glb) · 이끼 바위(mossy-boulder.glb) · 고사리(fern-cluster.glb)
      if (assetRegistry.hasCustomModel("fallen-log") && gi % 3 === 0) {
        const lang = hash2(g.x, g.z) * Math.PI * 2;
        const lrad = 2.8 + hash2(g.z, g.x) * (g.radius * 0.65);
        const lx = g.x + Math.cos(lang) * lrad;
        const lz = g.z + Math.sin(lang) * lrad;
        const ly = getTerrainBaseHeight(ctx, lx, lz);
        if (
          ly >= 0.16
          && !isInBrookChannel(lx, lz, 2.0)
          && isMeadowGround(ctx, lx, lz)
          && Math.hypot(lx, lz) < WORLD_PLAY_RADIUS - 3.0
          && !zones.some((z) => z.kind !== "plaza" && Math.hypot(lx - z.x, lz - z.z) < z.radius + 2.2)
          && !villages.some((v) => Math.hypot(lx - v.x, lz - v.z) < v.radius + 2.5)
          && minRoadDistance(ctx, lx, lz).dist > 2.8
          && !hasPropOverlap(ctx, pass, lx, lz, 2.0)
        ) {
          const lsc = 0.92 + hash2(lx, lz) * 0.34;
          queueInstancedSlot(ctx, "fallen-log", { x: lx, y: ly - 0.02, z: lz, rotationY: lang + 0.7, scale: lsc });
          addContactShadow(ctx, bucketBuilder, lx, lz, 1.35 * lsc, 0.55 * lsc, lang + 0.7);
          addGrassClearZone(ctx, lx, lz, 1.35 * lsc);
          placedMicroProps.push({ x: lx, z: lz, r: 2.0 });
        }
      }
      if (assetRegistry.hasCustomModel("mossy-boulder") && gi % 2 === 1) {
        const bang = hash2(g.z * 1.3, g.x) * Math.PI * 2;
        const brad = 3.0 + hash2(g.x * 1.7, g.z) * (g.radius * 0.78);
        const mx = g.x + Math.cos(bang) * brad;
        const mz = g.z + Math.sin(bang) * brad;
        const my = getTerrainBaseHeight(ctx, mx, mz);
        if (
          my >= 0.16
          && !isInBrookChannel(mx, mz, 2.0)
          && isMeadowGround(ctx, mx, mz)
          && Math.hypot(mx, mz) < WORLD_PLAY_RADIUS - 2.5
          && !zones.some((z) => z.kind !== "plaza" && Math.hypot(mx - z.x, mz - z.z) < z.radius + 2.2)
          && !villages.some((v) => Math.hypot(mx - v.x, mz - v.z) < v.radius + 2.4)
          && minRoadDistance(ctx, mx, mz).dist > 2.6
          && !hasPropOverlap(ctx, pass, mx, mz, 1.8)
        ) {
          const msc = 0.88 + hash2(mx, mz) * 0.42;
          queueInstancedSlot(ctx, "mossy-boulder", { x: mx, y: my - 0.03, z: mz, rotationY: bang, scale: msc });
          addContactShadow(ctx, bucketBuilder, mx, mz, 1.05 * msc, 0.85 * msc, bang);
          addGrassClearZone(ctx, mx, mz, 1.25 * msc);
          ctx.spatial.colliders.push({ x: mx, z: mz, r: 0.95 * msc });
          placedMicroProps.push({ x: mx, z: mz, r: 1.8 });
        }
      }
      if (assetRegistry.hasCustomModel("fern-cluster")) {
        for (let fk = 0; fk < 2; fk += 1) {
          const fang = hash2(g.x + fk * 4.3, g.z + 2.1) * Math.PI * 2;
          const frad = 1.6 + hash2(g.z + fk * 5.7, g.x) * (g.radius * 0.82);
          const fx = g.x + Math.cos(fang) * frad;
          const fz = g.z + Math.sin(fang) * frad;
          const fy = getTerrainBaseHeight(ctx, fx, fz);
          if (
            fy >= 0.16
            && !isInBrookChannel(fx, fz, 1.5)
            && isMeadowGround(ctx, fx, fz)
            && Math.hypot(fx, fz) < WORLD_PLAY_RADIUS - 2.5
            && !zones.some((z) => z.kind !== "plaza" && Math.hypot(fx - z.x, fz - z.z) < z.radius + 1.8)
            && !villages.some((v) => Math.hypot(fx - v.x, fz - v.z) < v.radius + 2.0)
            && minRoadDistance(ctx, fx, fz).dist > 2.1
            && !hasPropOverlap(ctx, pass, fx, fz, 0.95)
          ) {
            const fsc = 0.88 + hash2(fx, fz) * 0.44;
            queueInstancedSlot(ctx, "fern-cluster", { x: fx, y: fy - 0.02, z: fz, rotationY: fang, scale: fsc });
            placedMicroProps.push({ x: fx, z: fz, r: 0.85 });
          }
        }
      }
    }
  }
}

/** 3D 들꽃 군락을 뿌린다. */
export function placeWildflowerClusters(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { assetRegistry } = ctx.core;
  const { gladeFlowerAnchors } = pass;

  // (d) 3D 들꽃 군락 (wildflower-cluster.glb — 광장 잔디·쉼터·숲 공터·최외곽 초원 풍성하게 산포)
  if (assetRegistry.hasCustomModel("wildflower-cluster")) {
    const heroWildflowers: readonly [number, number, number][] = [
      [-9.8, -1.0, 1.12],
      [10.6, 5.2, 1.10],
      [-13.4, 2.6, 1.05],
      [14.4, -1.6, 1.08],
    ];
    for (const [wx, wz, wsc] of heroWildflowers) {
      const wy = getTerrainBaseHeight(ctx, wx, wz);
      if (wy >= 0.16) {
        queueInstancedSlot(ctx, "wildflower-cluster", { x: wx, y: wy - 0.02, z: wz, rotationY: hash2(wx, wz) * Math.PI * 2, scale: wsc });
      }
    }
    // 광장 둘레는 모두, 그 밖은 온 들판에 고르게 건너뛰며 고른다. 목록이 북쪽부터 쌓이므로 앞에서 자르면 북쪽에만 핀다.
    const bare = gladeFlowerAnchors.filter((anchor) => !anchor.hasModel);
    const picked = bare.filter((anchor) => Math.hypot(anchor.x, anchor.z) < WORLD_GROVE_MIN_RADIUS);
    const outer = bare.filter((anchor) => Math.hypot(anchor.x, anchor.z) >= WORLD_GROVE_MIN_RADIUS);
    const outerCount = Math.min(outer.length, Math.max(0, MAX_WILDFLOWER_MODEL_SPOTS - picked.length));
    for (let i = 0; i < outerCount; i += 1) picked.push(outer[Math.floor(((i + 0.5) * outer.length) / outerCount)]!);
    for (const gl of picked) {
      for (let k = 0; k < 2; k += 1) {
        const ang = hash2(gl.x + k * 7.1, gl.z) * Math.PI * 2;
        const rad = gl.minR + hash2(gl.z + k * 3.3, gl.x) * gl.spread;
        const wx = gl.x + Math.cos(ang) * rad;
        const wz = gl.z + Math.sin(ang) * rad;
        if (!isClearPropSpot(ctx, pass, wx, wz, 1.4, true)) continue;
        const wy = getTerrainBaseHeight(ctx, wx, wz);
        queueInstancedSlot(ctx, "wildflower-cluster", {
          x: wx,
          y: wy - 0.02,
          z: wz,
          rotationY: ang,
          scale: 0.92 + hash2(wx, wz) * 0.42,
        });
      }
    }
  }
}

/** 광장 목책과 광장~1링 덤불 군락을 놓는다. */
export function plantPlazaBushes(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { bucketBuilder, placedMicroProps, villages, zones } = pass;

  addFenceRun(ctx, bucketBuilder, -15.2, -13.2, -8.8, -13.8, 5);
  addFenceRun(ctx, bucketBuilder, 11.4, -12.6, 17.2, -10.4, 5);
  // 중앙 광장 전경·모서리 및 광장~1링 내곽 공원 덤불·이끼바위 군락 (사람 시선 빈 곳 해소)
  const plazaForegroundBushes: readonly [number, number, number][] = [
    [-2.8, 6.2, 1.08],
    [2.4, 6.0, 0.96],
    [-5.6, 4.1, 0.96],
    [8.5, 4.1, 0.94],
    [-8.8, -0.6, 0.98],
    [9.8, -0.8, 0.95],
    [-5.8, -9.0, 0.94],
    [5.8, -9.0, 0.94],
  ];
  for (const [bx, bz, bsc] of plazaForegroundBushes) {
    if (isInBrookChannel(bx, bz, 1.2)) continue;
    if (ctx.spatial.colliders.some((c) => Math.hypot(bx - c.x, bz - c.z) < c.r + 0.72)) continue;
    addBushAndRockCluster(ctx, bucketBuilder, bx, bz, bsc);
    placedMicroProps.push({ x: bx, z: bz, r: 0.9 });
  }
  const scenicBushes: readonly [number, number, number][] = [
    [-9.2, -4.4, 1.0],
    [10.2, -3.4, 0.94],
    [-1.8, 7.6, 1.05],
    [-10.4, -10.8, 0.96],
    [11.8, -8.6, 0.94],
    [5.8, 7.2, 0.90],
    [-11.8, 6.4, 1.02],
    [15.8, 7.4, 0.98],
    [-18.6, 6.8, 0.96],
    // 광장~1링 내곽 공원 산책로 옆 덤불 포인트 (가로등만 선 빈 초원 해소)
    [-18.5, -24.0, 1.04],
    [18.5, -24.0, 1.02],
    [-28.0, -14.0, 1.06],
    [28.0, -14.0, 1.04],
    [-25.0, 21.0, 1.02],
    [25.0, 21.0, 1.02],
    [-13.0, 28.0, 0.98],
    [13.0, 28.0, 0.98],
    [-36.0, -8.0, 1.06],
    [36.0, -8.0, 1.06],
    [0.0, -24.0, 1.0],
    [-14.0, -36.0, 1.02],
    [14.0, -36.0, 1.02],
  ];
  for (const [bx, bz, bsc] of scenicBushes) {
    const overlapsZone = zones.some((z) => z.kind !== "plaza" && Math.hypot(bx - z.x, bz - z.z) < z.radius + 1.6);
    const overlapsVillage = villages.some((v) => Math.hypot(bx - v.x, bz - v.z) < v.radius + 1.8);
    const rd = minRoadDistance(ctx, bx, bz);
    if (overlapsZone || overlapsVillage || isInBrookChannel(bx, bz, 1.3) || rd.dist < rd.halfWidth + 1.05) continue;
    if (ctx.spatial.colliders.some((c) => Math.hypot(bx - c.x, bz - c.z) < c.r + 0.85)) continue;
    addBushAndRockCluster(ctx, bucketBuilder, bx, bz, bsc);
    placedMicroProps.push({ x: bx, z: bz, r: 0.95 });
  }
}

/** 광장~1링 내곽 공원 들꽃·고사리와 들꽃 앵커를 더한다. */
export function placeInnerParkFlora(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { assetRegistry } = ctx.core;
  const { gladeFlowerAnchors } = pass;

  // 광장 주변 & 광장~1링 내곽 공원 들꽃·고사리·벤치·건초 보강 (사람 시선이 가장 오래 머무는 영역)
  const innerParkFloralSpots: readonly [number, number][] = [
    [-4.8, 5.4], [-1.4, 6.4], [3.8, 5.8], [6.6, -0.2],
    [-7.4, -3.6], [8.6, -7.2], [-10.6, 1.8], [10.8, 1.6],
    [-15.5, -22.0], [15.5, -22.0], [-24.0, -11.0], [24.0, -11.0],
    [-21.0, 20.0], [21.0, 20.0], [-11.0, 25.0], [11.0, 25.0],
    [-32.0, -18.0], [32.0, -18.0], [-28.0, 26.0], [28.0, 26.0],
    [-14.0, -34.0], [14.0, -34.0], [0.0, -25.0], [0.0, 32.0],
  ];
  for (let i = 0; i < innerParkFloralSpots.length; i += 1) {
    const [px, pz] = innerParkFloralSpots[i]!;
    const py = getTerrainBaseHeight(ctx, px, pz);
    if (py < 0.14 || isInBrookChannel(px, pz, 1.3)) continue;
    if (ctx.spatial.colliders.some((c) => Math.hypot(px - c.x, pz - c.z) < c.r + 0.6)) continue;
    const rd = minRoadDistance(ctx, px, pz);
    if (Math.hypot(px, pz) >= 14.0 && rd.dist < rd.halfWidth + 0.75) continue;
    if (assetRegistry.hasCustomModel("wildflower-cluster") && i % 2 === 0) {
      queueInstancedSlot(ctx, "wildflower-cluster", {
        x: px,
        y: py - 0.02,
        z: pz,
        rotationY: hash2(px, pz) * Math.PI * 2,
        scale: 0.96 + hash2(pz, px) * 0.34,
      });
    }
    if (assetRegistry.hasCustomModel("fern-cluster") && i % 2 === 1) {
      queueInstancedSlot(ctx, "fern-cluster", {
        x: px,
        y: py - 0.02,
        z: pz,
        rotationY: hash2(pz, px) * Math.PI * 2,
        scale: 0.92 + hash2(px, pz) * 0.36,
      });
    }
  }
  gladeFlowerAnchors.push(
    { x: -5.2, z: 4.8, count: 16, minR: 1.0, spread: 3.4 },
    { x: 6.2, z: 5.2, count: 16, minR: 1.0, spread: 3.4 },
    { x: -8.2, z: -3.2, count: 14, minR: 1.2, spread: 3.6 },
    { x: 9.2, z: -4.2, count: 14, minR: 1.2, spread: 3.6 },
    { x: -20.0, z: -26.0, count: 18, minR: 1.6, spread: 5.2 },
    { x: 20.0, z: -26.0, count: 18, minR: 1.6, spread: 5.2 },
    { x: -26.0, z: 22.0, count: 18, minR: 1.6, spread: 5.2 },
    { x: 26.0, z: 22.0, count: 18, minR: 1.6, spread: 5.2 },
  );
}

/** 풀 한 포기가 설 수 있는 자리면 땅 높이를, 아니면 `null`을 돌려준다. */
function grassGroundAt(ctx: SceneContext, villages: VillageList, x: number, z: number): number | null {
  const plazaZ = z + 1.6;
  if (x * x + plazaZ * plazaZ < 4.4 * 4.4) return null;
  if (isInsideAnyVillage(villages, x, z, 0.90)) return null;
  if (isThinnedByRegion(ctx, x, z)) return null;
  const y = getTerrainBaseHeight(ctx, x, z);
  if (y < 0.14) return null;
  const rd = minRoadDistance(ctx, x, z);
  if (rd.dist < rd.halfWidth + 0.45) return null;
  if (hitsStaticCollider(ctx, x, z, 0.34)) return null;
  if (hitsAnyGrassClearZone(ctx, x, z, 0.14)) return null;
  if (isPointInGrassClearBoxes(ctx, x, z, 0.14)) return null;
  return y;
}

/** 들꽃이 설 수 있는 자리면 땅 높이를, 아니면 `null`을 돌려준다. */
function flowerGroundAt(
  ctx: SceneContext,
  villages: VillageList,
  x: number,
  z: number,
  colliderPad: number,
  clearPad: number,
  avoidBrook: boolean,
): number | null {
  const plazaZ = z + 1.6;
  if (x * x + plazaZ * plazaZ < 4.4 * 4.4) return null;
  if (isInsideAnyVillage(villages, x, z, 0.95)) return null;
  if (isThinnedByRegion(ctx, x, z)) return null;
  const y = getTerrainBaseHeight(ctx, x, z);
  if (y < 0.18 || (avoidBrook && isInBrookChannel(x, z, 0.8))) return null;
  const rd = minRoadDistance(ctx, x, z);
  if (rd.dist < rd.halfWidth + 0.58) return null;
  if (hitsStaticCollider(ctx, x, z, colliderPad)) return null;
  if (hitsAnyGrassClearZone(ctx, x, z, clearPad)) return null;
  if (isPointInGrassClearBoxes(ctx, x, z, clearPad)) return null;
  return y;
}

const foliageDummy = new Object3D();
const foliageColor = new Color();
const foliageTint = new Color();
const grassDeep = new Color(0x348f48);
const grassGold = new Color(0x95da5e);

function plantGrassAt(ctx: SceneContext, x: number, y: number, z: number, index: number, spread: number): void {
  foliageDummy.position.set(x, y - 0.02, z);
  foliageDummy.rotation.set((hash2(x, z) - 0.5) * 0.24, hash2(z, x) * Math.PI * 2, (hash2(x + 3, z) - 0.5) * 0.24);
  const sc = (0.96 + hash2(x * 2, z * 2) * 0.88) * spread;
  foliageDummy.scale.set(sc, sc * (0.90 + hash2(index, 3.1) * 0.56), sc);
  foliageDummy.updateMatrix();
  foliageColor
    .copy(grassDeep)
    .lerp(grassGold, meadowSunPatch(x, z))
    .lerp(foliageTint.setHex(GRASS_COLORS[index % GRASS_COLORS.length]!), 0.56);
  pushFoliage(ctx.vegetation.grassTiles, x, y, z, foliageDummy.matrix, foliageColor);
}

function plantFlowerAt(ctx: SceneContext, x: number, y: number, z: number, sc: number, colorIndex: number): boolean {
  foliageDummy.position.set(x, y - 0.02, z);
  const lean = hash2(z * 2.7, x) - 0.5;
  foliageDummy.rotation.set(lean * 0.52, hash2(x, z) * Math.PI * 2, lean * 0.36);
  foliageDummy.scale.set(sc, sc * (1.05 + lean * 0.4), sc);
  foliageDummy.updateMatrix();
  foliageColor.setHex(FLOWER_COLORS[colorIndex % FLOWER_COLORS.length]!);
  return pushFoliage(ctx.vegetation.flowerTiles, x, y, z, foliageDummy.matrix, foliageColor);
}

/** 중심 초원을 심을 때 이만큼 자리를 본 뒤 쉬어 간다. */
const PLANT_BATCH = 192;

/** 중심 초원의 풀잎을 심는다. 바깥 구획은 카메라가 다가갈 때 `growOuterGrass`가 채운다. */
function* plantGrass(ctx: SceneContext, pass: WorldRebuildPass): Generator<void, void> {
  const { grassTiles } = ctx.vegetation;
  let gCount = 0;

  const INNER_GRASS_QUOTA = 6000;
  for (let attempt = 0; attempt < MAX_GRASS * 3 && gCount < MAX_GRASS; attempt += 1) {
    if (attempt % PLANT_BATCH === PLANT_BATCH - 1) yield;
    const u1 = hash2(attempt * 1.13, 7.31);
    const u2 = hash2(attempt * 2.71, 19.4);
    // 초반 6,000포기는 중앙 광장~1링 내곽(r <= 62m)에 우선 배분해 지상·비행 전경 밀도를 Before 이상으로 유지
    const rad =
      gCount < INNER_GRASS_QUOTA
        ? 4.4 + Math.pow(u1, 0.56) * 57.6
        : Math.pow(u1, 0.51) * (WORLD_MEADOW_CORE_RADIUS - 2.0);
    // 최외곽(120m+) 초원도 풍성한 잔디 밀도 유지 (비행 시에는 구획 LOD가 자동 감축)
    if (rad > 125.0 && hash2(attempt * 3.17, 11.9) < 0.08) continue;
    const ang = u2 * Math.PI * 2;
    const gx = Math.cos(ang) * rad;
    const gz = Math.sin(ang) * rad;
    if (isFoliageTileFull(grassTiles, gx, gz)) continue;
    const gy = grassGroundAt(ctx, pass, gx, gz);
    if (gy === null) continue;
    plantGrassAt(ctx, gx, gy, gz, attempt, rad > 90.0 ? 1.12 : 1.0);
    gCount += 1;
  }
}

/** 중심 초원의 들꽃을 심는다. 바깥 구획은 카메라가 다가갈 때 `growOuterFlowers`가 채운다. */
function* plantWildflowers(ctx: SceneContext, pass: WorldRebuildPass): Generator<void, void> {
  const { gladeFlowerAnchors } = pass;
  let fCount = 0;
  // 초원 쉼터·풍차 언덕·숲 군락·강변 주변에 화사한 들꽃 군락 우선 배치
  for (let gi = 0; gi < gladeFlowerAnchors.length && fCount < MAX_FLOWERS; gi += 1) {
    const glade = gladeFlowerAnchors[gi]!;
    if (isOuterMeadow(glade.x, glade.z)) continue;
    fCount += plantGladeFlowers(ctx, pass, glade, gi * 3, MAX_FLOWERS - fCount);
    if (gi % 8 === 7) yield;
  }
  const innerFlowerStart = fCount;
  for (let attempt = 0; attempt < MAX_FLOWERS * 3 && fCount < MAX_FLOWERS; attempt += 1) {
    if (attempt % PLANT_BATCH === PLANT_BATCH - 1) yield;
    const u1 = hash2(attempt * 3.17 + 50, 11.7);
    const u2 = hash2(attempt * 5.09 + 20, 29.3);
    const rad =
      fCount - innerFlowerStart < 1100
        ? 4.6 + Math.sqrt(u1) * 57.4
        : 4.6 + Math.sqrt(u1) * (WORLD_MEADOW_CORE_RADIUS - 6.6);
    const ang = u2 * Math.PI * 2;
    const fx = Math.cos(ang) * rad;
    const fz = Math.sin(ang) * rad;
    const fy = flowerGroundAt(ctx, pass, fx, fz, 0.38, 0.20, false);
    if (fy === null) continue;
    if (plantFlowerAt(ctx, fx, fy, fz, 0.78 + hash2(fz, fx) * 0.62, attempt)) fCount += 1;
  }
}

/** 풀과 들꽃이 설 자리를 정하는 모든 것. 하나가 바뀌면 그 범위에 걸친 구획만 다시 채운다. */
function collectFoliageInputs(ctx: SceneContext): RebuildInputs {
  const { grassClearBoxes, grassClearZones, staticColliders } = ctx.spatial;
  const inputs = new RebuildInputCollector();
  for (const v of ctx.core.currentVillages) inputs.addCircle(`v${v.x},${v.z},${v.radius},${v.overallTier}`, v.x, v.z, v.radius + 6);
  for (const t of ctx.terrain.terrainZoneCache) inputs.addCircle(`t${t.x},${t.z},${t.outerR},${t.targetH}`, t.x, t.z, t.outerR);
  for (const c of staticColliders) inputs.addCircle(`c${c.x},${c.z},${c.r}`, c.x, c.z, c.r + 0.5);
  for (const c of grassClearZones) inputs.addCircle(`g${c.x},${c.z},${c.r}`, c.x, c.z, c.r + 0.3);
  for (const b of grassClearBoxes) {
    inputs.addCircle(`b${b.cx},${b.cz},${b.halfW},${b.halfD},${b.cosY},${b.sinY}`, b.cx, b.cz, Math.hypot(b.halfW, b.halfD) + 0.5);
  }
  for (const s of ctx.roads.roadSegments) {
    // 더 좁은 길이 가까이 생기면 넓은 길의 여백 판정도 바뀐다. 가장 넓은 길의 여백까지 잡는다.
    const pad = Math.abs(s.curveAmp) + Math.abs(s.curveAmp2 ?? 0) + s.width + 4.5;
    inputs.add(
      `r${s.ax},${s.az},${s.bx},${s.bz},${s.width},${s.curveAmp},${s.curvePhase},${s.curveAmp2 ?? 0},${s.curvePhase2 ?? 0}`,
      Math.min(s.ax, s.bx) - pad, Math.min(s.az, s.bz) - pad, Math.max(s.ax, s.bx) + pad, Math.max(s.az, s.bz) + pad,
    );
  }
  // 꽃 색은 군락의 순번을 따르므로 순번도 내용에 넣는다.
  ctx.vegetation.outerFlowerAnchors.forEach((a, i) => {
    inputs.addCircle(`f${i},${a.x},${a.z},${a.count},${a.minR},${a.spread}`, a.x, a.z, a.minR + a.spread);
  });
  return inputs.finish();
}

function* replantMeadow(ctx: SceneContext, pass: WorldRebuildPass): Generator<void, void> {
  const { flowerTiles, grassTiles, settledFoliageInputs } = ctx.vegetation;
  const inputs = collectFoliageInputs(ctx);
  const changed = changedBounds(settledFoliageInputs, inputs);
  const isStale = (minX: number, minZ: number, span: number): boolean => touchesAny(changed, minX, minZ, minX + span, minZ + span);
  yield;
  yield* replantFoliage(grassTiles, plantGrass(ctx, pass), CORE_COMPLETE_RADIUS, isStale);
  // 바뀐 구획의 그리는 수를 이번 프레임에 다시 맞춘다. 들꽃이 끝날 때까지 미루면 옛 개수로 그린다.
  ctx.lod.lastLodCamX = Number.NaN;
  yield;
  yield* replantFoliage(flowerTiles, plantWildflowers(ctx, pass), CORE_COMPLETE_RADIUS, isStale);
  ctx.vegetation.settledFoliageInputs = inputs;
  ctx.lod.lastLodCamX = Number.NaN;
}

/** 다시 지은 땅과 길에 맞춰 풀과 들꽃을 다시 심기 시작한다. 처음에는 그 자리에서 끝내고, 그 뒤로는 `updateReplanting`이 나눠 잇는다. */
export function startReplanting(ctx: SceneContext, pass: WorldRebuildPass): void {
  const { flowerTiles, grassTiles, replanting } = ctx.vegetation;
  const first = grassTiles.tiles.size === 0;
  ctx.vegetation.outerFlowerAnchors = pass.gladeFlowerAnchors.filter((glade) => isOuterMeadow(glade.x, glade.z));
  invalidateFoliage(grassTiles);
  invalidateFoliage(flowerTiles);
  replanting.start(replantMeadow(ctx, pass), performance.now());
  if (first) replanting.finish();
}

export function updateReplanting(ctx: SceneContext): void {
  ctx.vegetation.replanting.step(() => performance.now());
}

/** 군락 하나의 들꽃을 최대 `limit`송이 심고 심은 수를 돌려준다. `tile`을 주면 그 구획에 드는 것만 심는다. */
function plantGladeFlowers(
  ctx: SceneContext,
  villages: VillageList,
  glade: WorldRebuildPass["gladeFlowerAnchors"][number],
  colorOffset: number,
  limit: number,
  tile?: { readonly minX: number; readonly minZ: number; readonly span: number },
): number {
  let planted = 0;
  for (let k = 0; k < glade.count && planted < limit; k += 1) {
    const ang = (k / glade.count) * Math.PI * 2 + hash2(glade.x + k, glade.z) * 0.55;
    const rad = glade.minR + hash2(glade.z + k * 1.7, glade.x) * glade.spread;
    const fx = glade.x + Math.cos(ang) * rad;
    const fz = glade.z + Math.sin(ang) * rad;
    if (tile && (fx < tile.minX || fx >= tile.minX + tile.span || fz < tile.minZ || fz >= tile.minZ + tile.span)) continue;
    const fy = flowerGroundAt(ctx, villages, fx, fz, 0.36, 0.18, true);
    if (fy === null) continue;
    if (plantFlowerAt(ctx, fx, fy, fz, 0.88 + hash2(fz, fx) * 0.62, colorOffset + k)) planted += 1;
  }
  return planted;
}

function isOuterMeadow(x: number, z: number): boolean {
  return x * x + z * z > WORLD_MEADOW_CORE_RADIUS * WORLD_MEADOW_CORE_RADIUS;
}

/** 구획을 고르게 나눈 칸마다 한 자리를 뽑아, 중심 초원 밖이고 걸을 수 있는 반경 안인 자리만 넘긴다. */
function forEachOuterSpot(
  minX: number,
  minZ: number,
  span: number,
  perSquareMeter: number,
  margin: number,
  visit: (x: number, z: number, index: number) => void,
): void {
  const inner = WORLD_MEADOW_CORE_RADIUS - margin;
  const outer = WORLD_PLAY_RADIUS - margin;
  if (outer <= inner) return;
  const side = Math.max(1, Math.round(span * Math.sqrt(perSquareMeter)));
  const cell = span / side;
  for (let iz = 0; iz < side; iz += 1) {
    for (let ix = 0; ix < side; ix += 1) {
      const cx = minX + ix * cell;
      const cz = minZ + iz * cell;
      const x = cx + hash2(cx * 1.31, cz * 0.73 + 5.1) * cell;
      const z = cz + hash2(cz * 1.17, cx * 0.91 + 8.7) * cell;
      const d2 = x * x + z * z;
      if (d2 <= inner * inner || d2 > outer * outer) continue;
      visit(x, z, iz * side + ix);
    }
  }
}

function growOuterGrass(ctx: SceneContext, minX: number, minZ: number, span: number): void {
  const villages = { villages: ctx.core.currentVillages };
  forEachOuterSpot(minX, minZ, span, WORLD_OUTER_GRASS_DENSITY, 2.0, (x, z, index) => {
    const y = grassGroundAt(ctx, villages, x, z);
    if (y !== null) plantGrassAt(ctx, x, y, z, index, 1.12);
  });
}

function growOuterFlowers(ctx: SceneContext, minX: number, minZ: number, span: number): void {
  const villages = { villages: ctx.core.currentVillages };
  const glades = ctx.vegetation.outerFlowerAnchors;
  const tile = { minX, minZ, span };
  for (let gi = 0; gi < glades.length; gi += 1) {
    const glade = glades[gi]!;
    const reach = glade.minR + glade.spread;
    if (glade.x + reach < minX || glade.x - reach > minX + span || glade.z + reach < minZ || glade.z - reach > minZ + span) continue;
    plantGladeFlowers(ctx, villages, glade, gi * 3, glade.count, tile);
  }
  forEachOuterSpot(minX, minZ, span, WORLD_OUTER_FLOWER_DENSITY, 2.0, (x, z, index) => {
    const y = flowerGroundAt(ctx, villages, x, z, 0.38, 0.20, false);
    if (y !== null) plantFlowerAt(ctx, x, y, z, 0.78 + hash2(z, x) * 0.62, index);
  });
}

export function getNearestForestDist(ctx: SceneContext, x: number, z: number): number {
  if (ctx.vegetation.forestAudioAnchors.length === 0) return 999;
  let minDist2 = Infinity;
  for (let i = 0; i < ctx.vegetation.forestAudioAnchors.length; i += 1) {
    const a = ctx.vegetation.forestAudioAnchors[i]!;
    const dx = x - a.x;
    const dz = z - a.z;
    const d2 = dx * dx + dz * dz;
    if (d2 < minDist2) minDist2 = d2;
  }
  return Math.max(0, Math.sqrt(minDist2) - 4.5);
}

/** 원경 수목 띠 색을 시간대·날씨에 맞춘다. */
export function updateHorizonTint(ctx: SceneContext, frame: SceneFrame): void {
  const {
    horizonCanopyDayTint, horizonCanopyMat, horizonCanopyNightTint, horizonCanopyRainTint, horizonCanopySnowTint,
    horizonTrunkDayTint, horizonTrunkMat, horizonTrunkNightTint,
  } = ctx.vegetation;
  const { nightFactor } = frame;
  horizonCanopyMat.color
    .copy(horizonCanopyDayTint)
    .lerp(horizonCanopyRainTint, ctx.core.rainStrength * 0.65)
    .lerp(horizonCanopySnowTint, ctx.core.snowStrength * 0.72)
    .lerp(horizonCanopyNightTint, nightFactor * 0.78);
  horizonTrunkMat.color.copy(horizonTrunkDayTint).lerp(horizonTrunkNightTint, nightFactor * 0.78);
}

export function setFoliageSightFade(ctx: SceneContext, cam: Vector4, targetA: Vector4, targetB: Vector4): void {
  const { sightFadeUniforms } = ctx.core;
  sightFadeUniforms.uSightCam.value.copy(cam);
  sightFadeUniforms.uSightTargetA.value.copy(targetA);
  sightFadeUniforms.uSightTargetB.value.copy(targetB);
}
