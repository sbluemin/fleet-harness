/** 구역 호버·선택 하이라이트. */

import {
  Color,
  CylinderGeometry,
  DoubleSide,
  GLSL3,
  Mesh,
  MeshBasicMaterial,
  NormalBlending,
  PlaneGeometry,
  ShaderMaterial,
} from "three";

import type { WorldDistrictSpec } from "../../../shared/world-types.js";
import { markSharedGeometry } from "../instanced-buckets.js";
import { GLSL3_TONEMAP_AND_COLORSPACE, HIGHLIGHT_VERTEX } from "../meadow-shaders.js";
import type { SceneContext } from "./scene-context.js";
import { ownMat } from "./scene-materials.js";
import { getTerrainBaseHeight } from "./scene-terrain.js";
import type { SceneFrame } from "./scene-update.js";
import { TONE_CRYSTAL_HEX } from "./scene-village-theme.js";

export interface HighlightState {
  highlightGeo: PlaneGeometry;
  hoverHighlightMat: ShaderMaterial;
  selectedHighlightMat: ShaderMaterial;
  hoverAuraGeo: CylinderGeometry;
  hoverAuraMat: MeshBasicMaterial;
  hoverHighlightMesh: Mesh<PlaneGeometry, ShaderMaterial>;
  hoverAuraMesh: Mesh<CylinderGeometry, MeshBasicMaterial>;
  selectedHighlightMesh: Mesh<PlaneGeometry, ShaderMaterial>;
  hoverFadeAlpha: number;
  hoverDisplayedDistrict: WorldDistrictSpec | null;
  lastHoveredDistrict: WorldDistrictSpec | null;
  lastSelectedDistrict: WorldDistrictSpec | null;
}

