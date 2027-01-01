/** 중앙 광장 별빛 연못의 수면과 방생 생물. */

import {
  AdditiveBlending,
  type BufferGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  GLSL3,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  RingGeometry,
  ShaderMaterial,
} from "three";

import { isWorldFishId } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import { type BrookLifePart, brookLifeGeometry, createBrookLifeMaterial } from "../brook-life-models.js";
import { markSharedGeometry } from "../instanced-buckets.js";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "../meadow-shaders.js";
import { WATER_NOISE_GLSL, WATER_SURFACE_GLSL } from "../water-shaders.js";
import { paintWaterRipple } from "../world-prop-geometry.js";
import type { SceneContext } from "./scene-context.js";
import { ownMat } from "./scene-materials.js";
import { smoothstep } from "./scene-math.js";
import { getTerrainBaseHeight } from "./scene-terrain.js";
import { STARLIGHT_POND_POS } from "./scene-types.js";
import type { SceneFrame } from "./scene-update.js";

interface PondFishSlot {
  readonly root: Group;
  readonly fishWrap: Group;
  readonly fishTailPivot: Group;
  readonly fishBody: Mesh;
  readonly fishTail: Mesh;
  readonly fishMat: MeshStandardMaterial;
  readonly jellyWrap: Group;
  readonly shellWrap: Group;
  readonly bottleWrap: Group;
  kind: "fish" | "jelly" | "shell" | "bottle";
  isRainbow: boolean;
  readonly phase: number;
  readonly speed: number;
  readonly radiusX: number;
  readonly radiusZ: number;
  readonly depthOffset: number;
}

export interface PondState {
  pondFishGroup: Group;
  pondWaterSurfaceY: number;
  /** 방생 생물의 부위별 도형. */
  pondLifeGeos: Map<BrookLifePart, BufferGeometry>;
  pondRippleGeo: RingGeometry;
  pondSlots: PondFishSlot[];
  pondRippleMeshes: Mesh<RingGeometry, MeshBasicMaterial>[];
  activePondCount: number;
  pondRainbowColorScratch: Color;
  pondWaterGeo: CylinderGeometry;
  pondWaterMat: ShaderMaterial;
  pondWaterMesh: Mesh<CylinderGeometry, ShaderMaterial>;
  horizonColorScratch: Color;
}

// 중앙 광장 「별빛 연못 (Starlight Pond)」 방생 물고기·해파리·별조개·유리병 0-GC 풀 (최대 8종)
const MAX_POND_FISH = 8;

const POND_SPECIES_VISUALS = {
  meadow_minnow: { kind: "fish", scale: 0.92 },
  cherry_loach: { kind: "fish", scale: 0.96 },
  golden_koi: { kind: "fish", scale: 1.18 },
  starlight_trout: { kind: "fish", scale: 1.06 },
  rainbow_carp: { kind: "fish", scale: 1.24 },
  moon_jelly: { kind: "jelly", scale: 1.0 },
  star_shell: { kind: "shell", scale: 1.0 },
  message_bottle: { kind: "bottle", scale: 1.0 },
} as const;
// 낚아 올린 모델과 같은 도형을 연못 크기로 줄인다.
const POND_LIFE_SCALE = 0.5;

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initPondState(ctx: SceneContext): void {
  ctx.pond.pondWaterSurfaceY = 0.24;
  ctx.pond.pondSlots = [];
  ctx.pond.pondRippleMeshes = [];
  ctx.pond.activePondCount = 0;
  ctx.pond.pondRainbowColorScratch = new Color();
  ctx.pond.horizonColorScratch = new Color();
}

function pondLifeGeometry(geos: Map<BrookLifePart, BufferGeometry>, part: BrookLifePart): BufferGeometry {
  let geo = geos.get(part);
  if (!geo) geos.set(part, geo = brookLifeGeometry(part, POND_LIFE_SCALE));
  return geo;
}

