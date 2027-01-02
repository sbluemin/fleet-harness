import { propCrown, propFit } from "../props/prop-outfit.js";
import { worldBasicProp, WORLD_PROP_SLOTS, type WorldOutfit } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import type { PropAttachments } from "../props/attachments.js";
import type { AdmiralStarState, WorldAdmiralCape, WorldAdmiralHat, WorldAdmiralTrail } from "@fleet-console/protocol/features/admiral/shared/contracts";
import {
  BackSide,
  BoxGeometry,
  CircleGeometry,
  Color,
  DoubleSide,
  GLSL3,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OctahedronGeometry,
  Quaternion,
  ShaderMaterial,
  SphereGeometry,
  Vector2,
  Vector3,
  Vector4,
} from "three";

import type { MongleActivity, MongleRole, MongleShape, MongleState, QuakerMorph } from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import {
  ACTOR_FRAGMENT,
  ACTOR_VERTEX,
  BEACON_HALO_FRAGMENT,
  BEACON_HALO_VERTEX,
  CONTACT_AO_FRAGMENT,
  CONTACT_AO_VERTEX,
} from "../look/actor-glsl.js";
import { ADMIRAL_STATE_CODE, resolveAdmiralStarRgb } from "../look/admiral-glsl.js";
import { ADMIRAL_CAPE_CODE, ADMIRAL_HAT_CODE } from "../look/hat-glsl.js";
import {
  MONGLE_ACTIVITY_CODE,
  MONGLE_ROLE_CODE,
  MONGLE_SHAPE_CODE,
  MONGLE_STATE_CODE,
  PLUSH_VIVID_TONES,
  QUAKER_MORPH_CODE,
  QUAKER_PASTEL_TONES,
} from "../look/mongle-palette.js";
import {
  applyAdmiralRig,
  applyAdmiralWorkPose,
  blendTowardStand,
  computeActorAnimRigFor,
  createEmptyActorRig,
  hasWorldActivityProp,
  isRigReducedMotion,
  resolveRigTransitionDuration,
  WORLD_ANIM_CODE,
  WORLD_EXPRESSION_CODE,
  type ActorAnimRig,
  type WorldAnimMode,
  type WorldExpression,
} from "../motion/actor-motion.js";
import {
  admiralWorkSlot,
  admiralWorkTime,
  createAdmiralWorkPose,
  resolveAdmiralWorkKind,
  sampleAdmiralWorkPose,
  type AdmiralWorkKind,
} from "../motion/admiral-work-motion.js";
import { clamp, mix, smoothstep } from "../motion/math.js";

/**
 * 걸어 다니는 3D 몸. 생김새는 `look/`, 자세는 `motion/`에서 받아 three.js 장면에 세운다.
 *
 * - 제독모(Admiral Cap) 상단 솜결 번짐 방지 마스킹 및 낮 시간대 알베도 클램핑 적용
 * - 발밑 3D 타깃 링(선택 시 황동빛 링 · `[E]` 근접 시 하늘빛 링) 및 다이아몬드 승인 비콘 포함
 */

export interface MongleActorRigParams {
  readonly baseId: number;
  readonly shape: MongleShape;
  readonly tone: IdentityTone;
  readonly quaker: QuakerMorph | null;
  /** true이면 주인공 전용 「⭐ 별빛 요정 몽글이 (Starlight Spirit)」 SDF 외형으로 렌더링한다. */
  readonly starlight?: boolean | undefined;
  readonly role: MongleRole;
  readonly scale: number;
  /** 제독의 후광을 콘솔 아바타와 같은 색과 세기로 그린다. 켜지 않으면 더 월드의 후광 그대로다. */
  readonly consoleAura?: boolean | undefined;
  /** 별도 렌더러를 쓰는 무대가 직접 소유하고 해제하는 재질. */
  readonly rendererMaterials?: Pick<SharedMongleRigResources, "shadowMat" | "crateMat">;
  readonly onPropsReady?: (() => void) | undefined;
}

