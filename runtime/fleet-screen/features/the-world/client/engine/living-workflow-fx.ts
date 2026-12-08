import {
  AdditiveBlending,
  Color,
  CylinderGeometry,
  DoubleSide,
  DynamicDrawUsage,
  Euler,
  FrontSide,
  GLSL3,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  NormalBlending,
  OctahedronGeometry,
  PlaneGeometry,
  Quaternion,
  Scene,
  ShaderMaterial,
  Sphere,
  SphereGeometry,
  TorusGeometry,
  Vector3,
} from "three";

import { PLUSH_VIVID_TONES } from "../../../workspace/shared/mongle-3d-glsl.js";
import type {
  WorldActorSpec,
  WorldCampaignArcInput,
  WorldCampaignArcNode,
  WorldGraphicsQuality,
  WorldVillageSpec,
} from "../../shared/world-types.js";
import { GLSL3_TONEMAP_AND_COLORSPACE } from "./meadow-shaders.js";
import { PLAZA_LAYOUT } from "./plaza-layout.js";

/**
 * 「더 월드」 리빙 워크플로우 3D 비주얼 엔진 (60fps zero-GC 풀링).
 *
 * 1. 긴급 별빛 비콘 기둥 (Urgent Golden Aurora Pillars): 대기 질문/확인이 필요한 사령관 마을 위로 22m 황금 오로라 빛기둥.
 * 2. 별빛 전령 구슬 (Starlight Courier Orbs): 사령관 ↔ 지휘관 ↔ 구성원 간 실시간 활동 흐름을 2차 베지어 포물선 빛구슬 + 별꼬리로 시각화.
 * 3. 마을 목표 진행 별빛 크리스탈 (Objective Progress Crystal): 목표가 있는 마을 광장 상공 회전 팔면체 크리스탈(진행도 0..1 반영 + 완료 황금 플래시).
 * 4. 하늘 순찰 황금 링 · 실시간 작업 공방 홀로그램/불꽃 · 완료 3D 불꽃놀이 · 3D 작전 깃발(웨이포인트) & 출동 궤적.
 */

export interface LivingWorkflowPoint {
  readonly x: number;
  readonly z: number;
  readonly y?: number | undefined;
}

export interface SkyRingPassResult {
  readonly ringIndex: number;
  /** 기존 호환 필드 (`comboCount`와 동일). */
  readonly combo: number;
  readonly comboCount: number;
  readonly boostTrigger: boolean;
}

export interface SkyRingPositionOut {
  x: number;
  y: number;
  z: number;
  distM: number;
  /** 플레이어 고도 대비 링 중심 고도차 (`ring.y - py`, 양수면 상승 `↑` · 음수면 하강 `↓`). */
  deltaY?: number | undefined;
}

export interface WorkingVillageFxInput {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly accentHex: number;
}

export interface OperationFlagFxInput {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly originX?: number | undefined;
  readonly originZ?: number | undefined;
  readonly accentHex?: number | undefined;
}

export interface LandingPreviewInput {
  readonly x: number;
  readonly z: number;
  /** 선택적 지면 높이. 미지정 시 `getGroundHeight(x, z)`를 자동 샘플링한다. */
  readonly y?: number | undefined;
  /** 선택적 강조색 (기본값: 별빛 골드 `0xfde047`). */
  readonly accentHex?: number | undefined;
  /** 선택적 반경 스케일 (기본값: `1.0`). */
  readonly scale?: number | undefined;
}

export interface LivingWorkflowActorLivePos {
  readonly x: number;
  readonly z: number;
}

export interface LivingWorkflowUpdateContext {
  /** 야간 비율 (`0` 낮 ~ `1` 밤). */
  readonly nightFactor: number;
  /** 눈 날씨 강도 (`0` 맑음/비 ~ `1` 눈). 주간 설경 위 항공 비콘 과노출 억제에 사용. */
  readonly snowFactor?: number | undefined;
  /** 플레이어 비행 고도(m, 지상 `0`, 순항 약 `18`). 원거리 항공 비콘 고도 비례 페이드에 사용. */
  readonly flightAltitude: number;
  /** 모션 축소 환경 여부 (활성 시 공유 아크 펄스·회전 정지). */
  readonly reducedMotion?: boolean | undefined;
  /** 실시간 액터 좌표 조회 (사령관 부재 시 빈 땅 잔류 방지 및 현재 위치 추종). */
  readonly getActorPosition?: ((actorId: string) => LivingWorkflowActorLivePos | null) | undefined;
  /** 원거리 FX 거리 컬링용 현재 카메라 수평 좌표(선택). */
  readonly cameraPos?: { readonly x: number; readonly z: number } | undefined;
}

export interface SharedTheaterArcInput {
  readonly fromX: number;
  readonly fromZ: number;
  readonly toX: number;
  readonly toZ: number;
  readonly colorHex?: number | undefined;
}

export interface SharedTheaterNodeInput {
  readonly x: number;
  readonly z: number;
  readonly colorHex?: number | undefined;
}

export interface MemoryConsolidationAuraFxInput {
  readonly commodoreId: string;
  readonly actorId?: string | null | undefined;
  readonly fallbackX: number;
  readonly fallbackZ: number;
  readonly durationSec?: number | undefined;
}

export interface LivingWorkflowFx {
  /** 두 지점 사이로 포물선(2차 베지어) 별빛 전령 구슬을 발사한다. */
  spawnCourier(from: LivingWorkflowPoint, to: LivingWorkflowPoint, colorHex?: number): void;
  /** 하늘 순찰 황금 별빛 링 8기의 가시성을 전환한다 (`overviewMode` 비행 중에만 표시). */
  setSkyRingsVisible(visible: boolean): void;
  /** 비행 중 플레이어 좌표가 8개 별빛 링 중 하나를 통과했는지 판정한다 (6초 쿨다운 + 황금 버스트 + 12초 콤보 1..8). */
  checkSkyRingPass(px: number, py: number, pz: number, isFlying: boolean): SkyRingPassResult | null;
  /** 하늘 순찰 링 연속 통과 콤보를 초기화한다 (착지 시 리셋용). */
  resetSkyRingCombo(): void;
  /** 쿨다운이 아닌 가장 가까운 다음 하늘 순찰 링의 3D 좌표와 거리를 0-GC로 조회한다. */
  getNearestReadySkyRing(px: number, py: number, pz: number, out: SkyRingPositionOut): boolean;
  /** 현재 작업 중인 사령관 마을 상공의 별빛 설계도 홀로그램 링 + 공방 불꽃을 동기화한다. */
  syncWorkingVillages(villages: readonly WorkingVillageFxInput[]): void;
  /** 목표 완료 시 지브리풍 황금 유성 상승 + 파스텔/황금 별빛 꽃불 3D 축포를 발사한다 (최대 3발 동시 풀링). */
  triggerVillageFirework(x: number, z: number, accentHex?: number): void;
  /** 3D 작전 깃발(웨이포인트)과 사령관 출동 별빛 궤적을 배치하거나(`null`로) 즉시 해제한다. */
  setOperationFlag(flag: OperationFlagFxInput | null): void;
  /** 별빛 비행(`F`) 중 마우스 호버 지면/마을 착지 지점에 부드럽게 맥동하는 0-GC 유성 착지 예고 링을 배치하거나(`null`로) 해제한다. */
  setLandingPreview(position: LandingPreviewInput | null): void;
  /** 두 마을 사이를 잇는 빛나는 포물선 합동 작전 별빛 아치를 6.5초간 연출한다. */
  spawnJointMissionArch(fromX: number, fromZ: number, toX: number, toZ: number, colorHex?: number): void;
  /** 선택된 공유 구역을 맡은 마을들을 하늘의 은은한 3D 아크로 지속 연결하거나(`[]`로) 해제한다. */
  setSharedTheaterArcs(
    arcs: readonly SharedTheaterArcInput[],
    nodes?: readonly SharedTheaterNodeInput[],
  ): void;
  /** 활성 합동 캠페인 참여 마을들을 하늘의 은은한 별빛 호선·별가루·매듭 노드로 연결하거나(`[]`로) 해제한다. */
  setCampaignStarlightArcs(
    arcs: readonly WorldCampaignArcInput[],
    nodes?: readonly WorldCampaignArcNode[],
  ): void;
  /** 기억 정리(consolidate) 접수·처리 시 길드 회관 서고 창가와 대상 사령관 주변에 은은한 청록 반딧불 책갈피 오라를 연출한다. */
  triggerMemoryConsolidationAura(input: MemoryConsolidationAuraFxInput): void;
  /** 현재 활성 중인 기억 정리 오라 슬롯 수를 반환한다(읽기 전용 검사용). */
  getActiveMemoryAuraCount(): number;
  /** 그래픽 품질(`auto` / `high` / `eco`)에 맞춰 공방 불꽃·파티클 밀도를 조절한다. */
  setGraphicsQuality(quality: WorldGraphicsQuality): void;
  /** 매 프레임 리빙 워크플로우 FX를 갱신한다 (비활성 FX는 visible=false로 Draw Call 0 유지). */
  update(
    dt: number,
    elapsed: number,
    villages: readonly WorldVillageSpec[],
    actors: readonly WorldActorSpec[],
    context?: LivingWorkflowUpdateContext,
  ): void;
  dispose(): void;
}

const MAX_PILLARS = 12;
const FIREFLIES_PER_VILLAGE = 14;
const MAX_ATTENTION_FIREFLIES = MAX_PILLARS * FIREFLIES_PER_VILLAGE;
const MAX_COURIERS = 24;
const MAX_TRAIL_BEADS = 160;
const MAX_CRYSTALS = 16;
const SKY_RING_COUNT = 8;
const SKY_RING_RUNES_PER_RING = 4;
const SKY_RING_TOTAL_RUNES = SKY_RING_COUNT * SKY_RING_RUNES_PER_RING;
const SKY_RING_COOLDOWN_SEC = 6.0;
const SKY_RING_COMBO_WINDOW_SEC = 12.0;
const MAX_JOINT_ARCHES = 4;
const ARCH_SEGMENTS = 36;
const MAX_ARCH_INSTANCES = MAX_JOINT_ARCHES * ARCH_SEGMENTS;
const JOINT_ARCH_DURATION_SEC = 8.0;
const MAX_SHARED_ARCS = 12;
const SHARED_ARC_SEGMENTS = 44;
const MAX_SHARED_ARC_INSTANCES = MAX_SHARED_ARCS * SHARED_ARC_SEGMENTS;
const MAX_SHARED_ARC_NODES = 12;
const SHARED_ARC_PEARLS_PER_ARC = 3;
const MAX_SHARED_ARC_PEARLS = MAX_SHARED_ARCS * SHARED_ARC_PEARLS_PER_ARC;
const MAX_CAMPAIGN_ARCS = 16;
const CAMPAIGN_ARC_SEGMENTS = 36;
const MAX_CAMPAIGN_ARC_INSTANCES = MAX_CAMPAIGN_ARCS * CAMPAIGN_ARC_SEGMENTS;
const MAX_CAMPAIGN_ARC_NODES = 16;
const CAMPAIGN_ARC_PEARLS_PER_ARC = 2;
const MAX_CAMPAIGN_ARC_PEARLS = MAX_CAMPAIGN_ARCS * CAMPAIGN_ARC_PEARLS_PER_ARC;
const MAX_MAILBOX_CRESTS = 16;
const MAX_WORKING_VILLAGES = 12;
const WORK_SPARKS_PER_VILLAGE = 5;
const MAX_WORK_SPARKS = MAX_WORKING_VILLAGES * WORK_SPARKS_PER_VILLAGE;
const MAX_FIREWORKS = 3;
const FW_SPARKS_PER_SHELL = 34;
const MAX_FW_SPARKS = MAX_FIREWORKS * FW_SPARKS_PER_SHELL;
const FW_ASCENT_SEC = 0.78;
const FW_BURST_SEC = 2.15;
const OP_TRAJ_COUNT = 22;
const MAX_MEMORY_AURAS = 4;
const MEMORY_AURA_DEFAULT_DURATION_SEC = 5.5;
const MEMORY_AURA_FADE_IN_SEC = 0.6;
const MEMORY_AURA_FADE_OUT_SEC = 1.2;
const MEMORY_GUILD_FIREFLIES = 16;
const MEMORY_GUILD_FIREFLIES_ECO = 8;
const MEMORY_ACTOR_FIREFLIES = 12;
const MEMORY_ACTOR_FIREFLIES_ECO = 6;
const MAX_MEMORY_FIREFLIES = MEMORY_GUILD_FIREFLIES + MAX_MEMORY_AURAS * MEMORY_ACTOR_FIREFLIES;
const MEMORY_GUILD_BOOKMARKS = 6;
const MEMORY_GUILD_BOOKMARKS_ECO = 3;
const MEMORY_ACTOR_BOOKMARKS = 3;
const MEMORY_ACTOR_BOOKMARKS_ECO = 2;
const MAX_MEMORY_BOOKMARKS = MEMORY_GUILD_BOOKMARKS + MAX_MEMORY_AURAS * MEMORY_ACTOR_BOOKMARKS;
const MEMORY_WINDOW_GLOW_COUNT = 2;
const MEMORY_AURA_PALETTE = [0x5eead4, 0x67e8f9, 0x99f6e4] as const;

const LANTERN_HALO_GROUND_VERTEX = /* glsl */ `
out vec2 vUv;

void main() {
  vUv = uv;
  #ifdef USE_INSTANCING
    vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  #else
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  #endif
  gl_Position = projectionMatrix * mvPos;
}
`;

const LANTERN_HALO_GROUND_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uNight;
in vec2 vUv;
out vec4 fragColor;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;

  float breath = 0.90 + 0.10 * sin(uTime * 2.0);
  // 중앙의 따뜻한 호박빛 등불 풀 + 가장자리 부드러운 감쇠
  float softPool = exp(-r * r * 3.1) * (1.0 - smoothstep(0.68, 1.0, r));
  // 낮에도 승인 대기 위치를 은은하게 식별할 수 있는 얇은 호박금 테두리 링
  float ringR = 0.64 + 0.03 * sin(uTime * 1.6);
  float warmRing = (1.0 - smoothstep(0.0, 0.11, abs(r - ringR))) * 0.62;
  float outerMist = (1.0 - smoothstep(0.45, 1.0, r)) * 0.22;

  vec3 amberDeep = vec3(0.88, 0.50, 0.10);
  vec3 amberWarm = vec3(0.96, 0.72, 0.24);
  vec3 honeyCore = vec3(0.98, 0.84, 0.44);
  vec3 col = mix(amberDeep, amberWarm, smoothstep(0.92, 0.28, r));
  col = mix(col, honeyCore, clamp(softPool * 0.52 + warmRing * 0.30, 0.0, 0.75));

  float alpha = clamp((softPool * 0.56 + warmRing * 0.52 + outerMist) * breath * mix(0.44, 0.56, uNight), 0.0, 0.58);
  if (alpha < 0.008) discard;

  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const LANTERN_MIST_VERTEX = /* glsl */ `
out vec2 vUv;
out vec3 vNormalView;
out vec3 vViewDir;

void main() {
  vUv = uv;
  #ifdef USE_INSTANCING
    mat4 mv = modelViewMatrix * instanceMatrix;
    vec4 mvPos = mv * vec4(position, 1.0);
    vNormalView = normalize(mat3(mv) * normal);
  #else
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vNormalView = normalize(normalMatrix * normal);
  #endif
  vViewDir = normalize(-mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
}
`;

const LANTERN_MIST_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uNight;
in vec2 vUv;
in vec3 vNormalView;
in vec3 vViewDir;
out vec4 fragColor;

