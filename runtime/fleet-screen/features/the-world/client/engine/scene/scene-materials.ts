/** 공용 PBR 머티리얼 팔레트와 적설·바람·시야 페이드 셰이더 주입. */

import {
  AdditiveBlending,
  CanvasTexture,
  Color,
  DoubleSide,
  GLSL3,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  ShaderMaterial,
  SRGBColorSpace,
} from "three";

import { markSharedMaterial } from "../instanced-buckets.js";
import { applyStorybookAtlas } from "../storybook.js";
import {
  CAMPFIRE_COAL_FRAGMENT,
  CAMPFIRE_COAL_VERTEX,
  CAMPFIRE_FLAME_FRAGMENT,
  CAMPFIRE_FLAME_VERTEX,
  GLSL3_TONEMAP_AND_COLORSPACE,
  FOUNTAIN_WATER_FRAGMENT,
  FOUNTAIN_WATER_VERTEX,
  makeSightFadeVertexComputeGlsl,
  SIGHT_FADE_FRAGMENT_DECL_GLSL,
  SIGHT_FADE_FRAGMENT_DITHER_GLSL,
  SIGHT_FADE_VERTEX_DECL_GLSL,
} from "../meadow-shaders.js";
import type { WorldModelInstance } from "../world-asset-registry.js";
import { applyPainterlyClothShader } from "../world-prop-geometry.js";
import type { SceneContext } from "./scene-context.js";

export interface MaterialsState {
  sharedMaterials: (MeshStandardMaterial | MeshBasicMaterial)[];
  matPlaster: MeshStandardMaterial;
  matPlasterWarm: MeshStandardMaterial;
  matTimber: MeshStandardMaterial;
  matWood: MeshStandardMaterial;
  matWoodLight: MeshStandardMaterial;
  matFence: MeshStandardMaterial;
  matBark: MeshStandardMaterial;
  matTreeBark: MeshStandardMaterial;
  matBarkBirch: MeshStandardMaterial;
  matStone: MeshStandardMaterial;
  matStoneDark: MeshStandardMaterial;
  matSteppingStone: MeshStandardMaterial;
  matSteppingWet: MeshStandardMaterial;
  matMarble: MeshStandardMaterial;
  matIron: MeshStandardMaterial;
  matBrass: MeshStandardMaterial;
  matCanvas: MeshStandardMaterial;
  matParchment: MeshStandardMaterial;
  matTerracotta: MeshStandardMaterial;
  matWaterTile: ShaderMaterial;
  matFountainSpill: ShaderMaterial;
  matRoofBase: MeshStandardMaterial;
  matFoliageBase: MeshStandardMaterial;
  matCrown: MeshStandardMaterial;
  matBushCrown: MeshStandardMaterial;
  matBlossomBase: MeshStandardMaterial;
  matBushBlossom: MeshStandardMaterial;
  matFlowerbedStone: MeshStandardMaterial;
  matFlowerbedSoil: MeshStandardMaterial;
  matFlowerbedFoliage: MeshStandardMaterial;
  matFlowerbedBlossom: MeshStandardMaterial;
  matAccentBase: MeshStandardMaterial;
  matVillageFlagstone: MeshStandardMaterial;
  matVillageGravel: MeshStandardMaterial;
  bannerClothTimeUniform: { value: number; };
  matBannerBase: MeshStandardMaterial;
  matGitPulsePennant: MeshStandardMaterial;
  matCrystal: MeshStandardMaterial;
  matWindow: MeshStandardMaterial;
  matLanternGlass: MeshStandardMaterial;
  matScreen: MeshStandardMaterial;
  matFlameOuter: ShaderMaterial;
  matFlameCore: ShaderMaterial;
  matFlameCoal: ShaderMaterial;
  emberGlowTex: CanvasTexture<HTMLCanvasElement>;
  matFlameEmber: MeshBasicMaterial;
  contactShadowMat: MeshBasicMaterial;
  smokeDayTint: Color;
  smokeNightTint: Color;
  smokePuffTex: CanvasTexture<HTMLCanvasElement>;
  matSmoke: MeshBasicMaterial;
  matPad: MeshStandardMaterial;
  matLotus: MeshStandardMaterial;
  matSnowCap: MeshStandardMaterial;
  matFishingSign: MeshStandardMaterial;
  matBlueprintEasel: MeshStandardMaterial;
  matPlazaSignRight: MeshStandardMaterial;
  matPlazaSignLeft: MeshStandardMaterial;
  matRoadSignRight: MeshStandardMaterial;
  matRoadSignLeft: MeshStandardMaterial;
  matInvisibleHit: MeshBasicMaterial;
}

const TW_NORMAL_MAT3_GLSL = /* glsl */ `
mat3 twNormalMat3(mat3 m) {
  mat3 cof = mat3(
    cross(m[1], m[2]),
    cross(m[2], m[0]),
    cross(m[0], m[1])
  );
  return dot(m[0], cof[0]) < 0.0 ? -cof : cof;
}
`;

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initMaterialsState(ctx: SceneContext): void {
  ctx.materials.sharedMaterials = [];
  ctx.materials.bannerClothTimeUniform = { value: 0 };
  ctx.materials.smokeDayTint = new Color(0xeef2f6);
  ctx.materials.smokeNightTint = new Color(0x4c5d78);
}

// 공통 PBR 머티리얼 팔레트 — 전부 markSharedMaterial 등록해 rebuildWorld 시 보존, dispose 시 일괄 해제
export function ownMat<T extends MeshStandardMaterial | MeshBasicMaterial>(ctx: SceneContext, mat: T): T {
  const { sharedMaterials } = ctx.materials;
  markSharedMaterial(mat);
  sharedMaterials.push(mat);
  return mat;
}