export interface MongleActorRig {
  readonly propLabelHeight: number;
  readonly basicTrail: WorldAdmiralTrail;
  projectPropBounds: PropAttachments["projectBounds"];
  setOutfit(outfit: WorldOutfit | undefined): void;
  readonly group: Group;
  /** 제독 아바타 바디 톤 · 모자 · 망토를 실시간 변경한다. */
  setAdmiralStyle(tone: IdentityTone, hat: WorldAdmiralHat, cape?: WorldAdmiralCape): void;
  /** 제독 망토(`starlight` / `hero` / `forest` / `none`)를 실시간 변경한다. */
  setCape(cape: WorldAdmiralCape): void;
  /** 사령관/제독 선물 모자(`admiral` / `crown` / `explorer` / `none`, `null`이면 기본 외형 복원)를 실시간 적용한다. */
  setHat(hat: WorldAdmiralHat | null): void;
  /** 우천 시 초록 연잎 우산 전개 강도(`0..1`)를 실시간 설정한다. */
  setRainUmbrella(v: number): void;
  /** 야간 별빛 제독 자체 발광 황금 림 오라 강도(`0..1`)를 실시간 설정한다. */
  setNightGlow(v: number): void;
  updatePose(options: {
    readonly x: number;
    readonly groundY: number;
    readonly footX?: number;
    readonly footY?: number;
    readonly liftY: number;
    readonly z: number;
    readonly yaw: number;
    readonly state: MongleState;
    readonly activity: MongleActivity | null;
    readonly carrying: boolean;
    readonly needsAttention: boolean;
    readonly isSelected?: boolean | undefined;
    readonly isNearPlayer?: boolean | undefined;
    readonly isHovered?: boolean | undefined;
    readonly elapsed: number;
    readonly fuzz: number;
    readonly sunDir: Vector3;
    readonly worldTint: Vector3;
    readonly viewProj: import("three").Matrix4;
    readonly admiralStarState?: AdmiralStarState | undefined;
    readonly admiralTrail?: WorldAdmiralTrail | undefined;
    /** `consoleAura`일 때 밝은 바탕이면 콘솔 아바타처럼 후광을 옅게 한다. */
    readonly lightBackground?: boolean | undefined;
    /** 일하는 몸짓을 접고 숨만 쉰다. 사람이 제독을 끌고 있을 때 쓴다. */
    readonly admiralWorkHeld?: boolean | undefined;
    /** 일하는 몸짓의 시각(초). 앞으로의 모습을 미리 그릴 때만 넘기고, 넘기지 않으면 지금 시각을 쓴다. */
    readonly admiralWorkTimeSec?: number | undefined;
    readonly worldAnim?: WorldAnimMode | undefined;
    readonly expression?: WorldExpression | undefined;
    readonly animPhase?: number | undefined;
    readonly moveSpeed?: number | undefined;
    readonly jumpVel?: number | undefined;
    readonly landSquash?: number | undefined;
    readonly lookYaw?: number | undefined;
    readonly lookPitch?: number | undefined;
    readonly blush?: number | undefined;
    readonly hatBounce?: number | undefined;
    readonly flightRoll?: number | undefined;
    readonly flightPitch?: number | undefined;
    readonly rainUmbrella?: number | undefined;
    readonly snowWeather?: number | undefined;
    readonly nightGlow?: number | undefined;
    /** 현재 장면의 밤 가중치(`0` 낮 .. `1` 밤, 야간 쿨 앰비언트·접지 음영·호버 외곽선 보정용). */
    readonly sceneNight?: number | undefined;
    /** 가까운 등불·모닥불 방향의 월드 단위 벡터(호박빛 림·반사광용). */
    readonly warmLightDir?: Vector3 | undefined;
    /** 가까운 등불·모닥불 림 강도(`0..1`). */
    readonly warmLightStrength?: number | undefined;
    /** 2D 스테이징(컴패니언)용 접지 음영 디스크 X축 보정 기울기(rad, 기본 0=수평 지면). */
    readonly contactTilt?: number | undefined;
    /** 접지 음영 디스크의 `groundY` 기준 높이 오프셋(미지정 시 스케일 비례 기본값). */
    readonly contactOffsetY?: number | undefined;
    /** 발밑 땅의 기울기: +x, +z로 1m 갈 때 오르는 높이. 넘기지 않으면 접지 음영은 수평이다. */
    readonly groundSlopeX?: number | undefined;
    readonly groundSlopeZ?: number | undefined;
    /** 하던 몸짓과 강조를 걷고 선 자세로 돌아온 만큼(`0..1`). 넘기는 동안 넘기기 직전의 자세에서 이어진다. */
    readonly stand?: number | undefined;
    /** 0보다 크면 정지 유휴가 이 길이(초)로 매끄럽게 되풀이되도록 박자를 맞춘다. */
    readonly loopSec?: number | undefined;
  }): void;
  /** 외곽 아웃라인(호버·근접·선택) 페이드 전환이 아직 진행 중인지 반환한다(컴패니언 온디맨드 rAF 제어용). */
  isHoverTransitioning(): boolean;
  /** 제독이 일하는 몸짓을 하는 중인지 반환한다(컴패니언이 그리는 횟수를 정할 때 쓴다). */
  isWorkMotionActive(): boolean;
  dispose(): void;
}

interface SharedMongleRigResources {
  readonly cubeGeo: BoxGeometry;
  readonly shadowSphereGeo: SphereGeometry;
  readonly contactGeo: CircleGeometry;
  readonly crateGeo: BoxGeometry;
  readonly beaconGemGeo: OctahedronGeometry;
  readonly shadowMat: MeshBasicMaterial;
  readonly crateMat: MeshStandardMaterial;
  readonly beaconMat: MeshStandardMaterial;
}

let sharedRigResources: SharedMongleRigResources | null = null;
let sharedRigRefCount = 0;

function getSharedMongleRigResources(): SharedMongleRigResources {
  if (sharedRigResources) return sharedRigResources;
  const cubeGeo = new BoxGeometry(2, 2, 2);
  cubeGeo.computeBoundingSphere();
  const shadowSphereGeo = new SphereGeometry(0.55, 10, 8);
  const contactGeo = new CircleGeometry(1.12, 32);
  contactGeo.rotateX(-Math.PI * 0.5);
  const crateGeo = new BoxGeometry(0.38, 0.38, 0.38);
  // 부드럽게 세분화된 소형 별빛 물방울 젬(기존 각진 0.18 팔면체 대체)
  const beaconGemGeo = new OctahedronGeometry(0.095, 2);
  const shadowMat = new MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  const crateMat = new MeshStandardMaterial({ color: 0xfbbf24, emissive: 0xf59e0b, emissiveIntensity: 0.55, roughness: 0.35 });
  const beaconMat = new MeshStandardMaterial({
    color: 0xfff5d8,
    emissive: 0xfde68a,
    emissiveIntensity: 0.54,
    roughness: 0.34,
    metalness: 0.06,
    transparent: true,
    opacity: 0.92,
  });
  sharedRigResources = {
    cubeGeo,
    shadowSphereGeo,
    contactGeo,
    crateGeo,
    beaconGemGeo,
    shadowMat,
    crateMat,
    beaconMat,
  };
  return sharedRigResources;
}

/** 월드 런타임이 공용 액터 지오메트리·머티리얼 풀의 참조를 잡는다(중첩 마운트 보호). */
export function acquireSharedMongleRigResources(): SharedMongleRigResources {
  sharedRigRefCount += 1;
  return getSharedMongleRigResources();
}

/** 월드 런타임 종료 시 참조를 놓고, 마지막 참조(0)일 때만 dispose해 이전 WebGLRenderer 연결을 끊는다. */
export function releaseSharedMongleRigResources(): void {
  if (sharedRigRefCount > 0) sharedRigRefCount -= 1;
  if (sharedRigRefCount > 0) return;
  disposeSharedMongleRigResources();
}

/** 활성 참조가 없을 때 공용 액터 지오메트리·머티리얼을 dispose한다. */
export function disposeSharedMongleRigResources(): void {
  if (sharedRigRefCount > 0 || !sharedRigResources) return;
  const res = sharedRigResources;
  sharedRigResources = null;
  res.cubeGeo.dispose();
  res.shadowSphereGeo.dispose();
  res.contactGeo.dispose();
  res.crateGeo.dispose();
  res.beaconGemGeo.dispose();
  res.shadowMat.dispose();
  res.crateMat.dispose();
  res.beaconMat.dispose();
}