void main() {
  float h = clamp(vUv.y, 0.0, 1.0);
  // 지면에서 부드럽게 피어올라 1.9m 이내에서 완전히 사라지는 낮은 등불 온기
  float verticalFade = smoothstep(0.0, 0.16, h) * pow(1.0 - h, 2.25);
  float angle = vUv.x * 6.2831853;
  float drift = 0.74 + 0.26 * sin(angle * 3.0 - h * 4.5 - uTime * 1.45);
  float ndv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
  float edgeSoft = pow(clamp(ndv, 0.0, 1.0), 1.55);

  vec3 amberLow = vec3(0.92, 0.58, 0.16);
  vec3 amberHigh = vec3(0.98, 0.80, 0.38);
  vec3 col = mix(amberLow, amberHigh, clamp(h * 0.55 + drift * 0.2, 0.0, 1.0));

  float alpha = verticalFade * edgeSoft * drift * mix(0.16, 0.26, uNight);
  if (alpha < 0.006) discard;

  fragColor = vec4(col, clamp(alpha, 0.0, 0.30));
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const AERIAL_BEACON_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uNight;
uniform float uSnow;
uniform float uAltitudeFade;
in vec2 vUv;
in vec3 vNormalView;
in vec3 vViewDir;
out vec4 fragColor;

void main() {
  if (uAltitudeFade <= 0.004) discard;
  float h = clamp(vUv.y, 0.0, 1.0);
  // 주간 설경에서 눈부신 수직 백색 기둥이 생기지 않도록 낮고 은은한 호박빛 등불 링 톤으로 정제
  float snowDay = clamp(uSnow * (1.0 - uNight * 0.85), 0.0, 1.0);
  float verticalFade = smoothstep(0.0, 0.14, h) * pow(1.0 - h, 2.35);
  float angle = vUv.x * 6.2831853;
  float ribbon = 0.72 + 0.28 * sin(angle * 2.0 + h * 4.5 - uTime * 1.35);
  float ndv = clamp(dot(normalize(vNormalView), normalize(vViewDir)), 0.0, 1.0);
  float edgeSoft = pow(ndv, 1.85);

  // 부드럽게 상승하는 2단 등불 링(비행 중 확인 필요 마을 위치 인지는 유지하되 기둥 과노출 제거)
  float ringPhaseA = fract(h * 1.65 - uTime * 0.16);
  float ringA = exp(-pow((ringPhaseA - 0.5) * 9.5, 2.0));
  float ringPhaseB = fract(h * 1.65 - uTime * 0.16 + 0.5);
  float ringB = exp(-pow((ringPhaseB - 0.5) * 9.5, 2.0));
  float ringBand = (ringA + ringB * 0.72) * smoothstep(0.0, 0.10, h) * pow(1.0 - h, 1.45);

  vec3 amberLow = mix(vec3(0.84, 0.48, 0.12), vec3(0.70, 0.36, 0.08), snowDay);
  vec3 amberHigh = mix(vec3(0.94, 0.70, 0.28), vec3(0.82, 0.54, 0.18), snowDay);
  vec3 col = mix(amberLow, amberHigh, clamp(h * 0.45 + ringBand * 0.35 + ribbon * 0.14, 0.0, 1.0));

  float bodyAlpha = verticalFade * edgeSoft * ribbon * mix(0.13, 0.23, uNight) * mix(1.0, 0.56, snowDay);
  float ringAlpha = ringBand * pow(ndv, 1.15) * mix(0.15, 0.24, uNight) * mix(1.0, 0.70, snowDay);
  float maxAlpha = mix(0.21, 0.29, uNight);
  float alpha = clamp((bodyAlpha + ringAlpha) * uAltitudeFade, 0.0, maxAlpha);
  if (alpha < 0.005) discard;

  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const STARLIGHT_CURVE_VERTEX = /* glsl */ `
attribute float aSegFade;
out vec3 vNormalView;
out vec3 vViewDir;
out vec3 vInstColor;
out float vSegFade;

void main() {
  vSegFade = aSegFade;
  #ifdef USE_INSTANCING
    mat4 mv = modelViewMatrix * instanceMatrix;
    vec4 mvPos = mv * vec4(position, 1.0);
    vNormalView = normalize(mat3(mv) * normal);
  #else
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vNormalView = normalize(normalMatrix * normal);
  #endif
  #ifdef USE_INSTANCING_COLOR
    vInstColor = instanceColor;
  #else
    vInstColor = vec3(0.98, 0.86, 0.56);
  #endif
  vViewDir = normalize(-mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
}
`;

const STARLIGHT_CURVE_FRAGMENT = /* glsl */ `
uniform float uNight;
in vec3 vNormalView;
in vec3 vViewDir;
in vec3 vInstColor;
in float vSegFade;
out vec4 fragColor;

void main() {
  if (vSegFade <= 0.004) discard;
  float ndv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
  float coreSoft = pow(clamp(ndv, 0.0, 1.0), 1.05);
  vec3 starIvory = vec3(0.98, 0.92, 0.72);
  vec3 col = mix(vInstColor, starIvory, 0.48 + coreSoft * 0.24);
  col = min(col, vec3(0.94, 0.88, 0.70));
  float alpha = coreSoft * clamp(vSegFade, 0.0, 1.0) * mix(0.46, 0.64, uNight);
  if (alpha < 0.006) discard;
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const SHARED_THEATER_ARC_FRAGMENT = /* glsl */ `
uniform float uNight;
in vec3 vNormalView;
in vec3 vViewDir;
in vec3 vInstColor;
in float vSegFade;
out vec4 fragColor;

void main() {
  if (vSegFade <= 0.004) discard;
  float ndv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
  float coreSoft = pow(clamp(ndv, 0.0, 1.0), 0.72);
  // 낮에는 블룸이 꺼지므로 깊은 하늘-코발트 윤곽 + 부드러운 중심 하이라이트로 은은하면서도 또렷한 가시성 확보
  vec3 dayEdge = vec3(0.10, 0.23, 0.58);
  vec3 dayCore = mix(vInstColor * 0.62, vec3(0.32, 0.58, 0.96), 0.52);
  vec3 dayCol = mix(dayEdge, dayCore, smoothstep(0.12, 0.86, coreSoft));
  vec3 nightCol = mix(vInstColor, vec3(0.94, 0.96, 1.0), 0.42 + coreSoft * 0.28);
  vec3 col = mix(dayCol, nightCol, uNight);
  float dayAlpha = smoothstep(0.06, 0.56, coreSoft) * clamp(vSegFade, 0.0, 1.0) * 0.88;
  float nightAlpha = coreSoft * clamp(vSegFade, 0.0, 1.0) * 0.72;
  float alpha = mix(dayAlpha, nightAlpha, uNight);
  if (alpha < 0.006) discard;
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const CAMPAIGN_STARLIGHT_ARC_FRAGMENT = /* glsl */ `
uniform float uNight;
uniform float uSnow;
in vec3 vNormalView;
in vec3 vViewDir;
in vec3 vInstColor;
in float vSegFade;
out vec4 fragColor;

void main() {
  if (vSegFade <= 0.004) discard;
  float ndv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
  float nightMix = smoothstep(0.08, 0.55, uNight);
  float snowDay = clamp(uSnow * (1.0 - uNight * 0.85), 0.0, 1.0);
  float coreSoft = pow(clamp(ndv, 0.0, 1.0), mix(0.78, 1.15, nightMix));
  // 낮(설경 포함): 과하지 않은 딥 슬레이트-브론즈 외곽 대비 + 웜 앰버/앤티크 골드 중심으로 시인성 확보
  // 노을·밤: 기존 차분한 달빛·별빛 실버-골드 톤과 부드럽게 보간 (블룸 과발광 억제)
  vec3 dayEdge = mix(vec3(0.26, 0.22, 0.17), vec3(0.20, 0.16, 0.11), snowDay);
  vec3 dayAmberCore = mix(vec3(0.76, 0.56, 0.24), vec3(0.66, 0.45, 0.16), snowDay);
  vec3 dayCol = mix(dayEdge, mix(dayAmberCore, vInstColor * 0.72, 0.34), smoothstep(0.08, 0.84, coreSoft));
  vec3 nightSilver = vec3(0.78, 0.85, 0.94);
  vec3 nightMoonGold = vec3(0.92, 0.88, 0.74);
  vec3 nightTint = mix(vInstColor, nightMoonGold, 0.44);
  vec3 nightCol = mix(nightSilver, nightTint, 0.50 + coreSoft * 0.32);
  vec3 col = min(mix(dayCol, nightCol, nightMix), vec3(0.92, 0.90, 0.82));

  float dayAlpha = smoothstep(0.05, 0.50, coreSoft) * clamp(vSegFade, 0.0, 1.0) * mix(0.78, 0.84, snowDay);
  float nightAlpha = coreSoft * clamp(vSegFade, 0.0, 1.0) * 0.68;
  float alpha = clamp(mix(dayAlpha, nightAlpha, nightMix), 0.0, 0.86);
  if (alpha < 0.006) discard;
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const SKY_RING_VERTEX = /* glsl */ `
out vec2 vUv;
out vec3 vNormalView;
out vec3 vViewDir;
out vec3 vInstColor;

void main() {
  vUv = uv;
  #ifdef USE_INSTANCING
    mat4 mv = modelViewMatrix * instanceMatrix;
    vec4 mvPos = mv * vec4(position, 1.0);
    vNormalView = normalize(mat3(mv) * normal);
  #else
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vNormalView = normalize(normalMatrix * normal);
  #endif
  #ifdef USE_INSTANCING_COLOR
    vInstColor = instanceColor;
  #else
    vInstColor = vec3(1.0, 0.88, 0.35);
  #endif
  vViewDir = normalize(-mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
}
`;

const SKY_RING_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uCorePass;
uniform float uNight;
in vec2 vUv;
in vec3 vNormalView;
in vec3 vViewDir;
in vec3 vInstColor;
out vec4 fragColor;

void main() {
  // 반투명 금빛·민트빛 성운 헤일로 (부드러운 프레넬·가장자리 페이드로 불투명 흰 튜브/스티커 느낌 제거)
  float ang = vUv.x * 6.2831853;
  float tube = abs(vUv.y - 0.5) * 2.0;
  float speed = mix(1.25, -2.1, uCorePass);
  float nebulaWave = 0.5 + 0.5 * sin(ang * 3.0 - uTime * speed + tube * 2.2);
  float wisp = 0.5 + 0.5 * sin(ang * 7.0 + uTime * (speed * 1.35) - tube * 3.1);
  float sparkle = pow(0.5 + 0.5 * sin(ang * 14.0 + uTime * 2.8), 6.0);

  // 튜브 가장자리를 부드럽게 페이드하고 시선각 프레넬로 은은한 성운 테두리만 남김
  float ndv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
  float edgeFeather = pow(clamp(ndv, 0.0, 1.0), mix(1.35, 1.05, uCorePass));
  float fresnel = pow(1.0 - clamp(ndv, 0.0, 1.0), 2.1) * smoothstep(0.04, 0.34, ndv);

  // 낮에는 채도 있는 웜골드·민트 성운, 밤에는 부드럽게 빛나는 별빛 골드·민트
  vec3 goldNebula = mix(vec3(0.88, 0.67, 0.24), vec3(0.98, 0.84, 0.44), uNight);
  vec3 mintNebula = mix(vec3(0.30, 0.72, 0.64), vec3(0.54, 0.92, 0.82), uNight);
  vec3 starDust = mix(vec3(0.98, 0.93, 0.76), vec3(1.0, 0.96, 0.84), uNight);

  float mintMix = smoothstep(0.24, 0.82, nebulaWave) * mix(0.62, 0.42, uCorePass);
  vec3 haloCol = mix(goldNebula, mintNebula, mintMix);
  haloCol = mix(haloCol, vInstColor, 0.24);
  haloCol = mix(haloCol, starDust, clamp(sparkle * 0.42 + fresnel * 0.26 + uCorePass * 0.14, 0.0, 0.58));

  float bodyAlpha = edgeFeather * (0.46 + wisp * 0.30 + nebulaWave * 0.24) + fresnel * 0.28 + sparkle * 0.22;
  float maxAlpha = mix(mix(0.42, 0.54, uNight), mix(0.52, 0.64, uNight), uCorePass);
  float alpha = clamp(bodyAlpha * mix(0.46, 0.60, uNight) * mix(0.84, 1.0, uCorePass), 0.0, maxAlpha);
  if (alpha < 0.012) discard;
  fragColor = vec4(haloCol, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const WORK_HOLO_VERTEX = /* glsl */ `
out vec2 vUv;
out vec3 vNormalView;
out vec3 vViewDir;
out vec3 vInstColor;

void main() {
  vUv = uv;
  #ifdef USE_INSTANCING
    mat4 mv = modelViewMatrix * instanceMatrix;
    vec4 mvPos = mv * vec4(position, 1.0);
    vNormalView = normalize(mat3(mv) * normal);
  #else
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vNormalView = normalize(normalMatrix * normal);
  #endif
  #ifdef USE_INSTANCING_COLOR
    vInstColor = instanceColor;
  #else
    vInstColor = vec3(1.0, 0.82, 0.32);
  #endif
  vViewDir = normalize(-mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
}
`;

const WORK_HOLO_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uNight;
in vec2 vUv;
in vec3 vNormalView;
in vec3 vViewDir;
in vec3 vInstColor;
out vec4 fragColor;

void main() {
  // 작업 중인 마을 중앙의 은은한 별빛 반딧불 띠 (과한 SF 홀로그램 설계도 억제)
  float ang = vUv.x * 6.2831853;
  float drift = 0.55 + 0.45 * sin(ang * 4.0 - uTime * 1.1);
  float glint = pow(0.5 + 0.5 * sin(ang * 10.0 + uTime * 1.8), 5.0);
  float ndv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
  float soft = pow(clamp(ndv, 0.0, 1.0), 1.25);

  vec3 warmGold = vec3(0.95, 0.78, 0.40);
  vec3 col = mix(warmGold, vInstColor, 0.25);
  col = mix(col, vec3(1.0, 0.94, 0.76), glint * 0.45);
  float alpha = soft * (0.28 + drift * 0.32 + glint * 0.30) * mix(0.26, 0.44, uNight);
  if (alpha < 0.01) discard;
  fragColor = vec4(col, clamp(alpha, 0.0, 0.38));
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const OP_FLAG_VERTEX = /* glsl */ `
uniform float uTime;
out vec2 vUv;

void main() {
  vUv = uv;
  vec3 pos = position;
  float pin = smoothstep(0.0, 0.16, uv.x);
  float wave1 = sin(uv.x * 5.8 - uTime * 5.4 + uv.y * 1.8) * 0.11 * pin;
  float wave2 = cos(uv.x * 11.2 - uTime * 8.2) * 0.032 * pin * uv.x;
  pos.z += wave1 + wave2;
  pos.y += sin(uv.x * 4.2 - uTime * 4.4) * 0.035 * pin;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}
`;

const OP_FLAG_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform vec3 uAccentColor;
in vec2 vUv;
out vec4 fragColor;

void main() {
  // 테이퍼형 제비꼬리 페넌트 실루엣 마스킹
  float halfH = mix(0.50, 0.18, vUv.x);
  float dy = abs(vUv.y - 0.5);
  if (dy > halfH) discard;
  // 끝단 V자 제비꼬리 홈
  if (vUv.x > 0.80) {
    float notch = (vUv.x - 0.80) / 0.20 * 0.15;
    if (dy < notch) discard;
  }

  float borderDist = halfH - dy;
  float trim = 1.0 - smoothstep(0.025, 0.055, borderDist);
  float leftTrim = 1.0 - smoothstep(0.03, 0.07, vUv.x);
  float goldBorder = max(trim, leftTrim);

  // 중앙 4각 별빛 문양
  vec2 sp = vec2((vUv.x - 0.34) * 1.55, vUv.y - 0.5);
  float starCross = max(
    (1.0 - smoothstep(0.015, 0.042, abs(sp.x))) * (1.0 - smoothstep(0.06, 0.16, abs(sp.y))),
    (1.0 - smoothstep(0.015, 0.042, abs(sp.y))) * (1.0 - smoothstep(0.06, 0.16, abs(sp.x)))
  );
  float starCore = 1.0 - smoothstep(0.035, 0.075, length(sp));
  float starMask = clamp(max(starCross, starCore), 0.0, 1.0);

  float shimmer = 0.88 + 0.12 * sin(vUv.x * 7.0 - uTime * 4.5);
  vec3 bannerBase = mix(uAccentColor, vec3(0.98, 0.72, 0.18), 0.42) * shimmer;
  vec3 goldCol = vec3(1.0, 0.90, 0.48);
  vec3 col = mix(bannerBase, goldCol, clamp(goldBorder * 0.85 + starMask * 0.95, 0.0, 1.0));
  fragColor = vec4(col, 0.95);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const OP_RING_VERTEX = /* glsl */ `
out vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const OP_RING_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform vec3 uAccentColor;
in vec2 vUv;
out vec4 fragColor;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;

  float w1 = fract(uTime * 0.55);
  float w2 = fract(uTime * 0.55 + 0.5);
  float ring1 = (1.0 - smoothstep(0.0, 0.065, abs(r - w1))) * (1.0 - w1);
  float ring2 = (1.0 - smoothstep(0.0, 0.065, abs(r - w2))) * (1.0 - w2);
  float outerRim = (1.0 - smoothstep(0.0, 0.055, abs(r - 0.86))) * 0.55;
  float centerGlow = (1.0 - smoothstep(0.0, 0.28, r)) * 0.42;

  vec3 gold = vec3(1.0, 0.84, 0.36);
  vec3 col = mix(uAccentColor, gold, 0.55);
  float alpha = clamp((ring1 + ring2) * 0.78 + outerRim + centerGlow, 0.0, 0.86);
  if (alpha < 0.01) discard;
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const LANDING_PREVIEW_RING_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uOpacity;
uniform vec3 uAccentColor;
in vec2 vUv;
out vec4 fragColor;

void main() {
  if (uOpacity <= 0.004) discard;
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;

  float ang = atan(p.y, p.x);

  // 안쪽으로 수렴하는 유성 착지 락온 파동 2겹
  float w1 = 1.0 - fract(uTime * 0.74);
  float w2 = 1.0 - fract(uTime * 0.74 + 0.5);
  float wave1 = (1.0 - smoothstep(0.0, 0.058, abs(r - w1 * 0.92))) * smoothstep(0.0, 0.16, w1) * (1.0 - w1 * 0.52);
  float wave2 = (1.0 - smoothstep(0.0, 0.058, abs(r - w2 * 0.92))) * smoothstep(0.0, 0.16, w2) * (1.0 - w2 * 0.52);

  // 회전하는 외곽 별빛 조준 링 + 8분할 나침반 대시
  float pulse = 0.86 + 0.14 * sin(uTime * 4.2);
  float outerBand = 1.0 - smoothstep(0.0, 0.052, abs(r - 0.86));
  float dash = smoothstep(0.16, 0.54, 0.5 + 0.5 * sin(ang * 8.0 + uTime * 2.3));
  float outerRing = outerBand * (0.48 + 0.52 * dash) * pulse;

  // 내측 보조 링
  float innerRing = (1.0 - smoothstep(0.0, 0.032, abs(r - 0.44))) * 0.54;

  // 중앙 회전 4각 별빛 십자 레티클 + 코어 글로우
  float rot = uTime * 0.88;
  float cs = cos(rot);
  float sn = sin(rot);
  vec2 rp = vec2(p.x * cs - p.y * sn, p.x * sn + p.y * cs);
  float crossX = (1.0 - smoothstep(0.012, 0.036, abs(rp.y))) * (1.0 - smoothstep(0.06, 0.24, abs(rp.x)));
  float crossY = (1.0 - smoothstep(0.012, 0.036, abs(rp.x))) * (1.0 - smoothstep(0.06, 0.24, abs(rp.y)));
  float starCore = (1.0 - smoothstep(0.0, 0.19, r)) * 0.58;
  float reticle = clamp(max(crossX, crossY) * 0.84 + starCore, 0.0, 1.0);

  // 부드러운 외곽 오라 채움
  float softFill = (1.0 - smoothstep(0.18, 0.96, r)) * 0.15 * pulse;

  vec3 warmCream = vec3(1.0, 0.96, 0.78);
  vec3 col = mix(uAccentColor, warmCream, clamp(reticle * 0.62 + outerRing * 0.34, 0.0, 1.0));
  float alpha = clamp((wave1 + wave2) * 0.74 + outerRing * 0.92 + innerRing + reticle * 0.84 + softFill, 0.0, 0.92) * uOpacity;
  if (alpha < 0.008) discard;
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const LANDING_PREVIEW_BEAM_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uOpacity;
uniform vec3 uAccentColor;
in vec2 vUv;
in vec3 vNormalView;
in vec3 vViewDir;
out vec4 fragColor;

void main() {
  if (uOpacity <= 0.004) discard;
  float h = clamp(vUv.y, 0.0, 1.0);
  float vFade = smoothstep(0.0, 0.08, h) * pow(1.0 - h, 1.75);
  float ang = vUv.x * 6.2831853;
  float stream = 0.55 + 0.45 * sin(h * 11.0 + uTime * 5.2 + sin(ang * 3.0) * 0.5);
  float ndv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
  float edge = pow(clamp(ndv, 0.0, 1.0), 1.15);

  vec3 warmCream = vec3(1.0, 0.95, 0.75);
  vec3 col = mix(uAccentColor, warmCream, clamp(0.25 + (1.0 - h) * 0.45, 0.0, 1.0));
  float alpha = vFade * edge * (0.18 + 0.24 * stream) * uOpacity;
  if (alpha < 0.006) discard;
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const ATTENTION_FIREFLY_VERTEX = /* glsl */ `
out vec3 vNormalView;
out vec3 vViewDir;
out vec3 vInstColor;
out float vNearFade;

void main() {
  #ifdef USE_INSTANCING
    mat4 mv = modelViewMatrix * instanceMatrix;
    vec3 centerView = (mv * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    float camDist = length(centerView);
    // 근접 카메라(드로어·아침 점호)에서 렌즈 앞 반딧불이 거대 원판으로 얼굴·풍경을 가리지 않도록
    // 3D 뷰-스페이스 거리 기준 1.4m 미만 완전 컬링, 1.4~3.2m 부드러운 축소·페이드
    float nearFade = smoothstep(1.4, 3.2, camDist);
    float nearScale = nearFade * mix(0.58, 1.0, smoothstep(2.2, 5.5, camDist));
    vec4 mvPos = mv * vec4(position * nearScale, 1.0);
    vNormalView = normalize(mat3(mv) * normal);
  #else
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    float camDist = length(mvPos.xyz);
    float nearFade = smoothstep(1.4, 3.2, camDist);
    vNormalView = normalize(normalMatrix * normal);
  #endif
  vNearFade = nearFade;
  #ifdef USE_INSTANCING_COLOR
    vInstColor = instanceColor;
  #else
    vInstColor = vec3(0.98, 0.75, 0.14);
  #endif
  vViewDir = normalize(-mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
}
`;

const ATTENTION_FIREFLY_FRAGMENT = /* glsl */ `
uniform float uNight;
in vec3 vNormalView;
in vec3 vViewDir;
in vec3 vInstColor;
in float vNearFade;
out vec4 fragColor;

void main() {
  if (vNearFade <= 0.004) discard;
  float ndv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
  float coreSoft = pow(clamp(ndv, 0.0, 1.0), 0.92);
  vec3 dayCol = mix(vInstColor * 0.92, vec3(1.0, 0.93, 0.68), coreSoft * 0.24);
  vec3 nightCol = mix(vInstColor, vec3(1.0, 0.96, 0.78), coreSoft * 0.34);
  vec3 col = mix(dayCol, nightCol, uNight);
  float alpha = clamp(vNearFade * (0.28 + coreSoft * 0.72) * mix(0.80, 0.88, uNight), 0.0, 0.88);
  if (alpha < 0.006) discard;
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const MEMORY_FIREFLY_VERTEX = /* glsl */ `
in float aFade;
out vec3 vNormalView;
out vec3 vViewDir;
out vec3 vInstColor;
out float vFade;

void main() {
  #ifdef USE_INSTANCING
    mat4 mv = modelViewMatrix * instanceMatrix;
    vec3 centerView = (mv * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    float camDist = length(centerView);
    float nearFade = smoothstep(1.4, 3.2, camDist);
    float nearScale = nearFade * mix(0.58, 1.0, smoothstep(2.2, 5.5, camDist));
    vec4 mvPos = mv * vec4(position * nearScale, 1.0);
    vNormalView = normalize(mat3(mv) * normal);
  #else
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    float camDist = length(mvPos.xyz);
    float nearFade = smoothstep(1.4, 3.2, camDist);
    vNormalView = normalize(normalMatrix * normal);
  #endif
  vFade = aFade * nearFade;
  #ifdef USE_INSTANCING_COLOR
    vInstColor = instanceColor;
  #else
    vInstColor = vec3(0.37, 0.92, 0.83);
  #endif
  vViewDir = normalize(-mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
}
`;

const MEMORY_FIREFLY_FRAGMENT = /* glsl */ `
uniform float uNight;
in vec3 vNormalView;
in vec3 vViewDir;
in vec3 vInstColor;
in float vFade;
out vec4 fragColor;

void main() {
  if (vFade <= 0.004) discard;
  float ndv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
  float coreSoft = pow(clamp(ndv, 0.0, 1.0), 0.85);
  vec3 dayTint = mix(vec3(0.08, 0.62, 0.56), vInstColor, 0.72);
  vec3 nightTint = mix(vInstColor, vec3(0.84, 0.99, 0.96), coreSoft * 0.28);
  vec3 col = mix(dayTint, nightTint, uNight);
  col = min(col, vec3(0.86, 0.98, 0.95));
  float alpha = clamp(vFade * (0.42 + coreSoft * 0.58) * mix(0.68, 0.78, uNight), 0.0, 0.80);
  if (alpha < 0.006) discard;
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const MEMORY_BOOKMARK_VERTEX = /* glsl */ `
in float aFade;
out vec2 vUv;
out vec3 vInstColor;
out float vFade;

void main() {
  vUv = uv;
  #ifdef USE_INSTANCING
    mat4 mv = modelViewMatrix * instanceMatrix;
    vec3 centerView = (mv * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    float nearFade = smoothstep(1.4, 3.2, length(centerView));
    vec4 mvPos = mv * vec4(position * nearFade, 1.0);
  #else
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    float nearFade = smoothstep(1.4, 3.2, length(mvPos.xyz));
  #endif
  vFade = aFade * nearFade;
  #ifdef USE_INSTANCING_COLOR
    vInstColor = instanceColor;
  #else
    vInstColor = vec3(0.40, 0.91, 0.97);
  #endif
  gl_Position = projectionMatrix * mvPos;
}
`;

const MEMORY_BOOKMARK_FRAGMENT = /* glsl */ `
uniform float uNight;
in vec2 vUv;
in vec3 vInstColor;
in float vFade;
out vec4 fragColor;

void main() {
  if (vFade <= 0.004) discard;
  // 작은 반투명 책갈피 리본 실루엣 (상단 미세한 테이퍼 + 하단 V자 책갈피 홈)
  float dx = abs(vUv.x - 0.5) * 2.0;
  float halfW = mix(0.82, 0.92, smoothstep(0.15, 0.85, vUv.y));
  if (dx > halfW) discard;
  if (vUv.y < 0.24) {
    float notch = (0.24 - vUv.y) / 0.24 * 0.72;
    if (dx < notch) discard;
  }

  float edgeSoft = 1.0 - smoothstep(halfW - 0.18, halfW, dx);
  float topBottomSoft = smoothstep(0.0, 0.12, vUv.y) * (1.0 - smoothstep(0.88, 1.0, vUv.y));
  float spineGlow = (1.0 - smoothstep(0.0, 0.22, dx)) * 0.26;
  float borderTrim = (1.0 - smoothstep(0.0, 0.16, halfW - dx)) * 0.28;

  vec3 dayBase = mix(vec3(0.09, 0.58, 0.56), vInstColor, 0.68);
  vec3 nightBase = mix(vInstColor, vec3(0.82, 0.99, 0.96), 0.22);
  vec3 col = mix(dayBase, nightBase, uNight);
  col = mix(col, vec3(0.86, 0.99, 0.96), clamp(spineGlow + borderTrim, 0.0, 0.45));

  float alpha = clamp(vFade * edgeSoft * topBottomSoft * mix(0.54, 0.62, uNight), 0.0, 0.64);
  if (alpha < 0.008) discard;
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const MEMORY_WINDOW_GLOW_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uNight;
uniform float uOpacity;
in vec2 vUv;
out vec4 fragColor;

void main() {
  if (uOpacity <= 0.004) discard;
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;

  float breath = 0.92 + 0.08 * sin(uTime * 1.45);
  float softPool = exp(-r * r * 3.4) * (1.0 - smoothstep(0.62, 1.0, r));
  vec3 dayTint = vec3(0.24, 0.80, 0.74);
  vec3 nightTint = vec3(0.40, 0.92, 0.86);
  vec3 col = mix(dayTint, nightTint, uNight);
  float alpha = clamp(softPool * breath * uOpacity * mix(0.18, 0.28, uNight), 0.0, 0.30);
  if (alpha < 0.005) discard;
  fragColor = vec4(col, alpha);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const MAILBOX_MEDALLION_VERTEX = /* glsl */ `
out vec3 vLocalPos;
out vec3 vLocalNormal;
out vec3 vWorldNormal;
out vec3 vNormalView;
out vec3 vViewDir;

void main() {
  vLocalPos = position;
  vLocalNormal = normal;
  #ifdef USE_INSTANCING
    mat4 mv = modelViewMatrix * instanceMatrix;
    vec4 mvPos = mv * vec4(position, 1.0);
    vWorldNormal = normalize(mat3(modelMatrix) * (mat3(instanceMatrix) * normal));
    vNormalView = normalize(mat3(mv) * normal);
  #else
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vNormalView = normalize(normalMatrix * normal);
  #endif
  vViewDir = normalize(-mvPos.xyz);
  gl_Position = projectionMatrix * mvPos;
}
`;

const MAILBOX_MEDALLION_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uNight;
in vec3 vLocalPos;
in vec3 vLocalNormal;
in vec3 vWorldNormal;
in vec3 vNormalView;
in vec3 vViewDir;
out vec4 fragColor;

float sdRoundedBox2D(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

float sdSegment2D(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);
  return length(pa - ba * h);
}

void main() {
  vec3 worldN = normalize(vWorldNormal);
  vec3 viewN = normalize(vNormalView);
  vec3 viewDir = normalize(vViewDir);
  float isFace = step(0.5, abs(vLocalNormal.z));

  vec3 lightDir = normalize(vec3(0.42, 0.78, 0.46));
  vec3 viewLightDir = normalize(vec3(0.32, 0.62, 0.72));
  float breath = 0.95 + 0.05 * sin(uTime * 1.8);

  if (isFace < 0.5) {
    // 원통 측면: 차분한 앤티크 황동 테두리 밴드
    float groove = 0.90 + 0.10 * cos(vLocalPos.z * 64.0);
    float ndl = dot(worldN, lightDir) * 0.5 + 0.5;
    float spec = pow(max(dot(reflect(-viewLightDir, viewN), viewDir), 0.0), 16.0);
    vec3 brassBase = mix(vec3(0.46, 0.29, 0.09), vec3(0.68, 0.46, 0.16), ndl) * groove;
    brassBase += vec3(0.24, 0.18, 0.08) * spec * mix(0.65, 0.40, uNight);
    vec3 nightBrass = mix(brassBase, vec3(0.56, 0.37, 0.14) * breath, 0.42);
    vec3 col = min(mix(brassBase, nightBrass, uNight), vec3(0.84, 0.74, 0.56));
    fragColor = vec4(col, 1.0);
${GLSL3_TONEMAP_AND_COLORSPACE}
    return;
  }

  float faceSign = vLocalNormal.z >= 0.0 ? 1.0 : -1.0;
  vec2 p = vec2(vLocalPos.x * faceSign, vLocalPos.y) / 0.44;
  float r = length(p);
  float ang = atan(p.y, p.x);
  float px = clamp(fwidth(p.x) + fwidth(p.y), 0.008, 0.048);

  // 1) 메달리온 바탕: 따스한 양피지·허니 에나멜 그라데이션 + 미세 린넨 결
  float grain = 0.985 + 0.015 * sin(p.x * 26.0 + p.y * 14.0) * cos(p.y * 22.0 - p.x * 11.0);
  vec3 fieldCenter = mix(vec3(0.68, 0.52, 0.28), vec3(0.64, 0.46, 0.22), uNight);
  vec3 fieldEdge = mix(vec3(0.46, 0.32, 0.14), vec3(0.42, 0.28, 0.11), uNight);
  vec3 col = mix(fieldCenter, fieldEdge, smoothstep(0.14, 0.86, r)) * grain;

  // 2) 외곽 앤티크 황동 베벨 림 & 내측 세공 필리그리 링(8방위 미세 장식점)
  float outerRimMask = smoothstep(0.83 - px, 0.87 + px, r);
  float rimGroove = 1.0 - smoothstep(0.0, 0.022 + px * 0.5, abs(r - 0.835));
  float filigreeRing = 1.0 - smoothstep(0.008, 0.022 + px * 0.6, abs(r - 0.755));
  float beadMask = pow(0.5 + 0.5 * cos(ang * 8.0), 12.0) * (1.0 - smoothstep(0.0, 0.048, abs(r - 0.755)));

  vec3 brassRimCol = mix(vec3(0.52, 0.34, 0.11), vec3(0.76, 0.54, 0.20), smoothstep(0.82, 0.95, r));
  vec3 goldTrimCol = vec3(0.78, 0.59, 0.25);
  col = mix(col, col * 0.62, rimGroove * 0.65);
  col = mix(col, goldTrimCol, clamp(filigreeRing * 0.52 + beadMask * 0.48, 0.0, 0.85));
  col = mix(col, brassRimCol, outerRimMask);

  // 3) 중앙 양각 봉투 실루엣 + 접힘선(상단 V플랩 + 하단 사선 접힘)
  vec2 envCenter = vec2(0.0, -0.005);
  vec2 envHalf = vec2(0.54, 0.365);
  float dEnv = sdRoundedBox2D(p - envCenter, envHalf, 0.055);
  float dEnvShadow = sdRoundedBox2D(p - (envCenter + vec2(0.014, -0.032)), envHalf, 0.06);
  float envShadow = (1.0 - smoothstep(-0.01, 0.085, dEnvShadow)) * smoothstep(-0.01, 0.02, dEnv);
  col *= 1.0 - envShadow * 0.36;

  float envFill = 1.0 - smoothstep(-px * 0.5, px * 0.8, dEnv);
  if (envFill > 0.001) {
    // 상단 삼각 플랩과 하단 본체 사이 미세 명도 대비로 원거리에서도 봉투 형태가 즉시 읽히도록 처리
    float flapY = mix(-0.055, 0.325, clamp(abs(p.x) / 0.51, 0.0, 1.0));
    float isUpperFlap = smoothstep(flapY - px, flapY + px, p.y);
    float paperShade = mix(0.92, 1.04, smoothstep(-0.36, 0.36, p.y));
    vec3 ivoryPaper = mix(vec3(0.86, 0.78, 0.60), vec3(0.82, 0.72, 0.50), uNight) * paperShade;
    ivoryPaper *= mix(0.95, 1.04, isUpperFlap);

    // 봉투 외곽 얇은 세피아 테두리
    float envBorder = 1.0 - smoothstep(0.010, 0.026 + px * 0.7, abs(dEnv));

    // 상단 V자 접힘선 + 바로 위 얇은 종이 접힘 하이라이트
    float dFlapL = sdSegment2D(p, vec2(-0.505, 0.325), vec2(0.0, -0.055));
    float dFlapR = sdSegment2D(p, vec2(0.505, 0.325), vec2(0.0, -0.055));
    float dFlap = min(dFlapL, dFlapR);
    float flapCrease = 1.0 - smoothstep(0.012, 0.028 + px * 0.8, dFlap);

    vec2 pHi = p + vec2(0.0, -0.028);
    float dFlapHi = min(
      sdSegment2D(pHi, vec2(-0.48, 0.325), vec2(0.0, -0.055)),
      sdSegment2D(pHi, vec2(0.48, 0.325), vec2(0.0, -0.055))
    );
    float flapBevelHi = (1.0 - smoothstep(0.008, 0.026 + px * 0.6, dFlapHi)) * (1.0 - flapCrease);

    // 하단 좌·우 대각 접힘선(플랩 아래 영역만 은은하게)
    float dLowL = sdSegment2D(p, vec2(-0.495, -0.335), vec2(-0.145, -0.075));
    float dLowR = sdSegment2D(p, vec2(0.495, -0.335), vec2(0.145, -0.075));
    float lowCrease = (1.0 - smoothstep(0.008, 0.022 + px * 0.6, min(dLowL, dLowR))) * (1.0 - isUpperFlap);

    vec3 sepiaInk = vec3(0.24, 0.14, 0.05);
    vec3 paperHi = vec3(0.94, 0.88, 0.74);
    vec3 envCol = ivoryPaper;
    envCol = mix(envCol, paperHi, flapBevelHi * 0.45);
    envCol = mix(envCol, sepiaInk, clamp(lowCrease * 0.52 + envBorder * 0.68 + flapCrease * 0.88, 0.0, 0.92));
    col = mix(col, envCol, envFill);
  }

  // 4) 중앙 양각 루비-테라코타 밀랍 봉인(Wax Seal) + 금빛 4각 별 문양
  vec2 sealCenter = vec2(0.0, -0.055);
  vec2 sp = p - sealCenter;
  float sr = length(sp);
  float sAng = atan(sp.y, sp.x);
  float scallopR = 0.158 + 0.010 * sin(sAng * 7.0 + 0.35);
  float sealShadow = (1.0 - smoothstep(scallopR - 0.01, scallopR + 0.055, length(sp - vec2(0.012, -0.022))))
    * smoothstep(scallopR - 0.01, scallopR + 0.015, sr);
  col *= 1.0 - sealShadow * 0.38;

  float sealMask = 1.0 - smoothstep(scallopR - px * 0.8, scallopR + px * 0.8, sr);
  if (sealMask > 0.001) {
    float waxDome = clamp(1.0 - (sr / max(scallopR, 0.01)) * 0.55, 0.45, 1.0);
    float rimPress = 1.0 - smoothstep(0.008, 0.024 + px * 0.5, abs(sr - 0.106));
    float waxSpec = exp(-dot(sp - vec2(-0.042, 0.048), sp - vec2(-0.042, 0.048)) * 340.0);

    // 중앙 4각 별빛 각인 문양
    float starH = (1.0 - smoothstep(0.008, 0.024 + px * 0.5, abs(sp.y))) * (1.0 - smoothstep(0.025, 0.072, abs(sp.x)));
    float starV = (1.0 - smoothstep(0.008, 0.024 + px * 0.5, abs(sp.x))) * (1.0 - smoothstep(0.025, 0.072, abs(sp.y)));
    float starDot = 1.0 - smoothstep(0.018, 0.036, sr);
    float emblem = clamp(max(max(starH, starV), starDot), 0.0, 1.0);

    vec3 waxBase = mix(vec3(0.56, 0.12, 0.08), vec3(0.64, 0.16, 0.10), uNight) * waxDome;
    waxBase = mix(waxBase, vec3(0.32, 0.06, 0.04), rimPress * 0.55);
    waxBase += vec3(0.28, 0.12, 0.08) * waxSpec * 0.55;
    waxBase = mix(waxBase, vec3(0.88, 0.70, 0.32), emblem * 0.82);
    col = mix(col, waxBase, sealMask);
  }

  // 5) 부드러운 돔형 3D 음영 + 야간 은은한 유리 등불 온기 (과발광 금지 상한)
  vec3 domedViewN = normalize(viewN + vec3(p.x * faceSign * 0.22, p.y * 0.22, 0.0));
  float keyLight = dot(domedViewN, viewLightDir) * 0.5 + 0.5;
  float skyFill = dot(worldN, lightDir) * 0.5 + 0.5;
  float ndv = abs(dot(domedViewN, viewDir));
  float rimSheen = pow(1.0 - clamp(ndv, 0.0, 1.0), 2.4) * smoothstep(0.45, 0.96, r);

  float dayLight = mix(0.76, 1.08, keyLight * 0.65 + skyFill * 0.35);
  vec3 dayLit = col * dayLight + vec3(0.16, 0.12, 0.06) * rimSheen * 0.55;

  float lanternCore = mix(0.82, 1.02, 1.0 - smoothstep(0.0, 0.92, r));
  vec3 nightLit = col * (0.74 + 0.22 * keyLight) * lanternCore * vec3(1.04, 0.94, 0.80) * breath;
  nightLit += vec3(0.18, 0.12, 0.05) * rimSheen * 0.65;

  vec3 finalCol = mix(dayLit, nightLit, uNight);
  // 과발광·블룸 번짐 차단을 위한 선형 휘도 상한
  finalCol = min(finalCol, vec3(0.86, 0.78, 0.62));
  fragColor = vec4(finalCol, 1.0);
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

const MAILBOX_HALO_VERTEX = /* glsl */ `
out vec2 vUv;

void main() {
  vUv = uv;
  #ifdef USE_INSTANCING
    vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  #else
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  #endif
  gl_Position = projectionMatrix * mvPos;
}
`;

const MAILBOX_HALO_FRAGMENT = /* glsl */ `
uniform float uTime;
uniform float uNight;
in vec2 vUv;
out vec4 fragColor;

void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;

  float breath = 0.92 + 0.08 * sin(uTime * 1.8);
  float mist = pow(clamp(1.0 - r, 0.0, 1.0), 2.6) * breath;
  vec3 warmCol = mix(vec3(0.84, 0.64, 0.30), vec3(0.90, 0.68, 0.32), uNight);
  float alpha = mist * mix(0.07, 0.18, uNight);
  if (alpha < 0.004) discard;
  fragColor = vec4(warmCol, clamp(alpha, 0.0, 0.20));
${GLSL3_TONEMAP_AND_COLORSPACE}
}
`;

interface CourierOrb {
  active: boolean;
  sx: number;
  sy: number;
  sz: number;
  cx: number;
  cy: number;
  cz: number;
  tx: number;
  ty: number;
  tz: number;
  t: number;
  duration: number;
  colorHex: number;
  trailAccum: number;
}

interface TrailBead {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vy: number;
  scale: number;
  life: number;
  maxLife: number;
  colorHex: number;
}

interface SkyRingState {
  readonly x: number;
  y: number;
  readonly z: number;
  readonly yaw: number;
  cooldown: number;
  flashTimer: number;
}

interface JointMissionArchSlot {
  active: boolean;
  sx: number;
  sy: number;
  sz: number;
  cx: number;
  cy: number;
  cz: number;
  tx: number;
  ty: number;
  tz: number;
  age: number;
  duration: number;
  colorHex: number;
  sparkleAccum: number;
}

interface WorkingVillageSlot {
  x: number;
  z: number;
  radius: number;
  accentHex: number;
}

interface FireworkSpark {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  colorHex: number;
  scale: number;
}

interface FireworkShell {
  active: boolean;
  x: number;
  z: number;
  startY: number;
  apexY: number;
  age: number;
  burstSpawned: boolean;
  accentHex: number;
  trailAccum: number;
  readonly sparks: FireworkSpark[];
}

interface ActiveOperationFlag {
  active: boolean;
  id: string;
  x: number;
  z: number;
  hasOrigin: boolean;
  originX: number;
  originZ: number;
  accentHex: number;
}

interface MemoryConsolidationAuraSlot {
  active: boolean;
  commodoreId: string;
  actorId: string;
  commodoreActorId: string;
  fallbackX: number;
  fallbackZ: number;
  age: number;
  duration: number;
  seed: number;
}

export function createLivingWorkflowFx(
  scene: Scene,
  getGroundHeight: (x: number, z: number) => number = () => 0,
): LivingWorkflowFx {
  const root = new Group();
  root.name = "the-world-living-workflow-fx";
  scene.add(root);

  // 1. 승인 대기 은은한 호박빛 등불 후광(지면 풀 + 1.9m 저고도 온기) · 상승 반딧불 입자 · 고도 비례 원거리 항공 비콘
  let currentGraphicsQuality: WorldGraphicsQuality = "auto";
  const lanternHaloGeo = new PlaneGeometry(3.7, 3.7);
  lanternHaloGeo.rotateX(-Math.PI * 0.5);
  const lanternHaloMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: NormalBlending,
    uniforms: {
      uTime: { value: 0 },
      uNight: { value: 0 },
    },
    vertexShader: LANTERN_HALO_GROUND_VERTEX,
    fragmentShader: LANTERN_HALO_GROUND_FRAGMENT,
  });
  const lanternHaloInst = new InstancedMesh(lanternHaloGeo, lanternHaloMat, MAX_PILLARS);
  lanternHaloInst.instanceMatrix.setUsage(DynamicDrawUsage);
  lanternHaloInst.frustumCulled = false;
  lanternHaloInst.count = 0;
  lanternHaloInst.visible = false;
  lanternHaloInst.renderOrder = 5;
  root.add(lanternHaloInst);

  const lanternMistGeo = new CylinderGeometry(0.74, 1.32, 1.92, 22, 1, true);
  lanternMistGeo.translate(0, 0.96, 0);
  const lanternMistMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: NormalBlending,
    uniforms: {
      uTime: { value: 0 },
      uNight: { value: 0 },
    },
    vertexShader: LANTERN_MIST_VERTEX,
    fragmentShader: LANTERN_MIST_FRAGMENT,
  });
  const lanternMistInst = new InstancedMesh(lanternMistGeo, lanternMistMat, MAX_PILLARS);
  lanternMistInst.instanceMatrix.setUsage(DynamicDrawUsage);
  lanternMistInst.frustumCulled = false;
  lanternMistInst.count = 0;
  lanternMistInst.visible = false;
  lanternMistInst.renderOrder = 6;
  root.add(lanternMistInst);

  const attentionFireflyGeo = new SphereGeometry(0.072, 7, 6);
  const attentionFireflyMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    blending: NormalBlending,
    uniforms: {
      uNight: { value: 0 },
    },
    vertexShader: ATTENTION_FIREFLY_VERTEX,
    fragmentShader: ATTENTION_FIREFLY_FRAGMENT,
  });
  const attentionFireflyInst = new InstancedMesh(
    attentionFireflyGeo,
    attentionFireflyMat,
    MAX_ATTENTION_FIREFLIES,
  );
  attentionFireflyInst.instanceMatrix.setUsage(DynamicDrawUsage);
  attentionFireflyInst.frustumCulled = false;
  attentionFireflyInst.count = 0;
  attentionFireflyInst.visible = false;
  attentionFireflyInst.renderOrder = 7;
  root.add(attentionFireflyInst);

  // 원거리 식별용 3D 항공 비콘 (지상에서는 완전 비활성, 비행 고도에 비례해 단면·은은한 등불 링 톤으로 드러남)
  const aerialBeaconGeo = new CylinderGeometry(0.36, 0.78, 11.0, 22, 1, true);
  aerialBeaconGeo.translate(0, 5.5, 0);
  const aerialBeaconMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: FrontSide,
    blending: NormalBlending,
    uniforms: {
      uTime: { value: 0 },
      uNight: { value: 0 },
      uSnow: { value: 0 },
      uAltitudeFade: { value: 0 },
    },
    vertexShader: LANTERN_MIST_VERTEX,
    fragmentShader: AERIAL_BEACON_FRAGMENT,
  });
  const aerialBeaconInst = new InstancedMesh(aerialBeaconGeo, aerialBeaconMat, MAX_PILLARS);
  aerialBeaconInst.instanceMatrix.setUsage(DynamicDrawUsage);
  aerialBeaconInst.frustumCulled = false;
  aerialBeaconInst.count = 0;
  aerialBeaconInst.visible = false;
  aerialBeaconInst.renderOrder = 6;
  root.add(aerialBeaconInst);

  // 2. 별빛 전령 구슬 (본체 + 별꼬리 비즈, 2 InstancedMesh 풀)
  const orbGeo = new SphereGeometry(0.22, 10, 8);
  const orbMat = new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.94,
    blending: AdditiveBlending,
    depthWrite: false,
  });
  const orbInst = new InstancedMesh(orbGeo, orbMat, MAX_COURIERS);
  orbInst.instanceMatrix.setUsage(DynamicDrawUsage);
  orbInst.frustumCulled = false;
  orbInst.count = 0;
  orbInst.visible = false;
  orbInst.renderOrder = 9;
  root.add(orbInst);

  const trailGeo = new SphereGeometry(0.11, 6, 5);
  const trailMat = new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.78,
    blending: AdditiveBlending,
    depthWrite: false,
  });
  const trailInst = new InstancedMesh(trailGeo, trailMat, MAX_TRAIL_BEADS);
  trailInst.instanceMatrix.setUsage(DynamicDrawUsage);
  trailInst.frustumCulled = false;
  trailInst.count = 0;
  trailInst.visible = false;
  trailInst.renderOrder = 8;
  root.add(trailInst);

  // 3. 마을 목표 진행 은은한 별빛 등불 프리즘 (외곽 반투명 셸 + 내부 따뜻한 진행 코어, 2 InstancedMesh 풀)
  const crystalOuterGeo = new OctahedronGeometry(0.28, 0);
  const crystalOuterMat = new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.24,
    blending: NormalBlending,
    depthWrite: false,
  });
  const crystalOuterInst = new InstancedMesh(crystalOuterGeo, crystalOuterMat, MAX_CRYSTALS);
  crystalOuterInst.instanceMatrix.setUsage(DynamicDrawUsage);
  crystalOuterInst.frustumCulled = false;
  crystalOuterInst.count = 0;
  crystalOuterInst.visible = false;
  crystalOuterInst.renderOrder = 7;
  root.add(crystalOuterInst);

  const crystalCoreGeo = new OctahedronGeometry(0.16, 0);
  const crystalCoreMat = new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.52,
    blending: NormalBlending,
    depthWrite: false,
  });
  const crystalCoreInst = new InstancedMesh(crystalCoreGeo, crystalCoreMat, MAX_CRYSTALS);
  crystalCoreInst.instanceMatrix.setUsage(DynamicDrawUsage);
  crystalCoreInst.frustumCulled = false;
  crystalCoreInst.count = 0;
  crystalCoreInst.visible = false;
  crystalCoreInst.renderOrder = 8;
  root.add(crystalCoreInst);

  // 4. 하늘 순찰 반투명 금빛·민트빛 성운 별빛 링 8기 (부드러운 프레넬·가장자리 페이드, 비행 중에만 활성화)
  const skyRingOuterGeo = new TorusGeometry(2.78, 0.115, 12, 40);
  const skyRingOuterMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    blending: NormalBlending,
    side: DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uCorePass: { value: 0 },
      uNight: { value: 0 },
    },
    vertexShader: SKY_RING_VERTEX,
    fragmentShader: SKY_RING_FRAGMENT,
  });
  const skyRingOuterInst = new InstancedMesh(skyRingOuterGeo, skyRingOuterMat, SKY_RING_COUNT);
  skyRingOuterInst.instanceMatrix.setUsage(DynamicDrawUsage);
  skyRingOuterInst.frustumCulled = false;
  skyRingOuterInst.count = SKY_RING_COUNT;
  skyRingOuterInst.visible = false;
  skyRingOuterInst.renderOrder = 9;
  root.add(skyRingOuterInst);

  const skyRingCoreGeo = new TorusGeometry(2.44, 0.048, 8, 36);
  const skyRingCoreMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    blending: NormalBlending,
    side: DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uCorePass: { value: 1 },
      uNight: { value: 0 },
    },
    vertexShader: SKY_RING_VERTEX,
    fragmentShader: SKY_RING_FRAGMENT,
  });
  const skyRingCoreInst = new InstancedMesh(skyRingCoreGeo, skyRingCoreMat, SKY_RING_COUNT);
  skyRingCoreInst.instanceMatrix.setUsage(DynamicDrawUsage);
  skyRingCoreInst.frustumCulled = false;
  skyRingCoreInst.count = SKY_RING_COUNT;
  skyRingCoreInst.visible = false;
  skyRingCoreInst.renderOrder = 10;
  root.add(skyRingCoreInst);

  // 4b. 하늘 순찰 링 룬 & 작업 공방 불꽃 공용 소형 팔면체 (OctahedronGeometry(0.11, 0) 공유)
  const smallOctaGeo = new OctahedronGeometry(0.11, 0);
  const skyRingRuneMat = new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.62,
    blending: NormalBlending,
    depthWrite: false,
  });
  const skyRingRuneInst = new InstancedMesh(smallOctaGeo, skyRingRuneMat, SKY_RING_TOTAL_RUNES);
  skyRingRuneInst.instanceMatrix.setUsage(DynamicDrawUsage);
  skyRingRuneInst.frustumCulled = false;
  skyRingRuneInst.count = SKY_RING_TOTAL_RUNES;
  skyRingRuneInst.visible = false;
  skyRingRuneInst.renderOrder = 10;
  root.add(skyRingRuneInst);

  // 5. 합동 작전 원탁 별빛 곡선 (하늘로 부드럽게 휘며 양 끝이 사라지는 가는 별빛 가닥, 0 할당)
  const archSegGeo = new CylinderGeometry(0.042, 0.042, 1.0, 8, 1, true);
  const archSegFadeArray = new Float32Array(MAX_ARCH_INSTANCES);
  const archSegFadeAttr = new InstancedBufferAttribute(archSegFadeArray, 1);
  archSegFadeAttr.setUsage(DynamicDrawUsage);
  archSegGeo.setAttribute("aSegFade", archSegFadeAttr);
  const archSegMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: NormalBlending,
    uniforms: {
      uNight: { value: 0 },
    },
    vertexShader: STARLIGHT_CURVE_VERTEX,
    fragmentShader: STARLIGHT_CURVE_FRAGMENT,
  });
  const archSegInst = new InstancedMesh(archSegGeo, archSegMat, MAX_ARCH_INSTANCES);
  archSegInst.instanceMatrix.setUsage(DynamicDrawUsage);
  archSegInst.frustumCulled = false;
  archSegInst.count = 0;
  archSegInst.visible = false;
  archSegInst.renderOrder = 8;
  root.add(archSegInst);

  // 5b. 공유 구역 3D 하늘 연결선 (토글 ON 시 지속 표시, OFF 시 visible=false로 Draw Call 0)
  const sharedArcSegGeo = new CylinderGeometry(0.185, 0.185, 1.0, 8, 1, true);
  const sharedArcFadeArray = new Float32Array(MAX_SHARED_ARC_INSTANCES);
  const sharedArcFadeAttr = new InstancedBufferAttribute(sharedArcFadeArray, 1);
  sharedArcFadeAttr.setUsage(DynamicDrawUsage);
  sharedArcSegGeo.setAttribute("aSegFade", sharedArcFadeAttr);
  const sharedArcSegMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: NormalBlending,
    uniforms: {
      uNight: { value: 0 },
    },
    vertexShader: STARLIGHT_CURVE_VERTEX,
    fragmentShader: SHARED_THEATER_ARC_FRAGMENT,
  });
  const sharedArcSegInst = new InstancedMesh(sharedArcSegGeo, sharedArcSegMat, MAX_SHARED_ARC_INSTANCES);
  sharedArcSegInst.instanceMatrix.setUsage(DynamicDrawUsage);
  sharedArcSegInst.frustumCulled = false;
  sharedArcSegInst.count = 0;
  sharedArcSegInst.visible = false;
  sharedArcSegInst.renderOrder = 8;
  root.add(sharedArcSegInst);

  const sharedArcNodeGeo = new TorusGeometry(1.52, 0.11, 8, 28);
  const sharedArcNodeMat = new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.74,
    blending: NormalBlending,
    depthWrite: false,
  });
  const sharedArcNodeInst = new InstancedMesh(sharedArcNodeGeo, sharedArcNodeMat, MAX_SHARED_ARC_NODES);
  sharedArcNodeInst.instanceMatrix.setUsage(DynamicDrawUsage);
  sharedArcNodeInst.frustumCulled = false;
  sharedArcNodeInst.count = 0;
  sharedArcNodeInst.visible = false;
  sharedArcNodeInst.renderOrder = 8;
  root.add(sharedArcNodeInst);

  const sharedArcPearlGeo = new SphereGeometry(0.34, 10, 8);
  const sharedArcPearlMat = new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.86,
    blending: NormalBlending,
    depthWrite: false,
  });
  const sharedArcPearlInst = new InstancedMesh(sharedArcPearlGeo, sharedArcPearlMat, MAX_SHARED_ARC_PEARLS);
  sharedArcPearlInst.instanceMatrix.setUsage(DynamicDrawUsage);
  sharedArcPearlInst.frustumCulled = false;
  sharedArcPearlInst.count = 0;
  sharedArcPearlInst.visible = false;
  sharedArcPearlInst.renderOrder = 9;
  root.add(sharedArcPearlInst);

  interface SharedTheaterArcSlot {
    sx: number;
    sy: number;
    sz: number;
    cx: number;
    cy: number;
    cz: number;
    tx: number;
    ty: number;
    tz: number;
    colorHex: number;
  }
  const sharedArcSlots: SharedTheaterArcSlot[] = Array.from({ length: MAX_SHARED_ARCS }, () => ({
    sx: 0,
    sy: 0,
    sz: 0,
    cx: 0,
    cy: 0,
    cz: 0,
    tx: 0,
    ty: 0,
    tz: 0,
    colorHex: 0x60a5fa,
  }));
  let sharedArcSlotCount = 0;
  let sharedArcFadeAge = 0;

  interface SharedTheaterNodeSlot {
    x: number;
    y: number;
    z: number;
    colorHex: number;
  }
  const sharedNodeSlots: SharedTheaterNodeSlot[] = Array.from({ length: MAX_SHARED_ARC_NODES }, () => ({
    x: 0,
    y: 0,
    z: 0,
    colorHex: 0x60a5fa,
  }));
  let sharedNodeSlotCount = 0;

  // 5c. 활성 합동 캠페인 은은한 별빛 호선·별가루·매듭 노드 (3 InstancedMesh, 0-GC, sharedTheaterArcs와 완전 분리)
  const campaignArcSegGeo = new CylinderGeometry(0.14, 0.14, 1.0, 6, 1, true);
  const campaignArcFadeArray = new Float32Array(MAX_CAMPAIGN_ARC_INSTANCES);
  const campaignArcFadeAttr = new InstancedBufferAttribute(campaignArcFadeArray, 1);
  campaignArcFadeAttr.setUsage(DynamicDrawUsage);
  campaignArcSegGeo.setAttribute("aSegFade", campaignArcFadeAttr);
  const campaignArcSegMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: NormalBlending,
    uniforms: {
      uNight: { value: 0 },
      uSnow: { value: 0 },
    },
    vertexShader: STARLIGHT_CURVE_VERTEX,
    fragmentShader: CAMPAIGN_STARLIGHT_ARC_FRAGMENT,
  });
  const campaignArcSegInst = new InstancedMesh(
    campaignArcSegGeo,
    campaignArcSegMat,
    MAX_CAMPAIGN_ARC_INSTANCES,
  );
  campaignArcSegInst.instanceMatrix.setUsage(DynamicDrawUsage);
  campaignArcSegInst.frustumCulled = false;
  campaignArcSegInst.count = 0;
  campaignArcSegInst.visible = false;
  campaignArcSegInst.renderOrder = 8;
  root.add(campaignArcSegInst);

  const campaignArcNodeGeo = new TorusGeometry(1.05, 0.08, 6, 24);
  const campaignArcNodeMat = new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.66,
    blending: NormalBlending,
    depthWrite: false,
  });
  const campaignArcNodeInst = new InstancedMesh(
    campaignArcNodeGeo,
    campaignArcNodeMat,
    MAX_CAMPAIGN_ARC_NODES,
  );
  campaignArcNodeInst.instanceMatrix.setUsage(DynamicDrawUsage);
  campaignArcNodeInst.frustumCulled = false;
  campaignArcNodeInst.count = 0;
  campaignArcNodeInst.visible = false;
  campaignArcNodeInst.renderOrder = 8;
  root.add(campaignArcNodeInst);

  const campaignArcPearlGeo = new SphereGeometry(0.24, 8, 6);
  const campaignArcPearlMat = new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.74,
    blending: NormalBlending,
    depthWrite: false,
  });
  const campaignArcPearlInst = new InstancedMesh(
    campaignArcPearlGeo,
    campaignArcPearlMat,
    MAX_CAMPAIGN_ARC_PEARLS,
  );
  campaignArcPearlInst.instanceMatrix.setUsage(DynamicDrawUsage);
  campaignArcPearlInst.frustumCulled = false;
  campaignArcPearlInst.count = 0;
  campaignArcPearlInst.visible = false;
  campaignArcPearlInst.renderOrder = 9;
  root.add(campaignArcPearlInst);

  interface CampaignStarlightArcSlot {
    sx: number;
    sy: number;
    sz: number;
    cx: number;
    cy: number;
    cz: number;
    tx: number;
    ty: number;
    tz: number;
    colorHex: number;
    sequential: boolean;
    phaseOffset: number;
  }
  const campaignArcSlots: CampaignStarlightArcSlot[] = Array.from(
    { length: MAX_CAMPAIGN_ARCS },
    () => ({
      sx: 0,
      sy: 0,
      sz: 0,
      cx: 0,
      cy: 0,
      cz: 0,
      tx: 0,
      ty: 0,
      tz: 0,
      colorHex: 0xdbeafe,
      sequential: false,
      phaseOffset: 0,
    }),
  );
  let campaignArcSlotCount = 0;
  let campaignArcFadeAge = 0;

  interface CampaignStarlightNodeSlot {
    x: number;
    y: number;
    z: number;
    colorHex: number;
    hasBottleneck: boolean;
  }
  const campaignNodeSlots: CampaignStarlightNodeSlot[] = Array.from(
    { length: MAX_CAMPAIGN_ARC_NODES },
    () => ({
      x: 0,
      y: 0,
      z: 0,
      colorHex: 0xdbeafe,
      hasBottleneck: false,
    }),
  );
  let campaignNodeSlotCount = 0;

  // 6. 마을 정문 결재/검토 은은한 3D 봉투 메달리온 크레스트 (4 InstancedMesh 풀, 0-GC)
  //    - 메달리온 본체(양면 GLSL3 봉투 접힘선·루비 밀랍 봉인) + 앤티크 황동 베젤 + 상단 결합 피니얼 + 배면 은은한 등불 안개
  const mailboxBodyGeo = new CylinderGeometry(0.44, 0.44, 0.092, 32, 1);
  mailboxBodyGeo.rotateX(Math.PI * 0.5);
  const mailboxBodyMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: false,
    depthWrite: true,
    uniforms: {
      uTime: { value: 0 },
      uNight: { value: 0 },
    },
    vertexShader: MAILBOX_MEDALLION_VERTEX,
    fragmentShader: MAILBOX_MEDALLION_FRAGMENT,
  });
  const mailboxBodyInst = new InstancedMesh(mailboxBodyGeo, mailboxBodyMat, MAX_MAILBOX_CRESTS);
  mailboxBodyInst.instanceMatrix.setUsage(DynamicDrawUsage);
  mailboxBodyInst.frustumCulled = false;
  mailboxBodyInst.count = 0;
  mailboxBodyInst.visible = false;
  root.add(mailboxBodyInst);

  const mailboxBrassMat = new MeshStandardMaterial({
    color: 0xd4a44c,
    roughness: 0.36,
    metalness: 0.54,
    emissive: new Color(0x8a5216),
    emissiveIntensity: 0.12,
  });

  const mailboxRimGeo = new TorusGeometry(0.455, 0.048, 12, 32);
  const mailboxRimInst = new InstancedMesh(mailboxRimGeo, mailboxBrassMat, MAX_MAILBOX_CRESTS);
  mailboxRimInst.instanceMatrix.setUsage(DynamicDrawUsage);
  mailboxRimInst.frustumCulled = false;
  mailboxRimInst.count = 0;
  mailboxRimInst.visible = false;
  root.add(mailboxRimInst);

  const mailboxSealGeo = new OctahedronGeometry(0.098, 1);
  const mailboxSealInst = new InstancedMesh(mailboxSealGeo, mailboxBrassMat, MAX_MAILBOX_CRESTS);
  mailboxSealInst.instanceMatrix.setUsage(DynamicDrawUsage);
  mailboxSealInst.frustumCulled = false;
  mailboxSealInst.count = 0;
  mailboxSealInst.visible = false;
  root.add(mailboxSealInst);

  const mailboxHaloGeo = new PlaneGeometry(1.52, 1.52);
  const mailboxHaloMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: NormalBlending,
    uniforms: {
      uTime: { value: 0 },
      uNight: { value: 0 },
    },
    vertexShader: MAILBOX_HALO_VERTEX,
    fragmentShader: MAILBOX_HALO_FRAGMENT,
  });
  const mailboxHaloInst = new InstancedMesh(mailboxHaloGeo, mailboxHaloMat, MAX_MAILBOX_CRESTS);
  mailboxHaloInst.instanceMatrix.setUsage(DynamicDrawUsage);
  mailboxHaloInst.frustumCulled = false;
  mailboxHaloInst.count = 0;
  mailboxHaloInst.visible = false;
  mailboxHaloInst.renderOrder = 7;
  root.add(mailboxHaloInst);

  // 7. 실시간 작업 공방 은은한 별빛 반딧불 링 + 황금 공방 불꽃 (2 InstancedMesh 풀, 0-GC)
  const workHoloRingGeo = new TorusGeometry(0.92, 0.024, 8, 32);
  const workHoloRingMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    blending: NormalBlending,
    side: DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uNight: { value: 0 },
    },
    vertexShader: WORK_HOLO_VERTEX,
    fragmentShader: WORK_HOLO_FRAGMENT,
  });
  const workHoloRingInst = new InstancedMesh(workHoloRingGeo, workHoloRingMat, MAX_WORKING_VILLAGES);
  workHoloRingInst.instanceMatrix.setUsage(DynamicDrawUsage);
  workHoloRingInst.frustumCulled = false;
  workHoloRingInst.count = 0;
  workHoloRingInst.visible = false;
  workHoloRingInst.renderOrder = 8;
  root.add(workHoloRingInst);

  const workSparkMat = new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.84,
    blending: AdditiveBlending,
    depthWrite: false,
  });
  const workSparkInst = new InstancedMesh(smallOctaGeo, workSparkMat, MAX_WORK_SPARKS);
  workSparkInst.instanceMatrix.setUsage(DynamicDrawUsage);
  workSparkInst.frustumCulled = false;
  workSparkInst.count = 0;
  workSparkInst.visible = false;
  workSparkInst.renderOrder = 9;
  root.add(workSparkInst);

  // 8. 목표 완료 지브리풍 3D 불꽃놀이 (최대 3발 동시 풀링: 상승 유성 + 34발 파스텔/황금 꽃불, 동일 머티리얼 공유)
  const fwRocketGeo = new SphereGeometry(0.20, 8, 6);
  const fwParticleMat = new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.92,
    blending: AdditiveBlending,
    depthWrite: false,
  });
  const fwRocketInst = new InstancedMesh(fwRocketGeo, fwParticleMat, MAX_FIREWORKS);
  fwRocketInst.instanceMatrix.setUsage(DynamicDrawUsage);
  fwRocketInst.frustumCulled = false;
  fwRocketInst.count = 0;
  fwRocketInst.visible = false;
  fwRocketInst.renderOrder = 10;
  root.add(fwRocketInst);

  const fwSparkGeo = new OctahedronGeometry(0.16, 0);
  const fwSparkInst = new InstancedMesh(fwSparkGeo, fwParticleMat, MAX_FW_SPARKS);
  fwSparkInst.instanceMatrix.setUsage(DynamicDrawUsage);
  fwSparkInst.frustumCulled = false;
  fwSparkInst.count = 0;
  fwSparkInst.visible = false;
  fwSparkInst.renderOrder = 10;
  root.add(fwSparkInst);

  // 9. 3D 작전 깃발(웨이포인트) + 바닥 파동 링 + 출동 별빛 궤적 (0-GC)
  const opFlagGroup = new Group();
  opFlagGroup.visible = false;
  const opPoleGeo = new CylinderGeometry(0.055, 0.072, 3.6, 10);
  const opPoleMat = new MeshStandardMaterial({
    color: 0xeab308,
    emissive: 0xb45309,
    emissiveIntensity: 0.28,
    roughness: 0.30,
    metalness: 0.72,
  });
  const opPoleMesh = new Mesh(opPoleGeo, opPoleMat);
  opPoleMesh.position.y = 1.8;
  const opFinialGeo = new OctahedronGeometry(0.24, 0);
  const opFinialMat = new MeshBasicMaterial({
    color: 0xfde047,
    transparent: true,
    opacity: 0.94,
    blending: AdditiveBlending,
    depthWrite: false,
  });
  const opFinialMesh = new Mesh(opFinialGeo, opFinialMat);
  opFinialMesh.position.y = 3.74;
  const opBannerGeo = new PlaneGeometry(1.42, 0.72, 10, 2);
  opBannerGeo.translate(0.71, 0, 0);
  const opBannerMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    side: DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uAccentColor: { value: new Color(0xfbbf24) },
    },
    vertexShader: OP_FLAG_VERTEX,
    fragmentShader: OP_FLAG_FRAGMENT,
  });
  const opBannerMesh = new Mesh(opBannerGeo, opBannerMat);
  opBannerMesh.position.set(0.04, 3.12, 0);
  opFlagGroup.add(opPoleMesh, opFinialMesh, opBannerMesh);
  root.add(opFlagGroup);

  const opRingGeo = new PlaneGeometry(4.4, 4.4);
  opRingGeo.rotateX(-Math.PI * 0.5);
  const opRingMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uAccentColor: { value: new Color(0xfbbf24) },
    },
    vertexShader: OP_RING_VERTEX,
    fragmentShader: OP_RING_FRAGMENT,
  });
  const opFlagRingMesh = new Mesh(opRingGeo, opRingMat);
  opFlagRingMesh.visible = false;
  opFlagRingMesh.renderOrder = 6;
  root.add(opFlagRingMesh);

  const opTrajGeo = new SphereGeometry(0.14, 8, 6);
  const opTrajMat = new MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.88,
    blending: AdditiveBlending,
    depthWrite: false,
  });
  const opTrajInst = new InstancedMesh(opTrajGeo, opTrajMat, OP_TRAJ_COUNT);
  opTrajInst.instanceMatrix.setUsage(DynamicDrawUsage);
  opTrajInst.frustumCulled = false;
  opTrajInst.count = 0;
  opTrajInst.visible = false;
  opTrajInst.renderOrder = 9;
  root.add(opTrajInst);

  // 10. 별빛 비행(`F`) 중 지면/마을 호버 유성 착지 예고 링 + 별빛 낙하 비콘 (0-GC)
  const landingPreviewGroup = new Group();
  landingPreviewGroup.visible = false;
  const landingRingGeo = new PlaneGeometry(6.4, 6.4);
  landingRingGeo.rotateX(-Math.PI * 0.5);
  const landingRingMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uAccentColor: { value: new Color(0xfde047) },
    },
    vertexShader: OP_RING_VERTEX,
    fragmentShader: LANDING_PREVIEW_RING_FRAGMENT,
  });
  const landingRingMesh = new Mesh(landingRingGeo, landingRingMat);
  landingRingMesh.position.y = 0.14;
  landingRingMesh.frustumCulled = false;
  landingRingMesh.renderOrder = 11;

  const landingBeamGeo = new CylinderGeometry(0.16, 0.78, 6.8, 16, 1, true);
  landingBeamGeo.translate(0, 3.4, 0);
  const landingBeamMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uAccentColor: { value: new Color(0xfde047) },
    },
    vertexShader: LANTERN_MIST_VERTEX,
    fragmentShader: LANDING_PREVIEW_BEAM_FRAGMENT,
  });
  const landingBeamMesh = new Mesh(landingBeamGeo, landingBeamMat);
  landingBeamMesh.position.y = 0.12;
  landingBeamMesh.frustumCulled = false;
  landingBeamMesh.renderOrder = 11;

  landingPreviewGroup.add(landingRingMesh, landingBeamMesh);
  root.add(landingPreviewGroup);

  // 11. 함대 기억 서고 은은한 청록 반딧불 책갈피 오라 (길드 회관 창가 + 대상 사령관, 3 InstancedMesh / 0-GC)
  const memoryFireflyGeo = new SphereGeometry(0.068, 7, 6);
  const memoryFireflyFadeArray = new Float32Array(MAX_MEMORY_FIREFLIES);
  const memoryFireflyFadeAttr = new InstancedBufferAttribute(memoryFireflyFadeArray, 1);
  memoryFireflyFadeAttr.setUsage(DynamicDrawUsage);
  memoryFireflyGeo.setAttribute("aFade", memoryFireflyFadeAttr);
  const memoryFireflyMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    blending: NormalBlending,
    uniforms: {
      uNight: { value: 0 },
    },
    vertexShader: MEMORY_FIREFLY_VERTEX,
    fragmentShader: MEMORY_FIREFLY_FRAGMENT,
  });
  const memoryFireflyInst = new InstancedMesh(memoryFireflyGeo, memoryFireflyMat, MAX_MEMORY_FIREFLIES);
  memoryFireflyInst.instanceMatrix.setUsage(DynamicDrawUsage);
  memoryFireflyInst.frustumCulled = false;
  memoryFireflyInst.count = 0;
  memoryFireflyInst.visible = false;
  memoryFireflyInst.renderOrder = 8;
  root.add(memoryFireflyInst);

  const memoryBookmarkGeo = new PlaneGeometry(0.14, 0.28);
  const memoryBookmarkFadeArray = new Float32Array(MAX_MEMORY_BOOKMARKS);
  const memoryBookmarkFadeAttr = new InstancedBufferAttribute(memoryBookmarkFadeArray, 1);
  memoryBookmarkFadeAttr.setUsage(DynamicDrawUsage);
  memoryBookmarkGeo.setAttribute("aFade", memoryBookmarkFadeAttr);
  const memoryBookmarkMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: NormalBlending,
    uniforms: {
      uNight: { value: 0 },
    },
    vertexShader: MEMORY_BOOKMARK_VERTEX,
    fragmentShader: MEMORY_BOOKMARK_FRAGMENT,
  });
  const memoryBookmarkInst = new InstancedMesh(memoryBookmarkGeo, memoryBookmarkMat, MAX_MEMORY_BOOKMARKS);
  memoryBookmarkInst.instanceMatrix.setUsage(DynamicDrawUsage);
  memoryBookmarkInst.frustumCulled = false;
  memoryBookmarkInst.count = 0;
  memoryBookmarkInst.visible = false;
  memoryBookmarkInst.renderOrder = 8;
  root.add(memoryBookmarkInst);

  const memoryWindowGlowGeo = new PlaneGeometry(1.48, 1.48);
  const memoryWindowGlowMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: NormalBlending,
    uniforms: {
      uTime: { value: 0 },
      uNight: { value: 0 },
      uOpacity: { value: 0 },
    },
    vertexShader: LANTERN_HALO_GROUND_VERTEX,
    fragmentShader: MEMORY_WINDOW_GLOW_FRAGMENT,
  });
  const memoryWindowGlowInst = new InstancedMesh(
    memoryWindowGlowGeo,
    memoryWindowGlowMat,
    MEMORY_WINDOW_GLOW_COUNT,
  );
  memoryWindowGlowInst.instanceMatrix.setUsage(DynamicDrawUsage);
  memoryWindowGlowInst.frustumCulled = false;
  memoryWindowGlowInst.count = 0;
  memoryWindowGlowInst.visible = false;
  memoryWindowGlowInst.renderOrder = 7;
  root.add(memoryWindowGlowInst);

  // compileAsync 선컴파일 시 USE_INSTANCING_COLOR 셰이더 변형이 확정되도록 색상 사용 InstancedMesh의 instanceColor 버퍼를 선할당한다.
  const initInstColor = new Color(1, 1, 1);
  const colorDrivenInstMeshes: readonly InstancedMesh[] = [
    attentionFireflyInst,
    orbInst,
    trailInst,
    crystalOuterInst,
    crystalCoreInst,
    skyRingOuterInst,
    skyRingCoreInst,
    skyRingRuneInst,
    archSegInst,
    sharedArcSegInst,
    sharedArcNodeInst,
    sharedArcPearlInst,
    campaignArcSegInst,
    campaignArcNodeInst,
    campaignArcPearlInst,
    workHoloRingInst,
    workSparkInst,
    fwRocketInst,
    fwSparkInst,
    opTrajInst,
    memoryFireflyInst,
    memoryBookmarkInst,
  ];
  for (let i = 0; i < colorDrivenInstMeshes.length; i += 1) {
    const inst = colorDrivenInstMeshes[i]!;
    inst.setColorAt(0, initInstColor);
    if (inst.instanceColor) {
      inst.instanceColor.setUsage(DynamicDrawUsage);
      inst.instanceColor.needsUpdate = true;
    }
  }

  // 모든 동적 FX InstancedMesh에 176m 월드 경계 구체를 부여해 frustumCulled=false 낭비를 제거한다.
  const worldFxBoundSphere = new Sphere(new Vector3(0, 14, 0), 220);
  root.traverse((obj) => {
    if (obj instanceof InstancedMesh) {
      obj.boundingSphere = worldFxBoundSphere;
      obj.frustumCulled = true;
    }
  });

  const landingPreviewState = {
    active: false,
    targetX: 0,
    targetY: 0,
    targetZ: 0,
    currentX: 0,
    currentY: 0,
    currentZ: 0,
    hasExplicitY: false,
    targetScale: 1.0,
    currentScale: 1.0,
    opacity: 0,
    accentHex: 0xfde047,
  };
  const coveredCommodores = new Set<string>();

  const skyRings: SkyRingState[] = Array.from({ length: SKY_RING_COUNT }, (_, idx) => {
    const angle = (idx / SKY_RING_COUNT) * Math.PI * 2;
    const rx = 88.0;
    const rz = 78.0;
    const x = Math.cos(angle) * rx;
    const z = Math.sin(angle) * rz;
    const gy = getGroundHeight(x, z);
    // 성채 T5 지붕(~6.5m)과 링 반경(2.78m) 위로 충분한 여유를 확보하면서 비행 순항 고도(FLIGHT_TARGET_ALT 18m, max 48m) 내 유지
    const y = Math.min(36.0, Math.max(22.0, gy + 18.0 + Math.sin(idx * 1.35) * 1.6));
    const tangentX = -Math.sin(angle) * rx;
    const tangentZ = Math.cos(angle) * rz;
    return {
      x,
      y,
      z,
      yaw: Math.atan2(tangentX, tangentZ),
      cooldown: 0,
      flashTimer: 0,
    };
  });
  let skyRingsVisible = false;
  let skyRingCombo = 0;
  let skyRingComboTimer = 0;

  const jointArches: JointMissionArchSlot[] = Array.from({ length: MAX_JOINT_ARCHES }, () => ({
    active: false,
    sx: 0,
    sy: 0,
    sz: 0,
    cx: 0,
    cy: 0,
    cz: 0,
    tx: 0,
    ty: 0,
    tz: 0,
    age: 0,
    duration: JOINT_ARCH_DURATION_SEC,
    colorHex: 0xfde047,
    sparkleAccum: 0,
  }));

  // 제로-GC 풀링 슬롯 & 스크래치 객체
  const couriers: CourierOrb[] = Array.from({ length: MAX_COURIERS }, () => ({
    active: false,
    sx: 0,
    sy: 0,
    sz: 0,
    cx: 0,
    cy: 0,
    cz: 0,
    tx: 0,
    ty: 0,
    tz: 0,
    t: 0,
    duration: 1,
    colorHex: 0xfde047,
    trailAccum: 0,
  }));

  const trails: TrailBead[] = Array.from({ length: MAX_TRAIL_BEADS }, () => ({
    active: false,
    x: 0,
    y: 0,
    z: 0,
    vy: 0,
    scale: 1,
    life: 0,
    maxLife: 0.4,
    colorHex: 0xfde047,
  }));
  let trailWriteCursor = 0;

  // 워크플로우 변화 감지 캐시 (완료 플래시 & 자동 전령 펄스, 스냅샷 불변 시 0-GC 단축)
  const prevActorSig = new Map<string, string>();
  const prevCompletedByVillage = new Map<string, number>();
  const villageFlashTimer = new Map<string, number>();
  const activeActorIdScratch = new Set<string>();
  const activeVillageIdScratch = new Set<string>();
  let lastVillagesRef: readonly WorldVillageSpec[] | null = null;
  let lastActorsRef: readonly WorldActorSpec[] | null = null;
  const cachedVillageActorKey: string[] = [];
  const cachedVillageProgress01: number[] = [];
  const cachedVillageReviewAlert: boolean[] = [];
  let cachedSkyRingsVillagesRef: readonly WorldVillageSpec[] | null = null;
  let autoPulseTimer = 1.6;
  let initializedSnapshot = false;

  // 공유/캠페인 아크 정적 베지에 세그먼트 사전 계산 버퍼 (프레임당 1,100+ 베지에/쿼터니언/행렬 재계산 및 중복 업로드 제거)
  const sharedSegPx = new Float32Array(MAX_SHARED_ARC_INSTANCES);
  const sharedSegPy = new Float32Array(MAX_SHARED_ARC_INSTANCES);
  const sharedSegPz = new Float32Array(MAX_SHARED_ARC_INSTANCES);
  const sharedSegQx = new Float32Array(MAX_SHARED_ARC_INSTANCES);
  const sharedSegQy = new Float32Array(MAX_SHARED_ARC_INSTANCES);
  const sharedSegQz = new Float32Array(MAX_SHARED_ARC_INSTANCES);
  const sharedSegQw = new Float32Array(MAX_SHARED_ARC_INSTANCES);
  const sharedSegLen = new Float32Array(MAX_SHARED_ARC_INSTANCES);
  const sharedSegUMid = new Float32Array(MAX_SHARED_ARC_INSTANCES);
  const sharedSegArcSin = new Float32Array(MAX_SHARED_ARC_INSTANCES);
  const sharedSegEndFade = new Float32Array(MAX_SHARED_ARC_INSTANCES);
  const sharedSegArcIdx = new Uint16Array(MAX_SHARED_ARC_INSTANCES);
  let sharedSegBakedCount = 0;
  let sharedArcMatricesDirty = true;
  let lastSharedDayWidthBoost = -1;
  let lastSharedFadeIn = -1;
  let lastSharedReducedMotion = false;

  const campSegPx = new Float32Array(MAX_CAMPAIGN_ARC_INSTANCES);
  const campSegPy = new Float32Array(MAX_CAMPAIGN_ARC_INSTANCES);
  const campSegPz = new Float32Array(MAX_CAMPAIGN_ARC_INSTANCES);
  const campSegQx = new Float32Array(MAX_CAMPAIGN_ARC_INSTANCES);
  const campSegQy = new Float32Array(MAX_CAMPAIGN_ARC_INSTANCES);
  const campSegQz = new Float32Array(MAX_CAMPAIGN_ARC_INSTANCES);
  const campSegQw = new Float32Array(MAX_CAMPAIGN_ARC_INSTANCES);
  const campSegLen = new Float32Array(MAX_CAMPAIGN_ARC_INSTANCES);
  const campSegUMid = new Float32Array(MAX_CAMPAIGN_ARC_INSTANCES);
  const campSegArcSin = new Float32Array(MAX_CAMPAIGN_ARC_INSTANCES);
  const campSegEndFade = new Float32Array(MAX_CAMPAIGN_ARC_INSTANCES);
  const campSegArcIdx = new Uint16Array(MAX_CAMPAIGN_ARC_INSTANCES);
  let campSegBakedCount = 0;
  let campArcMatricesDirty = true;
  let lastCampWidthFactor = -1;
  let lastCampFadeIn = -1;
  let lastCampNightLow = false;
  let lastCampReducedMotion = false;

  // pushGroundAttentionFx 호이스팅 상태 (프레임당 0 클로저 할당)
  let attnGroundHaloCount = 0;
  let attnFireflyCount = 0;
  let attnElapsed = 0;
  let attnNightFactor = 0;
  let attnFlightAltitude = 0;
  let attnFirefliesPerSpot = FIREFLIES_PER_VILLAGE;
  let attnHasCamPos = false;
  let attnCamX = 0;
  let attnCamZ = 0;

  function pushGroundAttentionFx(ax: number, az: number, phaseSeed: number, scaleMul: number): void {
    if (attnGroundHaloCount >= MAX_PILLARS) return;
    if (attnHasCamPos) {
      const dx = ax - attnCamX;
      const dz = az - attnCamZ;
      const maxFxDist = attnFlightAltitude > 5.0 ? 96 : 120;
      if (dx * dx + dz * dz > maxFxDist * maxFxDist) return;
    }
    const gy = getGroundHeight(ax, az);
    const breath = 1.0 + Math.sin(attnElapsed * 2.1 + phaseSeed) * 0.055;
    tmpPos.set(ax, gy + 0.08, az);
    tmpQuat.identity();
    tmpScale.set(breath * scaleMul, 1.0, breath * scaleMul);
    tmpMat.compose(tmpPos, tmpQuat, tmpScale);
    lanternHaloInst.setMatrixAt(attnGroundHaloCount, tmpMat);

    tmpPos.set(ax, gy + 0.05, az);
    tmpScale.set(breath * scaleMul, 1.0, breath * scaleMul);
    tmpMat.compose(tmpPos, tmpQuat, tmpScale);
    lanternMistInst.setMatrixAt(attnGroundHaloCount, tmpMat);
    attnGroundHaloCount += 1;

    for (let f = 0; f < attnFirefliesPerSpot && attnFireflyCount < MAX_ATTENTION_FIREFLIES; f += 1) {
      const speed = 0.16 + (f % 3) * 0.042;
      const life = ((attnElapsed * speed + f / attnFirefliesPerSpot + phaseSeed * 0.19) % 1 + 1) % 1;
      const ang = phaseSeed * 1.7 + f * 2.39996 + attnElapsed * (0.28 + (f % 2) * 0.12);
      const radius = (0.58 + (f % 4) * 0.28 + Math.sin(life * Math.PI * 2 + f) * 0.14) * scaleMul;
      const fx = ax + Math.cos(ang) * radius;
      const fz = az + Math.sin(ang) * radius;
      const fy = gy + 0.28 + life * 2.85 + Math.sin(attnElapsed * 1.9 + f * 1.3) * 0.10;
      const twinkle = 0.70 + 0.30 * Math.sin(attnElapsed * 3.8 + f * 2.1 + phaseSeed);
      const env = Math.sin(life * Math.PI);
      const fScale = Math.max(0.008, env * twinkle * (0.78 + attnNightFactor * 0.28));

      tmpPos.set(fx, fy, fz);
      tmpQuat.identity();
      tmpScale.setScalar(fScale);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      attentionFireflyInst.setMatrixAt(attnFireflyCount, tmpMat);

      tmpColor.setHex(f % 3 === 0 ? 0xf59e0b : f % 3 === 1 ? 0xfbbf24 : 0xfde68a);
      tmpColor.multiplyScalar(0.86 + attnNightFactor * 0.12);
      attentionFireflyInst.setColorAt(attnFireflyCount, tmpColor);
      attnFireflyCount += 1;
    }
  }

  const tmpMat = new Matrix4();
  const tmpPos = new Vector3();
  const tmpOffset = new Vector3();
  const tmpScale = new Vector3();
  const tmpEuler = new Euler();
  const tmpQuat = new Quaternion();
  const tmpDir = new Vector3();
  const tmpUp = new Vector3(0, 1, 0);
  const tmpPrev = new Vector3();
  const tmpNext = new Vector3();
  const tmpColor = new Color();
  const tmpColorA = new Color();
  const tmpColorB = new Color();

  const workingVillages: WorkingVillageSlot[] = Array.from({ length: MAX_WORKING_VILLAGES }, () => ({
    x: 0,
    z: 0,
    radius: 5.5,
    accentHex: 0xfbbf24,
  }));
  let workingVillageCount = 0;

  const memoryAuras: MemoryConsolidationAuraSlot[] = Array.from({ length: MAX_MEMORY_AURAS }, (_, idx) => ({
    active: false,
    commodoreId: "",
    actorId: "",
    commodoreActorId: "",
    fallbackX: PLAZA_LAYOUT.guildHall.x,
    fallbackZ: PLAZA_LAYOUT.guildHall.z + 2.2,
    age: 0,
    duration: MEMORY_AURA_DEFAULT_DURATION_SEC,
    seed: idx * 1.91 + 0.37,
  }));
  let memoryAuraSeedCounter = 1;

  const fireworks: FireworkShell[] = Array.from({ length: MAX_FIREWORKS }, () => ({
    active: false,
    x: 0,
    z: 0,
    startY: 0,
    apexY: 16,
    age: 0,
    burstSpawned: false,
    accentHex: 0xfbbf24,
    trailAccum: 0,
    sparks: Array.from({ length: FW_SPARKS_PER_SHELL }, () => ({
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      colorHex: 0xfde047,
      scale: 1,
    })),
  }));

  const activeOpFlag: ActiveOperationFlag = {
    active: false,
    id: "",
    x: 0,
    z: 0,
    hasOrigin: false,
    originX: 0,
    originZ: 0,
    accentHex: 0xfbbf24,
  };

  function setSkyRingsVisible(visible: boolean): void {
    if (skyRingsVisible === visible) return;
    skyRingsVisible = visible;
    if (!visible) {
      skyRingCombo = 0;
      skyRingComboTimer = 0;
      skyRingOuterInst.visible = false;
      skyRingCoreInst.visible = false;
      skyRingRuneInst.visible = false;
    }
  }

  function resetSkyRingCombo(): void {
    skyRingCombo = 0;
    skyRingComboTimer = 0;
  }

  function getNearestReadySkyRing(
    px: number,
    py: number,
    pz: number,
    out: SkyRingPositionOut,
  ): boolean {
    if (!skyRingsVisible) return false;
    let bestIdx = -1;
    let bestDistSq = Infinity;
    for (let i = 0; i < SKY_RING_COUNT; i += 1) {
      const ring = skyRings[i]!;
      if (ring.cooldown > 0) continue;
      const dx = ring.x - px;
      const dy = ring.y - py;
      const dz = ring.z - pz;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) return false;
    const best = skyRings[bestIdx]!;
    out.x = best.x;
    out.y = best.y;
    out.z = best.z;
    out.distM = Math.sqrt(bestDistSq);
    out.deltaY = best.y - py;
    return true;
  }

  function checkSkyRingPass(
    px: number,
    py: number,
    pz: number,
    isFlying: boolean,
  ): SkyRingPassResult | null {
    if (!skyRingsVisible || !isFlying) return null;
    for (let i = 0; i < SKY_RING_COUNT; i += 1) {
      const ring = skyRings[i]!;
      if (ring.cooldown > 0) continue;
      const dx = px - ring.x;
      const dy = (py - ring.y) * 1.05;
      const dz = pz - ring.z;
      if (dx * dx + dy * dy + dz * dz <= 3.85 * 3.85) {
        ring.cooldown = SKY_RING_COOLDOWN_SEC;
        ring.flashTimer = 0.9;
        skyRingCombo = Math.min(8, skyRingCombo + 1);
        skyRingComboTimer = SKY_RING_COMBO_WINDOW_SEC;
        // 링 둘레로 황금 별빛 버스트 방출
        const rightX = Math.cos(ring.yaw);
        const rightZ = -Math.sin(ring.yaw);
        for (let b = 0; b < 12; b += 1) {
          const ang = (b / 12) * Math.PI * 2;
          const rCos = Math.cos(ang) * 2.75;
          const rSin = Math.sin(ang) * 2.75;
          pushTrailBead(
            ring.x + rightX * rCos,
            ring.y + rSin,
            ring.z + rightZ * rCos,
            b % 2 === 0 ? 0xfbbf24 : 0xfef3c7,
            1.35,
          );
        }
        return {
          ringIndex: i,
          combo: skyRingCombo,
          comboCount: skyRingCombo,
          boostTrigger: true,
        };
      }
    }
    return null;
  }

  function syncWorkingVillages(villages: readonly WorkingVillageFxInput[]): void {
    const count = Math.min(MAX_WORKING_VILLAGES, villages.length);
    workingVillageCount = count;
    for (let i = 0; i < count; i += 1) {
      const src = villages[i]!;
      const dst = workingVillages[i]!;
      dst.x = src.x;
      dst.z = src.z;
      dst.radius = src.radius;
      dst.accentHex = src.accentHex;
    }
    if (count === 0) {
      workHoloRingInst.visible = false;
      workSparkInst.visible = false;
    }
  }

  const FW_PALETTE = [0xfde047, 0xf9a8d4, 0x7dd3fc, 0xfffbeb, 0xfdba74] as const;

  function triggerVillageFirework(x: number, z: number, accentHex = 0xfbbf24): void {
    let slot: FireworkShell | null = null;
    for (let i = 0; i < MAX_FIREWORKS; i += 1) {
      if (!fireworks[i]!.active) {
        slot = fireworks[i]!;
        break;
      }
    }
    if (!slot) {
      let oldest = fireworks[0]!;
      for (let i = 1; i < MAX_FIREWORKS; i += 1) {
        if (fireworks[i]!.age > oldest.age) oldest = fireworks[i]!;
      }
      slot = oldest;
    }

    const gy = getGroundHeight(x, z);
    slot.active = true;
    slot.x = x;
    slot.z = z;
    slot.startY = gy + 1.6;
    slot.apexY = gy + 16.0;
    slot.age = 0;
    slot.burstSpawned = false;
    slot.accentHex = accentHex;
    slot.trailAccum = 0;

    // 34개 파스텔·황금 별빛 꽃불 방향을 황금각 피보나치 구면으로 사전 초기화 (0-GC)
    const goldenAngle = 2.39996323;
    for (let s = 0; s < FW_SPARKS_PER_SHELL; s += 1) {
      const sp = slot.sparks[s]!;
      const u = 1 - ((s + 0.5) / FW_SPARKS_PER_SHELL) * 2;
      const rPlane = Math.sqrt(Math.max(0, 1 - u * u));
      const theta = goldenAngle * s + (Math.random() - 0.5) * 0.22;
      const speed = 4.6 + (s % 5) * 0.58 + Math.random() * 0.9;
      sp.x = x;
      sp.y = slot.apexY;
      sp.z = z;
      sp.vx = Math.cos(theta) * rPlane * speed;
      sp.vy = u * speed + 1.15;
      sp.vz = Math.sin(theta) * rPlane * speed;
      sp.colorHex = s % 3 === 0 ? accentHex : FW_PALETTE[s % FW_PALETTE.length]!;
      sp.scale = 0.85 + (s % 4) * 0.16;
    }
  }

  function triggerMemoryConsolidationAura(input: MemoryConsolidationAuraFxInput): void {
    const commodoreId = input.commodoreId.trim();
    if (!commodoreId) return;
    const actorId = input.actorId?.trim() || `commodore:${commodoreId}`;
    const rawDuration = input.durationSec ?? MEMORY_AURA_DEFAULT_DURATION_SEC;
    const duration = Number.isFinite(rawDuration) ? Math.max(2.2, Math.min(14.0, rawDuration)) : MEMORY_AURA_DEFAULT_DURATION_SEC;

    let slot: MemoryConsolidationAuraSlot | null = null;
    for (let i = 0; i < MAX_MEMORY_AURAS; i += 1) {
      const cand = memoryAuras[i]!;
      if (cand.active && cand.commodoreId === commodoreId) {
        slot = cand;
        break;
      }
    }
    if (!slot) {
      for (let i = 0; i < MAX_MEMORY_AURAS; i += 1) {
        if (!memoryAuras[i]!.active) {
          slot = memoryAuras[i]!;
          break;
        }
      }
    }
    if (!slot) {
      let oldest = memoryAuras[0]!;
      let oldestRatio = oldest.duration > 0 ? oldest.age / oldest.duration : 1;
      for (let i = 1; i < MAX_MEMORY_AURAS; i += 1) {
        const cand = memoryAuras[i]!;
        const ratio = cand.duration > 0 ? cand.age / cand.duration : 1;
        if (ratio > oldestRatio) {
          oldest = cand;
          oldestRatio = ratio;
        }
      }
      slot = oldest;
    }

    const wasSameActive = slot.active && slot.commodoreId === commodoreId;
    slot.active = true;
    slot.commodoreId = commodoreId;
    slot.actorId = actorId;
    slot.commodoreActorId = `commodore:${commodoreId}`;
    slot.fallbackX = input.fallbackX;
    slot.fallbackZ = input.fallbackZ;
    slot.duration = duration;
    // 동일 사령관 재호출 시 갑작스러운 끊김 없이 유지 구간으로 부드럽게 연장
    slot.age = wasSameActive ? Math.min(slot.age, MEMORY_AURA_FADE_IN_SEC) : 0;
    if (!wasSameActive) {
      memoryAuraSeedCounter += 1;
      slot.seed = (memoryAuraSeedCounter * 1.6180339) % 100;
    }
  }

  function getActiveMemoryAuraCount(): number {
    let count = 0;
    for (let i = 0; i < MAX_MEMORY_AURAS; i += 1) {
      if (memoryAuras[i]!.active) count += 1;
    }
    return count;
  }

  function setOperationFlag(flag: OperationFlagFxInput | null): void {
    if (!flag) {
      activeOpFlag.active = false;
      opFlagGroup.visible = false;
      opFlagRingMesh.visible = false;
      opTrajInst.visible = false;
      return;
    }
    activeOpFlag.active = true;
    activeOpFlag.id = flag.id;
    activeOpFlag.x = flag.x;
    activeOpFlag.z = flag.z;
    activeOpFlag.hasOrigin = flag.originX !== undefined && flag.originZ !== undefined;
    activeOpFlag.originX = flag.originX ?? flag.x;
    activeOpFlag.originZ = flag.originZ ?? flag.z;
    activeOpFlag.accentHex = flag.accentHex ?? 0xfbbf24;
    (opBannerMat.uniforms["uAccentColor"]!.value as Color).setHex(activeOpFlag.accentHex);
    (opRingMat.uniforms["uAccentColor"]!.value as Color).setHex(activeOpFlag.accentHex);
  }

  function setLandingPreview(position: LandingPreviewInput | null): void {
    if (!position) {
      landingPreviewState.active = false;
      return;
    }
    const nextY = position.y !== undefined ? position.y : getGroundHeight(position.x, position.z);
    const nextScale = position.scale !== undefined ? Math.max(0.45, Math.min(2.2, position.scale)) : 1.0;
    const nextAccent = position.accentHex ?? 0xfde047;
    const wasHidden = landingPreviewState.opacity <= 0.01;

    landingPreviewState.active = true;
    landingPreviewState.targetX = position.x;
    landingPreviewState.targetY = nextY;
    landingPreviewState.targetZ = position.z;
    landingPreviewState.hasExplicitY = position.y !== undefined;
    landingPreviewState.targetScale = nextScale;

    if (wasHidden) {
      landingPreviewState.currentX = position.x;
      landingPreviewState.currentY = nextY;
      landingPreviewState.currentZ = position.z;
      landingPreviewState.currentScale = nextScale;
    }
    if (landingPreviewState.accentHex !== nextAccent) {
      landingPreviewState.accentHex = nextAccent;
      (landingRingMat.uniforms["uAccentColor"]!.value as Color).setHex(nextAccent);
      (landingBeamMat.uniforms["uAccentColor"]!.value as Color).setHex(nextAccent);
    }
  }

  function spawnJointMissionArch(
    fromX: number,
    fromZ: number,
    toX: number,
    toZ: number,
    colorHex = 0xfde047,
  ): void {
    const dist = Math.hypot(toX - fromX, toZ - fromZ);
    if (dist < 1.2) return;

    let slot: JointMissionArchSlot | null = null;
    for (let i = 0; i < MAX_JOINT_ARCHES; i += 1) {
      if (!jointArches[i]!.active) {
        slot = jointArches[i]!;
        break;
      }
    }
    if (!slot) {
      let oldest = jointArches[0]!;
      for (let i = 1; i < MAX_JOINT_ARCHES; i += 1) {
        if (jointArches[i]!.age > oldest.age) oldest = jointArches[i]!;
      }
      slot = oldest;
    }

    const sy = getGroundHeight(fromX, fromZ) + 4.35;
    const ty = getGroundHeight(toX, toZ) + 4.35;
    const apexLift = Math.max(13.5, Math.min(26.0, dist * 0.42));

    slot.active = true;
    slot.sx = fromX;
    slot.sy = sy;
    slot.sz = fromZ;
    slot.tx = toX;
    slot.ty = ty;
    slot.tz = toZ;
    slot.cx = (fromX + toX) * 0.5;
    slot.cy = Math.max(sy, ty) + apexLift;
    slot.cz = (fromZ + toZ) * 0.5;
    slot.age = 0;
    slot.duration = JOINT_ARCH_DURATION_SEC;
    slot.colorHex = colorHex;
    slot.sparkleAccum = 0;

    for (let k = 0; k < 3; k += 1) {
      pushTrailBead(fromX, sy + k * 0.22, fromZ, colorHex, 0.58);
    }
  }

  function setSharedTheaterArcs(
    arcs: readonly SharedTheaterArcInput[],
    nodes?: readonly SharedTheaterNodeInput[],
  ): void {
    let writeArc = 0;
    for (let i = 0; i < arcs.length && writeArc < MAX_SHARED_ARCS; i += 1) {
      const item = arcs[i]!;
      const dist = Math.hypot(item.toX - item.fromX, item.toZ - item.fromZ);
      if (dist < 1.0) continue;
      const sy = getGroundHeight(item.fromX, item.fromZ) + 4.35;
      const ty = getGroundHeight(item.toX, item.toZ) + 4.35;
      const apexLift = Math.max(12.0, Math.min(27.0, dist * 0.34));
      const slot = sharedArcSlots[writeArc]!;
      slot.sx = item.fromX;
      slot.sy = sy;
      slot.sz = item.fromZ;
      slot.tx = item.toX;
      slot.ty = ty;
      slot.tz = item.toZ;
      slot.cx = (item.fromX + item.toX) * 0.5;
      slot.cy = Math.max(sy, ty) + apexLift;
      slot.cz = (item.fromZ + item.toZ) * 0.5;
      slot.colorHex = item.colorHex ?? 0x60a5fa;
      writeArc += 1;
    }
    const wasEmpty = sharedArcSlotCount === 0;
    sharedArcSlotCount = writeArc;
    sharedSegBakedCount = 0;
    sharedArcMatricesDirty = true;
    lastSharedDayWidthBoost = -1;
    lastSharedFadeIn = -1;
    if (writeArc === 0) {
      sharedArcFadeAge = 0;
      sharedArcSegInst.count = 0;
      sharedArcSegInst.visible = false;
      sharedNodeSlotCount = 0;
      sharedArcNodeInst.count = 0;
      sharedArcNodeInst.visible = false;
      sharedArcPearlInst.count = 0;
      sharedArcPearlInst.visible = false;
      return;
    }
    if (wasEmpty) {
      sharedArcFadeAge = 0;
    }
    for (let ai = 0; ai < writeArc; ai += 1) {
      const arc = sharedArcSlots[ai]!;
      for (let s = 0; s < SHARED_ARC_SEGMENTS && sharedSegBakedCount < MAX_SHARED_ARC_INSTANCES; s += 1) {
        const u0 = s / SHARED_ARC_SEGMENTS;
        const u1 = (s + 1) / SHARED_ARC_SEGMENTS;
        const inv0 = 1 - u0;
        const inv1 = 1 - u1;
        tmpPrev.set(
          inv0 * inv0 * arc.sx + 2 * inv0 * u0 * arc.cx + u0 * u0 * arc.tx,
          inv0 * inv0 * arc.sy + 2 * inv0 * u0 * arc.cy + u0 * u0 * arc.ty,
          inv0 * inv0 * arc.sz + 2 * inv0 * u0 * arc.cz + u0 * u0 * arc.tz,
        );
        tmpNext.set(
          inv1 * inv1 * arc.sx + 2 * inv1 * u1 * arc.cx + u1 * u1 * arc.tx,
          inv1 * inv1 * arc.sy + 2 * inv1 * u1 * arc.cy + u1 * u1 * arc.ty,
          inv1 * inv1 * arc.sz + 2 * inv1 * u1 * arc.cz + u1 * u1 * arc.tz,
        );
        tmpDir.subVectors(tmpNext, tmpPrev);
        const segLen = tmpDir.length();
        if (segLen < 1e-4) continue;
        tmpDir.multiplyScalar(1 / segLen);
        tmpPos.addVectors(tmpPrev, tmpNext).multiplyScalar(0.5);
        tmpQuat.setFromUnitVectors(tmpUp, tmpDir);
        const uMid = (u0 + u1) * 0.5;
        const arcSin = Math.sin(uMid * Math.PI);
        const idx = sharedSegBakedCount;
        sharedSegPx[idx] = tmpPos.x;
        sharedSegPy[idx] = tmpPos.y;
        sharedSegPz[idx] = tmpPos.z;
        sharedSegQx[idx] = tmpQuat.x;
        sharedSegQy[idx] = tmpQuat.y;
        sharedSegQz[idx] = tmpQuat.z;
        sharedSegQw[idx] = tmpQuat.w;
        sharedSegLen[idx] = segLen;
        sharedSegUMid[idx] = uMid;
        sharedSegArcSin[idx] = arcSin;
        sharedSegEndFade[idx] = Math.pow(Math.max(0, arcSin), 0.78);
        sharedSegArcIdx[idx] = ai;
        sharedSegBakedCount += 1;
      }
    }

    let writeNode = 0;
    if (nodes && nodes.length > 0) {
      for (let i = 0; i < nodes.length && writeNode < MAX_SHARED_ARC_NODES; i += 1) {
        const node = nodes[i]!;
        const slot = sharedNodeSlots[writeNode]!;
        slot.x = node.x;
        slot.y = getGroundHeight(node.x, node.z) + 4.35;
        slot.z = node.z;
        slot.colorHex = node.colorHex ?? 0x60a5fa;
        writeNode += 1;
      }
    }
    sharedNodeSlotCount = writeNode;
  }

  function setCampaignStarlightArcs(
    arcs: readonly WorldCampaignArcInput[],
    nodes?: readonly WorldCampaignArcNode[],
  ): void {
    let writeArc = 0;
    for (let i = 0; i < arcs.length && writeArc < MAX_CAMPAIGN_ARCS; i += 1) {
      const item = arcs[i]!;
      const dist = Math.hypot(item.toX - item.fromX, item.toZ - item.fromZ);
      if (dist < 0.5) continue;
      const sy = getGroundHeight(item.fromX, item.fromZ) + 5.45;
      const ty = getGroundHeight(item.toX, item.toZ) + 5.45;
      const apexLift = Math.max(14.5, Math.min(31.0, dist * 0.38 + 2.5));
      const slot = campaignArcSlots[writeArc]!;
      slot.sx = item.fromX;
      slot.sy = sy;
      slot.sz = item.fromZ;
      slot.tx = item.toX;
      slot.ty = ty;
      slot.tz = item.toZ;
      slot.cx = (item.fromX + item.toX) * 0.5;
      slot.cy = Math.max(sy, ty) + apexLift;
      slot.cz = (item.fromZ + item.toZ) * 0.5;
      slot.colorHex = item.colorHex ?? 0xdbeafe;
      slot.sequential = item.sequential === true;
      slot.phaseOffset = typeof item.phaseOffset === "number" && Number.isFinite(item.phaseOffset)
        ? ((item.phaseOffset % 1) + 1) % 1
        : 0;
      writeArc += 1;
    }

    const wasEmpty = campaignArcSlotCount === 0;
    campaignArcSlotCount = writeArc;
    campSegBakedCount = 0;
    campArcMatricesDirty = true;
    lastCampWidthFactor = -1;
    lastCampFadeIn = -1;
    if (writeArc === 0) {
      campaignArcFadeAge = 0;
      campaignArcSegInst.count = 0;
      campaignArcSegInst.visible = false;
      campaignNodeSlotCount = 0;
      campaignArcNodeInst.count = 0;
      campaignArcNodeInst.visible = false;
      campaignArcPearlInst.count = 0;
      campaignArcPearlInst.visible = false;
      return;
    }
    if (wasEmpty) {
      campaignArcFadeAge = 0;
    }
    for (let ai = 0; ai < writeArc; ai += 1) {
      const arc = campaignArcSlots[ai]!;
      for (let s = 0; s < CAMPAIGN_ARC_SEGMENTS && campSegBakedCount < MAX_CAMPAIGN_ARC_INSTANCES; s += 1) {
        const u0 = s / CAMPAIGN_ARC_SEGMENTS;
        const u1 = (s + 1) / CAMPAIGN_ARC_SEGMENTS;
        const inv0 = 1 - u0;
        const inv1 = 1 - u1;
        tmpPrev.set(
          inv0 * inv0 * arc.sx + 2 * inv0 * u0 * arc.cx + u0 * u0 * arc.tx,
          inv0 * inv0 * arc.sy + 2 * inv0 * u0 * arc.cy + u0 * u0 * arc.ty,
          inv0 * inv0 * arc.sz + 2 * inv0 * u0 * arc.cz + u0 * u0 * arc.tz,
        );
        tmpNext.set(
          inv1 * inv1 * arc.sx + 2 * inv1 * u1 * arc.cx + u1 * u1 * arc.tx,
          inv1 * inv1 * arc.sy + 2 * inv1 * u1 * arc.cy + u1 * u1 * arc.ty,
          inv1 * inv1 * arc.sz + 2 * inv1 * u1 * arc.cz + u1 * u1 * arc.tz,
        );
        tmpDir.subVectors(tmpNext, tmpPrev);
        const segLen = tmpDir.length();
        if (segLen < 1e-4) continue;
        tmpDir.multiplyScalar(1 / segLen);
        tmpPos.addVectors(tmpPrev, tmpNext).multiplyScalar(0.5);
        tmpQuat.setFromUnitVectors(tmpUp, tmpDir);
        const uMid = (u0 + u1) * 0.5;
        const arcSin = Math.sin(uMid * Math.PI);
        const idx = campSegBakedCount;
        campSegPx[idx] = tmpPos.x;
        campSegPy[idx] = tmpPos.y;
        campSegPz[idx] = tmpPos.z;
        campSegQx[idx] = tmpQuat.x;
        campSegQy[idx] = tmpQuat.y;
        campSegQz[idx] = tmpQuat.z;
        campSegQw[idx] = tmpQuat.w;
        campSegLen[idx] = segLen;
        campSegUMid[idx] = uMid;
        campSegArcSin[idx] = arcSin;
        campSegEndFade[idx] = Math.pow(Math.max(0, arcSin), 0.88);
        campSegArcIdx[idx] = ai;
        campSegBakedCount += 1;
      }
    }

    let writeNode = 0;
    if (nodes && nodes.length > 0) {
      for (let i = 0; i < nodes.length && writeNode < MAX_CAMPAIGN_ARC_NODES; i += 1) {
        const node = nodes[i]!;
        const slot = campaignNodeSlots[writeNode]!;
        slot.x = node.x;
        slot.y = getGroundHeight(node.x, node.z) + 5.45;
        slot.z = node.z;
        slot.colorHex = node.colorHex ?? 0xdbeafe;
        slot.hasBottleneck = node.hasBottleneck === true;
        writeNode += 1;
      }
    }
    campaignNodeSlotCount = writeNode;
  }

  function pushTrailBead(x: number, y: number, z: number, colorHex: number, scale = 0.85): void {
    const slot = trails[trailWriteCursor]!;
    trailWriteCursor = (trailWriteCursor + 1) % MAX_TRAIL_BEADS;
    slot.active = true;
    slot.x = x + (Math.random() - 0.5) * 0.08;
    slot.y = y + (Math.random() - 0.5) * 0.08;
    slot.z = z + (Math.random() - 0.5) * 0.08;
    slot.vy = 0.22 + Math.random() * 0.25;
    slot.scale = scale;
    slot.life = 0.42;
    slot.maxLife = 0.42;
    slot.colorHex = colorHex;
  }

  function spawnCourier(from: LivingWorkflowPoint, to: LivingWorkflowPoint, colorHex = 0xfde047): void {
    const dist = Math.hypot(to.x - from.x, to.z - from.z);
    if (dist < 0.6) return;

    let slot: CourierOrb | null = null;
    for (let i = 0; i < MAX_COURIERS; i += 1) {
      if (!couriers[i]!.active) {
        slot = couriers[i]!;
        break;
      }
    }
    if (!slot) {
      // 풀이 가득 차면 가장 오래 진행한 슬롯을 재사용한다.
      let best = couriers[0]!;
      for (let i = 1; i < MAX_COURIERS; i += 1) {
        if (couriers[i]!.t > best.t) best = couriers[i]!;
      }
      slot = best;
    }

    const sy = from.y ?? (getGroundHeight(from.x, from.z) + 1.45);
    const ty = to.y ?? (getGroundHeight(to.x, to.z) + 1.45);
    const arcLift = Math.max(2.6, Math.min(8.5, dist * 0.26));

    slot.active = true;
    slot.sx = from.x;
    slot.sy = sy;
    slot.sz = from.z;
    slot.tx = to.x;
    slot.ty = ty;
    slot.tz = to.z;
    slot.cx = (from.x + to.x) * 0.5;
    slot.cy = Math.max(sy, ty) + arcLift;
    slot.cz = (from.z + to.z) * 0.5;
    slot.t = 0;
    slot.duration = Math.max(0.75, Math.min(1.55, 0.65 + dist * 0.03));
    slot.colorHex = colorHex;
    slot.trailAccum = 0;
  }

  function resolveActorHex(actor: WorldActorSpec): number {
    const rgb = PLUSH_VIVID_TONES[actor.tone];
    tmpColor.setRGB(rgb[0], rgb[1], rgb[2]);
    return tmpColor.getHex();
  }

  function findPeerForCourier(
    actor: WorldActorSpec,
    actors: readonly WorldActorSpec[],
    villages: readonly WorldVillageSpec[],
  ): LivingWorkflowPoint | null {
    if (actor.role === "member") {
      const cmdr = actors.find((a) => a.role === "commander" && a.zoneId === actor.zoneId);
      if (cmdr) return { x: cmdr.homeX, z: cmdr.homeZ };
    }
    if (actor.role === "commander") {
      const comm = actors.find((a) => a.role === "commodore" && a.commodoreId && a.commodoreId === actor.commodoreId);
      if (comm) return { x: comm.homeX, z: comm.homeZ };
      const sub = actors.find((a) => a.role === "member" && a.zoneId === actor.zoneId);
      if (sub) return { x: sub.homeX, z: sub.homeZ };
    }
    if (actor.role === "commodore" && actor.commodoreId) {
      const cmdr = actors.find((a) => a.role === "commander" && a.commodoreId === actor.commodoreId);
      if (cmdr) return { x: cmdr.homeX, z: cmdr.homeZ };
      const village = villages.find((v) => v.commodoreId === actor.commodoreId);
      if (village && village.districts.length > 0) {
        const activeD = village.districts.find((d) => d.activeWorkStep !== null) ?? village.districts[0]!;
        return { x: activeD.x, z: activeD.z };
      }
    }
    return null;
  }

  function update(
    dt: number,
    elapsed: number,
    villages: readonly WorldVillageSpec[],
    actors: readonly WorldActorSpec[],
    context?: LivingWorkflowUpdateContext,
  ): void {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    const nightFactor = Math.max(0, Math.min(1, context?.nightFactor ?? 0));
    const snowFactor = Math.max(0, Math.min(1, context?.snowFactor ?? 0));
    const flightAltitude = Math.max(0, context?.flightAltitude ?? 0);
    const getActorPos = context?.getActorPosition;

    // 비행 고도 비례 항공 비콘 페이드 (지상 0..5m 완전 억제 → 순항 고도 16.5m+에서 은은하게 드러남)
    const altT = Math.max(0, Math.min(1, (flightAltitude - 5.0) / 11.5));
    const aerialFade = altT * altT * (3 - 2 * altT);

    // 1) 승인 대기 은은한 호박빛 등불 후광 + 상승 반딧불 입자 (사령관 부재 시 빈 땅 잔류 방지) & 고도 비례 항공 비콘
    lanternHaloMat.uniforms["uTime"]!.value = elapsed;
    lanternHaloMat.uniforms["uNight"]!.value = nightFactor;
    lanternMistMat.uniforms["uTime"]!.value = elapsed;
    lanternMistMat.uniforms["uNight"]!.value = nightFactor;
    attentionFireflyMat.uniforms["uNight"]!.value = nightFactor;
    aerialBeaconMat.uniforms["uTime"]!.value = elapsed;
    aerialBeaconMat.uniforms["uNight"]!.value = nightFactor;
    aerialBeaconMat.uniforms["uSnow"]!.value = snowFactor;
    aerialBeaconMat.uniforms["uAltitudeFade"]!.value = aerialFade;
    archSegMat.uniforms["uNight"]!.value = nightFactor;

    attnGroundHaloCount = 0;
    attnFireflyCount = 0;
    attnElapsed = elapsed;
    attnNightFactor = nightFactor;
    attnFlightAltitude = flightAltitude;
    attnFirefliesPerSpot = currentGraphicsQuality === "eco" ? 6 : FIREFLIES_PER_VILLAGE;
    if (context?.cameraPos) {
      attnHasCamPos = true;
      attnCamX = context.cameraPos.x;
      attnCamZ = context.cameraPos.z;
    } else {
      attnHasCamPos = false;
    }
    let aerialCount = 0;
    coveredCommodores.clear();

    const villagesChanged = villages !== lastVillagesRef;
    const actorsChanged = actors !== lastActorsRef;
    if (villagesChanged || actorsChanged) {
      cachedVillageActorKey.length = villages.length;
      cachedVillageProgress01.length = villages.length;
      cachedVillageReviewAlert.length = villages.length;
      for (let vi = 0; vi < villages.length; vi += 1) {
        const v = villages[vi]!;
        cachedVillageActorKey[vi] = `commodore:${v.commodoreId}`;
        const totalObj = v.activeObjectiveCount + v.completedObjectiveCount;
        let missionDone = 0;
        let missionTotal = 0;
        let hasReviewAlert = v.needsAttention || v.openAsksCount > 0;
        for (let ai = 0; ai < actors.length; ai += 1) {
          const a = actors[ai]!;
          if (a.commodoreId !== v.commodoreId) continue;
          if (!hasReviewAlert && a.needsAttention) hasReviewAlert = true;
          if (a.missions && a.missions.length > 0) {
            for (let mi = 0; mi < a.missions.length; mi += 1) {
              missionTotal += 1;
              if (a.missions[mi]!.done) missionDone += 1;
            }
          }
        }
        cachedVillageProgress01[vi] = missionTotal > 0
          ? missionDone / missionTotal
          : (totalObj > 0 ? v.completedObjectiveCount / totalObj : 1.0);
        cachedVillageReviewAlert[vi] = hasReviewAlert;
      }
      if (villagesChanged && prevCompletedByVillage.size > 0) {
        activeVillageIdScratch.clear();
        for (let vi = 0; vi < villages.length; vi += 1) {
          activeVillageIdScratch.add(villages[vi]!.commodoreId);
        }
        for (const key of prevCompletedByVillage.keys()) {
          if (!activeVillageIdScratch.has(key)) prevCompletedByVillage.delete(key);
        }
      }
      lastVillagesRef = villages;
      lastActorsRef = actors;
    }

    for (let i = 0; i < villages.length; i += 1) {
      const v = villages[i]!;
      if (!v.needsAttention && v.openAsksCount <= 0) continue;
      coveredCommodores.add(v.commodoreId);

      // 원거리 항공 비콘은 비행 고도 비례로 마을 상공에 은은한 등불 링 톤으로 분리 표시
      if (aerialFade > 0.005 && aerialCount < MAX_PILLARS) {
        const vgy = getGroundHeight(v.x, v.z);
        const breath = 1.0 + Math.sin(elapsed * 1.9 + i) * 0.05;
        tmpPos.set(v.x, vgy + 2.2, v.z);
        tmpQuat.identity();
        tmpScale.set(breath, 1.0, breath);
        tmpMat.compose(tmpPos, tmpQuat, tmpScale);
        aerialBeaconInst.setMatrixAt(aerialCount, tmpMat);
        aerialCount += 1;
      }

      // 지상 등불 후광·반딧불은 사령관이 마을 영역 안에 있을 때 실시간 위치에 표시하고, 자리를 비운 빈 땅에는 남기지 않음
      const livePos = getActorPos?.(cachedVillageActorKey[i]!) ?? null;
      if (livePos) {
        const villagePresenceRadius = v.radius + 0.5;
        const distFromCenter = Math.hypot(livePos.x - v.x, livePos.z - v.z);
        if (distFromCenter <= villagePresenceRadius) {
          pushGroundAttentionFx(livePos.x, livePos.z, i, 1.0);
        }
      } else {
        pushGroundAttentionFx(v.x, v.z, i, 1.0);
      }
    }

    // 마을이 아직 없거나 비어 있는 긴급 사령관도 실시간 좌표 기준으로 커버
    for (let i = 0; i < actors.length && attnGroundHaloCount < MAX_PILLARS; i += 1) {
      const a = actors[i]!;
      if (!a.needsAttention) continue;
      if (a.commodoreId && coveredCommodores.has(a.commodoreId)) continue;
      if (a.commodoreId) coveredCommodores.add(a.commodoreId);
      const livePos = getActorPos?.(a.id) ?? null;
      const ax = livePos ? livePos.x : a.homeX;
      const az = livePos ? livePos.z : a.homeZ;
      pushGroundAttentionFx(ax, az, i + 7.3, 0.88);
    }

    const groundHaloCount = attnGroundHaloCount;
    const fireflyCount = attnFireflyCount;

    lanternHaloInst.count = groundHaloCount;
    lanternHaloInst.visible = groundHaloCount > 0;
    lanternMistInst.count = groundHaloCount;
    lanternMistInst.visible = groundHaloCount > 0;
    if (groundHaloCount > 0) {
      lanternHaloInst.instanceMatrix.needsUpdate = true;
      lanternMistInst.instanceMatrix.needsUpdate = true;
    }

    attentionFireflyInst.count = fireflyCount;
    attentionFireflyInst.visible = fireflyCount > 0;
    if (fireflyCount > 0) {
      attentionFireflyInst.instanceMatrix.needsUpdate = true;
      if (attentionFireflyInst.instanceColor) attentionFireflyInst.instanceColor.needsUpdate = true;
    }

    aerialBeaconInst.count = aerialCount;
    aerialBeaconInst.visible = aerialCount > 0 && aerialFade > 0.005;
    if (aerialCount > 0) {
      aerialBeaconInst.instanceMatrix.needsUpdate = true;
    }

    // 2) 실시간 활동 변화 감지 → 자동 별빛 전령 구슬 발사 + 완료 플래시 (스냅샷 변경 시에만 갱신 및 이탈 액터 정리)
    if (actorsChanged) {
      activeActorIdScratch.clear();
      for (let i = 0; i < actors.length; i += 1) {
        const a = actors[i]!;
        activeActorIdScratch.add(a.id);
        const sig = `${a.state}:${a.activity ?? ""}:${a.needsAttention ? "1" : "0"}`;
        const prev = prevActorSig.get(a.id);
        if (initializedSnapshot && prev !== undefined && prev !== sig && (a.state === "running" || a.needsAttention)) {
          const peer = findPeerForCourier(a, actors, villages);
          if (peer) {
            const hex = a.needsAttention ? 0xfde047 : (a.role === "commodore" ? 0xfbbf24 : 0x38bdf8);
            spawnCourier({ x: a.homeX, z: a.homeZ }, peer, hex);
          }
        }
        prevActorSig.set(a.id, sig);
      }
      if (prevActorSig.size > activeActorIdScratch.size) {
        for (const key of prevActorSig.keys()) {
          if (!activeActorIdScratch.has(key)) prevActorSig.delete(key);
        }
      }
    }

    // 작업 중인 팀이 살아 움직이도록 주기적 전령 펄스 (0-GC 카운팅 선택)
    autoPulseTimer -= safeDt;
    if (autoPulseTimer <= 0) {
      autoPulseTimer = 2.8 + Math.random() * 1.8;
      let workingCount = 0;
      for (let i = 0; i < actors.length; i += 1) {
        const a = actors[i]!;
        if (a.state === "running" || a.activity !== null) workingCount += 1;
      }
      if (workingCount > 0) {
        let pickIdx = Math.floor(Math.random() * workingCount);
        let picked: WorldActorSpec | null = null;
        for (let i = 0; i < actors.length; i += 1) {
          const a = actors[i]!;
          if (a.state === "running" || a.activity !== null) {
            if (pickIdx === 0) {
              picked = a;
              break;
            }
            pickIdx -= 1;
          }
        }
        if (picked) {
          const peer = findPeerForCourier(picked, actors, villages);
          if (peer) {
            const colorHex = Math.random() < 0.55 ? 0x38bdf8 : resolveActorHex(picked);
            spawnCourier({ x: picked.homeX, z: picked.homeZ }, peer, colorHex);
          }
        }
      }
    }

    // 전령 구슬 포물선 이동 & 미니 별꼬리 갱신
    let orbCount = 0;
    for (let i = 0; i < MAX_COURIERS; i += 1) {
      const c = couriers[i]!;
      if (!c.active) continue;
      c.t += safeDt / c.duration;
      if (c.t >= 1.0) {
        c.active = false;
        // 도착 지점에 작은 별빛 반짝임 3개
        for (let b = 0; b < 3; b += 1) {
          pushTrailBead(c.tx, c.ty, c.tz, c.colorHex, 1.15);
        }
        continue;
      }

      const u = c.t;
      const inv = 1 - u;
      const x = inv * inv * c.sx + 2 * inv * u * c.cx + u * u * c.tx;
      const y = inv * inv * c.sy + 2 * inv * u * c.cy + u * u * c.ty;
      const z = inv * inv * c.sz + 2 * inv * u * c.cz + u * u * c.tz;

      c.trailAccum += safeDt;
      if (c.trailAccum >= 0.032) {
        c.trailAccum = 0;
        pushTrailBead(x, y, z, c.colorHex, 0.78);
      }

      const pulse = 0.85 + Math.sin(elapsed * 16.0 + i) * 0.18;
      tmpPos.set(x, y, z);
      tmpQuat.identity();
      tmpScale.setScalar(pulse);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      orbInst.setMatrixAt(orbCount, tmpMat);
      tmpColor.setHex(c.colorHex).multiplyScalar(1.35);
      orbInst.setColorAt(orbCount, tmpColor);
      orbCount += 1;
    }

    orbInst.count = orbCount;
    orbInst.visible = orbCount > 0;
    if (orbCount > 0) {
      orbInst.instanceMatrix.needsUpdate = true;
      if (orbInst.instanceColor) orbInst.instanceColor.needsUpdate = true;
    }

    // 미니 별꼬리 비즈 갱신
    let trailCount = 0;
    for (let i = 0; i < MAX_TRAIL_BEADS; i += 1) {
      const tb = trails[i]!;
      if (!tb.active) continue;
      tb.life -= safeDt;
      if (tb.life <= 0) {
        tb.active = false;
        continue;
      }
      tb.y += tb.vy * safeDt;
      const ratio = tb.life / tb.maxLife;
      tmpPos.set(tb.x, tb.y, tb.z);
      tmpQuat.identity();
      tmpScale.setScalar(tb.scale * ratio);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      trailInst.setMatrixAt(trailCount, tmpMat);
      tmpColor.setHex(tb.colorHex).multiplyScalar(0.9 + ratio * 0.55);
      trailInst.setColorAt(trailCount, tmpColor);
      trailCount += 1;
    }

    trailInst.count = trailCount;
    trailInst.visible = trailCount > 0;
    if (trailCount > 0) {
      trailInst.instanceMatrix.needsUpdate = true;
      if (trailInst.instanceColor) trailInst.instanceColor.needsUpdate = true;
    }

    // 3) 마을 목표 진행 별빛 크리스탈 갱신 (진행률 0..1 반영 + 완료 시 황금 플래시)
    let crystalCount = 0;
    for (let i = 0; i < villages.length && crystalCount < MAX_CRYSTALS; i += 1) {
      const v = villages[i]!;
      const prevDone = prevCompletedByVillage.get(v.commodoreId);
      if (initializedSnapshot && prevDone !== undefined && v.completedObjectiveCount > prevDone) {
        villageFlashTimer.set(v.commodoreId, 1.5);
        // 완료 순간 광장으로 황금빛 별구슬 축하 궤적
        spawnCourier(
          { x: v.x, z: v.z, y: getGroundHeight(v.x, v.z) + 5.6 },
          { x: 0, z: -2.0, y: 4.0 },
          0xfde047,
        );
      }
      prevCompletedByVillage.set(v.commodoreId, v.completedObjectiveCount);

      let flash = villageFlashTimer.get(v.commodoreId) ?? 0;
      if (flash > 0) {
        flash = Math.max(0, flash - safeDt);
        if (flash === 0) villageFlashTimer.delete(v.commodoreId);
        else villageFlashTimer.set(v.commodoreId, flash);
      }

      const totalObj = v.activeObjectiveCount + v.completedObjectiveCount;
      if (totalObj <= 0 && flash <= 0) continue;

      const progress01 = cachedVillageProgress01[i] ?? 1.0;
      const flashRatio = flash / 1.5;

      const gy = getGroundHeight(v.x, v.z);
      const bobY = gy + 3.85 + Math.sin(elapsed * 1.35 + i * 1.3) * 0.12;
      const spinY = elapsed * (0.48 + progress01 * 0.40 + flashRatio * 1.8) + i;

      // 외곽 은은한 반투명 등불 프리즘 셸
      tmpPos.set(v.x, bobY, v.z);
      tmpEuler.set(0.08 * Math.sin(elapsed * 1.0 + i), spinY, 0.06 * Math.cos(elapsed * 0.9 + i));
      tmpQuat.setFromEuler(tmpEuler);
      const outerScale = 0.85 + flashRatio * 0.35;
      tmpScale.set(outerScale, outerScale * 1.25, outerScale);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      crystalOuterInst.setMatrixAt(crystalCount, tmpMat);

      // 0% 옅은 진주빛 → 50% 부드러운 세이지 민트 → 100% 따뜻한 별빛 골드 보간
      if (progress01 < 0.5) {
        tmpColorA.setHex(0xe2d9c8);
        tmpColorB.setHex(0x86efac);
        tmpColor.copy(tmpColorA).lerp(tmpColorB, progress01 * 2.0);
      } else {
        tmpColorA.setHex(0x86efac);
        tmpColorB.setHex(0xf6cf65);
        tmpColor.copy(tmpColorA).lerp(tmpColorB, (progress01 - 0.5) * 2.0);
      }
      if (flashRatio > 0) {
        tmpColorB.setHex(0xfef3c7);
        tmpColor.lerp(tmpColorB, Math.min(1, flashRatio * 0.85));
      }
      crystalOuterInst.setColorAt(crystalCount, tmpColor);

      // 내부 따뜻한 진행 코어
      const coreScale = (0.46 + progress01 * 0.50) * (1.0 + flashRatio * 0.38);
      tmpEuler.set(0, -spinY * 1.2, 0);
      tmpQuat.setFromEuler(tmpEuler);
      tmpScale.set(coreScale, coreScale * 1.28, coreScale);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      crystalCoreInst.setMatrixAt(crystalCount, tmpMat);
      crystalCoreInst.setColorAt(crystalCount, tmpColor);

      crystalCount += 1;
    }

    crystalOuterInst.count = crystalCount;
    crystalOuterInst.visible = crystalCount > 0;
    crystalCoreInst.count = crystalCount;
    crystalCoreInst.visible = crystalCount > 0;
    if (crystalCount > 0) {
      crystalOuterInst.instanceMatrix.needsUpdate = true;
      crystalCoreInst.instanceMatrix.needsUpdate = true;
      if (crystalOuterInst.instanceColor) crystalOuterInst.instanceColor.needsUpdate = true;
      if (crystalCoreInst.instanceColor) crystalCoreInst.instanceColor.needsUpdate = true;
    }

    // 4) 하늘 순찰 황금 별빛 링 8기 갱신 (비행 중에만 렌더링)
    if (skyRingComboTimer > 0) {
      skyRingComboTimer = Math.max(0, skyRingComboTimer - safeDt);
      if (skyRingComboTimer === 0) skyRingCombo = 0;
    }
    for (let i = 0; i < SKY_RING_COUNT; i += 1) {
      const ring = skyRings[i]!;
      if (ring.cooldown > 0) ring.cooldown = Math.max(0, ring.cooldown - safeDt);
      if (ring.flashTimer > 0) ring.flashTimer = Math.max(0, ring.flashTimer - safeDt);
    }
    if (skyRingsVisible) {
      skyRingOuterMat.uniforms["uTime"]!.value = elapsed;
      skyRingOuterMat.uniforms["uNight"]!.value = nightFactor;
      skyRingCoreMat.uniforms["uTime"]!.value = elapsed;
      skyRingCoreMat.uniforms["uNight"]!.value = nightFactor;
      const needRecomputeSkyRingY = villages !== cachedSkyRingsVillagesRef;
      if (needRecomputeSkyRingY) {
        cachedSkyRingsVillagesRef = villages;
      }
      for (let i = 0; i < SKY_RING_COUNT; i += 1) {
        const ring = skyRings[i]!;
        if (needRecomputeSkyRingY) {
          // 지형 고도 및 인근 마을(T5 성채 지붕 ~6.5m + 링 반경 2.78m) 위로 안전한 통과 고도 유지
          const baseGy = getGroundHeight(ring.x, ring.z);
          let minRoofClearY = baseGy + 17.5;
          for (let vi = 0; vi < villages.length; vi += 1) {
            const v = villages[vi]!;
            const clearR = v.radius + 7.0;
            const dx = ring.x - v.x;
            const dz = ring.z - v.z;
            if (dx * dx + dz * dz <= clearR * clearR) {
              const vClearY = getGroundHeight(v.x, v.z) + 16.5;
              if (vClearY > minRoofClearY) minRoofClearY = vClearY;
            }
          }
          ring.y = Math.min(36.0, Math.max(22.0, minRoofClearY + Math.sin(i * 1.35) * 1.6));
        }

        const bobY = ring.y + Math.sin(elapsed * 1.5 + i * 0.85) * 0.28;
        const flash01 = ring.flashTimer / 0.9;
        const onCooldown = ring.cooldown > 0;
        const outerScale = (onCooldown ? 0.88 : 1.0 + Math.sin(elapsed * 2.2 + i) * 0.03) + flash01 * 0.24;

        tmpPos.set(ring.x, bobY, ring.z);
        tmpEuler.set(0, ring.yaw, elapsed * 0.35 + i * 0.4);
        tmpQuat.setFromEuler(tmpEuler);
        tmpScale.setScalar(outerScale);
        tmpMat.compose(tmpPos, tmpQuat, tmpScale);
        skyRingOuterInst.setMatrixAt(i, tmpMat);

        if (flash01 > 0.01) {
          tmpColor.setHex(0xfde68a);
        } else if (onCooldown) {
          tmpColor.setHex(0x6ee7b7).multiplyScalar(0.72);
        } else {
          tmpColor.setHex(0xf3c65f);
        }
        skyRingOuterInst.setColorAt(i, tmpColor);

        const coreScale = (onCooldown ? 0.82 : 0.96) + flash01 * 0.24;
        tmpEuler.set(0, ring.yaw, -elapsed * 0.85 - i * 0.6);
        tmpQuat.setFromEuler(tmpEuler);
        tmpScale.setScalar(coreScale);
        tmpMat.compose(tmpPos, tmpQuat, tmpScale);
        skyRingCoreInst.setMatrixAt(i, tmpMat);

        tmpColor.setHex(onCooldown && flash01 <= 0.01 ? 0x99f6e4 : (flash01 > 0.01 ? 0xfef3c7 : 0x6ee7b7));
        skyRingCoreInst.setColorAt(i, tmpColor);

        // 링 안쪽을 공전하는 은은한 금빛·민트빛 별빛 룬 파티클 4개
        const rightX = Math.cos(ring.yaw);
        const rightZ = -Math.sin(ring.yaw);
        const runeRad = (onCooldown ? 1.88 : 2.12) + flash01 * 0.24;
        for (let r = 0; r < SKY_RING_RUNES_PER_RING; r += 1) {
          const idx = i * SKY_RING_RUNES_PER_RING + r;
          const orbAng = elapsed * 1.05 + r * (Math.PI * 0.5) + i * 0.72;
          const ox = Math.cos(orbAng) * runeRad;
          const oy = Math.sin(orbAng) * runeRad;
          tmpPos.set(ring.x + rightX * ox, bobY + oy, ring.z + rightZ * ox);
          tmpEuler.set(elapsed * 1.4 + r, elapsed * 2.0 + i, orbAng);
          tmpQuat.setFromEuler(tmpEuler);
          const runeScale = (0.72 + 0.22 * Math.sin(elapsed * 3.6 + idx)) * (onCooldown ? 0.62 : 1.0 + flash01 * 0.36);
          tmpScale.setScalar(runeScale);
          tmpMat.compose(tmpPos, tmpQuat, tmpScale);
          skyRingRuneInst.setMatrixAt(idx, tmpMat);
          tmpColor.setHex(
            onCooldown && flash01 <= 0.01
              ? 0x99f6e4
              : (r % 2 === 0 ? 0xf6cf65 : 0x6ee7b7),
          );
          skyRingRuneInst.setColorAt(idx, tmpColor);
        }
      }
      skyRingOuterInst.count = SKY_RING_COUNT;
      skyRingOuterInst.visible = true;
      skyRingOuterInst.instanceMatrix.needsUpdate = true;
      if (skyRingOuterInst.instanceColor) skyRingOuterInst.instanceColor.needsUpdate = true;
      skyRingCoreInst.count = SKY_RING_COUNT;
      skyRingCoreInst.visible = true;
      skyRingCoreInst.instanceMatrix.needsUpdate = true;
      if (skyRingCoreInst.instanceColor) skyRingCoreInst.instanceColor.needsUpdate = true;
      skyRingRuneInst.count = SKY_RING_TOTAL_RUNES;
      skyRingRuneInst.visible = true;
      skyRingRuneInst.instanceMatrix.needsUpdate = true;
      if (skyRingRuneInst.instanceColor) skyRingRuneInst.instanceColor.needsUpdate = true;
    } else {
      skyRingOuterInst.visible = false;
      skyRingCoreInst.visible = false;
      skyRingRuneInst.visible = false;
    }

    // 5) 합동 작전 원탁 별빛 곡선 갱신 (하늘로 부드럽게 휘며 양 끝이 자연스럽게 소멸)
    let archSegCount = 0;
    for (let ai = 0; ai < MAX_JOINT_ARCHES; ai += 1) {
      const arch = jointArches[ai]!;
      if (!arch.active) continue;
      arch.age += safeDt;
      if (arch.age >= arch.duration) {
        arch.active = false;
        continue;
      }

      const growT = Math.min(1, arch.age / 0.95);
      const fadeIn = Math.min(1, arch.age / 0.75);
      const fadeOut = arch.age > arch.duration - 1.8
        ? Math.max(0, (arch.duration - arch.age) / 1.8)
        : 1.0;
      const lifeFade = fadeIn * fadeOut;

      arch.sparkleAccum += safeDt;
      if (arch.sparkleAccum >= 0.24 && fadeOut > 0.25) {
        arch.sparkleAccum = 0;
        const su = 0.14 + ((arch.age * 0.38) % 0.72);
        const sInv = 1 - su;
        const bx = sInv * sInv * arch.sx + 2 * sInv * su * arch.cx + su * su * arch.tx;
        const by = sInv * sInv * arch.sy + 2 * sInv * su * arch.cy + su * su * arch.ty;
        const bz = sInv * sInv * arch.sz + 2 * sInv * su * arch.cz + su * su * arch.tz;
        pushTrailBead(bx, by, bz, arch.colorHex, 0.48);
      }

      const visibleSteps = Math.max(1, Math.floor(ARCH_SEGMENTS * growT));
      for (let s = 0; s < visibleSteps && archSegCount < MAX_ARCH_INSTANCES; s += 1) {
        const u0 = s / ARCH_SEGMENTS;
        const u1 = Math.min(growT, (s + 1) / ARCH_SEGMENTS);
        if (u1 <= u0 + 1e-4) continue;
        const inv0 = 1 - u0;
        const inv1 = 1 - u1;
        tmpPrev.set(
          inv0 * inv0 * arch.sx + 2 * inv0 * u0 * arch.cx + u0 * u0 * arch.tx,
          inv0 * inv0 * arch.sy + 2 * inv0 * u0 * arch.cy + u0 * u0 * arch.ty,
          inv0 * inv0 * arch.sz + 2 * inv0 * u0 * arch.cz + u0 * u0 * arch.tz,
        );
        tmpNext.set(
          inv1 * inv1 * arch.sx + 2 * inv1 * u1 * arch.cx + u1 * u1 * arch.tx,
          inv1 * inv1 * arch.sy + 2 * inv1 * u1 * arch.cy + u1 * u1 * arch.ty,
          inv1 * inv1 * arch.sz + 2 * inv1 * u1 * arch.cz + u1 * u1 * arch.tz,
        );
        tmpDir.subVectors(tmpNext, tmpPrev);
        const segLen = tmpDir.length();
        if (segLen < 1e-4) continue;
        tmpDir.multiplyScalar(1 / segLen);
        tmpPos.addVectors(tmpPrev, tmpNext).multiplyScalar(0.5);
        tmpQuat.setFromUnitVectors(tmpUp, tmpDir);

        const uMid = (u0 + u1) * 0.5;
        const arcSin = Math.sin(uMid * Math.PI);
        // 양 끝(원탁/마을 진입부)이 얇아지며 자연스럽게 사라지는 별빛 곡선 프로파일
        const endFade = Math.pow(Math.max(0, arcSin), 1.65);
        const taper = 0.24 + arcSin * 0.76;
        const shimmer = 0.74 + Math.sin(uMid * 10.0 - elapsed * 2.8) * 0.26;
        const radScale = taper * (0.85 + lifeFade * 0.15);
        tmpScale.set(radScale, segLen * 1.04, radScale);
        tmpMat.compose(tmpPos, tmpQuat, tmpScale);
        archSegInst.setMatrixAt(archSegCount, tmpMat);

        tmpColor.setHex(arch.colorHex);
        tmpColorB.setHex(0xfff3c4);
        tmpColor.lerp(tmpColorB, 0.42 + Math.max(0, Math.sin(uMid * 9.0 - elapsed * 2.6)) * 0.22);
        archSegInst.setColorAt(archSegCount, tmpColor);
        archSegFadeArray[archSegCount] = endFade * shimmer * lifeFade;
        archSegCount += 1;
      }
    }

    archSegInst.count = archSegCount;
    archSegInst.visible = archSegCount > 0;
    if (archSegCount > 0) {
      archSegInst.instanceMatrix.needsUpdate = true;
      archSegFadeAttr.needsUpdate = true;
      if (archSegInst.instanceColor) archSegInst.instanceColor.needsUpdate = true;
    }

    // 5b) 공유 구역 3D 하늘 연결선 갱신 (토글 ON 시 지속 표시, OFF 시 Draw Call 0)
    if (sharedArcSlotCount > 0) {
      const reducedMotion = context?.reducedMotion === true;
      sharedArcFadeAge = reducedMotion ? 1.0 : Math.min(1.0, sharedArcFadeAge + safeDt / 0.45);
      const fadeIn = sharedArcFadeAge;
      // 낮(블룸 OFF)에는 굵기를 부드럽게 보정해 하늘 위에서도 또렷이 읽히고, 밤(블룸 ON)에는 가늘고 은은하게 유지
      const dayWidthBoost = 1.0 + (1.0 - nightFactor) * 0.42;
      const sharedSegCount = sharedSegBakedCount;
      const needSharedMatrices =
        sharedArcMatricesDirty
        || Math.abs(dayWidthBoost - lastSharedDayWidthBoost) > 1e-4
        || Math.abs(fadeIn - lastSharedFadeIn) > 1e-4;
      const needSharedColorFade =
        !reducedMotion || needSharedMatrices || !lastSharedReducedMotion;

      if (needSharedMatrices || needSharedColorFade) {
        const widthFadeMul = dayWidthBoost * (0.9 + fadeIn * 0.1);
        tmpColorB.setHex(0xe0f2fe);
        for (let si = 0; si < sharedSegCount; si += 1) {
          const ai = sharedSegArcIdx[si]!;
          if (needSharedMatrices) {
            const radScale = (0.46 + sharedSegArcSin[si]! * 0.64) * widthFadeMul;
            tmpPos.set(sharedSegPx[si]!, sharedSegPy[si]!, sharedSegPz[si]!);
            tmpQuat.set(sharedSegQx[si]!, sharedSegQy[si]!, sharedSegQz[si]!, sharedSegQw[si]!);
            tmpScale.set(radScale, sharedSegLen[si]! * 1.03, radScale);
            tmpMat.compose(tmpPos, tmpQuat, tmpScale);
            sharedArcSegInst.setMatrixAt(si, tmpMat);
          }
          if (needSharedColorFade) {
            const arc = sharedArcSlots[ai]!;
            const uMid = sharedSegUMid[si]!;
            const shimmer = reducedMotion
              ? 0.94
              : 0.82 + 0.18 * Math.sin(uMid * 9.0 - elapsed * 1.9 + ai * 1.4);
            tmpColor.setHex(arc.colorHex);
            const waveTint = reducedMotion
              ? 0.24
              : 0.18 + Math.max(0, Math.sin(uMid * 8.0 - elapsed * 1.8 + ai)) * 0.28;
            tmpColor.lerp(tmpColorB, waveTint);
            sharedArcSegInst.setColorAt(si, tmpColor);
            sharedArcFadeArray[si] = sharedSegEndFade[si]! * shimmer * fadeIn;
          }
        }
        if (needSharedMatrices) {
          sharedArcMatricesDirty = false;
          lastSharedDayWidthBoost = dayWidthBoost;
          lastSharedFadeIn = fadeIn;
        }
        lastSharedReducedMotion = reducedMotion;
      }

      let sharedPearlCount = 0;
      tmpQuat.identity();
      for (let ai = 0; ai < sharedArcSlotCount; ai += 1) {
        const arc = sharedArcSlots[ai]!;
        // 곡선을 따라 잔잔히 흐르는 은은한 빛 구슬 (낮·밤 연결 방향성 강조, reducedMotion 시 정지)
        for (let pi = 0; pi < SHARED_ARC_PEARLS_PER_ARC && sharedPearlCount < MAX_SHARED_ARC_PEARLS; pi += 1) {
          const baseU = (pi + 0.5) / SHARED_ARC_PEARLS_PER_ARC;
          const u = reducedMotion ? baseU : ((baseU + elapsed * 0.11 + ai * 0.23) % 1 + 1) % 1;
          const inv = 1 - u;
          const px = inv * inv * arc.sx + 2 * inv * u * arc.cx + u * u * arc.tx;
          const py = inv * inv * arc.sy + 2 * inv * u * arc.cy + u * u * arc.ty;
          const pz = inv * inv * arc.sz + 2 * inv * u * arc.cz + u * u * arc.tz;
          const env = Math.sin(u * Math.PI);
          const pearlScale = Math.max(0.01, (0.55 + env * 0.72) * fadeIn * (1.0 + (1.0 - nightFactor) * 0.22));
          tmpPos.set(px, py, pz);
          tmpScale.setScalar(pearlScale);
          tmpMat.compose(tmpPos, tmpQuat, tmpScale);
          sharedArcPearlInst.setMatrixAt(sharedPearlCount, tmpMat);
          if (nightFactor < 0.5) {
            tmpColor.setHex(pi % 2 === 0 ? 0x1d4ed8 : 0x0284c7).lerp(tmpColorB.setHex(0xe0f2fe), 0.25);
          } else {
            tmpColor.setHex(pi % 2 === 0 ? 0xfef3c7 : 0x93c5fd);
          }
          sharedArcPearlInst.setColorAt(sharedPearlCount, tmpColor);
          sharedPearlCount += 1;
        }
      }
      sharedArcSegMat.uniforms["uNight"]!.value = nightFactor;
      sharedArcSegInst.count = sharedSegCount;
      sharedArcSegInst.visible = sharedSegCount > 0;
      if (sharedSegCount > 0) {
        if (needSharedMatrices) sharedArcSegInst.instanceMatrix.needsUpdate = true;
        if (needSharedColorFade) {
          if (sharedArcSegInst.instanceColor) sharedArcSegInst.instanceColor.needsUpdate = true;
          sharedArcFadeAttr.needsUpdate = true;
        }
      }

      sharedArcPearlMat.opacity = (0.84 - nightFactor * 0.08) * fadeIn;
      sharedArcPearlInst.count = sharedPearlCount;
      sharedArcPearlInst.visible = sharedPearlCount > 0;
      if (sharedPearlCount > 0) {
        sharedArcPearlInst.instanceMatrix.needsUpdate = true;
        if (sharedArcPearlInst.instanceColor) sharedArcPearlInst.instanceColor.needsUpdate = true;
      }

      if (sharedNodeSlotCount > 0) {
        for (let ni = 0; ni < sharedNodeSlotCount; ni += 1) {
          const node = sharedNodeSlots[ni]!;
          const bob = reducedMotion ? 0 : Math.sin(elapsed * 1.6 + ni * 1.1) * 0.16;
          const pulse = reducedMotion ? 1.0 : 0.96 + Math.sin(elapsed * 2.2 + ni) * 0.06;
          tmpPos.set(node.x, node.y + bob, node.z);
          tmpEuler.set(Math.PI * 0.5, 0, reducedMotion ? 0 : elapsed * 0.45 + ni);
          tmpQuat.setFromEuler(tmpEuler);
          tmpScale.setScalar(pulse * fadeIn);
          tmpMat.compose(tmpPos, tmpQuat, tmpScale);
          sharedArcNodeInst.setMatrixAt(ni, tmpMat);
          if (nightFactor < 0.5) {
            tmpColor.setHex(0x1d4ed8).lerp(tmpColorB.setHex(node.colorHex), 0.35);
          } else {
            tmpColor.setHex(node.colorHex).lerp(tmpColorB.setHex(0x93c5fd), 0.35);
          }
          sharedArcNodeInst.setColorAt(ni, tmpColor);
        }
        sharedArcNodeMat.opacity = (0.76 - nightFactor * 0.10) * fadeIn;
        sharedArcNodeInst.count = sharedNodeSlotCount;
        sharedArcNodeInst.visible = true;
        sharedArcNodeInst.instanceMatrix.needsUpdate = true;
        if (sharedArcNodeInst.instanceColor) sharedArcNodeInst.instanceColor.needsUpdate = true;
      } else {
        sharedArcNodeInst.count = 0;
        sharedArcNodeInst.visible = false;
      }
    } else if (sharedArcSegInst.visible || sharedArcNodeInst.visible || sharedArcPearlInst.visible) {
      sharedArcSegInst.count = 0;
      sharedArcSegInst.visible = false;
      sharedArcNodeInst.count = 0;
      sharedArcNodeInst.visible = false;
      sharedArcPearlInst.count = 0;
      sharedArcPearlInst.visible = false;
    }

    // 5c) 활성 합동 캠페인 은은한 별빛 호선·별가루·매듭 노드 갱신 (비활성 시 Draw Call 0)
    if (campaignArcSlotCount > 0) {
      const reducedMotion = context?.reducedMotion === true;
      campaignArcFadeAge = reducedMotion ? 1.0 : Math.min(1.0, campaignArcFadeAge + safeDt / 0.65);
      const fadeIn = campaignArcFadeAge;
      const dayWidthFactor = 1.0 + (1.0 - nightFactor) * 0.18 + snowFactor * (1.0 - nightFactor) * 0.12;
      const pearlsPerArc = currentGraphicsQuality === "eco" ? 1 : CAMPAIGN_ARC_PEARLS_PER_ARC;
      const campSegCount = campSegBakedCount;
      const campNightLow = nightFactor < 0.35;
      const needCampMatrices =
        campArcMatricesDirty
        || Math.abs(dayWidthFactor - lastCampWidthFactor) > 1e-4
        || Math.abs(fadeIn - lastCampFadeIn) > 1e-4;
      const needCampColorFade =
        !reducedMotion || needCampMatrices || !lastCampReducedMotion || campNightLow !== lastCampNightLow;

      if (needCampMatrices || needCampColorFade) {
        const widthFadeMul = dayWidthFactor * (0.9 + fadeIn * 0.1);
        tmpColorB.setHex(campNightLow ? 0xd97706 : 0xfef3c7);
        for (let si = 0; si < campSegCount; si += 1) {
          const ai = campSegArcIdx[si]!;
          if (needCampMatrices) {
            const radScale = (0.42 + campSegArcSin[si]! * 0.58) * widthFadeMul;
            tmpPos.set(campSegPx[si]!, campSegPy[si]!, campSegPz[si]!);
            tmpQuat.set(campSegQx[si]!, campSegQy[si]!, campSegQz[si]!, campSegQw[si]!);
            tmpScale.set(radScale, campSegLen[si]! * 1.03, radScale);
            tmpMat.compose(tmpPos, tmpQuat, tmpScale);
            campaignArcSegInst.setMatrixAt(si, tmpMat);
          }
          if (needCampColorFade) {
            const arc = campaignArcSlots[ai]!;
            const seqLift = arc.sequential ? 1.08 : 0.94;
            const uMid = campSegUMid[si]!;
            const shimmer = reducedMotion
              ? 0.90
              : 0.84 + 0.14 * Math.sin(uMid * 7.0 - elapsed * (arc.sequential ? 1.25 : 0.85) + arc.phaseOffset * 6.28318);
            tmpColor.setHex(arc.colorHex);
            const waveTint = reducedMotion
              ? 0.24
              : 0.20 + Math.max(0, Math.sin(uMid * 6.0 - elapsed * 0.95 + arc.phaseOffset * 6.28318)) * 0.22;
            tmpColor.lerp(tmpColorB, waveTint);
            campaignArcSegInst.setColorAt(si, tmpColor);
            campaignArcFadeArray[si] = Math.min(1.0, campSegEndFade[si]! * shimmer * fadeIn * seqLift);
          }
        }
        if (needCampMatrices) {
          campArcMatricesDirty = false;
          lastCampWidthFactor = dayWidthFactor;
          lastCampFadeIn = fadeIn;
        }
        lastCampNightLow = campNightLow;
        lastCampReducedMotion = reducedMotion;
      }

      let campPearlCount = 0;
      tmpQuat.identity();
      for (let ai = 0; ai < campaignArcSlotCount; ai += 1) {
        const arc = campaignArcSlots[ai]!;
        // 호선 위를 아주 느리고 우아하게 흐르는 작은 별가루(stardust pearl)
        const driftSpeed = arc.sequential ? 0.056 : 0.042;
        for (let pi = 0; pi < pearlsPerArc && campPearlCount < MAX_CAMPAIGN_ARC_PEARLS; pi += 1) {
          const baseU = (pi + 0.5) / pearlsPerArc;
          const rawU = reducedMotion
            ? baseU
            : baseU + elapsed * driftSpeed + arc.phaseOffset;
          const u = ((rawU % 1) + 1) % 1;
          const inv = 1 - u;
          const px = inv * inv * arc.sx + 2 * inv * u * arc.cx + u * u * arc.tx;
          const py = inv * inv * arc.sy + 2 * inv * u * arc.cy + u * u * arc.ty;
          const pz = inv * inv * arc.sz + 2 * inv * u * arc.cz + u * u * arc.tz;
          const env = Math.sin(u * Math.PI);
          const pearlScale = Math.max(0.01, (0.45 + env * 0.68) * fadeIn);
          tmpPos.set(px, py, pz);
          tmpScale.setScalar(pearlScale);
          tmpMat.compose(tmpPos, tmpQuat, tmpScale);
          campaignArcPearlInst.setMatrixAt(campPearlCount, tmpMat);
          if (campNightLow) {
            tmpColor.setHex(0xb45309).lerp(tmpColorB.setHex(arc.colorHex), 0.38);
          } else {
            tmpColor.setHex(pi % 2 === 0 ? 0xf3e8c8 : 0xdbeafe);
          }
          campaignArcPearlInst.setColorAt(campPearlCount, tmpColor);
          campPearlCount += 1;
        }
      }

      campaignArcSegMat.uniforms["uNight"]!.value = nightFactor;
      campaignArcSegMat.uniforms["uSnow"]!.value = snowFactor;
      campaignArcSegInst.count = campSegCount;
      campaignArcSegInst.visible = campSegCount > 0;
      if (campSegCount > 0) {
        if (needCampMatrices) campaignArcSegInst.instanceMatrix.needsUpdate = true;
        if (needCampColorFade) {
          if (campaignArcSegInst.instanceColor) campaignArcSegInst.instanceColor.needsUpdate = true;
          campaignArcFadeAttr.needsUpdate = true;
        }
      }

      campaignArcPearlMat.opacity = (0.68 - nightFactor * 0.02) * fadeIn;
      campaignArcPearlInst.count = campPearlCount;
      campaignArcPearlInst.visible = campPearlCount > 0;
      if (campPearlCount > 0) {
        campaignArcPearlInst.instanceMatrix.needsUpdate = true;
        if (campaignArcPearlInst.instanceColor) campaignArcPearlInst.instanceColor.needsUpdate = true;
      }

      if (campaignNodeSlotCount > 0) {
        for (let ni = 0; ni < campaignNodeSlotCount; ni += 1) {
          const node = campaignNodeSlots[ni]!;
          const bob = reducedMotion ? 0 : Math.sin(elapsed * 1.15 + ni * 1.3) * 0.12;
          const pulse = reducedMotion
            ? 1.0
            : node.hasBottleneck
              ? 0.96 + Math.sin(elapsed * 2.1 + ni) * 0.08
              : 0.96 + Math.sin(elapsed * 1.3 + ni) * 0.04;
          tmpPos.set(node.x, node.y + bob, node.z);
          tmpEuler.set(Math.PI * 0.5, 0, reducedMotion ? 0 : elapsed * 0.28 + ni);
          tmpQuat.setFromEuler(tmpEuler);
          tmpScale.setScalar(pulse * fadeIn);
          tmpMat.compose(tmpPos, tmpQuat, tmpScale);
          campaignArcNodeInst.setMatrixAt(ni, tmpMat);
          if (node.hasBottleneck) {
            const amberWave = reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(elapsed * 2.1 + ni);
            tmpColor.setHex(nightFactor < 0.35 ? 0xd97706 : 0xeab308).lerp(
              tmpColorB.setHex(0xfde68a),
              0.25 + amberWave * 0.25,
            );
          } else if (nightFactor < 0.35) {
            tmpColor.setHex(0x8a6d3b).lerp(tmpColorB.setHex(node.colorHex), 0.45);
          } else {
            tmpColor.setHex(node.colorHex).lerp(tmpColorB.setHex(0xfef3c7), 0.36);
          }
          campaignArcNodeInst.setColorAt(ni, tmpColor);
        }
        campaignArcNodeMat.opacity = (0.62 - nightFactor * 0.02) * fadeIn;
        campaignArcNodeInst.count = campaignNodeSlotCount;
        campaignArcNodeInst.visible = true;
        campaignArcNodeInst.instanceMatrix.needsUpdate = true;
        if (campaignArcNodeInst.instanceColor) campaignArcNodeInst.instanceColor.needsUpdate = true;
      } else {
        campaignArcNodeInst.count = 0;
        campaignArcNodeInst.visible = false;
      }
    } else if (
      campaignArcSegInst.visible
      || campaignArcNodeInst.visible
      || campaignArcPearlInst.visible
    ) {
      campaignArcSegInst.count = 0;
      campaignArcSegInst.visible = false;
      campaignArcNodeInst.count = 0;
      campaignArcNodeInst.visible = false;
      campaignArcPearlInst.count = 0;
      campaignArcPearlInst.visible = false;
    }

    // 6) 마을 정문 결재/검토 대기 은은한 3D 봉투 메달리온 크레스트 갱신
    const mailboxReducedMotion = context?.reducedMotion === true;
    let mailboxCount = 0;
    for (let i = 0; i < villages.length && mailboxCount < MAX_MAILBOX_CRESTS; i += 1) {
      const v = villages[i]!;
      if (!cachedVillageReviewAlert[i]) continue;

      const gateCos = Math.cos(v.gateAngle);
      const gateSin = Math.sin(v.gateAngle);
      // meadow-scene.ts 정문 아치 중심(v.radius - 0.25) 바로 상단에 정렬
      const gateDist = v.radius - 0.25;
      const gx = v.x + gateCos * gateDist;
      const gz = v.z + gateSin * gateDist;
      const gateFaceYaw = Math.atan2(gateCos, gateSin);
      // 석문(3.90m)·목문(3.40m) 지붕 꼭대기와 겹치지 않는 여유 고도(+0.86m) 확보
      const gateTopH = v.overallTier >= 3 ? 3.90 : 3.40;
      const bob = mailboxReducedMotion ? 0 : Math.sin(elapsed * 1.65 + i * 1.1) * 0.08;
      const gy = getGroundHeight(gx, gz) + gateTopH + 0.86 + bob;
      const swayYaw = mailboxReducedMotion ? 0 : Math.sin(elapsed * 0.72 + i * 1.15) * 0.36;
      const tiltX = mailboxReducedMotion ? 0 : 0.045 * Math.sin(elapsed * 1.3 + i);
      const tiltZ = mailboxReducedMotion ? 0 : 0.035 * Math.cos(elapsed * 1.1 + i);
      const pulse = mailboxReducedMotion ? 0.90 : 0.90 + Math.sin(elapsed * 2.1 + i) * 0.025;

      tmpPos.set(gx, gy, gz);
      tmpEuler.set(tiltX, gateFaceYaw + swayYaw, tiltZ);
      tmpQuat.setFromEuler(tmpEuler);
      tmpScale.setScalar(pulse);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      mailboxBodyInst.setMatrixAt(mailboxCount, tmpMat);
      mailboxRimInst.setMatrixAt(mailboxCount, tmpMat);

      // 상단 황동 크라운 피니얼을 베젤 최상단에 밀착 결합 (허공 분리 방지)
      tmpOffset.set(0, 0.545 * pulse, 0).applyQuaternion(tmpQuat);
      tmpPos.set(gx + tmpOffset.x, gy + tmpOffset.y, gz + tmpOffset.z);
      tmpScale.set(pulse * 0.76, pulse * 1.28, pulse * 0.76);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      mailboxSealInst.setMatrixAt(mailboxCount, tmpMat);

      // 배면 은은한 등불 안개(카메라 기준 메달리온 뒤쪽 0.14m 배치해 전면 문양 선명도 보존)
      let haloYaw = gateFaceYaw + swayYaw;
      let backX = -Math.sin(haloYaw) * 0.14;
      let backZ = -Math.cos(haloYaw) * 0.14;
      if (context?.cameraPos) {
        const toCamX = context.cameraPos.x - gx;
        const toCamZ = context.cameraPos.z - gz;
        const distSq = toCamX * toCamX + toCamZ * toCamZ;
        if (distSq > 0.01) {
          const invDist = 1 / Math.sqrt(distSq);
          haloYaw = Math.atan2(toCamX, toCamZ);
          backX = -toCamX * invDist * 0.14;
          backZ = -toCamZ * invDist * 0.14;
        }
      }
      tmpPos.set(gx + backX, gy, gz + backZ);
      tmpEuler.set(0, haloYaw, 0);
      tmpQuat.setFromEuler(tmpEuler);
      tmpScale.setScalar(pulse);
      tmpMat.compose(tmpPos, tmpQuat, tmpScale);
      mailboxHaloInst.setMatrixAt(mailboxCount, tmpMat);

      mailboxCount += 1;
    }

    mailboxBodyInst.count = mailboxCount;
    mailboxBodyInst.visible = mailboxCount > 0;
    mailboxRimInst.count = mailboxCount;
    mailboxRimInst.visible = mailboxCount > 0;
    mailboxSealInst.count = mailboxCount;
    mailboxSealInst.visible = mailboxCount > 0;
    mailboxHaloInst.count = mailboxCount;
    mailboxHaloInst.visible = mailboxCount > 0;
    if (mailboxCount > 0) {
      mailboxBodyMat.uniforms["uTime"]!.value = elapsed;
      mailboxBodyMat.uniforms["uNight"]!.value = nightFactor;
      mailboxHaloMat.uniforms["uTime"]!.value = elapsed;
      mailboxHaloMat.uniforms["uNight"]!.value = nightFactor;
      mailboxBrassMat.emissiveIntensity = 0.08 + nightFactor * 0.22;
      mailboxBodyInst.instanceMatrix.needsUpdate = true;
      mailboxRimInst.instanceMatrix.needsUpdate = true;
      mailboxSealInst.instanceMatrix.needsUpdate = true;
      mailboxHaloInst.instanceMatrix.needsUpdate = true;
    }

    // 7) 실시간 작업 공방 은은한 별빛 반딧불 링 + 황금 공방 불꽃 갱신
    if (workingVillageCount > 0) {
      workHoloRingMat.uniforms["uTime"]!.value = elapsed;
      workHoloRingMat.uniforms["uNight"]!.value = nightFactor;
      let sparkWrite = 0;
      for (let i = 0; i < workingVillageCount; i += 1) {
        const wv = workingVillages[i]!;
        const gy = getGroundHeight(wv.x, wv.z);
        const bobY = gy + 2.55 + Math.sin(elapsed * 1.25 + i * 1.1) * 0.10;
        const ringScale = Math.min(0.98, Math.max(0.72, wv.radius / 7.5));

        tmpPos.set(wv.x, bobY, wv.z);
        tmpEuler.set(Math.PI * 0.5 + Math.sin(elapsed * 0.6 + i) * 0.06, elapsed * 0.32 + i * 0.8, Math.cos(elapsed * 0.5 + i) * 0.05);
        tmpQuat.setFromEuler(tmpEuler);
        tmpScale.setScalar(ringScale);
        tmpMat.compose(tmpPos, tmpQuat, tmpScale);
        workHoloRingInst.setMatrixAt(i, tmpMat);
        tmpColor.setHex(0xf5d076).lerp(tmpColorA.setHex(wv.accentHex), 0.22);
        workHoloRingInst.setColorAt(i, tmpColor);

        const sparksPerVillage = currentGraphicsQuality === "eco" ? 2 : WORK_SPARKS_PER_VILLAGE;
        for (let s = 0; s < sparksPerVillage && sparkWrite < MAX_WORK_SPARKS; s += 1) {
          const life = ((elapsed * 0.44 + s / sparksPerVillage + i * 0.17) % 1 + 1) % 1;
          const orbR = 0.65 + Math.sin(life * Math.PI) * Math.min(1.9, wv.radius * 0.34);
          const orbA = life * Math.PI * 2.6 + s * 1.25 + i * 0.9;
          const sx = wv.x + Math.cos(orbA) * orbR;
          const sz = wv.z + Math.sin(orbA) * orbR;
          const sy = gy + 1.35 + life * 4.85;
          const sc = Math.sin(life * Math.PI) * (0.78 + 0.26 * Math.sin(elapsed * 7.5 + sparkWrite));

          tmpPos.set(sx, sy, sz);
          tmpEuler.set(elapsed * 3.0 + s, elapsed * 2.4 + i, 0);
          tmpQuat.setFromEuler(tmpEuler);
          tmpScale.setScalar(Math.max(0.01, sc));
          tmpMat.compose(tmpPos, tmpQuat, tmpScale);
          workSparkInst.setMatrixAt(sparkWrite, tmpMat);
          tmpColor.setHex(s % 2 === 0 ? 0xfbbf24 : wv.accentHex).multiplyScalar(0.95);
          workSparkInst.setColorAt(sparkWrite, tmpColor);
          sparkWrite += 1;
        }
      }
      workHoloRingInst.count = workingVillageCount;
      workHoloRingInst.visible = true;
      workHoloRingInst.instanceMatrix.needsUpdate = true;
      if (workHoloRingInst.instanceColor) workHoloRingInst.instanceColor.needsUpdate = true;

      workSparkInst.count = sparkWrite;
      workSparkInst.visible = sparkWrite > 0;
      workSparkInst.instanceMatrix.needsUpdate = true;
      if (workSparkInst.instanceColor) workSparkInst.instanceColor.needsUpdate = true;
    } else {
      workHoloRingInst.visible = false;
      workSparkInst.visible = false;
    }

    // 8) 목표 완료 지브리풍 3D 불꽃놀이 갱신 (황금 유성 상승 → 34발 파스텔/황금 꽃불 낙하)
    let fwRocketCount = 0;
    let fwSparkCount = 0;
    const sparkDrag = Math.exp(-safeDt * 1.15);
    for (let fi = 0; fi < MAX_FIREWORKS; fi += 1) {
      const fw = fireworks[fi]!;
      if (!fw.active) continue;
      fw.age += safeDt;

      if (fw.age < FW_ASCENT_SEC) {
        const u = fw.age / FW_ASCENT_SEC;
        const ease = 1 - (1 - u) * (1 - u) * (1 - u);
        const ry = fw.startY + (fw.apexY - fw.startY) * ease;
        const swayX = Math.sin(u * 9.0 + fi) * 0.16 * (1 - u);
        const swayZ = Math.cos(u * 8.0 + fi) * 0.16 * (1 - u);

        tmpPos.set(fw.x + swayX, ry, fw.z + swayZ);
        tmpQuat.identity();
        tmpScale.set(0.85, 1.55, 0.85);
        tmpMat.compose(tmpPos, tmpQuat, tmpScale);
        fwRocketInst.setMatrixAt(fwRocketCount, tmpMat);
        tmpColor.setHex(0xfde047).multiplyScalar(1.05);
        fwRocketInst.setColorAt(fwRocketCount, tmpColor);
        fwRocketCount += 1;

        fw.trailAccum += safeDt;
        if (fw.trailAccum >= 0.055) {
          fw.trailAccum = 0;
          pushTrailBead(fw.x + swayX, ry - 0.18, fw.z + swayZ, 0xfbbf24, 0.95);
        }
      } else {
        const burstAge = fw.age - FW_ASCENT_SEC;
        if (burstAge >= FW_BURST_SEC) {
          fw.active = false;
          continue;
        }
        if (!fw.burstSpawned) {
          fw.burstSpawned = true;
          for (let b = 0; b < 6; b += 1) {
            pushTrailBead(fw.x, fw.apexY, fw.z, b % 2 === 0 ? fw.accentHex : 0xfde047, 1.4);
          }
        }
        const fade = 1 - burstAge / FW_BURST_SEC;
        const fadeCurve = fade * fade;
        for (let s = 0; s < FW_SPARKS_PER_SHELL && fwSparkCount < MAX_FW_SPARKS; s += 1) {
          const sp = fw.sparks[s]!;
          sp.vx *= sparkDrag;
          sp.vz *= sparkDrag;
          sp.vy = sp.vy * sparkDrag - 3.25 * safeDt;
          sp.x += sp.vx * safeDt;
          sp.y += sp.vy * safeDt;
          sp.z += sp.vz * safeDt;

          const twinkle = 0.68 + 0.42 * Math.sin(elapsed * 21.0 + s * 1.9 + fi * 3.1);
          const sc = Math.max(0.01, sp.scale * fade * twinkle);
          tmpPos.set(sp.x, sp.y, sp.z);
          tmpEuler.set(elapsed * 4.5 + s, elapsed * 3.8 + fi, 0);
          tmpQuat.setFromEuler(tmpEuler);
          tmpScale.setScalar(sc);
          tmpMat.compose(tmpPos, tmpQuat, tmpScale);
          fwSparkInst.setMatrixAt(fwSparkCount, tmpMat);
          tmpColor.setHex(sp.colorHex).multiplyScalar(0.55 + fadeCurve * 0.55);
          fwSparkInst.setColorAt(fwSparkCount, tmpColor);
          fwSparkCount += 1;
        }
      }
    }
    fwRocketInst.count = fwRocketCount;
    fwRocketInst.visible = fwRocketCount > 0;
    if (fwRocketCount > 0) {
      fwRocketInst.instanceMatrix.needsUpdate = true;
      if (fwRocketInst.instanceColor) fwRocketInst.instanceColor.needsUpdate = true;
    }
    fwSparkInst.count = fwSparkCount;
    fwSparkInst.visible = fwSparkCount > 0;
    if (fwSparkCount > 0) {
      fwSparkInst.instanceMatrix.needsUpdate = true;
      if (fwSparkInst.instanceColor) fwSparkInst.instanceColor.needsUpdate = true;
    }

    // 9) 3D 작전 깃발(웨이포인트) + 바닥 파동 링 + 출동 별빛 궤적 갱신
    if (activeOpFlag.active) {
      const gy = getGroundHeight(activeOpFlag.x, activeOpFlag.z);
      opBannerMat.uniforms["uTime"]!.value = elapsed;
      opRingMat.uniforms["uTime"]!.value = elapsed;

      opFlagGroup.position.set(activeOpFlag.x, gy, activeOpFlag.z);
      opFlagGroup.visible = true;
      opFinialMesh.rotation.y = elapsed * 2.4;
      opFinialMesh.position.y = 3.74 + Math.sin(elapsed * 3.4) * 0.06;

      opFlagRingMesh.position.set(activeOpFlag.x, gy + 0.09, activeOpFlag.z);
      opFlagRingMesh.visible = true;

      if (activeOpFlag.hasOrigin) {
        const dist = Math.hypot(activeOpFlag.x - activeOpFlag.originX, activeOpFlag.z - activeOpFlag.originZ);
        if (dist >= 1.5) {
          const sy = getGroundHeight(activeOpFlag.originX, activeOpFlag.originZ) + 1.45;
          const ty = gy + 2.35;
          const cx = (activeOpFlag.originX + activeOpFlag.x) * 0.5;
          const cz = (activeOpFlag.originZ + activeOpFlag.z) * 0.5;
          const cy = Math.max(sy, ty) + Math.max(3.2, Math.min(12.5, dist * 0.28));

          tmpQuat.identity();
          for (let ti = 0; ti < OP_TRAJ_COUNT; ti += 1) {
            const u = ((ti / OP_TRAJ_COUNT + elapsed * 0.36) % 1 + 1) % 1;
            const inv = 1 - u;
            const bx = inv * inv * activeOpFlag.originX + 2 * inv * u * cx + u * u * activeOpFlag.x;
            const by = inv * inv * sy + 2 * inv * u * cy + u * u * ty;
            const bz = inv * inv * activeOpFlag.originZ + 2 * inv * u * cz + u * u * activeOpFlag.z;
            const envelope = Math.sin(u * Math.PI);
            const sc = Math.max(0.02, (0.55 + envelope * 0.78) * (0.88 + 0.16 * Math.sin(elapsed * 7.0 + ti)));

            tmpPos.set(bx, by, bz);
            tmpScale.setScalar(sc);
            tmpMat.compose(tmpPos, tmpQuat, tmpScale);
            opTrajInst.setMatrixAt(ti, tmpMat);
            tmpColor.setHex(ti % 2 === 0 ? 0xfbbf24 : activeOpFlag.accentHex).multiplyScalar(0.75 + envelope * 0.35);
            opTrajInst.setColorAt(ti, tmpColor);
          }
          opTrajInst.count = OP_TRAJ_COUNT;
          opTrajInst.visible = true;
          opTrajInst.instanceMatrix.needsUpdate = true;
          if (opTrajInst.instanceColor) opTrajInst.instanceColor.needsUpdate = true;
        } else {
          opTrajInst.visible = false;
        }
      } else {
        opTrajInst.visible = false;
      }
    } else {
      opFlagGroup.visible = false;
      opFlagRingMesh.visible = false;
      opTrajInst.visible = false;
    }

    // 10) 별빛 비행(`F`) 유성 착지 예고 링 갱신 (0-GC 부드러운 위치 추적 + 페이드 인/아웃)
    const targetPreviewOpacity = landingPreviewState.active ? 1.0 : 0.0;
    const opacitySpeed = landingPreviewState.active ? 14.0 : 10.5;
    landingPreviewState.opacity +=
      (targetPreviewOpacity - landingPreviewState.opacity) * (1 - Math.exp(-safeDt * opacitySpeed));
    if (landingPreviewState.opacity > 0.005) {
      const followAlpha = 1 - Math.exp(-safeDt * 24.0);
      landingPreviewState.currentX += (landingPreviewState.targetX - landingPreviewState.currentX) * followAlpha;
      landingPreviewState.currentZ += (landingPreviewState.targetZ - landingPreviewState.currentZ) * followAlpha;
      const resolvedY = landingPreviewState.hasExplicitY
        ? landingPreviewState.targetY
        : getGroundHeight(landingPreviewState.currentX, landingPreviewState.currentZ);
      landingPreviewState.currentY += (resolvedY - landingPreviewState.currentY) * followAlpha;
      landingPreviewState.currentScale +=
        (landingPreviewState.targetScale - landingPreviewState.currentScale) * (1 - Math.exp(-safeDt * 12.0));

      const breath = 1.0 + Math.sin(elapsed * 4.2) * 0.045;
      const ringScale = landingPreviewState.currentScale * breath;
      landingPreviewGroup.position.set(
        landingPreviewState.currentX,
        landingPreviewState.currentY,
        landingPreviewState.currentZ,
      );
      landingRingMesh.scale.set(ringScale, 1.0, ringScale);
      landingBeamMesh.scale.set(landingPreviewState.currentScale, 1.0, landingPreviewState.currentScale);
      landingRingMat.uniforms["uTime"]!.value = elapsed;
      landingRingMat.uniforms["uOpacity"]!.value = landingPreviewState.opacity;
      landingBeamMat.uniforms["uTime"]!.value = elapsed;
      landingBeamMat.uniforms["uOpacity"]!.value = landingPreviewState.opacity;
      landingPreviewGroup.visible = true;
    } else {
      landingPreviewState.opacity = 0;
      landingPreviewGroup.visible = false;
    }

    // 11) 함대 기억 서고 은은한 청록 반딧불 책갈피 오라 갱신 (길드 회관 서고 창가 + 대상 사령관 실시간 추적)
    const reducedMotion = context?.reducedMotion === true;
    let activeMemorySlotCount = 0;
    let maxGuildEnvelope = 0;
    let memFireflyWrite = 0;
    let memBookmarkWrite = 0;

    const actorFirefliesCount =
      currentGraphicsQuality === "eco" ? MEMORY_ACTOR_FIREFLIES_ECO : MEMORY_ACTOR_FIREFLIES;
    const actorBookmarksCount =
      currentGraphicsQuality === "eco" ? MEMORY_ACTOR_BOOKMARKS_ECO : MEMORY_ACTOR_BOOKMARKS;
    const guildFirefliesCount =
      currentGraphicsQuality === "eco" ? MEMORY_GUILD_FIREFLIES_ECO : MEMORY_GUILD_FIREFLIES;
    const guildBookmarksCount =
      currentGraphicsQuality === "eco" ? MEMORY_GUILD_BOOKMARKS_ECO : MEMORY_GUILD_BOOKMARKS;

    for (let mi = 0; mi < MAX_MEMORY_AURAS; mi += 1) {
      const slot = memoryAuras[mi]!;
      if (!slot.active) continue;
      slot.age += safeDt;
      if (slot.age >= slot.duration) {
        slot.active = false;
        continue;
      }

      const fadeInSec = Math.min(MEMORY_AURA_FADE_IN_SEC, slot.duration * 0.25);
      const fadeOutSec = Math.min(MEMORY_AURA_FADE_OUT_SEC, slot.duration * 0.45);
      const remaining = slot.duration - slot.age;
      let env = 1.0;
      if (slot.age < fadeInSec && fadeInSec > 0) {
        const u = slot.age / fadeInSec;
        env = u * u * (3 - 2 * u);
      } else if (remaining < fadeOutSec && fadeOutSec > 0) {
        const u = Math.max(0, remaining / fadeOutSec);
        env = u * u * (3 - 2 * u);
      }

      activeMemorySlotCount += 1;
      if (env > maxGuildEnvelope) maxGuildEnvelope = env;

      let livePos = getActorPos?.(slot.actorId) ?? null;
      if (!livePos && slot.commodoreActorId !== slot.actorId) {
        livePos = getActorPos?.(slot.commodoreActorId) ?? null;
      }
      const cx = livePos ? livePos.x : slot.fallbackX;
      const cz = livePos ? livePos.z : slot.fallbackZ;
      const gy = getGroundHeight(cx, cz);

      // 대상 사령관 주변 청록 반딧불 (반경 0.65~1.30m, 높이 gy + 0.45~1.95m)
      for (let f = 0; f < actorFirefliesCount && memFireflyWrite < MAX_MEMORY_FIREFLIES; f += 1) {
        const frac = f / actorFirefliesCount;
        const speed = 0.14 + (f % 3) * 0.035;
        const life = reducedMotion ? (frac * 0.68 + 0.16) : (((elapsed * speed + frac + slot.seed * 0.13) % 1) + 1) % 1;
        const ang =
          slot.seed * 2.1 +
          f * 2.39996 +
          (reducedMotion ? 0 : elapsed * (0.26 + (f % 3) * 0.07));
        const baseR = 0.68 + (f % 4) * 0.18;
        const radius = reducedMotion ? baseR : baseR + Math.sin(elapsed * 0.9 + f * 1.4) * 0.07;
        const fx = cx + Math.cos(ang) * radius;
        const fz = cz + Math.sin(ang) * radius;
        const fy =
          gy +
          0.45 +
          life * 1.45 +
          (reducedMotion ? 0 : Math.sin(elapsed * 1.4 + f * 1.7 + slot.seed) * 0.05);
        const lifeEnv = reducedMotion ? 0.92 : Math.sin(life * Math.PI);
        const twinkle = reducedMotion ? 0.90 : 0.72 + 0.28 * Math.sin(elapsed * 2.9 + f * 2.3 + slot.seed);
        const fade = env * lifeEnv * twinkle;
        const scale = 0.72 + (f % 3) * 0.18;

        tmpPos.set(fx, fy, fz);
        tmpQuat.identity();
        tmpScale.setScalar(scale * (0.75 + 0.25 * env));
        tmpMat.compose(tmpPos, tmpQuat, tmpScale);
        memoryFireflyInst.setMatrixAt(memFireflyWrite, tmpMat);
        tmpColor.setHex(MEMORY_AURA_PALETTE[f % MEMORY_AURA_PALETTE.length]!);
        memoryFireflyInst.setColorAt(memFireflyWrite, tmpColor);
        memoryFireflyFadeArray[memFireflyWrite] = fade;
        memFireflyWrite += 1;
      }

      // 대상 사령관 주변 작은 반투명 책갈피 조각 (2~4개)
      for (let b = 0; b < actorBookmarksCount && memBookmarkWrite < MAX_MEMORY_BOOKMARKS; b += 1) {
        const frac = (b + 0.35) / actorBookmarksCount;
        const life = reducedMotion ? (0.32 + b * 0.20) : (((elapsed * 0.11 + frac + slot.seed * 0.21) % 1) + 1) % 1;
        const ang = slot.seed * 1.3 + b * 2.0944 + (reducedMotion ? 0 : elapsed * 0.22);
        const radius = 0.82 + (b % 3) * 0.16;
        const bx = cx + Math.cos(ang) * radius;
        const bz = cz + Math.sin(ang) * radius;
        const by =
          gy +
          0.72 +
          life * 1.10 +
          (reducedMotion ? 0 : Math.sin(elapsed * 1.2 + b * 2.1) * 0.06);
        const lifeEnv = reducedMotion ? 0.94 : Math.sin(life * Math.PI);
        const fade = env * lifeEnv;

        tmpPos.set(bx, by, bz);
        tmpEuler.set(
          reducedMotion ? 0.08 : Math.sin(elapsed * 1.1 + b * 1.7) * 0.22,
          ang + (reducedMotion ? 0.4 : elapsed * 0.48 + b),
          reducedMotion ? 0.06 : Math.cos(elapsed * 0.95 + b * 1.3) * 0.18,
        );
        tmpQuat.setFromEuler(tmpEuler);
        tmpScale.setScalar(0.86 + (b % 2) * 0.16);
        tmpMat.compose(tmpPos, tmpQuat, tmpScale);
        memoryBookmarkInst.setMatrixAt(memBookmarkWrite, tmpMat);
        tmpColor.setHex(MEMORY_AURA_PALETTE[(b + 1) % MEMORY_AURA_PALETTE.length]!);
        memoryBookmarkInst.setColorAt(memBookmarkWrite, tmpColor);
        memoryBookmarkFadeArray[memBookmarkWrite] = fade;
        memBookmarkWrite += 1;
      }
    }

    if (activeMemorySlotCount > 0 && maxGuildEnvelope > 0.004) {
      const hx = PLAZA_LAYOUT.guildHall.x;
      const hz = PLAZA_LAYOUT.guildHall.z;
      const hRot = PLAZA_LAYOUT.guildHall.rotationY;
      const cosH = Math.cos(hRot);
      const sinH = Math.sin(hRot);
      const hgy = getGroundHeight(hx, hz);

      // 길드 회관 전면·측면 서고 창가 반딧불 (높이 gy + 1.4m ~ 3.4m, 외벽에 파묻히지 않게 앞쪽/좌우 여유 확보)
      for (let f = 0; f < guildFirefliesCount && memFireflyWrite < MAX_MEMORY_FIREFLIES; f += 1) {
        const frac = f / guildFirefliesCount;
        const speed = 0.11 + (f % 4) * 0.024;
        const life = reducedMotion ? (0.18 + frac * 0.68) : (((elapsed * speed + frac * 1.37) % 1) + 1) % 1;
        const zone = f % 4;
        let lx = 0;
        let lz = 2.08;
        let baseY = 1.42;
        if (zone === 0) {
          // 전면 좌측 서고 창가 앞쪽
          lx = -1.62 + Math.sin(f * 2.7) * 0.56;
          lz = 2.56 + (f % 3) * 0.22;
          baseY = 1.46;
        } else if (zone === 1) {
          // 전면 우측 서고 창가 앞쪽
          lx = 1.62 + Math.cos(f * 2.3) * 0.56;
          lz = 2.56 + (f % 3) * 0.22;
          baseY = 1.46;
        } else if (zone === 2) {
          // 전면 중앙 상단 다락 서고 창가 앞쪽
          lx = Math.sin(f * 3.1) * 0.92;
          lz = 2.72 + (f % 2) * 0.24;
          baseY = 2.15;
        } else {
          // 좌우 측면 창가 앞쪽
          const sideSign = f % 8 < 4 ? -1 : 1;
          lx = sideSign * (2.82 + (f % 2) * 0.24);
          lz = 0.72 + Math.cos(f * 1.9) * 0.72;
          baseY = 1.52;
        }
        if (!reducedMotion) {
          lx += Math.sin(elapsed * 0.85 + f * 1.61) * 0.16;
          lz += Math.cos(elapsed * 0.72 + f * 1.29) * 0.12;
        }
        const wx = hx + lx * cosH + lz * sinH;
        const wz = hz - lx * sinH + lz * cosH;
        const wy = hgy + Math.min(3.4, baseY + life * 1.62);
        const lifeEnv = reducedMotion ? 0.92 : Math.sin(life * Math.PI);
        const twinkle = reducedMotion ? 0.90 : 0.70 + 0.30 * Math.sin(elapsed * 2.5 + f * 1.9);
        const fade = maxGuildEnvelope * lifeEnv * twinkle;
        const scale = 0.78 + (f % 3) * 0.18;

        tmpPos.set(wx, wy, wz);
        tmpQuat.identity();
        tmpScale.setScalar(scale * (0.78 + 0.22 * maxGuildEnvelope));
        tmpMat.compose(tmpPos, tmpQuat, tmpScale);
        memoryFireflyInst.setMatrixAt(memFireflyWrite, tmpMat);
        tmpColor.setHex(MEMORY_AURA_PALETTE[f % MEMORY_AURA_PALETTE.length]!);
        memoryFireflyInst.setColorAt(memFireflyWrite, tmpColor);
        memoryFireflyFadeArray[memFireflyWrite] = fade;
        memFireflyWrite += 1;
      }

      // 길드 회관 서고 창가 앞쪽 반투명 책갈피 조각
      for (let b = 0; b < guildBookmarksCount && memBookmarkWrite < MAX_MEMORY_BOOKMARKS; b += 1) {
        const frac = (b + 0.25) / guildBookmarksCount;
        const life = reducedMotion ? (0.24 + frac * 0.56) : (((elapsed * 0.095 + frac) % 1) + 1) % 1;
        const slotKind = b % 3;
        let lx = slotKind === 0 ? -1.62 : slotKind === 1 ? 1.62 : (b % 2 === 0 ? -0.58 : 0.58);
        let lz = slotKind === 2 ? 2.86 : 2.66;
        if (!reducedMotion) {
          lx += Math.sin(elapsed * 0.68 + b * 2.1) * 0.22;
          lz += Math.cos(elapsed * 0.55 + b * 1.7) * 0.10;
        }
        const wx = hx + lx * cosH + lz * sinH;
        const wz = hz - lx * sinH + lz * cosH;
        const wy = hgy + 1.58 + life * 1.62;
        const lifeEnv = reducedMotion ? 0.94 : Math.sin(life * Math.PI);
        const fade = maxGuildEnvelope * lifeEnv;

        tmpPos.set(wx, wy, wz);
        tmpEuler.set(
          reducedMotion ? 0.06 : Math.sin(elapsed * 0.95 + b * 1.4) * 0.20,
          hRot + (reducedMotion ? (b - 2) * 0.25 : Math.sin(elapsed * 0.62 + b * 1.8) * 0.55),
          reducedMotion ? 0.05 : Math.cos(elapsed * 0.88 + b * 1.2) * 0.16,
        );
        tmpQuat.setFromEuler(tmpEuler);
        tmpScale.setScalar(0.95 + (b % 2) * 0.16);
        tmpMat.compose(tmpPos, tmpQuat, tmpScale);
        memoryBookmarkInst.setMatrixAt(memBookmarkWrite, tmpMat);
        tmpColor.setHex(MEMORY_AURA_PALETTE[b % MEMORY_AURA_PALETTE.length]!);
        memoryBookmarkInst.setColorAt(memBookmarkWrite, tmpColor);
        memoryBookmarkFadeArray[memBookmarkWrite] = fade;
        memBookmarkWrite += 1;
      }

      // 길드 회관 전면 좌·우 서고 창가 은은한 청록 잔광 (외벽 앞쪽, 낮은 불투명도)
      for (let wi = 0; wi < MEMORY_WINDOW_GLOW_COUNT; wi += 1) {
        const sideSign = wi === 0 ? -1 : 1;
        const lx = sideSign * 1.62;
        const lz = 2.48;
        const wx = hx + lx * cosH + lz * sinH;
        const wz = hz - lx * sinH + lz * cosH;
        const wy = hgy + 1.88;
        const breath = reducedMotion ? 1.0 : 0.97 + Math.sin(elapsed * 1.4 + wi * 1.6) * 0.04;

        tmpPos.set(wx, wy, wz);
        tmpEuler.set(0, hRot + sideSign * 0.14, 0);
        tmpQuat.setFromEuler(tmpEuler);
        tmpScale.setScalar(breath);
        tmpMat.compose(tmpPos, tmpQuat, tmpScale);
        memoryWindowGlowInst.setMatrixAt(wi, tmpMat);
      }

      memoryWindowGlowMat.uniforms["uTime"]!.value = elapsed;
      memoryWindowGlowMat.uniforms["uNight"]!.value = nightFactor;
      memoryWindowGlowMat.uniforms["uOpacity"]!.value = maxGuildEnvelope;
      memoryWindowGlowInst.count = MEMORY_WINDOW_GLOW_COUNT;
      memoryWindowGlowInst.visible = true;
      memoryWindowGlowInst.instanceMatrix.needsUpdate = true;
    } else if (memoryWindowGlowInst.visible) {
      memoryWindowGlowInst.count = 0;
      memoryWindowGlowInst.visible = false;
      memoryWindowGlowMat.uniforms["uOpacity"]!.value = 0;
    }

    memoryFireflyMat.uniforms["uNight"]!.value = nightFactor;
    memoryFireflyInst.count = memFireflyWrite;
    memoryFireflyInst.visible = memFireflyWrite > 0;
    if (memFireflyWrite > 0) {
      memoryFireflyInst.instanceMatrix.needsUpdate = true;
      if (memoryFireflyInst.instanceColor) memoryFireflyInst.instanceColor.needsUpdate = true;
      memoryFireflyFadeAttr.needsUpdate = true;
    }

    memoryBookmarkMat.uniforms["uNight"]!.value = nightFactor;
    memoryBookmarkInst.count = memBookmarkWrite;
    memoryBookmarkInst.visible = memBookmarkWrite > 0;
    if (memBookmarkWrite > 0) {
      memoryBookmarkInst.instanceMatrix.needsUpdate = true;
      if (memoryBookmarkInst.instanceColor) memoryBookmarkInst.instanceColor.needsUpdate = true;
      memoryBookmarkFadeAttr.needsUpdate = true;
    }

    initializedSnapshot = true;
  }

  function dispose(): void {
    prevActorSig.clear();
    prevCompletedByVillage.clear();
    villageFlashTimer.clear();
    coveredCommodores.clear();
    activeActorIdScratch.clear();
    activeVillageIdScratch.clear();
    lastVillagesRef = null;
    lastActorsRef = null;
    cachedSkyRingsVillagesRef = null;
    cachedVillageActorKey.length = 0;
    cachedVillageProgress01.length = 0;
    cachedVillageReviewAlert.length = 0;
    lanternHaloInst.dispose();
    lanternMistInst.dispose();
    attentionFireflyInst.dispose();
    aerialBeaconInst.dispose();
    orbInst.dispose();
    trailInst.dispose();
    crystalOuterInst.dispose();
    crystalCoreInst.dispose();
    skyRingOuterInst.dispose();
    skyRingCoreInst.dispose();
    skyRingRuneInst.dispose();
    archSegInst.dispose();
    sharedArcSegInst.dispose();
    sharedArcNodeInst.dispose();
    sharedArcPearlInst.dispose();
    campaignArcSegInst.dispose();
    campaignArcNodeInst.dispose();
    campaignArcPearlInst.dispose();
    mailboxBodyInst.dispose();
    mailboxRimInst.dispose();
    mailboxSealInst.dispose();
    mailboxHaloInst.dispose();
    workHoloRingInst.dispose();
    workSparkInst.dispose();
    fwRocketInst.dispose();
    fwSparkInst.dispose();
    opTrajInst.dispose();
    memoryFireflyInst.dispose();
    memoryBookmarkInst.dispose();
    memoryWindowGlowInst.dispose();
    lanternHaloGeo.dispose();
    lanternHaloMat.dispose();
    lanternMistGeo.dispose();
    lanternMistMat.dispose();
    attentionFireflyGeo.dispose();
    attentionFireflyMat.dispose();
    aerialBeaconGeo.dispose();
    aerialBeaconMat.dispose();
    orbGeo.dispose();
    orbMat.dispose();
    trailGeo.dispose();
    trailMat.dispose();
    crystalOuterGeo.dispose();
    crystalOuterMat.dispose();
    crystalCoreGeo.dispose();
    crystalCoreMat.dispose();
    skyRingOuterGeo.dispose();
    skyRingOuterMat.dispose();
    skyRingCoreGeo.dispose();
    skyRingCoreMat.dispose();
    smallOctaGeo.dispose();
    skyRingRuneMat.dispose();
    archSegGeo.dispose();
    archSegMat.dispose();
    sharedArcSegGeo.dispose();
    sharedArcSegMat.dispose();
    sharedArcNodeGeo.dispose();
    sharedArcNodeMat.dispose();
    sharedArcPearlGeo.dispose();
    sharedArcPearlMat.dispose();
    campaignArcSegGeo.dispose();
    campaignArcSegMat.dispose();
    campaignArcNodeGeo.dispose();
    campaignArcNodeMat.dispose();
    campaignArcPearlGeo.dispose();
    campaignArcPearlMat.dispose();
    mailboxBodyGeo.dispose();
    mailboxBodyMat.dispose();
    mailboxRimGeo.dispose();
    mailboxBrassMat.dispose();
    mailboxSealGeo.dispose();
    mailboxHaloGeo.dispose();
    mailboxHaloMat.dispose();
    workHoloRingGeo.dispose();
    workHoloRingMat.dispose();
    workSparkMat.dispose();
    fwRocketGeo.dispose();
    fwSparkGeo.dispose();
    fwParticleMat.dispose();
    opPoleGeo.dispose();
    opPoleMat.dispose();
    opFinialGeo.dispose();
    opFinialMat.dispose();
    opBannerGeo.dispose();
    opBannerMat.dispose();
    opRingGeo.dispose();
    opRingMat.dispose();
    opTrajGeo.dispose();
    opTrajMat.dispose();
    landingRingGeo.dispose();
    landingRingMat.dispose();
    landingBeamGeo.dispose();
    landingBeamMat.dispose();
    memoryFireflyGeo.dispose();
    memoryFireflyMat.dispose();
    memoryBookmarkGeo.dispose();
    memoryBookmarkMat.dispose();
    memoryWindowGlowGeo.dispose();
    memoryWindowGlowMat.dispose();
    scene.remove(root);
  }

  return {
    spawnCourier,
    setSkyRingsVisible,
    checkSkyRingPass,
    resetSkyRingCombo,
    getNearestReadySkyRing,
    syncWorkingVillages,
    triggerVillageFirework,
    setOperationFlag,
    setLandingPreview,
    spawnJointMissionArch,
    setSharedTheaterArcs,
    setCampaignStarlightArcs,
    triggerMemoryConsolidationAura,
    getActiveMemoryAuraCount,
    setGraphicsQuality(quality) {
      currentGraphicsQuality = quality;
    },
    update,
    dispose,
  };
}