/** 공용 머티리얼을 만든다. */
export function setupMaterials(ctx: SceneContext): void {
  const { meadowNightUniform, meadowSnowUniform, textures, windTimeUniform } = ctx.core;
  const { bannerClothTimeUniform } = ctx.materials;

  ctx.materials.matPlaster = ownMat(ctx, new MeshStandardMaterial({
    color: 0xfbf4e8,
    map: textures.plasterMap,
    bumpMap: textures.plasterBump,
    bumpScale: 0.045,
    roughness: 0.86,
  }));
  ctx.materials.matPlasterWarm = ownMat(ctx, new MeshStandardMaterial({
    color: 0xf2e2c4,
    map: textures.plasterMap,
    bumpMap: textures.plasterBump,
    bumpScale: 0.045,
    roughness: 0.88,
  }));
  ctx.materials.matTimber = ownMat(ctx, new MeshStandardMaterial({
    color: 0x6b452a,
    map: textures.woodMap,
    bumpMap: textures.woodBump,
    bumpScale: 0.055,
    roughness: 0.86,
  }));
  ctx.materials.matWood = ownMat(ctx, new MeshStandardMaterial({
    color: 0xa16a43,
    map: textures.woodMap,
    bumpMap: textures.woodBump,
    bumpScale: 0.05,
    roughness: 0.82,
  }));
  ctx.materials.matWoodLight = ownMat(ctx, new MeshStandardMaterial({
    color: 0xd9af7e,
    map: textures.woodMap,
    bumpMap: textures.woodBump,
    bumpScale: 0.042,
    roughness: 0.80,
  }));
  ctx.materials.matFence = ownMat(ctx, new MeshStandardMaterial({ vertexColors: true, roughness: 0.82 }));
  applyStorybookAtlas(ctx.materials.matFence);
  const matBark = (ctx.materials.matBark = ownMat(ctx, new MeshStandardMaterial({
    color: 0x734d33,
    map: textures.barkMap,
    bumpMap: textures.barkBump,
    bumpScale: 0.085,
    roughness: 0.92,
  })));
  const matTreeBark = (ctx.materials.matTreeBark = ownMat(ctx, matBark.clone()));
  matTreeBark.vertexColors = true;
  ctx.materials.matBarkBirch = ownMat(ctx, new MeshStandardMaterial({
    vertexColors: true,
    color: 0xdcd4c6,
    map: textures.barkMap,
    bumpMap: textures.barkBump,
    bumpScale: 0.06,
    roughness: 0.90,
  }));

  const matStone = (ctx.materials.matStone = ownMat(ctx, new MeshStandardMaterial({
    color: 0xc2ccd7,
    map: textures.stoneMap,
    bumpMap: textures.stoneBump,
    bumpScale: 0.075,
    roughness: 0.86,
  })));
  applyStoneSnowShader(ctx, matStone, "the-world-stone-snow-v2", {
    baseStrength: 0.42,
    creviceBoost: 0.18,
    normalMin: 0.50,
    normalMax: 0.86,
  });
  const matStoneDark = (ctx.materials.matStoneDark = ownMat(ctx, new MeshStandardMaterial({
    color: 0x8e9cab,
    map: textures.stoneMap,
    bumpMap: textures.stoneBump,
    bumpScale: 0.08,
    roughness: 0.88,
  })));
  applyStoneSnowShader(ctx, matStoneDark, "the-world-stone-dark-snow-v2", {
    baseStrength: 0.38,
    creviceBoost: 0.18,
    normalMin: 0.50,
    normalMax: 0.86,
  });
  // 시냇물 징검돌 전용 자연 강돌 재질 (벽돌 타일 텍스처 없이 매끈한 수변 자갈 톤 + 수면 아래 젖은 어두운 기단)
  ctx.materials.matSteppingStone = ownMat(ctx, new MeshStandardMaterial({
    color: 0xb2b7b1,
    roughness: 0.86,
    metalness: 0.02,
  }));
  ctx.materials.matSteppingWet = ownMat(ctx, new MeshStandardMaterial({
    color: 0x6f7c7b,
    roughness: 0.52,
    metalness: 0.04,
  }));
  ctx.materials.matMarble = ownMat(ctx, new MeshStandardMaterial({
    color: 0xe6edf5,
    map: textures.stoneMap,
    bumpMap: textures.stoneBump,
    bumpScale: 0.035,
    roughness: 0.58,
    metalness: 0.06,
  }));
  ctx.materials.matIron = ownMat(ctx, new MeshStandardMaterial({ color: 0x2f3b4c, roughness: 0.44, metalness: 0.56 }));
  ctx.materials.matBrass = ownMat(ctx, new MeshStandardMaterial({ color: 0xeab308, roughness: 0.30, metalness: 0.72 }));
  ctx.materials.matCanvas = ownMat(ctx, new MeshStandardMaterial({
    color: 0xfdf9f0,
    map: textures.plasterMap,
    roughness: 0.80,
    side: DoubleSide,
  }));
  ctx.materials.matParchment = ownMat(ctx, new MeshStandardMaterial({ color: 0xf3e5c0, map: textures.plasterMap, roughness: 0.88 }));
  ctx.materials.matTerracotta = ownMat(ctx, new MeshStandardMaterial({ color: 0xc86442, roughness: 0.82 }));
  ctx.materials.matWaterTile = markSharedMaterial(new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    uniforms: {
      uBed: { value: textures.gravelTile },
      uTime: { value: 0 },
      uNight: { value: 0 },
    },
    vertexShader: FOUNTAIN_WATER_VERTEX,
    fragmentShader: FOUNTAIN_WATER_FRAGMENT,
  }));

  // 수반 사이 물줄기는 원통 묶음 하나로 그리고, 이음새를 지나도록 월드 높이로 결을 흘린다.
  ctx.materials.matFountainSpill = markSharedMaterial(new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    uniforms: { uTime: ctx.core.windTimeUniform, uNight: ctx.core.meadowNightUniform },
    vertexShader: /* glsl */ `
      out vec3 vPoint;
      void main() {
        vec4 point = modelMatrix * instanceMatrix * vec4(position, 1.0);
        vPoint = point.xyz;
        gl_Position = projectionMatrix * viewMatrix * point;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime, uNight;
      in vec3 vPoint;
      out vec4 fragColor;
      void main() {
        float drop = vPoint.y * 24.0 + uTime * 12.0;
        float flash = smoothstep(-0.35, 0.86, sin(drop + 1.6 * sin(dot(vPoint.xz, vec2(11., 18.)))));
        vec3 col = mix(vec3(.09, .56, .64), vec3(.88, .99, 1.), flash);
        fragColor = vec4(col * mix(vec3(1.), vec3(.19, .35, .54), uNight), .62 + .34 * flash);
${GLSL3_TONEMAP_AND_COLORSPACE}
      }
    `,
  }));

  // 지붕 8색·나뭇잎 7색·깃발/꽃 색상을 instanceColor로 1 draw call 배칭하기 위한 백색 베이스 머티리얼
  const matRoofBase = (ctx.materials.matRoofBase = ownMat(ctx, new MeshStandardMaterial({
    color: 0xffffff,
    map: textures.roofMap,
    bumpMap: textures.roofBump,
    bumpScale: 0.068,
    roughness: 0.74,
  })));
  matRoofBase.customProgramCacheKey = () => "the-world-roof-snow-v2";
  matRoofBase.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.vertexShader = `${TW_NORMAL_MAT3_GLSL}\nvarying vec3 vRoofWorldPos;\nvarying float vRoofNormalY;\n` + shader.vertexShader
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          vec4 rwPos = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
          vec3 rwNorm = normalize(twNormalMat3(mat3(modelMatrix) * mat3(instanceMatrix)) * objectNormal);
        #else
          vec4 rwPos = modelMatrix * vec4(transformed, 1.0);
          vec3 rwNorm = normalize(twNormalMat3(mat3(modelMatrix)) * objectNormal);
        #endif
        vRoofWorldPos = rwPos.xyz;
        vRoofNormalY = rwNorm.y;
        `,
      );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying vec3 vRoofWorldPos;\nvarying float vRoofNormalY;\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        // 눈 날씨 중앙 광장 팔각 정자·프로시저럴 지붕 상향 면 파우더 적설·서리 통일 (uSnow=0 완전 불변)
        if (uSnow > 0.005) {
          float roofUp = smoothstep(0.22, 0.64, vRoofNormalY);
          float rDrift = 0.80 + 0.20 * (sin(vRoofWorldPos.x * 1.35 + cos(vRoofWorldPos.z * 1.25)) * 0.5 + 0.5);
          float frostHi = smoothstep(0.55, 0.90, vRoofNormalY) * 0.10;
          float rLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 cooledRoof = mix(diffuseColor.rgb, vec3(rLuma) * mix(vec3(0.96, 0.98, 1.02), vec3(0.84, 0.90, 0.98), uNight), roofUp * uSnow * 0.45);
          vec3 roofSnowCol = mix(vec3(0.91, 0.95, 0.99), vec3(0.76, 0.84, 0.95), uNight);
          float snowAmt = clamp((roofUp * rDrift * 0.78 + frostHi) * uSnow, 0.0, 0.86);
          diffuseColor.rgb = mix(cooledRoof, roofSnowCol, snowAmt);
        }
        `,
      );
  };
  const matFoliageBase = (ctx.materials.matFoliageBase = ownMat(ctx, new MeshStandardMaterial({
    color: 0xffffff,
    map: textures.foliageMap,
    bumpMap: textures.foliageBump,
    bumpScale: 0.062,
    roughness: 0.88,
    metalness: 0.0,
  })));
  matFoliageBase.customProgramCacheKey = () => "the-world-foliage-v4";
  matFoliageBase.onBeforeCompile = (shader) => {
    shader.uniforms["uWindTime"] = windTimeUniform;
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.vertexShader = `${TW_NORMAL_MAT3_GLSL}\nuniform float uWindTime;\nvarying vec3 vFoliageWorldPos;\nvarying float vFoliageNormalY;\n` + shader.vertexShader
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          vec4 fwPos = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
          vec3 fwNorm = normalize(twNormalMat3(mat3(modelMatrix) * mat3(instanceMatrix)) * objectNormal);
        #else
          vec4 fwPos = modelMatrix * vec4(transformed, 1.0);
          vec3 fwNorm = normalize(twNormalMat3(mat3(modelMatrix)) * objectNormal);
        #endif
        float swayAmp = smoothstep(0.55, 3.4, fwPos.y) * 0.036;
        float swayPhase = uWindTime * 1.45 + fwPos.x * 0.28 + fwPos.z * 0.24;
        transformed.x += sin(swayPhase) * swayAmp;
        transformed.z += cos(swayPhase * 0.86) * swayAmp * 0.72;
        vFoliageWorldPos = fwPos.xyz;
        vFoliageNormalY = fwNorm.y;
        `,
      );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying vec3 vFoliageWorldPos;\nvarying float vFoliageNormalY;\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        // 은은한 동화풍 수관 수직·내부 음영 그라데이션 + 회화 톤 변주
        float canopyTop = smoothstep(-0.35, 0.82, vFoliageNormalY);
        float dapple = sin(vFoliageWorldPos.x * 1.9 + sin(vFoliageWorldPos.z * 1.6)) * cos(vFoliageWorldPos.y * 2.1 + vFoliageWorldPos.z * 1.4);
        vec3 canopyGrad = mix(vec3(0.76, 0.80, 0.84), vec3(1.07, 1.06, 0.99), canopyTop);
        canopyGrad *= 1.0 + dapple * 0.048;
        diffuseColor.rgb *= canopyGrad;
        // 야간 감광 전에 원 수종 색상(벚꽃·단풍·활엽/침엽)을 판별해 낮·밤 동일하게 겨울 조화 적용
        vec3 baseCanopyRgb = diffuseColor.rgb;
        // 야간 자연 감광: 낮처럼 밝게 튀지 않고 달빛 숲 톤으로 차분히 가라앉힘
        float fLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
        vec3 nightFoliage = mix(vec3(0.11, 0.17, 0.28), diffuseColor.rgb * vec3(0.36, 0.44, 0.64), 0.58) * max(0.45, fLuma * 1.15);
        diffuseColor.rgb = mix(diffuseColor.rgb, nightFoliage, uNight * 0.66);
        // 눈 날씨(uSnow > 0) 전용: 벚꽃·단풍 측면 채도를 겨울 서리 로즈·차분한 황토 톤으로 가라앉히고 전 수종 상단 적설 커버리지 통일 (맑음·노을 uSnow=0 완전 불변)
        if (uSnow > 0.005) {
          float redExcess = max(0.0, baseCanopyRgb.r - baseCanopyRgb.g);
          float warmCanopy = smoothstep(0.03, 0.12, redExcess);
          float blossomMask = warmCanopy * smoothstep(-0.01, 0.035, baseCanopyRgb.b - baseCanopyRgb.g);
          float autumnMask = warmCanopy * (1.0 - blossomMask);
          float snowLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 coolAir = mix(vec3(0.95, 0.97, 1.01), vec3(0.76, 0.84, 0.96), uNight);
          vec3 winterGreen = mix(diffuseColor.rgb, vec3(snowLuma) * coolAir, 0.16);
          vec3 winterRose = mix(
            vec3(snowLuma) * mix(vec3(0.96, 0.93, 0.98), vec3(0.76, 0.83, 0.95), uNight),
            diffuseColor.rgb * mix(vec3(0.84, 0.87, 0.94), vec3(0.75, 0.83, 0.95), uNight),
            0.34
          );
          vec3 winterOchre = mix(
            vec3(snowLuma) * mix(vec3(0.94, 0.91, 0.88), vec3(0.74, 0.82, 0.94), uNight),
            diffuseColor.rgb * mix(vec3(0.80, 0.84, 0.90), vec3(0.73, 0.81, 0.93), uNight),
            0.32
          );
          vec3 winterBody = mix(winterGreen, winterOchre, autumnMask);
          winterBody = mix(winterBody, winterRose, blossomMask);
          diffuseColor.rgb = mix(diffuseColor.rgb, winterBody, uSnow * mix(0.84, 0.96, warmCanopy));

          float snowUp = smoothstep(0.14, 0.72, vFoliageNormalY);
          float snowDrift = 0.82 + 0.18 * (dapple * 0.5 + 0.5);
          float rimFrost = smoothstep(-0.08, 0.36, vFoliageNormalY) * mix(0.08, 0.18, warmCanopy);
          vec3 snowCanopyCol = mix(vec3(0.91, 0.95, 0.99), vec3(0.70, 0.80, 0.93), uNight);
          float capAmt = clamp((snowUp * snowDrift * mix(0.76, 0.84, warmCanopy) + rimFrost) * uSnow, 0.0, 0.88);
          diffuseColor.rgb = mix(diffuseColor.rgb, snowCanopyCol, capAmt);
        }
        `,
      );
  };
  // 수관의 잎 골 음영만 추가하고 공용 잎 재질과 풍향·계절 셰이더는 그대로 쓴다.
  const matCrown = (ctx.materials.matCrown = ownMat(ctx, matFoliageBase.clone()));
  matCrown.vertexColors = true;
  matCrown.customProgramCacheKey = matFoliageBase.customProgramCacheKey;
  matCrown.onBeforeCompile = matFoliageBase.onBeforeCompile;
  // 수풀 전용 잎 재질: 수목 수관(`matCrown`)은 건드리지 않고 근거리 수풀 인스턴스만 개별 시야 페이드를 적용한다.
  const matBushCrown = (ctx.materials.matBushCrown = ownMat(ctx, matCrown.clone()));
  matBushCrown.customProgramCacheKey = () => "the-world-bush-foliage-v1";
  matBushCrown.onBeforeCompile = (shader, renderer) => {
    matFoliageBase.onBeforeCompile(shader, renderer);
    attachSightFadeToShader(ctx, shader, 0.26, 0);
  };
  const matBlossomBase = (ctx.materials.matBlossomBase = ownMat(ctx, new MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.78,
    metalness: 0.0,
  })));
  matBlossomBase.customProgramCacheKey = () => "the-world-blossom-v5";
  matBlossomBase.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.vertexShader = `${TW_NORMAL_MAT3_GLSL}\nvarying float vBlossomNormalY;\n` + shader.vertexShader
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          vBlossomNormalY = normalize(twNormalMat3(mat3(modelMatrix) * mat3(instanceMatrix)) * objectNormal).y;
        #else
          vBlossomNormalY = normalize(twNormalMat3(mat3(modelMatrix)) * objectNormal).y;
        #endif
        `,
      );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying float vBlossomNormalY;\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        // 녹색 잎 텍스처 혼입 없이 순수 파스텔 꽃잎 톤 유지 + 은은한 상단 하이라이트
        diffuseColor.rgb *= mix(0.86, 1.08, smoothstep(-0.3, 0.85, vBlossomNormalY));
        // 야간 꽃송이 감광: 원색 사탕 구슬처럼 튀거나 자체 발광하지 않도록 달빛 파스텔 톤으로 자연 감쇠
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.32, 0.40, 0.60), uNight * 0.72);
        // 눈 날씨 꽃송이 측면 채도 겨울 서리 톤 완화 + 상단 파우더 적설 통일 (맑음·노을 uSnow=0 불변)
        if (uSnow > 0.005) {
          float bLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 bFrostTone = mix(
            diffuseColor.rgb,
            vec3(bLuma) * mix(vec3(0.95, 0.95, 1.00), vec3(0.75, 0.83, 0.95), uNight),
            0.52
          );
          diffuseColor.rgb = mix(diffuseColor.rgb, bFrostTone, uSnow * 0.88);
          float bFrost = smoothstep(0.18, 0.78, vBlossomNormalY) * uSnow;
          vec3 bSnowCol = mix(vec3(0.91, 0.95, 0.99), vec3(0.72, 0.81, 0.93), uNight);
          diffuseColor.rgb = mix(diffuseColor.rgb, bSnowCol, bFrost * 0.60);
        }
        `,
      );
  };
  // 수풀 꽃송이 전용 재질: 건물 창틀 화분(`matBlossomBase`)과 분리해 가림 수풀 꽃송이만 잎 돔과 함께 옅어지게 한다.
  const matBushBlossom = (ctx.materials.matBushBlossom = ownMat(ctx, matBlossomBase.clone()));
  matBushBlossom.vertexColors = true;
  matBushBlossom.customProgramCacheKey = () => "the-world-bush-blossom-v2";
  matBushBlossom.onBeforeCompile = (shader, renderer) => {
    matBlossomBase.onBeforeCompile(shader, renderer);
    // 꽃잎은 인스턴스 색을 입고, 파랑이 거의 없는 꽃술은 정점에 칠한 노랑을 지킨다.
    shader.vertexShader = shader.vertexShader.replace(
      "#include <color_vertex>",
      "#include <color_vertex>\nif (color.b < color.r * 0.3) vColor.rgb = color.rgb;",
    );
    attachSightFadeToShader(ctx, shader, 0.0, 0.18);
  };

  // V1 마을·광장 정제 3D 화단 전용 머티리얼 (베벨 석재 연석·흙 침대·아치형 잎 로제트·5엽 꽃송이, 계절 적설 연동)
  const matFlowerbedStone = (ctx.materials.matFlowerbedStone = ownMat(ctx, new MeshStandardMaterial({
    color: 0xffffff,
    map: textures.stoneMap,
    bumpMap: textures.stoneBump,
    bumpScale: 0.036,
    roughness: 0.84,
    metalness: 0.02,
    vertexColors: true,
  })));
  applyStoneSnowShader(ctx, matFlowerbedStone, "the-world-flowerbed-stone-v1", {
    baseStrength: 0.64,
    creviceBoost: 0.16,
    normalMin: 0.34,
    normalMax: 0.78,
  });

  const matFlowerbedSoil = (ctx.materials.matFlowerbedSoil = ownMat(ctx, new MeshStandardMaterial({
    color: 0xffffff,
    map: textures.barkMap,
    bumpMap: textures.barkBump,
    bumpScale: 0.042,
    roughness: 0.96,
    metalness: 0.0,
    vertexColors: true,
  })));
  matFlowerbedSoil.customProgramCacheKey = () => "the-world-flowerbed-soil-v1";
  matFlowerbedSoil.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.vertexShader = `${TW_NORMAL_MAT3_GLSL}\nvarying vec3 vSoilWorldPos;\nvarying float vSoilNormalY;\nvarying float vSoilRadial;\n` + shader.vertexShader
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          vec4 soilWPos = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
          vec3 soilWNorm = normalize(twNormalMat3(mat3(modelMatrix) * mat3(instanceMatrix)) * objectNormal);
        #else
          vec4 soilWPos = modelMatrix * vec4(transformed, 1.0);
          vec3 soilWNorm = normalize(twNormalMat3(mat3(modelMatrix)) * objectNormal);
        #endif
        vSoilWorldPos = soilWPos.xyz;
        vSoilNormalY = soilWNorm.y;
        vSoilRadial = uv.x;
        `,
      );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying vec3 vSoilWorldPos;\nvarying float vSoilNormalY;\nvarying float vSoilRadial;\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        // 야간 자연 감광 (맑음·노을·비에서는 풍부한 정원 흙 질감 유지)
        diffuseColor.rgb *= mix(vec3(1.0), vec3(0.46, 0.54, 0.72), uNight * 0.62);
        // 눈 날씨: 연석 안쪽 흙 침대까지 뽀얀 파우더 적설 커버
        if (uSnow > 0.005) {
          float sGrain = sin(vSoilWorldPos.x * 5.2 + cos(vSoilWorldPos.z * 4.7) * 1.4) * 0.5 + 0.5;
          float rimDrift = smoothstep(0.32, 0.90, vSoilRadial) * (0.78 + 0.22 * sGrain);
          float crownDust = smoothstep(0.35, 0.88, vSoilNormalY) * (0.30 + 0.18 * sGrain);
          float soilLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 frostedEarth = mix(diffuseColor.rgb, vec3(soilLuma) * mix(vec3(0.90, 0.94, 0.98), vec3(0.68, 0.76, 0.89), uNight), uSnow * 0.72);
          vec3 soilSnowCol = mix(vec3(0.91, 0.95, 0.99), vec3(0.68, 0.78, 0.91), uNight);
          float snowMix = clamp((0.58 + rimDrift * 0.34 + crownDust * 0.28) * uSnow, 0.0, 0.94);
          diffuseColor.rgb = mix(frostedEarth, soilSnowCol, snowMix);
        }
        `,
      );
  };

  const matFlowerbedFoliage = (ctx.materials.matFlowerbedFoliage = ownMat(ctx, new MeshStandardMaterial({
    color: 0xffffff,
    map: textures.foliageMap,
    bumpMap: textures.foliageBump,
    bumpScale: 0.045,
    roughness: 0.85,
    metalness: 0.0,
    vertexColors: true,
    side: DoubleSide,
  })));
  matFlowerbedFoliage.customProgramCacheKey = () => "the-world-flowerbed-foliage-v1";
  matFlowerbedFoliage.onBeforeCompile = (shader) => {
    shader.uniforms["uWindTime"] = windTimeUniform;
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.vertexShader = `${TW_NORMAL_MAT3_GLSL}\nuniform float uWindTime;\nvarying vec3 vFbLeafWorldPos;\nvarying float vFbLeafNormalY;\n` + shader.vertexShader
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          vec4 flWPos = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
          vec3 flWNorm = normalize(twNormalMat3(mat3(modelMatrix) * mat3(instanceMatrix)) * objectNormal);
        #else
          vec4 flWPos = modelMatrix * vec4(transformed, 1.0);
          vec3 flWNorm = normalize(twNormalMat3(mat3(modelMatrix)) * objectNormal);
        #endif
        float flSway = smoothstep(0.18, 0.44, transformed.y) * 0.012;
        float flPhase = uWindTime * 1.6 + flWPos.x * 0.65 + flWPos.z * 0.55;
        transformed.x += sin(flPhase) * flSway;
        transformed.z += cos(flPhase * 0.9) * flSway * 0.8;
        vFbLeafWorldPos = flWPos.xyz;
        vFbLeafNormalY = flWNorm.y;
        `,
      );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying vec3 vFbLeafWorldPos;\nvarying float vFbLeafNormalY;\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        float leafTop = smoothstep(-0.25, 0.85, vFbLeafNormalY);
        float leafDapple = sin(vFbLeafWorldPos.x * 4.2 + vFbLeafWorldPos.z * 3.7) * 0.5 + 0.5;
        diffuseColor.rgb *= mix(vec3(0.78, 0.82, 0.85), vec3(1.06, 1.05, 0.99), leafTop);
        float flLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
        vec3 flNight = mix(vec3(0.10, 0.16, 0.27), diffuseColor.rgb * vec3(0.36, 0.44, 0.64), 0.58) * max(0.45, flLuma * 1.12);
        diffuseColor.rgb = mix(diffuseColor.rgb, flNight, uNight * 0.66);
        if (uSnow > 0.005) {
          float sl = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 frostSage = mix(diffuseColor.rgb, vec3(sl) * mix(vec3(0.92, 0.96, 1.00), vec3(0.72, 0.82, 0.94), uNight), 0.82);
          diffuseColor.rgb = mix(diffuseColor.rgb, frostSage, uSnow * 0.92);
          float leafFrost = (0.44 + smoothstep(0.02, 0.76, vFbLeafNormalY) * (0.46 + 0.16 * leafDapple)) * uSnow;
          vec3 leafSnowCol = mix(vec3(0.92, 0.96, 0.99), vec3(0.70, 0.80, 0.93), uNight);
          diffuseColor.rgb = mix(diffuseColor.rgb, leafSnowCol, clamp(leafFrost, 0.0, 0.92));
        }
        `,
      );
  };

  const matFlowerbedBlossom = (ctx.materials.matFlowerbedBlossom = ownMat(ctx, new MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.74,
    metalness: 0.0,
    vertexColors: true,
    side: DoubleSide,
  })));
  matFlowerbedBlossom.customProgramCacheKey = () => "the-world-flowerbed-blossom-v1";
  matFlowerbedBlossom.onBeforeCompile = (shader) => {
    shader.uniforms["uWindTime"] = windTimeUniform;
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.vertexShader = `${TW_NORMAL_MAT3_GLSL}\nuniform float uWindTime;\nvarying float vFbPetalNormalY;\n` + shader.vertexShader
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
        #include <begin_vertex>
        #ifdef USE_INSTANCING
          vec4 fpWPos = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
          vec3 fpWNorm = normalize(twNormalMat3(mat3(modelMatrix) * mat3(instanceMatrix)) * objectNormal);
        #else
          vec4 fpWPos = modelMatrix * vec4(transformed, 1.0);
          vec3 fpWNorm = normalize(twNormalMat3(mat3(modelMatrix)) * objectNormal);
        #endif
        float fpSway = smoothstep(0.22, 0.50, transformed.y) * 0.011;
        float fpPhase = uWindTime * 1.7 + fpWPos.x * 0.68 + fpWPos.z * 0.58;
        transformed.x += sin(fpPhase) * fpSway;
        transformed.z += cos(fpPhase * 0.92) * fpSway * 0.8;
        vFbPetalNormalY = fpWNorm.y;
        `,
      );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying float vFbPetalNormalY;\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
        #include <color_fragment>
        diffuseColor.rgb *= mix(0.88, 1.07, smoothstep(-0.25, 0.85, vFbPetalNormalY));
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.34, 0.42, 0.62), uNight * 0.70);
        if (uSnow > 0.005) {
          float pLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
          vec3 winterPetal = mix(
            diffuseColor.rgb,
            vec3(pLuma) * mix(vec3(0.96, 0.97, 1.00), vec3(0.75, 0.84, 0.95), uNight),
            0.78
          );
          diffuseColor.rgb = mix(diffuseColor.rgb, winterPetal, uSnow * 0.92);
          float pFrost = (0.36 + smoothstep(0.08, 0.78, vFbPetalNormalY) * 0.54) * uSnow;
          vec3 pSnowCol = mix(vec3(0.92, 0.96, 0.99), vec3(0.72, 0.82, 0.94), uNight);
          diffuseColor.rgb = mix(diffuseColor.rgb, pSnowCol, clamp(pFrost, 0.0, 0.86));
        }
        `,
      );
  };
  ctx.materials.matAccentBase = ownMat(ctx, new MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.66,
  }));
  const matVillageFlagstone = (ctx.materials.matVillageFlagstone = ownMat(ctx, new MeshStandardMaterial({
    color: 0xffffff,
    map: textures.villageFlagstoneMap,
    bumpMap: textures.villageFlagstoneBump,
    bumpScale: 0.16,
    roughness: 0.92,
    metalness: 0.02,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  })));
  applyStoneSnowShader(ctx, matVillageFlagstone, "the-world-village-flagstone-snow-v1", {
    baseStrength: 0.28,
    creviceBoost: 0.26,
    normalMin: 0.35,
    normalMax: 0.82,
  });
  const matVillageGravel = (ctx.materials.matVillageGravel = ownMat(ctx, new MeshStandardMaterial({
    color: 0xffffff,
    map: textures.villageGravelMap,
    bumpMap: textures.villageGravelBump,
    bumpScale: 0.14,
    roughness: 0.94,
    metalness: 0.01,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  })));
  applyStoneSnowShader(ctx, matVillageGravel, "the-world-village-gravel-snow-v1", {
    baseStrength: 0.32,
    creviceBoost: 0.18,
    normalMin: 0.35,
    normalMax: 0.82,
  });
  const matBannerBase = (ctx.materials.matBannerBase = ownMat(ctx, new MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.90,
    metalness: 0.0,
    envMapIntensity: 0.42,
    side: DoubleSide,
  })));
  applyPainterlyClothShader(matBannerBase, { mode: "flag", timeUniform: bannerClothTimeUniform });
  // F1 구역 Git 펄스 전용 호박빛 페넌트 천 머티리얼 (기존 회화풍 깃발 천 셰이더 공유, 과한 발광 없이 은은한 야간 온기만 부여)
  const matGitPulsePennant = (ctx.materials.matGitPulsePennant = ownMat(ctx, new MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xd97706,
    emissiveIntensity: 0.14,
    roughness: 0.86,
    metalness: 0.02,
    envMapIntensity: 0.45,
    side: DoubleSide,
  })));
  applyPainterlyClothShader(matGitPulsePennant, { mode: "flag", timeUniform: bannerClothTimeUniform });
  ctx.materials.matCrystal = ownMat(ctx, new MeshStandardMaterial({
    color: 0xf4ead8,
    emissive: 0xe6b45c,
    emissiveIntensity: 0.08,
    roughness: 0.56,
    metalness: 0.08,
  }));

  ctx.materials.matWindow = ownMat(ctx, new MeshStandardMaterial({
    color: 0xfff3ba,
    emissive: 0xffb830,
    emissiveIntensity: 0.14,
    roughness: 0.26,
    metalness: 0.12,
  }));
  ctx.materials.matLanternGlass = ownMat(ctx, new MeshStandardMaterial({
    color: 0xfff5c0,
    emissive: 0xffc43d,
    emissiveIntensity: 0.22,
    roughness: 0.24,
  }));
  ctx.materials.matScreen = ownMat(ctx, new MeshStandardMaterial({
    color: 0x67e8f9,
    emissive: 0x22d3ee,
    emissiveIntensity: 0.65,
    roughness: 0.28,
  }));
  ctx.materials.matFlameOuter = markSharedMaterial(new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uCore: { value: 0 },
      uNight: { value: 0 },
    },
    vertexShader: CAMPFIRE_FLAME_VERTEX,
    fragmentShader: CAMPFIRE_FLAME_FRAGMENT,
  }));
  ctx.materials.matFlameCore = markSharedMaterial(new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uCore: { value: 1 },
      uNight: { value: 0 },
    },
    vertexShader: CAMPFIRE_FLAME_VERTEX,
    fragmentShader: CAMPFIRE_FLAME_FRAGMENT,
  }));
  ctx.materials.matFlameCoal = markSharedMaterial(new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uNight: { value: 0 },
    },
    vertexShader: CAMPFIRE_COAL_VERTEX,
    fragmentShader: CAMPFIRE_COAL_FRAGMENT,
  }));
  const emberGlowTex = (ctx.materials.emberGlowTex = (() => {
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const grad = ctx.createRadialGradient(16, 16, 0, 16, 16, 15);
      grad.addColorStop(0.0, "rgba(255, 250, 210, 1)");
      grad.addColorStop(0.35, "rgba(255, 196, 86, 0.88)");
      grad.addColorStop(0.75, "rgba(255, 124, 34, 0.24)");
      grad.addColorStop(1.0, "rgba(255, 100, 20, 0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 32, 32);
    }
    const tex = new CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  })());
  ctx.materials.matFlameEmber = ownMat(ctx, new MeshBasicMaterial({
    color: 0xffc864,
    map: emberGlowTex,
    transparent: true,
    opacity: 0.94,
    blending: AdditiveBlending,
    depthWrite: false,
    toneMapped: false,
  }));
  ctx.materials.contactShadowMat = ownMat(ctx, new MeshBasicMaterial({
    map: textures.contactShadowMap,
    transparent: true,
    depthWrite: false,
    opacity: 0.86,
  }));
  const smokePuffTex = (ctx.materials.smokePuffTex = (() => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, 64, 64);
      // 여러 겹의 부드러운 원형 구름 방울로 동화풍 굴뚝 연기 실루엣 생성
      const blobs = [
        [32, 34, 24, 0.78],
        [23, 30, 17, 0.62],
        [41, 29, 17, 0.60],
        [32, 22, 16, 0.56],
      ] as const;
      for (const [bx, by, br, ba] of blobs) {
        const g = ctx.createRadialGradient(bx, by, 2, bx, by, br);
        g.addColorStop(0, `rgba(255, 255, 255, ${ba})`);
        g.addColorStop(0.55, `rgba(244, 248, 255, ${ba * 0.55})`);
        g.addColorStop(1, "rgba(244, 248, 255, 0.0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    const tex = new CanvasTexture(canvas);
    tex.colorSpace = SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  })());
  ctx.materials.matSmoke = ownMat(ctx, new MeshBasicMaterial({
    color: 0xf4f7fb,
    map: smokePuffTex,
    transparent: true,
    opacity: 0.54,
    depthWrite: false,
    side: DoubleSide,
  }));
  const matPad = (ctx.materials.matPad = ownMat(ctx, new MeshStandardMaterial({ color: 0x3da352, roughness: 0.75 })));
  applyProceduralAquaticWeather(ctx, matPad, "the-world-pad-weather-v1");
  const matLotus = (ctx.materials.matLotus = ownMat(ctx, new MeshStandardMaterial({ color: 0xf9a8d4, roughness: 0.65 })));
  applyProceduralAquaticWeather(ctx, matLotus, "the-world-lotus-weather-v1");
  ctx.materials.matSnowCap = ownMat(ctx, new MeshStandardMaterial({
    color: 0xf0f7ff,
    map: textures.plasterMap,
    roughness: 0.80,
    metalness: 0.02,
  }));
  ctx.materials.matFishingSign = ownMat(ctx, new MeshStandardMaterial({
    map: textures.fishingSignMap,
    roughness: 0.68,
  }));
  ctx.materials.matBlueprintEasel = ownMat(ctx, new MeshStandardMaterial({
    map: textures.blueprintEaselMap,
    roughness: 0.62,
  }));
  ctx.materials.matPlazaSignRight = ownMat(ctx, new MeshStandardMaterial({
    map: textures.plazaSignRightMap,
    roughness: 0.74,
  }));
  ctx.materials.matPlazaSignLeft = ownMat(ctx, new MeshStandardMaterial({
    map: textures.plazaSignLeftMap,
    roughness: 0.74,
  }));
  ctx.materials.matRoadSignRight = ownMat(ctx, new MeshStandardMaterial({
    map: textures.roadSignRightMap,
    roughness: 0.74,
  }));
  ctx.materials.matRoadSignLeft = ownMat(ctx, new MeshStandardMaterial({
    map: textures.roadSignLeftMap,
    roughness: 0.74,
  }));
  ctx.materials.matInvisibleHit = ownMat(ctx, new MeshBasicMaterial({ visible: false }));
}