// 구역 호버/선택 따뜻한 별빛 반딧불 오라 (비호버 시 완전히 사라지고 호버·선택 시 부드럽게 피어오름, 0-GC)
const DISTRICT_FIREFLY_AURA_FRAGMENT = /* glsl */ `
in vec2 vUv;
out vec4 fragColor;

uniform vec3 uColor;
uniform float uTime;
uniform float uSelected;
uniform float uOpacity;

void main() {
  if (uOpacity <= 0.004) discard;
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;

  float breath = 0.88 + 0.12 * sin(uTime * (uSelected > 0.5 ? 2.4 : 1.9));
  // 부드러운 외곽 별빛 페더 링 (날카로운 SF 점선·코너 브래킷 제거)
  float outerHalo = exp(-pow((r - 0.84) / 0.10, 2.0)) * (1.0 - smoothstep(0.92, 1.0, r));
  float innerGlow = uSelected * exp(-pow((r - 0.66) / 0.09, 2.0)) * 0.42;
  float softWash = smoothstep(0.94, 0.12, r) * mix(0.08, 0.14, uSelected);

  // 둘레를 천천히 감도는 따뜻한 별빛 반딧불 입자 6알
  float fireflies = 0.0;
  for (int i = 0; i < 6; i++) {
    float fi = float(i);
    float ang = uTime * (0.42 + uSelected * 0.14) + fi * 1.0471975;
    float rad = 0.83 + 0.04 * sin(uTime * 1.4 + fi * 1.7);
    vec2 fp = vec2(cos(ang), sin(ang)) * rad;
    float d = length(p - fp);
    float twinkle = 0.58 + 0.42 * sin(uTime * 2.8 + fi * 2.1);
    fireflies += exp(-d * d * 125.0) * twinkle;
  }

  vec3 warmStar = vec3(0.98, 0.84, 0.46);
  vec3 honeyLight = vec3(1.0, 0.95, 0.78);
  vec3 baseCol = mix(warmStar, uColor, 0.26);
  vec3 col = mix(baseCol, honeyLight, clamp(outerHalo * 0.34 + fireflies * 0.62, 0.0, 0.85));

  float rawAlpha = (outerHalo * mix(0.38, 0.52, uSelected) + innerGlow + softWash + fireflies * 0.56) * breath;
  float alpha = clamp(rawAlpha * uOpacity, 0.0, mix(0.46, 0.58, uSelected));
  if (alpha < 0.008) discard;
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

/** 만드는 순서에 묶이지 않는 값의 초기값을 채운다. */
export function initHighlightState(ctx: SceneContext): void {
  ctx.highlight.hoverFadeAlpha = 0;
  ctx.highlight.hoverDisplayedDistrict = null;
  ctx.highlight.lastHoveredDistrict = null;
  ctx.highlight.lastSelectedDistrict = null;
}

/** 구역 하이라이트 링을 만든다. */
export function setupDistrictHighlight(ctx: SceneContext): void {
  const { root } = ctx.core;

  const highlightGeo = (ctx.highlight.highlightGeo = new PlaneGeometry(2, 2));
  highlightGeo.rotateX(-Math.PI * 0.5);
  const hoverHighlightMat = (ctx.highlight.hoverHighlightMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    blending: NormalBlending,
    uniforms: {
      uColor: { value: new Color(0xf6cf65) },
      uTime: { value: 0 },
      uSelected: { value: 0 },
      uOpacity: { value: 0 },
    },
    vertexShader: HIGHLIGHT_VERTEX,
    fragmentShader: DISTRICT_FIREFLY_AURA_FRAGMENT,
  }));
  const selectedHighlightMat = (ctx.highlight.selectedHighlightMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    blending: NormalBlending,
    uniforms: {
      uColor: { value: new Color(0xfbbf24) },
      uTime: { value: 0 },
      uSelected: { value: 1 },
      uOpacity: { value: 1 },
    },
    vertexShader: HIGHLIGHT_VERTEX,
    fragmentShader: DISTRICT_FIREFLY_AURA_FRAGMENT,
  }));
  const hoverAuraGeo = (ctx.highlight.hoverAuraGeo = markSharedGeometry(new CylinderGeometry(0.96, 1.04, 0.38, 24, 1, true)));
  hoverAuraGeo.translate(0, 0.19, 0);
  const hoverAuraMat = (ctx.highlight.hoverAuraMat = ownMat(ctx, new MeshBasicMaterial({
    color: 0xf6d47a,
    transparent: true,
    opacity: 0,
    blending: NormalBlending,
    side: DoubleSide,
    depthWrite: false,
  })));
  const hoverHighlightMesh = (ctx.highlight.hoverHighlightMesh = new Mesh(highlightGeo, hoverHighlightMat));
  hoverHighlightMesh.visible = false;
  hoverHighlightMesh.renderOrder = 3;
  const hoverAuraMesh = (ctx.highlight.hoverAuraMesh = new Mesh(hoverAuraGeo, hoverAuraMat));
  hoverAuraMesh.visible = false;
  hoverAuraMesh.renderOrder = 3;
  const selectedHighlightMesh = (ctx.highlight.selectedHighlightMesh = new Mesh(highlightGeo, selectedHighlightMat));
  selectedHighlightMesh.visible = false;
  selectedHighlightMesh.renderOrder = 4;
  root.add(hoverHighlightMesh, hoverAuraMesh, selectedHighlightMesh);
}

export function applyHighlightMesh(ctx: SceneContext, mesh: Mesh, mat: ShaderMaterial, district: WorldDistrictSpec | null): void {
  if (!district) {
    mesh.visible = false;
    return;
  }
  const gy = getTerrainBaseHeight(ctx, district.x, district.z);
  mesh.visible = true;
  mesh.position.set(district.x, gy + 0.11, district.z);
  mesh.scale.setScalar(district.radius * 1.12);
  (mat.uniforms["uColor"]!.value as Color).setHex(TONE_CRYSTAL_HEX[district.tone]);
}

export function syncHoverVisualTarget(ctx: SceneContext, hovered: WorldDistrictSpec | null, selected: WorldDistrictSpec | null): void {
  const { hoverAuraMat, hoverAuraMesh, hoverHighlightMat, hoverHighlightMesh } = ctx.highlight;
  const effectiveHover = hovered && selected && hovered.id === selected.id ? null : hovered;
  if (effectiveHover) {
    ctx.highlight.hoverDisplayedDistrict = effectiveHover;
    const gy = getTerrainBaseHeight(ctx, effectiveHover.x, effectiveHover.z);
    hoverHighlightMesh.position.set(effectiveHover.x, gy + 0.11, effectiveHover.z);
    (hoverHighlightMat.uniforms["uColor"]!.value as Color).setHex(TONE_CRYSTAL_HEX[effectiveHover.tone]);
    hoverAuraMesh.position.set(effectiveHover.x, gy + 0.08, effectiveHover.z);
    hoverAuraMat.color
      .setHex(0xf6d47a)
      .lerp(hoverHighlightMat.uniforms["uColor"]!.value as Color, 0.22);
  }
}

export function setDistrictHighlight(ctx: SceneContext, hovered: WorldDistrictSpec | null, selected: WorldDistrictSpec | null): void {
  const { selectedHighlightMat, selectedHighlightMesh } = ctx.highlight;
  ctx.highlight.lastHoveredDistrict = hovered;
  ctx.highlight.lastSelectedDistrict = selected;
  syncHoverVisualTarget(ctx, hovered, selected);
  applyHighlightMesh(ctx, selectedHighlightMesh, selectedHighlightMat, selected);
}

export function setHoveredDistrict(ctx: SceneContext, theaterIdOrDistrictId: string | null): void {
  let found: WorldDistrictSpec | null = null;
  if (theaterIdOrDistrictId) {
    for (let vi = 0; vi < ctx.core.currentVillages.length && !found; vi += 1) {
      const ds = ctx.core.currentVillages[vi]!.districts;
      for (let di = 0; di < ds.length; di += 1) {
        const d = ds[di]!;
        if (d.theaterId === theaterIdOrDistrictId || d.id === theaterIdOrDistrictId) {
          found = d;
          break;
        }
      }
    }
  }
  ctx.highlight.lastHoveredDistrict = found;
  syncHoverVisualTarget(ctx, found, ctx.highlight.lastSelectedDistrict);
}

/** 구역 호버·선택 링을 갱신한다. */
export function updateDistrictHighlight(ctx: SceneContext, frame: SceneFrame): void {
  const {
    hoverAuraMat, hoverAuraMesh, hoverHighlightMat, hoverHighlightMesh, selectedHighlightMat, selectedHighlightMesh,
  } = ctx.highlight;
  const { dt, elapsed } = frame;

  // 구역 호버 부드러운 페이드 인/아웃 링 & 은은한 수직 아우라 + 선택 링 셰이더 갱신 (0-GC)
  const hoverActive = Boolean(
    ctx.highlight.lastHoveredDistrict && (!ctx.highlight.lastSelectedDistrict || ctx.highlight.lastHoveredDistrict.id !== ctx.highlight.lastSelectedDistrict.id),
  );
  const hoverTargetAlpha = hoverActive ? 1 : 0;
  ctx.highlight.hoverFadeAlpha += (hoverTargetAlpha - ctx.highlight.hoverFadeAlpha) * Math.min(1, dt * 9.5);
  if (ctx.highlight.hoverFadeAlpha < 0.008 && !hoverActive) {
    ctx.highlight.hoverFadeAlpha = 0;
  }
  if (ctx.highlight.hoverFadeAlpha > 0.01 && ctx.highlight.hoverDisplayedDistrict) {
    const pulse = 1.0 + Math.sin(elapsed * 2.4) * 0.022;
    const r = ctx.highlight.hoverDisplayedDistrict.radius;
    hoverHighlightMesh.visible = true;
    hoverHighlightMesh.scale.setScalar(r * (1.00 + 0.08 * ctx.highlight.hoverFadeAlpha) * pulse);
    hoverHighlightMat.uniforms["uTime"]!.value = elapsed;
    hoverHighlightMat.uniforms["uOpacity"]!.value = ctx.highlight.hoverFadeAlpha;
    hoverAuraMesh.visible = true;
    hoverAuraMesh.scale.set(
      r * (0.94 + 0.06 * ctx.highlight.hoverFadeAlpha) * pulse,
      0.55 + 0.32 * ctx.highlight.hoverFadeAlpha,
      r * (0.94 + 0.06 * ctx.highlight.hoverFadeAlpha) * pulse,
    );
    hoverAuraMat.opacity = ctx.highlight.hoverFadeAlpha * (0.10 + Math.sin(elapsed * 2.4) * 0.024);
  } else {
    hoverHighlightMesh.visible = false;
    hoverHighlightMat.uniforms["uOpacity"]!.value = 0;
    hoverAuraMesh.visible = false;
    hoverAuraMat.opacity = 0;
    if (!hoverActive) ctx.highlight.hoverDisplayedDistrict = null;
  }
  if (selectedHighlightMesh.visible) {
    selectedHighlightMat.uniforms["uTime"]!.value = elapsed;
  }
}