/** 연못 생물과 파문을 만든다. */
export function setupPondLife(ctx: SceneContext): void {
  const { root } = ctx.core;
  const { pondRippleMeshes, pondSlots } = ctx.pond;
  const pondFishGroup = (ctx.pond.pondFishGroup = new Group());
  pondFishGroup.visible = false;
  root.add(pondFishGroup);

  const lifeGeos = (ctx.pond.pondLifeGeos = new Map());
  const pondRippleGeo = (ctx.pond.pondRippleGeo = markSharedGeometry(new RingGeometry(0.16, 0.24, 24)));
  pondRippleGeo.rotateX(-Math.PI * 0.5);
  paintWaterRipple(pondRippleGeo);

  const pondJellyMat = ownMat(ctx, createBrookLifeMaterial({
    emissive: 0xffffff,
    emissiveIntensity: 0.55,
    roughness: 0.22,
    transparent: true,
    opacity: 0.8,
    side: DoubleSide,
  }));
  const pondShellMat = ownMat(ctx, createBrookLifeMaterial({
    emissive: 0xffffff, emissiveIntensity: 0.2, roughness: 0.34, side: DoubleSide,
  }));
  const pondBottleMat = ownMat(ctx, createBrookLifeMaterial({
    emissive: 0xffffff, emissiveIntensity: 0.25, roughness: 0.12, transparent: true, opacity: 0.55,
  }));
  const pondCargoMat = ownMat(ctx, createBrookLifeMaterial({
    emissive: 0xffffff, emissiveIntensity: 0.2, roughness: 0.75, side: DoubleSide,
  }));
  for (let i = 0; i < MAX_POND_FISH; i += 1) {
    const slotRoot = new Group();
    slotRoot.visible = false;

    const fishMat = ownMat(ctx, createBrookLifeMaterial({
      emissive: 0xffffff, emissiveIntensity: 0.26, roughness: 0.3, side: DoubleSide,
    }));

    const fishWrap = new Group();
    const fishBody = new Mesh(pondLifeGeometry(lifeGeos, "fish-meadow_minnow"), fishMat);
    fishWrap.add(fishBody);
    // 꼬리는 몸통이 끝나는 손목에서 꺾인다.
    const fishTailPivot = new Group();
    fishTailPivot.position.set(0, 0, -0.31 * POND_LIFE_SCALE);
    const fishTail = new Mesh(pondLifeGeometry(lifeGeos, "tail-meadow_minnow"), fishMat);
    fishTailPivot.add(fishTail);
    fishWrap.add(fishTailPivot);
    slotRoot.add(fishWrap);

    const jellyWrap = new Group();
    jellyWrap.visible = false;
    jellyWrap.add(new Mesh(pondLifeGeometry(lifeGeos, "jelly-bell"), pondJellyMat));
    for (let t = 0; t < 3; t += 1) {
      const a = (t / 3) * Math.PI * 2;
      const jt = new Mesh(pondLifeGeometry(lifeGeos, "jelly-tentacle"), pondJellyMat);
      jt.position.set(Math.cos(a) * 0.07, 0.025, Math.sin(a) * 0.07);
      jellyWrap.add(jt);
    }
    slotRoot.add(jellyWrap);

    const shellWrap = new Group();
    shellWrap.visible = false;
    shellWrap.add(new Mesh(pondLifeGeometry(lifeGeos, "star-shell"), pondShellMat));
    slotRoot.add(shellWrap);

    const bottleWrap = new Group();
    bottleWrap.visible = false;
    bottleWrap.add(
      new Mesh(pondLifeGeometry(lifeGeos, "bottle-cargo"), pondCargoMat),
      new Mesh(pondLifeGeometry(lifeGeos, "bottle-glass"), pondBottleMat),
    );
    bottleWrap.rotation.z = 0.72;
    slotRoot.add(bottleWrap);

    pondFishGroup.add(slotRoot);
    pondSlots.push({
      root: slotRoot,
      fishWrap,
      fishTailPivot,
      fishBody,
      fishTail,
      fishMat,
      jellyWrap,
      shellWrap,
      bottleWrap,
      kind: "fish",
      isRainbow: false,
      phase: i * 1.17 + 0.35,
      speed: 0.48 + (i % 4) * 0.11,
      radiusX: 0.62 + (i % 3) * 0.24,
      radiusZ: 0.56 + ((i + 1) % 3) * 0.22,
      depthOffset: -0.035 - (i % 3) * 0.022,
    });
  }
  for (let i = 0; i < 2; i += 1) {
    // 두 파문의 위상이 반 주기씩 달라 각자 번질 때 서서히 사라지도록 한다.
    const rm = new Mesh(pondRippleGeo, ownMat(ctx, new MeshBasicMaterial({
      color: 0xc6edff,
      vertexColors: true,
      transparent: true,
      opacity: 0,
      side: DoubleSide,
      blending: AdditiveBlending,
      depthWrite: false,
    })));
    rm.renderOrder = 5;
    pondFishGroup.add(rm);
    pondRippleMeshes.push(rm);
  }
}