const CONTACT_UP = new Vector3(0, 1, 0);
const contactNormal = new Vector3();
const contactSlope = new Quaternion();

// 보조 머티리얼은 getSharedMongleRigResources() 가 월드 수명 동안 1회 지연 생성한다.

/** 진급 퀘이커 기본 외형(선물 모자 미지정)에서 사용하는 사령관 전용 약모 코드. */
const QUAKER_DEFAULT_HAT_CODE = 5;

const TRAIL_CODE: Record<WorldAdmiralTrail, number> = {
  none: 0, stardust: 1, sakura: 2, rainbow: 3,
};

export function createMongleActorRig(params: MongleActorRigParams): MongleActorRig {
  const group = new Group();
  const isStarlight = params.starlight === true;
  const isQuaker = !isStarlight && Boolean(params.quaker);
  const body = isStarlight ? "admiral" : isQuaker ? "quaker" : params.shape;
  const actorKind = isStarlight ? 2 : isQuaker ? 1 : 0;
  const consoleAura = isStarlight && params.consoleAura === true;
  const phaseVal = params.baseId * 1.73;
  const boundRad = isStarlight ? 1.62 : 1.56;
  const initRgb = isStarlight
    ? resolveAdmiralStarRgb(params.tone)
    : params.quaker
      ? QUAKER_PASTEL_TONES[params.quaker]
      : PLUSH_VIVID_TONES[params.tone];
  const initR = initRgb[0];
  const initG = initRgb[1];
  const initB = initRgb[2];

  const charCenter = new Vector3();
  const rig0 = new Vector4(0, 0, 0, 0);
  const rig1 = new Vector4(1, 1, 1, 0);
  const rig2 = new Vector4(0, 0, 0, 1);
  const rig3 = new Vector4(0, 0, 0, 0);
  const wingFwd = new Vector2();
  const rig4 = new Vector4(0, 0, 0, 0);
  const rigCurr = createEmptyActorRig();
  const rigPrev = createEmptyActorRig();
  const animInputsScratch: {
    isStarlight: boolean;
    isQuaker: boolean;
    expression: number;
    animPhase: number;
    moveSpeed: number;
    jumpVel: number;
    hatBounce: number;
    loopSec: number;
  } = {
    isStarlight,
    isQuaker,
    expression: 0,
    animPhase: 0,
    moveSpeed: 0,
    jumpVel: 0,
    hatBounce: 0,
    loopSec: 0,
  };

  const mat = new ShaderMaterial({
    glslVersion: GLSL3,
    side: BackSide,
    transparent: true,
    depthWrite: true,
    defines: {
      ACTOR_KIND: actorKind,
      ...(consoleAura ? { ADMIRAL_CONSOLE_AURA: 1 } : {}),
    },
    uniforms: {
      uViewProj: { value: new Matrix4() },
      uCharCenter: { value: charCenter },
      uCharScale: { value: params.scale },
      uBoundRad: { value: boundRad },
      uCharYaw: { value: 0 },
      uTime: { value: 0 },
      uPhase: { value: phaseVal },
      uFuzz: { value: 1.05 },
      uBaseId: { value: params.baseId },
      uShape: { value: params.quaker ? 10 : MONGLE_SHAPE_CODE[params.shape] },
      uQuaker: { value: params.quaker ? QUAKER_MORPH_CODE[params.quaker] : 0 },
      uState: { value: 0 },
      uActivity: { value: 0 },
      uPrevState: { value: 0 },
      uPrevActivity: { value: 0 },
      uRole: { value: MONGLE_ROLE_CODE[params.role] },
      uHat: { value: isQuaker ? QUAKER_DEFAULT_HAT_CODE : 0 },
      uGiftHat: { value: -1 },
      uCape: { value: isStarlight ? 0 : 3 },
      // 제독 등판(-.396)을 기준으로 같은 망토를 체형별 등판에 맞춘다.
      uCapeOffset: { value: propFit[body][2] - propFit.admiral[2] },
      uAdmiralState: { value: -1 },
      uTrail: { value: 0 },
      uWorldAnim: { value: 0 },
      uPrevWorldAnim: { value: 0 },
      uAnimPhase: { value: 0 },
      uMoveSpeed: { value: 0 },
      uJumpVel: { value: 0 },
      uBlush: { value: 0 },
      uRainUmbrella: { value: 0 },
      uHeadClearance: { value: new Vector2() },
      uSnowWeather: { value: 0 },
      uNightGlow: { value: 0 },
      uSceneNight: { value: 0 },
      uHover: { value: 0 },
      uBaseCol: { value: new Vector3(initR, initG, initB) },
      uWorldLightDir: { value: new Vector3(0.5, 0.85, 0.4) },
      uWorldTint: { value: new Vector3(1, 1, 1) },
      uWarmLightDir: { value: new Vector3(0.5, 0.35, 0.7).normalize() },
      uWarmLightStrength: { value: 0 },
      uLoopZero: { value: 0 },
      uLoop: { value: 0 },
      ...(consoleAura ? { uAuraGain: { value: 0.66 } } : {}),
      uPropPasses: { value: 0 },
      uPropScaleIn: { value: 1.0 },
      uPropScaleOut: { value: 0.0 },
      uRig0: { value: rig0 },
      uRig1: { value: rig1 },
      uRig2: { value: rig2 },
      uRig3: { value: rig3 },
      uRig4: { value: rig4 },
      uWingFwd: { value: wingFwd },
      uRigExprMode: { value: 0 },
    },
    vertexShader: ACTOR_VERTEX,
    fragmentShader: ACTOR_FRAGMENT,
  });
  mat.customProgramCacheKey = () => `mongle-actor-${actorKind}${consoleAura ? "-console-aura" : ""}`;

  const shared = getSharedMongleRigResources();
  const { shadowMat, crateMat } = params.rendererMaterials ?? shared;

  // 실제 바운딩 큐브 크기(boundRad * scale)와 일치시켜 카메라 프러스텀 컬링을 정확히 활성화한다.
  const volumeMesh = new Mesh(shared.cubeGeo, mat);
  volumeMesh.scale.setScalar(boundRad * params.scale);
  volumeMesh.frustumCulled = true;
  volumeMesh.renderOrder = 10;
  group.add(volumeMesh);

  // 보이지 않는 그림자 캐스터 코어
  const shadowCaster = new Mesh(shared.shadowSphereGeo, shadowMat);
  shadowCaster.castShadow = true;
  shadowCaster.userData["isShadowCaster"] = true;
  shadowCaster.scale.setScalar(params.scale);
  group.add(shadowCaster);

  // 발밑 소프트 방사형 접지 접촉 음영 (Contact AO — 더 월드 지면·데스크톱 컴패니언 공용, 고도 연동 감쇠)
  const contactMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    uniforms: {
      uOpacity: { value: 0.78 },
      uSceneNight: { value: 0 },
    },
    vertexShader: CONTACT_AO_VERTEX,
    fragmentShader: CONTACT_AO_FRAGMENT,
  });
  const contactDisc = new Mesh(shared.contactGeo, contactMat);
  contactDisc.scale.setScalar(params.scale);
  contactDisc.renderOrder = 4;
  group.add(contactDisc);

  // 결과 운반용 3D 선물 상자 & 사령관 정체성 색을 머금은 은은한 별빛 물방울 비콘
  const crateMesh = new Mesh(shared.crateGeo, crateMat);
  crateMesh.visible = false;
  group.add(crateMesh);

  const beaconRigMat = shared.beaconMat.clone();
  const beaconTintColor = new Color(initR, initG, initB);
  const beaconWarmCream = new Color(0xfff6dc);
  const beaconWarmGold = new Color(0xfde68a);
  beaconRigMat.color.copy(beaconWarmCream).lerp(beaconTintColor, 0.46);
  beaconRigMat.emissive.copy(beaconWarmGold).lerp(beaconTintColor, 0.40);
  const beaconMesh = new Mesh(shared.beaconGemGeo, beaconRigMat);
  beaconMesh.visible = false;
  beaconMesh.renderOrder = 11;
  group.add(beaconMesh);

  const beaconHaloColor = new Color(beaconWarmGold).lerp(beaconTintColor, 0.50);
  const beaconHaloMat = new ShaderMaterial({
    glslVersion: GLSL3,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uColor: { value: new Vector3(beaconHaloColor.r, beaconHaloColor.g, beaconHaloColor.b) },
      uOpacity: { value: 0.30 },
    },
    vertexShader: BEACON_HALO_VERTEX,
    fragmentShader: BEACON_HALO_FRAGMENT,
  });
  const beaconHaloMesh = new Mesh(shared.beaconGemGeo, beaconHaloMat);
  beaconHaloMesh.visible = false;
  beaconHaloMesh.renderOrder = 10;
  group.add(beaconHaloMesh);

  let poseInitialized = false;
  let currWorldAnimCode = 0;
  let currStateCode = 0;
  let currActivityCode = 0;
  let prevWorldAnimCode = 0;
  let prevStateCode = 0;
  let prevActivityCode = 0;
  let animBlend = 1.0;
  let animBlendDur = 0.34;
  let lastPoseElapsed = -1;
  let hoverAlpha = 0.0;
  let hoverTarget = 0.0;
  /** 선 자세로 돌아오기 시작한 순간의 모습. `stand`를 넘기지 않는 곳에서는 늘 비어 있다. */
  let standFrom: { readonly rig: ActorAnimRig; readonly hover: number; readonly blush: number } | null = null;
  const workPose = createAdmiralWorkPose();
  let workGain = 0;
  let workGesture = 1;
  let workKind: AdmiralWorkKind | null = null;
  let workSlot: number | null = null;

  let baseHat = isQuaker ? QUAKER_DEFAULT_HAT_CODE : 0;
  let baseGiftHat = -1;
  let baseCape = isStarlight ? 0 : 3;
  let basicTrail: WorldAdmiralTrail = "none";
  let props: PropAttachments | undefined;
  let outfitVersion = 0;
  let propLabelHeight = 0;
  return {
    group,
    get propLabelHeight() { return propLabelHeight; },
    get basicTrail() { return basicTrail; },
    projectPropBounds(view, add) { props?.projectBounds(view, add); },
    setOutfit(outfit) {
      const version = ++outfitVersion;
      if (!isStarlight) {
        const hat = worldBasicProp(outfit?.head);
        const cape = worldBasicProp(outfit?.back);
        const trail = worldBasicProp(outfit?.trail);
        if (params.role === "commander") this.setHat(hat?.slot === "head" ? hat.value : null);
        this.setCape(cape?.slot === "back" ? cape.value : "none");
        basicTrail = trail?.slot === "trail" ? trail.value : "none";
      }
      if (!outfit || !WORLD_PROP_SLOTS.some(slot => outfit[slot] && !worldBasicProp(outfit[slot]))) {
        props?.dispose();
        props = undefined;
        return;
      }
      void import("../props/attachments.js").then(async ({ PropAttachments }) => {
        if (version !== outfitVersion) return;
        props ??= new PropAttachments(group, params.scale, propCrown(body), body);
        await props.set(outfit);
        if (version === outfitVersion) params.onPropsReady?.();
      }).catch(() => { /* 소품을 읽지 못해도 기본 외형은 남긴다. */ });
    },
    setAdmiralStyle(tone, hat, cape) {
      const baseCol = mat.uniforms["uBaseCol"]!.value as Vector3;
      if (isStarlight) {
        const [r, g, b] = resolveAdmiralStarRgb(tone);
        baseCol.set(r, g, b);
      } else {
        const rgb = PLUSH_VIVID_TONES[tone];
        // 퀘이커 솜결의 포근한 파스텔 감을 살리면서 8색 톤을 또렷하게 반영
        baseCol.set(
          rgb[0] * 0.80 + 0.20,
          rgb[1] * 0.80 + 0.20,
          rgb[2] * 0.80 + 0.20,
        );
      }
      baseHat = ADMIRAL_HAT_CODE[hat] ?? 0;
      if (cape !== undefined) {
        baseCape = ADMIRAL_CAPE_CODE[cape] ?? 0;
      }
    },
    setCape(cape) {
      baseCape = ADMIRAL_CAPE_CODE[cape] ?? 0;
    },
    setHat(hat) {
      if (isStarlight) {
        baseHat = hat === null ? 0 : (ADMIRAL_HAT_CODE[hat] ?? 0);
        baseGiftHat = -1;
      } else if (params.quaker) {
        baseHat = hat === null
          ? QUAKER_DEFAULT_HAT_CODE
          : (ADMIRAL_HAT_CODE[hat] ?? QUAKER_DEFAULT_HAT_CODE);
        baseGiftHat = -1;
      } else {
        const code = hat === null ? -1 : (ADMIRAL_HAT_CODE[hat] ?? -1);
        baseGiftHat = code;
        if (code >= 0) {
          baseHat = code;
        }
      }
    },
    setRainUmbrella(v) {
      mat.uniforms["uRainUmbrella"]!.value = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
    },
    setNightGlow(v) {
      mat.uniforms["uNightGlow"]!.value = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
    },
    updatePose(opts) {
      const centerY = opts.groundY + opts.liftY + 0.62 * params.scale;
      charCenter.set(opts.x, centerY, opts.z);
      volumeMesh.position.copy(charCenter);
      shadowCaster.position.set(opts.x, centerY - 0.08 * params.scale, opts.z);
      const safeScale = Math.max(0.18, params.scale);
      const normLift = Math.max(0, opts.liftY) / safeScale;
      const showContact = normLift < 2.35;
      contactDisc.visible = showContact;
      if (showContact) {
        const groundLift = opts.contactOffsetY ?? Math.min(0.048, 0.046 * safeScale);
        const tilt = opts.contactTilt ?? 0;
        const backZ = tilt > 0.001 ? -0.04 * safeScale : 0;
        contactDisc.position.set(opts.x, opts.groundY + groundLift, opts.z + backZ);
        // 화면 보정(contactTilt)으로 먼저 돌리고, 그 결과를 땅 기울기에 맞춰 눕힌다.
        contactDisc.rotation.set(tilt, 0, 0);
        const slopeX = opts.groundSlopeX ?? 0;
        const slopeZ = opts.groundSlopeZ ?? 0;
        if (slopeX !== 0 || slopeZ !== 0) {
          contactNormal.set(-slopeX, 1, -slopeZ).normalize();
          contactDisc.quaternion.premultiply(contactSlope.setFromUnitVectors(CONTACT_UP, contactNormal));
        }
        const landBoost = (opts.landSquash ?? 0) * 0.14;
        const shrink = Math.max(0.42, 1 - normLift * 0.25 + landBoost);
        const heightFade = Math.max(0, Math.min(1, 1 - normLift / 2.25));
        const sceneNightVal = Math.max(0, Math.min(1, opts.sceneNight ?? 0));
        const nightSoften = 1 - sceneNightVal * 0.22;
        contactMat.uniforms["uOpacity"]!.value = (0.78 + landBoost * 0.28) * heightFade * heightFade * nightSoften;
        contactMat.uniforms["uSceneNight"]!.value = sceneNightVal;
        contactDisc.scale.set(params.scale * shrink, params.scale * shrink, params.scale * shrink);
      }

      // 근접(isNearPlayer)·마우스 호버(isHovered)·선택(isSelected) 모두 발밑 링 없이 은은한 외곽 아웃라인으로 강조한다.
      const isHighlighted = Boolean(opts.isHovered || opts.isNearPlayer || opts.isSelected);

      const nextStateCode = MONGLE_STATE_CODE[opts.state];
      // 세부 활동이 없는 작업 리듬은 이미 결정된 작업 자세와 같은 소품을 쓴다.
      let activity = opts.activity;
      if (opts.state === "running" && (!activity || activity === "run")) {
        if (opts.worldAnim === "work-think") activity = "think";
        else if (opts.worldAnim === "work-read") activity = "read";
        else if (opts.worldAnim === "work-edit") activity = "edit";
      }
      const nextActivityCode = activity ? MONGLE_ACTIVITY_CODE[activity] : 0;
      const star = isStarlight ? opts.admiralStarState : undefined;
      mat.uniforms["uAdmiralState"]!.value = star ? ADMIRAL_STATE_CODE[star] : -1;
      mat.uniforms["uTrail"]!.value = star && !props?.has("trail") ? TRAIL_CODE[opts.admiralTrail ?? "stardust"] : 0;
      // 제독의 spin/wave는 기존 월드 동작 위에 중첩하지 않고 기본 포즈에서 한 번만 합성한다.
      const baseAnim = star && (opts.worldAnim === "spin" || opts.worldAnim === "wave") ? "idle" : opts.worldAnim;
      const nextWorldAnimCode = baseAnim ? WORLD_ANIM_CODE[baseAnim] : 0;

      const isFirstPose = !poseInitialized;
      if (opts.stand === undefined) standFrom = null;
      else if (!standFrom && !isFirstPose) {
        // `rigCurr`에는 아직 앞서 그린 자세가 남아 있다.
        standFrom = { rig: { ...rigCurr }, hover: hoverAlpha, blush: mat.uniforms["uBlush"]!.value as number };
      }
      if (isFirstPose) {
        poseInitialized = true;
        currWorldAnimCode = nextWorldAnimCode;
        currStateCode = nextStateCode;
        currActivityCode = nextActivityCode;
        prevWorldAnimCode = nextWorldAnimCode;
        prevStateCode = nextStateCode;
        prevActivityCode = nextActivityCode;
        animBlend = 1.0;
      } else if (
        nextWorldAnimCode !== currWorldAnimCode
        || nextStateCode !== currStateCode
        || nextActivityCode !== currActivityCode
      ) {
        const dur = resolveRigTransitionDuration(currWorldAnimCode, nextWorldAnimCode);
        if (dur <= 0.001) {
          prevWorldAnimCode = nextWorldAnimCode;
          prevStateCode = nextStateCode;
          prevActivityCode = nextActivityCode;
          animBlend = 1.0;
        } else {
          prevWorldAnimCode = currWorldAnimCode;
          prevStateCode = currStateCode;
          prevActivityCode = currActivityCode;
          animBlend = 0.0;
          animBlendDur = dur;
        }
        currWorldAnimCode = nextWorldAnimCode;
        currStateCode = nextStateCode;
        currActivityCode = nextActivityCode;
      }

      const poseDt = lastPoseElapsed >= 0 ? Math.max(0, Math.min(0.1, opts.elapsed - lastPoseElapsed)) : 0;
      lastPoseElapsed = opts.elapsed;
      hoverTarget = isHighlighted ? 1.0 : 0.0;
      if (poseDt <= 0) {
        if (isFirstPose) hoverAlpha = hoverTarget;
      } else {
        const hoverRate = hoverTarget > hoverAlpha ? 13.0 : 10.0;
        hoverAlpha += (hoverTarget - hoverAlpha) * (1 - Math.exp(-hoverRate * poseDt));
        if (Math.abs(hoverTarget - hoverAlpha) < 0.004) {
          hoverAlpha = hoverTarget;
        }
      }
      if (opts.stand !== undefined) {
        hoverTarget = 0;
        hoverAlpha = (standFrom?.hover ?? 0) * (1 - opts.stand);
        // 아래에서 앞선 자세와 한 번에 섞는다. 걷기를 멈추는 블렌드가 겹치면 정한 때에 서지 못한다.
        animBlend = 1.0;
        prevWorldAnimCode = currWorldAnimCode;
        prevStateCode = currStateCode;
        prevActivityCode = currActivityCode;
      }
      mat.uniforms["uHover"]!.value = hoverAlpha;
      if (animBlend < 1.0) {
        animBlend = Math.min(1.0, animBlend + poseDt / Math.max(0.01, animBlendDur));
        if (animBlend >= 1.0) {
          prevWorldAnimCode = currWorldAnimCode;
          prevStateCode = currStateCode;
          prevActivityCode = currActivityCode;
        }
      }

      const exprCode = opts.expression ? WORLD_EXPRESSION_CODE[opts.expression] : 0;
      const animPhase = opts.animPhase ?? 0;
      const moveSpeed = opts.moveSpeed ?? 0;
      const jumpVel = opts.jumpVel ?? 0;
      const landSquash = opts.landSquash ?? 0;
      const lookYaw = opts.lookYaw ?? 0;
      const lookPitch = opts.lookPitch ?? 0;
      const hatBounce = opts.hatBounce ?? 0;
      const flightRoll = opts.flightRoll ?? 0;
      const flightPitch = opts.flightPitch ?? 0;
      const elapsed = star && isRigReducedMotion() ? 0 : opts.elapsed;
      const tAnim = elapsed + phaseVal;
      const idleLoopSec =
        nextWorldAnimCode === 0
        && (nextStateCode === 0 || (star === "complete" && nextStateCode === 6))
        && animBlend >= 0.999
        && !opts.needsAttention
        && opts.stand === undefined
        && workGain === 0
          ? (opts.loopSec ?? 0)
          : 0;
      animInputsScratch.expression = exprCode;
      animInputsScratch.animPhase = animPhase;
      animInputsScratch.moveSpeed = moveSpeed;
      animInputsScratch.jumpVel = jumpVel;
      animInputsScratch.hatBounce = hatBounce;
      animInputsScratch.loopSec = idleLoopSec;
      computeActorAnimRigFor(rigCurr, nextWorldAnimCode, nextStateCode, nextActivityCode, tAnim, animInputsScratch);
      const isBlending =
        animBlend < 0.999
        && (prevWorldAnimCode !== nextWorldAnimCode || prevStateCode !== nextStateCode || prevActivityCode !== nextActivityCode);
      if (isBlending) {
        computeActorAnimRigFor(rigPrev, prevWorldAnimCode, prevStateCode, prevActivityCode, tAnim, animInputsScratch);
        const k = smoothstep(0.0, 1.0, clamp(animBlend, 0.0, 1.0));
        rigCurr.offX = mix(rigPrev.offX, rigCurr.offX, k);
        rigCurr.offY = mix(rigPrev.offY, rigCurr.offY, k);
        rigCurr.offZ = mix(rigPrev.offZ, rigCurr.offZ, k);
        rigCurr.scaleX = mix(rigPrev.scaleX, rigCurr.scaleX, k);
        rigCurr.scaleY = mix(rigPrev.scaleY, rigCurr.scaleY, k);
        rigCurr.scaleZ = mix(rigPrev.scaleZ, rigCurr.scaleZ, k);
        rigCurr.roll = mix(rigPrev.roll, rigCurr.roll, k);
        rigCurr.yawAdd = mix(rigPrev.yawAdd, rigCurr.yawAdd, k);
        rigCurr.pitchAdd = mix(rigPrev.pitchAdd, rigCurr.pitchAdd, k);
        rigCurr.eyeX = mix(rigPrev.eyeX, rigCurr.eyeX, k);
        rigCurr.eyeY = mix(rigPrev.eyeY, rigCurr.eyeY, k);
        rigCurr.eyeBlink = mix(rigPrev.eyeBlink, rigCurr.eyeBlink, k);
        rigCurr.wingFlapL = mix(rigPrev.wingFlapL, rigCurr.wingFlapL, k);
        rigCurr.wingFwdL = mix(rigPrev.wingFwdL, rigCurr.wingFwdL, k);
        rigCurr.wingFwdR = mix(rigPrev.wingFwdR, rigCurr.wingFwdR, k);
        rigCurr.wingFlapR = mix(rigPrev.wingFlapR, rigCurr.wingFlapR, k);
        rigCurr.hatBounce = mix(rigPrev.hatBounce, rigCurr.hatBounce, k);
        rigCurr.supermanPose = mix(rigPrev.supermanPose, rigCurr.supermanPose, k);
        rigCurr.fightPose = mix(rigPrev.fightPose, rigCurr.fightPose, k);
        rigCurr.legStride = mix(rigPrev.legStride, rigCurr.legStride, k);
        rigCurr.auraBoost = mix(rigPrev.auraBoost, rigCurr.auraBoost, k);
        rigCurr.blushAdd = mix(rigPrev.blushAdd, rigCurr.blushAdd, k);
        rigCurr.exprMode = k < 0.5 ? rigPrev.exprMode : rigCurr.exprMode;
      }

      if (star) {
        rigCurr.exprMode = exprCode;
        applyAdmiralRig(rigCurr, star, opts.worldAnim ?? "idle", animPhase, tAnim, idleLoopSec);
      }

      // 서서 일할 때만 몸짓을 한다. 걷거나 조작을 시작하면 곧바로 접는다.
      const reduced = isRigReducedMotion();
      const workTimeSec = opts.admiralWorkTimeSec ?? admiralWorkTime();
      const workAnim = star === "working" && opts.worldAnim?.startsWith("work-") ? opts.worldAnim : null;
      if (workAnim && !reduced) {
        if (workGain === 0) workSlot = null;
        workGesture = clamp(workGesture + (opts.admiralWorkHeld ? -poseDt / 0.12 : poseDt / 0.36), 0, 1);
        workGain = Math.min(1, workGain + poseDt / 0.36);
        const slot = admiralWorkSlot(workTimeSec);
        if (slot !== workSlot) {
          workSlot = slot;
          workKind = opts.activity === "delegate" ? "delegate"
            : workAnim === "work-run" ? null : resolveAdmiralWorkKind(workAnim);
        }
      } else {
        workGain = reduced ? 0 : Math.max(0, workGain - poseDt / 0.12);
      }
      if (star && workGain > 0) {
        applyAdmiralWorkPose(rigCurr, sampleAdmiralWorkPose(workPose, workKind, workTimeSec, workGesture), smoothstep(0, 1, workGain));
      }

      // 비행 뱅킹/배럴롤(±2π 전체 지원) · 피치 기울기 (player-controller 물리 연동)
      rigCurr.roll += flightRoll;
      if (nextWorldAnimCode === 16) {
        rigCurr.pitchAdd = clamp(rigCurr.pitchAdd + flightPitch * 0.18, -0.45, 1.32);
      } else if (nextWorldAnimCode === 17) {
        rigCurr.pitchAdd = clamp(rigCurr.pitchAdd + flightPitch * 0.22, -0.45, 1.32);
      } else if (nextWorldAnimCode !== 20 && nextWorldAnimCode !== 21 && nextWorldAnimCode !== 22) {
        rigCurr.pitchAdd += clamp(flightPitch, -0.75, 0.85);
      }

      // 착지 스쿼시-앤-스트레치 (히어로 착지 자체 스쿼시와 이중 중첩 방지)
      const ls = nextWorldAnimCode === 22 ? 0.0 : clamp(landSquash, 0.0, 1.0);
      if (ls > 0.001) {
        rigCurr.scaleX *= 1.0 + ls * 0.18;
        rigCurr.scaleY *= 1.0 - ls * 0.22;
        rigCurr.scaleZ *= 1.0 + ls * 0.18;
        rigCurr.offY -= ls * 0.09;
      }
      if (
        nextWorldAnimCode !== 3 && nextWorldAnimCode !== 16
        && nextWorldAnimCode !== 17 && nextWorldAnimCode !== 21
        && Math.abs(jumpVel) > 0.05
      ) {
        const jv = clamp(jumpVel * 0.09, -0.16, 0.18);
        const absJv = Math.abs(jv);
        rigCurr.scaleX *= 1.0 - absJv * 0.34;
        rigCurr.scaleY *= 1.0 + absJv * 0.48;
        rigCurr.scaleZ *= 1.0 - absJv * 0.34;
      }

      // 부드러운 시선 추적 (눈동자 + 은은한 고개 회선 — 회오리·화이팅·스핀 중엔 고정 유지)
      const ly = clamp(lookYaw, -1.0, 1.0);
      const lp = clamp(lookPitch, -1.0, 1.0);
      rigCurr.eyeX += ly * 0.058;
      rigCurr.eyeY += lp * 0.048;
      if (
        nextWorldAnimCode !== 10 && nextWorldAnimCode !== 11 && nextWorldAnimCode !== 17
        && nextWorldAnimCode !== 20 && nextWorldAnimCode !== 21 && nextWorldAnimCode !== 22
        && nextWorldAnimCode !== 24 && nextWorldAnimCode !== 25 && nextWorldAnimCode !== 27
      ) {
        rigCurr.yawAdd += ly * 0.14;
        rigCurr.pitchAdd -= lp * 0.09;
      }

      let propPasses = 0;
      let propScaleIn = 1.0;
      let propScaleOut = 0.0;
      if (!isStarlight) {
        const hasCurrProp = hasWorldActivityProp(isQuaker, nextWorldAnimCode, nextStateCode, nextActivityCode);
        const hasPrevProp = hasWorldActivityProp(isQuaker, prevWorldAnimCode, prevStateCode, prevActivityCode);
        if (!isBlending) {
          if (hasCurrProp) propPasses = 1;
        } else if (hasCurrProp || hasPrevProp) {
          const tb = smoothstep(0.0, 1.0, clamp(animBlend, 0.0, 1.0));
          propPasses = 2;
          propScaleIn = hasCurrProp ? smoothstep(0.25, 1.0, tb) : 0;
          propScaleOut = hasPrevProp ? 1.0 - smoothstep(0.0, 0.65, tb) : 0;
        }
      }

      let blush = opts.blush ?? 0;
      if (standFrom && opts.stand !== undefined && opts.stand < 1) {
        blendTowardStand(standFrom.rig, rigCurr, opts.stand);
        blush = mix(standFrom.blush, blush, opts.stand);
      }

      rig0.set(rigCurr.offX, rigCurr.offY, rigCurr.offZ, rigCurr.roll);
      rig1.set(rigCurr.scaleX, rigCurr.scaleY, rigCurr.scaleZ, rigCurr.yawAdd);
      rig2.set(rigCurr.pitchAdd, rigCurr.eyeX, rigCurr.eyeY, rigCurr.eyeBlink);
      rig3.set(rigCurr.wingFlapL, rigCurr.wingFlapR, rigCurr.hatBounce, rigCurr.supermanPose);
      wingFwd.set(rigCurr.wingFwdL, rigCurr.wingFwdR);
      rig4.set(rigCurr.fightPose, rigCurr.legStride, rigCurr.auraBoost, rigCurr.blushAdd);

      const umbrella = (opts.rainUmbrella ?? mat.uniforms["uRainUmbrella"]!.value) > .02
        && nextWorldAnimCode !== 16 && nextWorldAnimCode !== 17 && nextWorldAnimCode !== 21;
      props?.update(charCenter, opts.yaw, rig0, rig1, rig2.x, rig3.z, elapsed, opts.groundY, opts.liftY, umbrella, opts.footX, opts.footY, idleLoopSec, reduced,
        Math.max(0, Math.min(1, opts.sceneNight ?? 0)), contactDisc.quaternion);
      const top = props?.headTop ?? 0;
      const radius = props?.headRadius ?? 0;
      const clearance = top > 0 && umbrella ? top - .10 + Math.max(0, rig3.z) : 0;
      (mat.uniforms["uHeadClearance"]!.value as Vector2).set(clearance, radius > 0 ? radius + .09 : 0);
      // 키가 큰 모자 위로 우산을 올릴 때만 레이마칭 범위를 늘린다.
      const bound = clearance > 0 ? Math.max(boundRad, clearance + .82) : boundRad;
      mat.uniforms["uBoundRad"]!.value = bound;
      volumeMesh.scale.setScalar(bound * params.scale);
      const accessoryTop = umbrella ? (top ? Math.max(.74, clearance) + .62 : 0) : Math.max(top, props?.haloTop ?? 0);
      propLabelHeight = accessoryTop > 0 ? .62 + rig0.y + (accessoryTop + Math.max(0, rig3.z)) * rig1.y + .26 : 0;
      const head = props?.has("head");
      mat.uniforms["uHat"]!.value = head ? 6 : baseHat;
      mat.uniforms["uGiftHat"]!.value = head ? 6 : baseGiftHat;
      mat.uniforms["uCape"]!.value = props?.has("back") ? 3 : baseCape;
      mat.uniforms["uViewProj"]!.value = opts.viewProj;
      mat.uniforms["uCharYaw"]!.value = opts.yaw;
      mat.uniforms["uTime"]!.value = elapsed;
      mat.uniforms["uLoop"]!.value = idleLoopSec;
      mat.uniforms["uFuzz"]!.value = opts.fuzz;
      mat.uniforms["uState"]!.value = nextStateCode;
      mat.uniforms["uActivity"]!.value = nextActivityCode;
      mat.uniforms["uPrevState"]!.value = prevStateCode;
      mat.uniforms["uPrevActivity"]!.value = prevActivityCode;
      mat.uniforms["uWorldAnim"]!.value = nextWorldAnimCode;
      mat.uniforms["uPrevWorldAnim"]!.value = prevWorldAnimCode;
      mat.uniforms["uAnimPhase"]!.value = animPhase;
      mat.uniforms["uMoveSpeed"]!.value = moveSpeed;
      mat.uniforms["uJumpVel"]!.value = jumpVel;
      mat.uniforms["uBlush"]!.value = blush;
      mat.uniforms["uPropPasses"]!.value = propPasses;
      mat.uniforms["uPropScaleIn"]!.value = propScaleIn;
      mat.uniforms["uPropScaleOut"]!.value = propScaleOut;
      mat.uniforms["uRigExprMode"]!.value = rigCurr.exprMode;
      if (consoleAura) mat.uniforms["uAuraGain"]!.value = opts.lightBackground ? 0.46 : 0.66;
      if (opts.rainUmbrella !== undefined) {
        mat.uniforms["uRainUmbrella"]!.value = Math.max(0, Math.min(1, opts.rainUmbrella));
      }
      if (opts.snowWeather !== undefined) {
        mat.uniforms["uSnowWeather"]!.value = Math.max(0, Math.min(1, Number.isFinite(opts.snowWeather) ? opts.snowWeather : 0));
      }
      if (opts.nightGlow !== undefined) {
        mat.uniforms["uNightGlow"]!.value = Math.max(0, Math.min(1, opts.nightGlow));
      }
      if (opts.sceneNight !== undefined) {
        mat.uniforms["uSceneNight"]!.value = Math.max(0, Math.min(1, opts.sceneNight));
      }
      if (opts.warmLightDir !== undefined) {
        (mat.uniforms["uWarmLightDir"]!.value as Vector3).copy(opts.warmLightDir);
      }
      mat.uniforms["uWarmLightStrength"]!.value =
        opts.warmLightStrength !== undefined
          ? Math.max(0, Math.min(1, Number.isFinite(opts.warmLightStrength) ? opts.warmLightStrength : 0))
          : 0;
      (mat.uniforms["uWorldLightDir"]!.value as Vector3).copy(opts.sunDir);
      (mat.uniforms["uWorldTint"]!.value as Vector3).copy(opts.worldTint);

      crateMesh.visible = opts.carrying;
      if (opts.carrying) {
        crateMesh.position.set(opts.x, centerY + 0.85 * params.scale, opts.z);
        crateMesh.rotation.y = opts.elapsed * 2.5;
      }

      beaconMesh.visible = opts.needsAttention;
      beaconHaloMesh.visible = opts.needsAttention;
      if (opts.needsAttention) {
        const beaconPulse = 0.5 + 0.5 * Math.sin(opts.elapsed * 2.6 + phaseVal);
        const beaconY = centerY + 1.08 * params.scale + Math.sin(opts.elapsed * 2.8 + phaseVal) * 0.055 * params.scale;
        beaconMesh.position.set(opts.x, beaconY, opts.z);
        beaconMesh.rotation.y = opts.elapsed * 1.4;
        const bBreath = 0.94 + beaconPulse * 0.10;
        beaconMesh.scale.set(0.76 * bBreath * params.scale, 0.98 * bBreath * params.scale, 0.76 * bBreath * params.scale);
        beaconRigMat.emissiveIntensity = 0.46 + beaconPulse * 0.16;

        beaconHaloMesh.position.set(opts.x, beaconY, opts.z);
        beaconHaloMesh.rotation.y = -opts.elapsed * 0.8;
        const haloScale = (1.36 + beaconPulse * 0.14) * params.scale;
        beaconHaloMesh.scale.set(haloScale * 0.92, haloScale * 1.10, haloScale * 0.92);
        const nightBoost = opts.sceneNight ?? 0;
        beaconHaloMat.uniforms["uOpacity"]!.value = (0.24 + beaconPulse * 0.10) * (1.0 + nightBoost * 0.25);
      }
    },
    isHoverTransitioning() {
      return Math.abs(hoverTarget - hoverAlpha) >= 0.004;
    },
    isWorkMotionActive() {
      return workGain > 0;
    },
    dispose() {
      outfitVersion++;
      props?.dispose();
      mat.dispose();
      contactMat.dispose();
      beaconRigMat.dispose();
      beaconHaloMat.dispose();
    },
  };
}