function applyStoneSnowShader(
  ctx: SceneContext,
  mat: MeshStandardMaterial,
  cacheKey: string,
  opts: { readonly baseStrength: number; readonly creviceBoost: number; readonly normalMin: number; readonly normalMax: number },
): void {
  const { meadowNightUniform, meadowSnowUniform } = ctx.core;
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.vertexShader = `${TW_NORMAL_MAT3_GLSL}\nvarying vec3 vStoneSnowPos;\nvarying float vStoneSnowNormalY;\n` + shader.vertexShader
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `
          #include <begin_vertex>
          #ifdef USE_INSTANCING
            vec4 ssPos = modelMatrix * instanceMatrix * vec4(transformed, 1.0);
            vec3 ssNorm = normalize(twNormalMat3(mat3(modelMatrix) * mat3(instanceMatrix)) * objectNormal);
          #else
            vec4 ssPos = modelMatrix * vec4(transformed, 1.0);
            vec3 ssNorm = normalize(twNormalMat3(mat3(modelMatrix)) * objectNormal);
          #endif
          vStoneSnowPos = ssPos.xyz;
          vStoneSnowNormalY = ssNorm.y;
          `,
      );
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\nvarying vec3 vStoneSnowPos;\nvarying float vStoneSnowNormalY;\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
          #include <color_fragment>
          // 눈 날씨 석재 광장·포석·교대 상향 면 은은한 파우더 적설/서리 틴트 (맑음·비 uSnow=0 완전 불변)
          if (uSnow > 0.005) {
            float upMask = smoothstep(${opts.normalMin.toFixed(2)}, ${opts.normalMax.toFixed(2)}, vStoneSnowNormalY);
            float driftA = sin(vStoneSnowPos.x * 0.28 + cos(vStoneSnowPos.z * 0.24) * 1.5) * 0.5 + 0.5;
            float driftB = cos(vStoneSnowPos.x * 0.92 - vStoneSnowPos.z * 0.84) * 0.5 + 0.5;
            float sLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
            // 돌의 기존 명암을 따라 틈새에 눈이 먼저 고이고, 얇은 경계는 푸르게 그늘진다.
            float crevice = 1.0 - smoothstep(0.12, 0.52, sLuma);
            float drift = smoothstep(0.26, 0.74, driftA * 0.56 + driftB * 0.34 + crevice * 0.10);
            float frostWeight = clamp((${opts.baseStrength.toFixed(2)} * (0.64 + 0.68 * drift) + crevice * ${opts.creviceBoost.toFixed(2)}) * upMask * uSnow, 0.0, 0.84);
            vec3 frostCol = mix(vec3(0.94, 0.97, 1.0), vec3(0.71, 0.82, 0.97), uNight);
            frostCol *= mix(vec3(0.68, 0.81, 0.96), vec3(1.0), drift);
            vec3 coolStone = mix(diffuseColor.rgb, vec3(sLuma) * mix(vec3(0.95, 0.98, 1.02), vec3(0.80, 0.88, 0.98), uNight), uSnow * upMask * 0.32);
            diffuseColor.rgb = mix(coolStone, frostCol, frostWeight);
          }
          `,
      );
  };
}

// 우물 본체와 분리된 Water 원판에만 분수와 같은 수면을 입힌다. 원본 템플릿은 유지한다.
export function bindWellWater(ctx: SceneContext, { root }: WorldModelInstance): void {
  const { matWaterTile } = ctx.materials;
  root.traverse((child) => {
    if (child instanceof Mesh && child.material.name === "Water") child.material = matWaterTile;
  });
}

function attachSightFadeToShader(
  ctx: SceneContext,
  shader: {
    uniforms: Record<string, { value: unknown }>;
    vertexShader: string;
    fragmentShader: string;
  },
  midYOffset: number,
  extraHorizPad = 0,
): void {
  const { sightFadeUniforms } = ctx.core;
  shader.uniforms["uSightCam"] = sightFadeUniforms.uSightCam;
  shader.uniforms["uSightTargetA"] = sightFadeUniforms.uSightTargetA;
  shader.uniforms["uSightTargetB"] = sightFadeUniforms.uSightTargetB;
  shader.vertexShader = `${SIGHT_FADE_VERTEX_DECL_GLSL}\n${shader.vertexShader.replace(
    "#include <begin_vertex>",
    `#include <begin_vertex>\n${makeSightFadeVertexComputeGlsl(midYOffset, extraHorizPad)}`,
  )}`;
  shader.fragmentShader = `${SIGHT_FADE_FRAGMENT_DECL_GLSL}\n${shader.fragmentShader.replace(
    "#include <color_fragment>",
    `#include <color_fragment>\n${SIGHT_FADE_FRAGMENT_DITHER_GLSL}`,
  )}`;
}

function applyProceduralAquaticWeather(ctx: SceneContext, mat: MeshStandardMaterial, cacheKey: string): void {
  const { meadowNightUniform, meadowSnowUniform } = ctx.core;
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms["uNight"] = meadowNightUniform;
    shader.uniforms["uSnow"] = meadowSnowUniform;
    shader.fragmentShader = `uniform float uNight;\nuniform float uSnow;\n` + shader.fragmentShader
      .replace(
        "#include <color_fragment>",
        /* glsl */ `
          #include <color_fragment>
          if (uNight > 0.005) {
            float aLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
            vec3 moonFlora = mix(vec3(0.10, 0.16, 0.25), diffuseColor.rgb * vec3(0.42, 0.52, 0.72), 0.62) * max(0.55, aLuma * 1.15);
            diffuseColor.rgb = mix(diffuseColor.rgb, moonFlora, uNight * 0.58);
          }
          if (uSnow > 0.005) {
            float wLuma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
            vec3 winterTint = mix(vec3(0.74, 0.78, 0.72), vec3(0.56, 0.66, 0.79), uNight);
            vec3 winterFlora = mix(diffuseColor.rgb, vec3(wLuma) * winterTint, 0.68);
            vec3 frostCol = mix(vec3(0.86, 0.91, 0.96), vec3(0.66, 0.76, 0.89), uNight);
            diffuseColor.rgb = mix(diffuseColor.rgb, mix(winterFlora, frostCol, 0.34), uSnow);
          }
          `,
      );
  };
}