/** 연못 수면을 만든다. */
export function setupPondWater(ctx: SceneContext): void {
  const { root } = ctx.core;

  // 중앙 광장 「별빛 연못」 전용 유기적 수면·카우스틱·별빛 반짝임·우천 빗방울 파문 셰이더 메시 (0/8 방생 상태에서도 입체 수면감 유지)
  const pondWaterGeo = (ctx.pond.pondWaterGeo = new CylinderGeometry(1.56, 1.56, 0.04, 36));
  const pondWaterMat = (ctx.pond.pondWaterMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uTime: { value: 0 },
      uNight: { value: 0 },
      uRain: { value: 0 },
      uBed: { value: ctx.core.textures.gravelTile },
    },
    vertexShader: /* glsl */ `
      out vec3 vLocalPos;
      out float vDistance;
      void main() {
        vLocalPos = position;
        vDistance = length((modelViewMatrix * vec4(position, 1.0)).xyz);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uNight;
      uniform float uRain;
      in vec3 vLocalPos;
      in float vDistance;
      out vec4 fragColor;
      ${WATER_NOISE_GLSL}
      ${WATER_SURFACE_GLSL}
      vec2 pondHash22(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.xx + p3.yz) * p3.zy);
      }
      void main() {
        vec2 p = vLocalPos.xz;
        float r = length(p) / 1.56;
        // 깊이감: 중심부는 에메랄드 청록, 가장자리는 맑은 얕은 물빛
        vec3 deep = mix(vec3(0.035, 0.235, 0.37), vec3(0.015, 0.052, 0.14), uNight);
        vec3 shallow = mix(vec3(0.18, 0.68, 0.56), vec3(0.042, 0.18, 0.24), uNight);
        WaterRipples w = waterRipples(p * 1.5, uTime * 0.42, vDistance);
        float depth = smoothstep(0.18, 0.91, r + 0.042 * w.swell);
        vec3 light = mix(vec3(0.97, 1.02, 0.93), vec3(0.09, 0.14, 0.25), uNight);
        vec3 baseCol = waterBed(p * 1.28, w, 0.16 + r * 0.76, mix(deep, shallow, depth), light);
        // 잔물결에 흩어지는 하늘과 석등 반사
        float crest = smoothstep(0.27, 0.90, w.fleck);
        vec3 sky = mix(vec3(0.76, 0.96, 1.0), vec3(0.30, 0.52, 0.82), uNight);
        baseCol = mix(baseCol, sky, 0.18 * crest + waterWash(r, w));
        vec2 delta = p - vec2(1.08 + 0.13 * w.swell, -1.08);
        float lantern = exp(-dot(delta * vec2(9.0, 1.65), delta)) * (0.32 + crest * 0.68);
        baseCol = mix(baseCol, vec3(1.0, 0.65, 0.24), lantern * (0.08 + 0.60 * uNight));

        // 비 날씨(uRain > 0): 시냇물과 결을 맞춘 잔잔한 동심원 빗방울 파문 (명암 골+마루 대비로 낮에도 또렷하되 은은하게)
        if (uRain > 0.01) {
          // 흐린 비 하늘 반사를 반영해 낮 수면의 과도한 밝기를 살짝 눌러 빗방울 파문 가독성 확보
          baseCol *= mix(1.0, 0.80, uRain * (1.0 - uNight * 0.65));
          float rimMask = smoothstep(0.98, 0.64, r);

          vec2 rp1 = p * 1.40;
          vec2 c1Cell = floor(rp1);
          vec2 c1Loc = fract(rp1) - 0.5;
          vec2 rnd1 = pondHash22(c1Cell);
          float ph1 = fract(uTime * 1.12 + rnd1.x * 3.7 + rnd1.y * 5.3);
          float d1 = length(c1Loc - (rnd1 - 0.5) * 0.42);
          float fade1 = (1.0 - ph1) * (1.0 - ph1 * 0.65);
          float crest1 = smoothstep(0.078, 0.012, abs(d1 - ph1 * 0.44)) * fade1;
          float trough1 = smoothstep(0.070, 0.010, abs(d1 - max(0.0, ph1 - 0.08) * 0.44)) * fade1;
          float inner1 = smoothstep(0.056, 0.008, abs(d1 - max(0.0, ph1 - 0.16) * 0.44)) * fade1 * 0.52;

          vec2 rp2 = p * 2.05 + vec2(3.7, 2.1);
          vec2 c2Cell = floor(rp2);
          vec2 c2Loc = fract(rp2) - 0.5;
          vec2 rnd2 = pondHash22(c2Cell);
          float ph2 = fract(uTime * 1.38 + rnd2.x * 4.1 + rnd2.y * 2.9);
          float d2 = length(c2Loc - (rnd2 - 0.5) * 0.40);
          float fade2 = (1.0 - ph2) * (1.0 - ph2 * 0.65);
          float crest2 = smoothstep(0.072, 0.012, abs(d2 - ph2 * 0.42)) * fade2;
          float trough2 = smoothstep(0.064, 0.010, abs(d2 - max(0.0, ph2 - 0.08) * 0.42)) * fade2;

          float troughMask = clamp((trough1 + trough2 * 0.75) * uRain * rimMask, 0.0, 0.85);
          float crestMask = clamp((crest1 + inner1 + crest2 * 0.82) * uRain * rimMask, 0.0, 0.95);
          vec3 troughCol = mix(vec3(0.08, 0.30, 0.42), vec3(0.04, 0.12, 0.24), uNight);
          vec3 rippleCol = mix(vec3(0.96, 0.99, 1.0), vec3(0.66, 0.84, 1.0), uNight);
          baseCol = mix(baseCol, troughCol, troughMask * 0.34);
          baseCol = mix(baseCol, rippleCol, crestMask * 0.78);
        }

        fragColor = vec4(baseCol, mix(0.69, 0.84, depth));
${GLSL3_TONEMAP_AND_COLORSPACE}
      }
    `,
  }));
  const pondWaterMesh = (ctx.pond.pondWaterMesh = new Mesh(pondWaterGeo, pondWaterMat));
  pondWaterMesh.scale.set(1.0, 1.0, 0.945);
  pondWaterMesh.position.set(
    STARLIGHT_POND_POS.x,
    getTerrainBaseHeight(ctx, STARLIGHT_POND_POS.x, STARLIGHT_POND_POS.z) + 0.135,
    STARLIGHT_POND_POS.z,
  );
  pondWaterMesh.receiveShadow = true;
  root.add(pondWaterMesh);
}

export function syncPondFish(ctx: SceneContext, speciesIds: readonly string[]): void {
  const { pondFishGroup, pondSlots } = ctx.pond;
  const limit = Math.min(speciesIds.length, MAX_POND_FISH);
  ctx.pond.activePondCount = limit;
  pondFishGroup.visible = limit > 0;
  for (let i = 0; i < pondSlots.length; i += 1) {
    const slot = pondSlots[i]!;
    if (i >= limit) {
      slot.root.visible = false;
      continue;
    }
    const requested = speciesIds[i]!;
    const speciesId = isWorldFishId(requested) ? requested : "meadow_minnow";
    const vis = speciesId in POND_SPECIES_VISUALS
      ? POND_SPECIES_VISUALS[speciesId as keyof typeof POND_SPECIES_VISUALS]
      : { kind: "fish" as const, scale: 1 };
    slot.kind = vis.kind;
    slot.isRainbow = speciesId === "rainbow_carp";
    slot.root.visible = true;
    // 방생 어류 시인성 1.7× 확대 (작은 피라미·송사리도 연못에서 또렷하게 식별)
    slot.root.scale.setScalar(vis.scale * 1.7);
    slot.fishWrap.visible = vis.kind === "fish";
    slot.jellyWrap.visible = vis.kind === "jelly";
    slot.shellWrap.visible = vis.kind === "shell";
    slot.bottleWrap.visible = vis.kind === "bottle";
    if (speciesId === "moon_jelly" || speciesId === "star_shell" || speciesId === "message_bottle") continue;
    slot.fishBody.geometry = pondLifeGeometry(ctx.pond.pondLifeGeos, `fish-${speciesId}`);
    slot.fishTail.geometry = pondLifeGeometry(ctx.pond.pondLifeGeos, `tail-${speciesId}`);
    slot.fishMat.color.setHex(0xffffff);
  }
}

/** 별빛 연못 수면 유니폼을 갱신한다. */
export function updatePondWater(ctx: SceneContext, frame: SceneFrame): void {
  const { pondWaterMat } = ctx.pond;
  const { elapsed, nightFactor } = frame;
  // 중앙 광장 「별빛 연못」 수면 카우스틱 · 야간 반사 · 우천 빗방울 파문 갱신
  pondWaterMat.uniforms["uTime"]!.value = elapsed;
  pondWaterMat.uniforms["uNight"]!.value = nightFactor;
  pondWaterMat.uniforms["uRain"]!.value = ctx.core.rainStrength;
}

/** 별빛 연못에 방생된 생물을 갱신한다. */
export function updatePondFish(ctx: SceneContext, frame: SceneFrame): void {
  const { pondRainbowColorScratch, pondRippleMeshes, pondSlots } = ctx.pond;
  const { elapsed, nightFactor } = frame;

  // 중앙 광장 「별빛 연못」 방생 물고기·해파리·별조개·유리병 8자/유기적 유영 (0-GC)
  if (ctx.pond.activePondCount > 0) {
    const pondCx = STARLIGHT_POND_POS.x;
    const pondCz = STARLIGHT_POND_POS.z;
    for (let i = 0; i < ctx.pond.activePondCount; i += 1) {
      const slot = pondSlots[i]!;
      const t = elapsed * slot.speed + slot.phase;
      const ox = Math.sin(t) * slot.radiusX;
      const oz = Math.sin(t * 2.0 + 0.35) * slot.radiusZ * 0.68;
      const vx = Math.cos(t) * slot.radiusX * slot.speed;
      const vz = Math.cos(t * 2.0 + 0.35) * slot.radiusZ * 1.36 * slot.speed;
      const yaw = Math.atan2(vx, vz);

      if (slot.kind === "fish") {
        const wiggle = Math.sin(elapsed * 11.5 + slot.phase * 2.3);
        slot.root.position.set(pondCx + ox, ctx.pond.pondWaterSurfaceY + slot.depthOffset + Math.sin(elapsed * 2.4 + slot.phase) * 0.014, pondCz + oz);
        slot.root.rotation.set(0, yaw + wiggle * 0.09, wiggle * 0.06);
        slot.fishTailPivot.rotation.y = wiggle * 0.44;
        if (slot.isRainbow) {
          // 무지개 비늘 위로 옅은 빛깔만 돌게 한다.
          slot.fishMat.color.copy(pondRainbowColorScratch.setHSL((elapsed * 0.18 + i * 0.13) % 1, 0.8, 0.82));
        }
      } else if (slot.kind === "jelly") {
        const jx = Math.cos(t * 0.65) * 0.74;
        const jz = Math.sin(t * 0.65) * 0.68;
        const pulse = 1.0 + Math.sin(elapsed * 4.2 + slot.phase) * 0.12;
        slot.root.position.set(pondCx + jx, ctx.pond.pondWaterSurfaceY + 0.02 + Math.sin(elapsed * 2.1 + slot.phase) * 0.04, pondCz + jz);
        slot.root.rotation.set(0, elapsed * 0.6 + slot.phase, 0);
        slot.jellyWrap.scale.set(pulse, 1 / Math.sqrt(pulse), pulse);
      } else if (slot.kind === "shell") {
        const sx = Math.cos(slot.phase * 1.9) * 0.86;
        const sz = Math.sin(slot.phase * 1.9) * 0.78;
        slot.root.position.set(pondCx + sx, ctx.pond.pondWaterSurfaceY - 0.045, pondCz + sz);
        slot.root.rotation.set(0, slot.phase + Math.sin(elapsed * 1.2 + slot.phase) * 0.18, 0);
      } else {
        const bx = Math.sin(t * 0.45) * 0.64;
        const bz = Math.cos(t * 0.38) * 0.56;
        slot.root.position.set(pondCx + bx, ctx.pond.pondWaterSurfaceY + 0.02 + Math.sin(elapsed * 3.1 + slot.phase) * 0.018, pondCz + bz);
        slot.root.rotation.set(Math.sin(elapsed * 2.2) * 0.12, elapsed * 0.45 + slot.phase, Math.cos(elapsed * 1.9) * 0.10);
      }
    }
    for (let i = 0; i < pondRippleMeshes.length; i += 1) {
      const rm = pondRippleMeshes[i]!;
      const rT = (elapsed * 0.34 + i * 0.5) % 1;
      const sc = 0.85 + rT * 4.4;
      rm.position.set(pondCx + (i === 0 ? -0.25 : 0.32), ctx.pond.pondWaterSurfaceY + 0.015, pondCz + (i === 0 ? 0.18 : -0.22));
      rm.scale.set(sc, 1, sc);
      rm.material.opacity = (0.15 - nightFactor * 0.04) * smoothstep(0, 0.14, rT) * (1 - rT);
    }
  }
}
