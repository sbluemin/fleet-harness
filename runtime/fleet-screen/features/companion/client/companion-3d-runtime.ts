import {
  AmbientLight,
  CustomToneMapping,
  DirectionalLight,
  Matrix4,
  PerspectiveCamera,
  Scene,
  ShaderChunk,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from "three";

import { areAdmiralStylesEqual } from "@fleet-console/protocol/features/admiral/shared/contracts";
import {
  DEFAULT_AVATAR_FUZZ,
  sanitizeAvatarFuzz,
} from "@fleet-console/protocol/features/commodore/shared/avatars";
import {
  DEFAULT_CONSOLE_MOTION_LEVEL,
  type ConsoleMotionLevel,
} from "@fleet-console/protocol/features/settings/shared/motion";

import { ADMIRAL_TONE_CURVE_GLSL } from "../../character/look/admiral-glsl.js";
import {
  acquireSharedMongleRigResources,
  createMongleActorRig,
  releaseSharedMongleRigResources,
  type MongleActorRig,
} from "../../character/actor/mongle-actor-rig.js";
import type {
  CompanionActorPerfEntry,
  CompanionActorPoseState,
  CompanionActorSpec,
  CompanionAnchorPoint,
  CompanionBehaviorPreferences,
  CompanionChatOpenMode,
  CompanionChatRequest,
  CompanionNotice,
  CompanionNoticeTarget,
  CompanionSavedPosition,
  CompanionOverlayHostCallbacks,
  CompanionOverlayMarker,
  CompanionRendererInfoSnapshot,
  CompanionRenderPerfStats,
  CompanionRenderState,
  CompanionWorkArea,
} from "../shared/companion-types.js";
import { buildWorldActorRigSignature } from "../../the-world/shared/world-actor-identity.js";
import {
  createCompanionRoamSimulation,
  type CompanionAutonomousAction,
  type CompanionRoamConfig,
  type CompanionRoamSimulation,
  type CompanionRoamSnapshot,
} from "./companion-roam-simulation.js";
import {
  freePicture,
  holdsDriverBlocks,
  readPicture,
  StillSheetSession,
  TapeReader,
  TapeScreen,
  type TapePicture,
  type TapeRect,
} from "./companion-frame-tape.js";

/**
 * 데스크톱 컴패니언 투명 배경 3D 오버레이 런타임.
 *
 * - 기존 `mongle-actor-rig.ts`의 three.js 몽글 3D 리그만 재사용한다(2D 대체 캐릭터 없음).
 * - 카메라 거리(`camDist < 16`)를 작업 영역 전역에서 유지해 기존 SDF 셰이더의 솜결 LOD를 무수정 활용한다.
 * - 리그 크기와 배율 상·하한을 함께 축소해 작은 작업 영역과 고해상도에서도 비율을 유지한다.
 * - 클릭과 드래그(6px 임계)를 분리하고, 드래그 중에는 포인터 통과를 `false`로 고정해 놓치지 않는다.
 * - 보이는 캐릭터는 쉬고 있어도 같은 리그 시계로 그린다. 위치 이동과 다음 행동 타이머는 별개다.
 *   숨겨진 창이나 빈 장면은 프레임을 예약하지 않는다.
 * - 측정용 경량 카운터(`window.__fleetCompanionPerf`)를 노출한다.
 */

const CAMERA_FOV_DEG = 36;
const CAMERA_POS_X = 0;
const CAMERA_POS_Y = 2.0;
const CAMERA_POS_Z = 12.2;
const INITIAL_ROAM_DELAY_MS = 900;
const MAX_DPR = 2;
export const COMPANION_DRAG_THRESHOLD_PX = 6;
export const COMPANION_IDLE_TARGET_FPS = 12;
export const COMPANION_IDLE_FRAME_INTERVAL_MS = Math.round(1000 / COMPANION_IDLE_TARGET_FPS);
export const COMPANION_CALM_TARGET_FPS = 20;
export const COMPANION_CALM_FRAME_INTERVAL_MS = Math.round(1000 / COMPANION_CALM_TARGET_FPS);
export const COMPANION_ACTIVE_TARGET_FPS = 60;
export const COMPANION_ACTIVE_FRAME_INTERVAL_MS = 1000 / COMPANION_ACTIVE_TARGET_FPS;
const ACTIVE_FRAME_GATE_TOLERANCE_MS = 1.0;
const IDLE_FRAME_GATE_TOLERANCE_MS = 2.0;
const THROTTLED_WAKE_MIN_RATIO = 0.50;
const THROTTLED_WAKE_ADVANCE_RATIO = 0.68;
const CALM_UNTHROTTLED_GATE_RATIO = 0.72;
/** 「가만히」 순수 유휴 한 바퀴 길이(초). 눈 깜빡임(4.4초) 정확히 4회, 숨쉬기·날개·망토가 원래 박자와 거의 같게 닫힌다. */
export const COMPANION_STILL_LOOP_SEC = 17.6;
const COMPANION_STILL_SHEET_FRAMES = Math.round(COMPANION_STILL_LOOP_SEC * COMPANION_IDLE_TARGET_FPS);
const STILL_SHEET_SETTLE_MS = 1_200;
const STILL_SHEET_BATCH = 12;
/** 앞서 그려 두는 길이. 끊기지 않고 이어질수록 길게 잡는다. */
const TAPE_LENGTHS_MS = [8_000, 20_000, 40_000] as const;
/** 앞서 그려 둔 그림이 차지할 수 있는 크기. 큰 제독은 길이를 줄여 지킨다. */
const TAPE_MAX_BYTES = 48 * 1024 * 1024;
/** 남은 그림이 이만큼이면 다음 몫을 그린다. */
const TAPE_REFILL_MS = 2_500;
/** 한 번에 이어서 그리는 장수. */
const TAPE_BATCH = 12;
/** 되돌아올 때 리그의 이어지는 자세를 맞추려고 다시 밟는 길이. 일하는 몸짓 한 칸(5.2초)보다 길다. */
const TAPE_HISTORY_MS = 6_000;
/** 바로 그리던 까닭이 끝나고 다시 앞서 그리기까지. 그려 둔 것을 얼마 못 쓰고 버리면 늘린다. */
const TAPE_SETTLE_MS = 300;
const TAPE_SETTLE_MAX_MS = 8_000;
/** 이보다 짧게 쓰고 버린 그림은 바로 그리는 것보다 비싸다. */
const TAPE_WORTH_MS = 5_000;
/** 퀵 입력과 말이 펴지는 동안에는 몰아 그리지 않는다. */
const TAPE_YIELD_MS = 1_200;
/** 양보하더라도 이만큼은 남겨 둔다. */
const TAPE_RESERVE_MS = 800;
/** 화면 갱신에 맞추려고 이만큼 이른 그림도 내보낸다. */
const TAPE_EARLY_MS = 4;
/** 그림이 이만큼 늦으면 바로 그린다. */
const TAPE_LATE_MS = 120;
/** 제독을 담는 캔버스의 폭과 높이(제독 키 대비). 리그의 입체 상자, 뛰어오른 몸과 바닥 그림자가 모두 들어간다. */
const ACTOR_FRAME = { width: 2.6, above: 1.3, below: 2 } as const;

/** 키가 `actorSizePx`인 제독을 그리는 3D 몽글 리그 배율. */
export function resolveCompanionActorScale(height: number, actorSizePx: number): number {
  const camDist = Math.hypot(CAMERA_POS_X, CAMERA_POS_Y, CAMERA_POS_Z);
  const visibleHeightWorld = 2 * camDist * Math.tan((CAMERA_FOV_DEG * Math.PI) / 360);
  return (actorSizePx * visibleHeightWorld) / Math.max(120, Math.round(height)) / 1.45;
}

export interface CompanionActorProjection {
  readonly hitX: number;
  readonly hitY: number;
  readonly hitRadius: number;
  readonly topY?: number | undefined;
  readonly propRects?: readonly { left: number; top: number; right: number; bottom: number }[] | undefined;
  /** 뛰어오른 높이를 뺀 `hitY`. */
  readonly restY?: number | undefined;
  /** 미끄러지며 옮겨 가는 동안, 가서 설 `hitX`·`hitY`. */
  readonly bound?: { readonly x: number; readonly y: number } | undefined;
}

export interface CompanionSceneRendererAdapter {
  resize(width: number, height: number, dpr: number): void;
  prewarmAsync?(
    pose: CompanionActorPoseState,
    width: number,
    height: number,
  ): Promise<boolean>;
  /** `pose`가 null이면 마지막 실루엣을 지우고 리그를 해제한다. */
  render(
    pose: CompanionActorPoseState | null,
    context: {
      readonly width: number;
      readonly height: number;
      readonly elapsedSec: number;
      readonly theme: "dark" | "light";
      readonly fuzz: number;
      /** 일하는 몸짓의 시각. 지금이 아닌 순간을 그릴 때만 넘긴다. */
      readonly workTimeSec?: number | undefined;
      /** 0보다 크면 정지 유휴가 이 길이(초)로 매끄럽게 되풀이된다. */
      readonly loopSec?: number | undefined;
    },
  ): {
    readonly info: CompanionRendererInfoSnapshot;
    readonly projection: CompanionActorProjection | null;
    readonly hasActiveTransition?: boolean | undefined;
    readonly hasWorkMotion?: boolean | undefined;
  };
  /** 앞서 그려 두고 넘기기. 없으면 늘 바로 그린다. */
  readonly tape?: CompanionTapeAdapter | undefined;
  /** 「가만히」 순수 유휴 한 바퀴를 12fps 시트로 만들어 되풀이 재생한다. */
  readonly stillSheet?: CompanionStillSheetAdapter | undefined;
  dispose(): void;
}

type CompanionRenderContext = Parameters<CompanionSceneRendererAdapter["render"]>[1];

export interface CompanionStillSheetHandle {
  step(maxFrames: number, pose: CompanionActorPoseState, context: CompanionRenderContext): boolean;
  mount(phaseMs: number): boolean;
  dispose(): void;
}

export interface CompanionStillSheetAdapter {
  begin(
    pose: CompanionActorPoseState,
    context: CompanionRenderContext,
    frames: number,
    durationMs: number,
  ): CompanionStillSheetHandle | null;
}

export interface CompanionTapeAdapter {
  /** 방금 `render`한 그림을 그대로 둔 채 그림 캔버스로 넘어간다. 다음 `render`가 3D 캔버스로 돌아온다. */
  hold(): void;
  /** 이번 묶음에 그릴 장수를 준다. 그 그림들은 `finish`가 `true`로 끝나야 채워진다. */
  begin(most: number): number;
  finish(alive: () => boolean): Promise<boolean>;
  record(pose: CompanionActorPoseState, context: CompanionRenderContext): {
    readonly picture: TapePicture;
    readonly projection: CompanionActorProjection;
    readonly hasActiveTransition: boolean;
    readonly hasWorkMotion: boolean;
  };
  show(picture: TapePicture): void;
  /** 그리지 않고 리그의 이어지는 자세만 맞춘다. */
  prime(pose: CompanionActorPoseState, context: CompanionRenderContext): void;
  rest(): void;
}

export interface Companion3dRuntimeOptions {
  readonly canvas: HTMLCanvasElement;
  readonly workArea: CompanionWorkArea;
  readonly theme?: "dark" | "light" | undefined;
  readonly visible?: boolean | undefined;
  readonly paused?: boolean | undefined;
  readonly fuzz?: number | undefined;
  readonly initialRoamDelayMs?: number | undefined;
  readonly roamConfig?: CompanionRoamConfig | undefined;
  readonly behaviorPreferences?: CompanionBehaviorPreferences | undefined;
  readonly motion?: ConsoleMotionLevel | undefined;
  readonly batteryStillActive?: boolean | undefined;
  readonly callbacks?: Pick<CompanionOverlayHostCallbacks, "onPointerPassthroughChange" | "onPositionChange"> & {
    readonly onOpenChat?: ((request: CompanionChatRequest) => void) | undefined;
  };
  readonly onDragStateChange?: ((dragging: boolean) => void) | undefined;
  /**
   * 채팅으로 떠나려는 제독을 선 자세로 그렸다. 주면 누른 것만으로는 인사하지 않고, 어디로 갈지 `setSelected`로 듣는다.
   * 뛰는 중에 불려도 자리는 선 높이로 알린다.
   */
  readonly onStood?: (() => void) | undefined;
  readonly onOverlayMarkerChange?: ((marker: CompanionOverlayMarker | null) => void) | undefined;
  /** 그린 몸의 자리. 보이지 않으면 null이다. 몸만 포인터를 받는 호스트가 단추를 그 위에 둔다. */
  readonly onActorHitChange?: ((hit: CompanionActorProjection | null) => void) | undefined;
  /** 운영체제에서 읽어 온 커서. 작업 영역을 떠나면 `null`이다. */
  readonly onExternalPointer?: ((point: { readonly x: number; readonly y: number } | null, onActor: boolean) => void) | undefined;
  /** 테스트에서 WebGL 없는 Node 환경으로 동일 스케줄러·카운터를 검증할 때만 주입한다. */
  readonly createRendererAdapter?: ((canvas: HTMLCanvasElement, initialArea: CompanionWorkArea) => CompanionSceneRendererAdapter) | undefined;
  readonly requestAnimationFrameImpl?: ((cb: FrameRequestCallback) => number) | undefined;
  readonly cancelAnimationFrameImpl?: ((id: number) => void) | undefined;
  readonly setTimeoutImpl?: typeof globalThis.setTimeout | undefined;
  readonly clearTimeoutImpl?: typeof globalThis.clearTimeout | undefined;
  readonly nowImpl?: (() => number) | undefined;
  readonly exposeWindowPerf?: boolean | undefined;
}

/** 채팅에서 바로 보여 줄 것과 그 서버. */
export type CompanionChatSubject = CompanionNoticeTarget & { readonly connectionId: string };

export interface Companion3dRuntimeHandle {
  syncAdmiral(spec: CompanionActorSpec | null): void;
  /** 끄는 중에 모니터를 넘었으면 새 작업 영역에서의 커서를 함께 준다. */
  setWorkArea(area: CompanionWorkArea, dragPointer?: { readonly x: number; readonly y: number } | null): void;
  setTheme(theme: "dark" | "light"): void;
  setFuzz(fuzz: number): void;
  setVisible(visible: boolean): void;
  setPaused(paused: boolean): void;
  setInteractionLocked(locked: boolean): void;
  /** 그 자리에 세워 둔다. 메뉴의 잠금과 달리 빈자리의 클릭은 그대로 통과한다. */
  setHeld(held: boolean): void;
  /** 퀵 입력이나 말이 펴지거나 바뀐다. 그동안은 앞을 몰아 그리지 않는다. */
  yieldToTalk(): void;
  setBehaviorPreferences(prefs: CompanionBehaviorPreferences): void;
  setMotion(motion: ConsoleMotionLevel): void;
  setBatteryStillActive(active: boolean): void;
  /** 호스트가 움직임을 줄였다. 운영체제 설정과 어느 한쪽만 켜져도 선다. */
  setReducedMotion(reduced: boolean): void;
  setBadgeHovering(hovering: boolean): void;
  /** 마지막으로 안 커서 자리. 오버레이 밖이면 null이다. */
  getPointer(): { readonly x: number; readonly y: number } | null;
  /** 채팅이 열려 있는지 알린다. `leaving`이면 인사하지 않고 선 자세로 돌아와 `onStood`를 부른다. */
  setSelected(selected: boolean, leaving?: boolean): void;
  /** 제독의 자리를 기준으로 채팅을 연다. */
  /** 메뉴는 여는 방식을, 배지와 목록은 소식을 고른다. */
  openChat(open?: CompanionChatOpenMode | CompanionChatSubject): CompanionChatRequest | null;
  /** 소식이 있으면 호버하지 않아도 머리 위 자리를 알린다. */
  setNotices(notices: readonly CompanionNotice[]): void;
  /** 끝난 일을 알리는 동안 호버하지 않아도 머리 위 자리를 알린다. */
  setShowsFinished(shows: boolean): void;
  handlePointerDown(clientX: number, clientY: number, pointerId?: number): boolean;
  handlePointerMove(clientX: number, clientY: number, pointerId?: number): boolean;
  handlePointerUp(clientX: number, clientY: number, pointerId?: number): CompanionChatRequest | null;
  handlePointerCancel(pointerId?: number): void;
  handlePointerLeave(): void;
  syncExternalPointer(pointer: { readonly x: number; readonly y: number } | null): void;
  /** 좌표가 제독 위면 그 자리를, 아니면 null을 준다. */
  pickAdmiralAt(clientX: number, clientY: number): CompanionActorProjection | null;
  startWalkNow(): boolean;
  triggerBehavior(action: CompanionAutonomousAction): boolean;
  resetPosition(): boolean;
  /** 사람이 직접 옮기지 않은 기본 자리를 새 비율로 옮긴다(`onPositionChange`를 부르지 않는다). */
  setPosition(position: CompanionSavedPosition): boolean;
  /** 사람이 여기에 놓은 것처럼 옮겨 선다. 숨어 있어도 옮긴다. */
  dropAt(anchor: { readonly x: number; readonly y: number }): void;
  /** 비켜야 할 자리에 서 있으면 물러난다. */
  leaveKeepOut(): void;
  /** 지금 서 있거나 가서 설 자리. 없으면 null이다. */
  getStandingPoint(): { readonly x: number; readonly y: number } | null;
  stopRoamNow(): void;
  getPerfStats(): CompanionRenderPerfStats;
  dispose(): void;
}

declare global {
  interface Window {
    __fleetCompanionPerf?: (() => CompanionRenderPerfStats) | undefined;
  }
}

interface RigEntry {
  readonly scaleKey: number;
  /** 사령관의 생김새. 제독은 스타일만 갈아입으므로 비운다. */
  readonly look: string;
  readonly rig: MongleActorRig;
  style: CompanionActorSpec["admiralStyle"];
  hat: CompanionActorSpec["hat"];
  outfit?: CompanionActorSpec["outfit"];
}

interface TapeFrame {
  /** 화면에 나갈 시각(`performance.now()` 기준). */
  readonly at: number;
  readonly elapsedSec: number;
  readonly sim: CompanionRoamSnapshot;
  readonly pose: CompanionActorPoseState;
  readonly projection: CompanionActorProjection | null;
  readonly picture: TapePicture | null;
  readonly calm: boolean;
  readonly high: boolean;
  readonly hasWorkMotion: boolean;
  /** 다음 행동까지 남은 시간. 행동하는 중이면 null이다. */
  readonly roamInMs: number | null;
  /** 그 행동이 처음 뜬 뒤의 첫 산책인지. */
  readonly roamIsFirst: boolean;
  /** 여기서 걷기 시작했으면 그때 피한 자리들. */
  readonly keepOut: string | null;
}

interface Tape {
  readonly startedAt: number;
  frames: TapeFrame[];
  tail: TapeFrame;
  recording: boolean;
}

interface ActivePointerGesture {
  readonly pointerId: number | null;
  readonly downX: number;
  readonly downY: number;
  readonly offsetX: number;
  readonly offsetY: number;
  dragging: boolean;
}

/** 콘솔 아바타와 같은 톤 곡선을 three의 빈 `CustomToneMapping` 자리에 넣는다. 더 월드는 ACES를 쓰므로 바뀌지 않는다. */
function installAdmiralToneCurve(): void {
  ShaderChunk.tonemapping_pars_fragment = ShaderChunk.tonemapping_pars_fragment.replace(
    "vec3 CustomToneMapping( vec3 color ) { return color; }",
    `${ADMIRAL_TONE_CURVE_GLSL}\nvec3 CustomToneMapping( vec3 color ) { return admiralToneCurve( color * toneMappingExposure ); }`,
  );
}

function createThreeCompanionRendererAdapter(
  canvas: HTMLCanvasElement,
  initialArea: CompanionWorkArea,
  onPropsReady?: () => void,
): CompanionSceneRendererAdapter {
  const renderer = new WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    premultipliedAlpha: true,
    powerPreference: "low-power",
    preserveDrawingBuffer: false,
  });
  renderer.setClearColor(0x000000, 0);
  installAdmiralToneCurve();
  renderer.toneMapping = CustomToneMapping;
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.shadowMap.enabled = false;
  renderer.info.autoReset = false;

  const shared = acquireSharedMongleRigResources();
  // 공용 재질에 남은 dispose 리스너가 돌아간 사령관의 렌더러를 붙잡는다.
  // 크기를 바꿔 리그를 갈 때도 같은 렌더러 안에서는 두 재질을 계속 쓴다.
  const rendererMaterials = {
    shadowMat: shared.shadowMat.clone(),
    crateMat: shared.crateMat.clone(),
  };

  const scene = new Scene();
  const camera = new PerspectiveCamera(
    CAMERA_FOV_DEG,
    Math.max(1, initialArea.width) / Math.max(1, initialArea.height),
    0.5,
    40,
  );
  camera.position.set(CAMERA_POS_X, CAMERA_POS_Y, CAMERA_POS_Z);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  /** 카메라 정면 `(0, 0, 0)`의 제독을 실제 화면 자리의 캔버스에 맞춰 잘라 그리는 카메라. */
  const frameCamera = camera.clone();

  const ambientLight = new AmbientLight(0xffffff, 0.95);
  scene.add(ambientLight);
  const keyLight = new DirectionalLight(0xfff8eb, 1.25);
  keyLight.position.set(4.5, 9.5, 6.5);
  scene.add(keyLight);

  let current: RigEntry | null = null;
  const sunDir = new Vector3(0.42, 0.86, 0.56).normalize();
  const worldTint = new Vector3(1, 1, 1);
  const viewProj = new Matrix4();
  const centerScratch = new Vector3();
  const topScratch = new Vector3();

  let viewportW = Math.max(120, Math.round(initialArea.width));
  let viewportH = Math.max(120, Math.round(initialArea.height));
  let displayDpr = 1;
  let adapterDisposed = false;
  let compileAsyncStarted = false;
  let compileAsyncDone = false;

  /** 크기를 바꾼 뒤 한 프레임 더 들고 있는 이전 리그. 새 리그가 셰이더를 이어받은 뒤에 놓아야 다시 컴파일하지 않는다. */
  let outgoing: MongleActorRig[] = [];
  const releaseOutgoing = (): void => {
    for (const rig of outgoing) rig.dispose();
    outgoing = [];
  };

  const releaseRig = (): void => {
    releaseOutgoing();
    if (!current) return;
    scene.remove(current.rig.group);
    current.rig.dispose();
    current = null;
  };

  const syncRig = ({ spec }: CompanionActorPoseState, actorScale: number): MongleActorRig => {
    const scaleKey = Math.round(actorScale * 1000);
    const look = spec.actorKind === "commodore" ? buildWorldActorRigSignature(spec) : "";
    if (current && (current.scaleKey !== scaleKey || current.look !== look)) {
      scene.remove(current.rig.group);
      outgoing.push(current.rig);
      current = null;
    }
    if (!current) {
      const rig = createMongleActorRig({
        baseId: spec.baseId,
        shape: spec.shape,
        tone: spec.tone,
        quaker: spec.quaker,
        ...(spec.actorKind === "admiral" ? { starlight: true, consoleAura: true } : {}),
        rendererMaterials,
        onPropsReady,
        role: "commodore",
        scale: actorScale,
      });
      if (spec.admiralStyle) rig.setAdmiralStyle(spec.admiralStyle.tone, spec.admiralStyle.hat, spec.admiralStyle.cape);
      else rig.setHat(spec.hat);
      scene.add(rig.group);
      current = { scaleKey, look, rig, style: spec.admiralStyle, hat: spec.hat };
    } else if (!spec.admiralStyle) {
      if (current.hat !== spec.hat) current.rig.setHat(spec.hat);
      current.hat = spec.hat;
    } else if (!current.style || !areAdmiralStylesEqual(current.style, spec.admiralStyle)) {
      current.rig.setAdmiralStyle(spec.admiralStyle.tone, spec.admiralStyle.hat, spec.admiralStyle.cape);
      current.style = spec.admiralStyle;
    }
    if (current.outfit !== spec.outfit) {
      current.outfit = spec.outfit;
      current.rig.setOutfit(spec.outfit);
    }
    return current.rig;
  };

  const applySize = (width: number, height: number, dpr: number): void => {
    viewportW = Math.max(120, Math.round(width));
    viewportH = Math.max(120, Math.round(height));
    displayDpr = Math.max(1, Math.min(MAX_DPR, Number.isFinite(dpr) && dpr > 0 ? dpr : 1));
    // 리그는 셰이더 안에서 윤곽을 그려 MSAA가 듣지 않는다. 배율이 낮은 화면에서는 두 배로 그려 날을 세운다.
    renderer.setPixelRatio(displayDpr < 2 ? displayDpr * 2 : displayDpr);
    camera.aspect = viewportW / viewportH;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    frameCamera.aspect = camera.aspect;
  };

  /**
   * 캔버스를 제독 둘레로 옮긴다. 화면 전체를 그리지 않으므로 쉬는 동안에도 배율을 낮출 필요가 없다.
   * 물리 픽셀에 맞춰 놓아야 1.5배 화면에서도 번지지 않는다.
   */
  const frameActor = (
    footX: number,
    footY: number,
    centerX: number,
    centerY: number,
    actorSizePx: number,
  ): TapeRect => {
    const snap = (value: number): number => Math.round(value * displayDpr) / displayDpr;
    const frame = current?.outfit ? { width: 4, above: 2, below: 2 } : ACTOR_FRAME;
    const width = snap(actorSizePx * frame.width);
    const height = snap(actorSizePx * (frame.above + frame.below));
    const left = snap(centerX - width / 2);
    const top = snap(centerY - actorSizePx * frame.above);
    const pixelW = Math.floor(width * renderer.getPixelRatio());
    const pixelH = Math.floor(height * renderer.getPixelRatio());
    if (canvas.width !== pixelW || canvas.height !== pixelH) renderer.setSize(width, height, false);
    // 제독을 늘 카메라 정면 `(0, 0, 0)`에 세워 두고, 그 투영점 `(viewportW/2, viewportH/2)`이
    // 캔버스 안의 실제 발 자리 `(footX - left, footY - top)`에 오도록 오프셋을 맞춘다.
    frameCamera.setViewOffset(
      viewportW,
      viewportH,
      viewportW / 2 - (footX - left),
      viewportH / 2 - (footY - top),
      width,
      height,
    );
    return {
      left: `${(left / viewportW) * 100}%`,
      top: `${(top / viewportH) * 100}%`,
      width: `${(width / viewportW) * 100}%`,
      height: `${(height / viewportH) * 100}%`,
      leftPx: left,
      topPx: top,
      widthPx: width,
      heightPx: height,
      viewportW,
      viewportH,
    };
  };
  let rect: TapeRect | null = null;
  const gl = (renderer as Partial<WebGLRenderer>).getContext?.() as WebGL2RenderingContext | undefined;
  const tapeParts = gl?.fenceSync && holdsDriverBlocks(gl) ? { gl, screen: new TapeScreen(canvas), reader: new TapeReader(gl) } : null;

  applySize(initialArea.width, initialArea.height, initialArea.scaleFactor);

  const adapter: CompanionSceneRendererAdapter = {
    resize(width, height, dpr) {
      applySize(width, height, dpr);
    },

    prewarmAsync(pose, width, height) {
      if (adapterDisposed) return Promise.resolve(false);
      if (compileAsyncStarted) return Promise.resolve(compileAsyncDone);
      compileAsyncStarted = true;
      const safeW = Math.max(120, Math.round(width));
      const safeH = Math.max(120, Math.round(height));
      if (safeW !== viewportW || safeH !== viewportH) {
        applySize(safeW, safeH, displayDpr);
      }
      syncRig(pose, resolveCompanionActorScale(safeH, pose.actorSizePx));
      camera.updateMatrixWorld();
      frameCamera.updateProjectionMatrix();
      frameCamera.updateMatrixWorld();
      const compileFn = (renderer as { compileAsync?: (s: Scene, c: PerspectiveCamera) => Promise<unknown> }).compileAsync;
      if (typeof compileFn !== "function") {
        compileAsyncDone = true;
        return Promise.resolve(true);
      }
      const prevTarget = renderer.getRenderTarget();
      renderer.setRenderTarget(null);
      let task: Promise<unknown>;
      try {
        task = Promise.resolve(compileFn.call(renderer, scene, frameCamera));
        // 콘솔이 열려 아직 그리지 않는 동안에도 GPU 프로세스가 곧바로 셰이더 컴파일을 시작하게 명령 버퍼를 비운다.
        gl?.flush?.();
      } catch {
        renderer.setRenderTarget(prevTarget);
        compileAsyncDone = true;
        return Promise.resolve(false);
      }
      renderer.setRenderTarget(prevTarget);
      return task
        .then(() => {
          if (!adapterDisposed) {
            compileAsyncDone = true;
          }
          return !adapterDisposed;
        })
        .catch(() => {
          if (!adapterDisposed) {
            compileAsyncDone = true;
          }
          return false;
        });
    },

    render(pose, context) {
      const result = draw(pose, context, true);
      if (rect) {
        canvas.style.left = rect.left;
        canvas.style.top = rect.top;
        canvas.style.width = rect.width;
        canvas.style.height = rect.height;
      }
      tapeParts?.screen.hide();
      return result;
    },

    stillSheet: {
      begin(pose, context, frames, durationMs) {
        if (!rect || adapterDisposed) return null;
        const session = StillSheetSession.create(
          canvas,
          rect,
          renderer.getPixelRatio(),
          displayDpr,
          frames,
          durationMs,
          (atSec) => {
            draw(pose, { ...context, elapsedSec: atSec }, true);
          },
        );
        if (!session) return null;
        return {
          step(maxFrames, stepPose, stepContext) {
            return session.step(maxFrames, (atSec) => {
              draw(stepPose, { ...stepContext, elapsedSec: atSec }, true);
            });
          },
          mount: (phaseMs) => session.mount(phaseMs),
          dispose: () => session.dispose(),
        };
      },
    },

    tape: tapeParts ? {
      hold() {
        if (rect) tapeParts.screen.show(readPicture(tapeParts.gl, rect, canvas.width, canvas.height));
      },
      begin: (most) => tapeParts.reader.begin(most, canvas.width, canvas.height),
      finish: (alive) => tapeParts.reader.finish(alive),
      record(pose, context) {
        const { projection, hasActiveTransition, hasWorkMotion } = draw(pose, context, true);
        return { picture: tapeParts.reader.read(rect!), projection: projection!, hasActiveTransition, hasWorkMotion };
      },
      show: (picture) => tapeParts.screen.show(picture),
      prime(pose, context) {
        draw(pose, context, false);
      },
      rest: () => tapeParts.reader.rest(),
    } : undefined,

    dispose() {
      adapterDisposed = true;
      tapeParts?.screen.dispose();
      releaseRig();
      rendererMaterials.shadowMat.dispose();
      rendererMaterials.crateMat.dispose();
      releaseSharedMongleRigResources();
      renderer.dispose();
      try {
        renderer.forceContextLoss();
      } catch {
        // 테스트·가상 WebGL 컨텍스트는 forceContextLoss가 없을 수 있다.
      }
      canvas.width = 0;
      canvas.height = 0;
    },
  };

  function draw(pose: CompanionActorPoseState | null, context: CompanionRenderContext, paint: boolean) {
      const width = Math.max(120, Math.round(context.width));
      const height = Math.max(120, Math.round(context.height));
      if (width !== viewportW || height !== viewportH) {
        applySize(width, height, displayDpr);
      }

      camera.updateMatrixWorld();
      viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      if (context.theme === "light") {
        worldTint.set(1.04, 1.03, 1.01);
      } else {
        worldTint.set(1.0, 1.0, 1.0);
      }

      let projection: CompanionActorProjection | null = null;
      let hasActiveTransition = false;
      let hasWorkMotion = false;

      if (!pose) {
        releaseRig();
      } else {
        const actorScale = resolveCompanionActorScale(height, pose.actorSizePx);
        const rig = syncRig(pose, actorScale);
        const scaledLiftY = pose.liftY * actorScale;
        const camElev = Math.atan2(CAMERA_POS_Y, CAMERA_POS_Z);
        const contactTilt = Math.max(0, 0.44 - camElev);
        const isDarkTheme = context.theme === "dark";

        rig.updatePose({
          x: 0,
          groundY: 0,
          footX: pose.x * actorScale * 1.45 / pose.actorSizePx,
          footY: pose.y * actorScale * 1.45 / pose.actorSizePx,
          liftY: scaledLiftY,
          z: 0,
          yaw: pose.yaw,
          state: pose.spec.state,
          activity: pose.spec.activity,
          carrying: false,
          needsAttention: pose.spec.needsAttention,
          isSelected: pose.isSelected,
          isNearPlayer: false,
          isHovered: pose.isHovered || pose.dragging,
          contactTilt,
          contactOffsetY: 0.014 * actorScale,
          elapsed: context.elapsedSec,
          fuzz: context.fuzz,
          sunDir,
          worldTint,
          viewProj,
          admiralStarState: pose.spec.admiralStarState,
          admiralTrail: pose.spec.admiralStyle?.trail,
          admiralWorkHeld: pose.workHeld,
          admiralWorkTimeSec: context.workTimeSec,
          stand: pose.stand,
          loopSec: context.loopSec,
          lightBackground: !isDarkTheme,
          worldAnim: pose.worldAnim,
          expression: pose.expression,
          blush: pose.blush,
          animPhase: pose.animPhase,
          moveSpeed: pose.moveSpeed,
          jumpVel: pose.jumpVel,
        });
        hasActiveTransition = rig.isHoverTransitioning();
        hasWorkMotion = rig.isWorkMotionActive();

        // 주의를 끄는 동안에는 머리 위에 빛나는 구슬이 뜬다. 배지가 구슬을 가리지 않는 높이다.
        const topHeightFactor = pose.spec.needsAttention ? 1.94 : pose.spec.hat === "none" || pose.spec.hat === null ? 1.38 : 1.62;
        centerScratch.set(0, scaledLiftY + 0.62 * actorScale, 0).project(camera);
        topScratch.set(0, scaledLiftY + Math.max(topHeightFactor, rig.propLabelHeight) * actorScale, 0).project(camera);
        const hitX = pose.x;
        const hitY = pose.y - centerScratch.y * 0.5 * height;
        const topY = pose.y - topScratch.y * 0.5 * height;
        const restY = pose.y - topScratch.set(0, 0.62 * actorScale, 0).project(camera).y * 0.5 * height;
        const propRects: { left: number; top: number; right: number; bottom: number }[] = [];
        if (pose.spec.outfit) rig.projectPropBounds(viewProj, ({ min, max }) => {
          const left = Math.floor(pose.x + min.x * width / 2) - 2;
          const right = Math.ceil(pose.x + max.x * width / 2) + 2;
          const top = Math.floor(pose.y - max.y * height / 2) - 2;
          const bottom = Math.ceil(pose.y - min.y * height / 2) + 2;
          const edge = pose.hitRadius * 1.3;
          if (left < hitX - edge || right > hitX + edge || top < Math.min(hitY - edge, topY) || bottom > hitY + edge) {
            propRects.push({ left, right, top, bottom });
          }
        });
        projection = {
          propRects: propRects.length ? propRects : undefined,
          hitX,
          hitY,
          hitRadius: pose.hitRadius,
          topY,
          restY,
        };
        if (paint) rect = frameActor(pose.x, pose.y, hitX, hitY, pose.actorSizePx);
      }

      if (paint) {
        renderer.info.reset();
        renderer.render(scene, frameCamera);
        releaseOutgoing();
      }

      return {
        info: {
          calls: renderer.info.render.calls,
          triangles: renderer.info.render.triangles,
          geometries: renderer.info.memory.geometries,
          textures: renderer.info.memory.textures,
          programs: renderer.info.programs?.length ?? 0,
        },
        projection,
        hasActiveTransition,
        hasWorkMotion,
      };
  }

  return adapter;
}

export function createCompanion3dRuntime(
  options: Companion3dRuntimeOptions,
): Companion3dRuntimeHandle {
  const raf = options.requestAnimationFrameImpl ?? globalThis.requestAnimationFrame.bind(globalThis);
  const cancelRaf = options.cancelAnimationFrameImpl ?? globalThis.cancelAnimationFrame.bind(globalThis);
  const scheduleTimer = options.setTimeoutImpl ?? globalThis.setTimeout.bind(globalThis);
  const cancelTimer = options.clearTimeoutImpl ?? globalThis.clearTimeout.bind(globalThis);
  const now = options.nowImpl ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));

  const simulation: CompanionRoamSimulation = createCompanionRoamSimulation(
    options.workArea,
    {
      ...options.roamConfig,
      ...(options.behaviorPreferences !== undefined
        ? { behaviorPreferences: options.behaviorPreferences }
        : {}),
    },
  );
  const rendererAdapter = options.createRendererAdapter?.(options.canvas, simulation.workArea)
    ?? createThreeCompanionRendererAdapter(options.canvas, simulation.workArea, () => {
      if (disposed) return;
      stillSheetRejected = false;
      dirty = true;
      ensureFrameScheduled();
    });

  const initialRoamDelayMs = Math.max(0, options.initialRoamDelayMs ?? INITIAL_ROAM_DELAY_MS);
  let theme: "dark" | "light" = options.theme ?? "dark";
  let hostVisible = options.visible ?? true;
  let paused = options.paused ?? false;
  let documentHidden = typeof document !== "undefined" ? document.hidden === true : false;
  let contextLost = false;
  let disposed = false;
  let fuzz = sanitizeAvatarFuzz(options.fuzz) ?? DEFAULT_AVATAR_FUZZ;
  let batteryStillActive = options.batteryStillActive === true;
  let compileAsyncStarted = false;
  let compileAsyncDone = false;
  let compilePrewarmTimer: ReturnType<typeof setTimeout> | null = null;

  let rafId = 0;
  let idleWakeTimer: ReturnType<typeof setTimeout> | null = null;
  let roamTimer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;
  let hasStartedFirstRoam = false;
  let lastTickMs = 0;
  let elapsedSec = 0;

  let framesRendered = 0;
  let rafTicks = 0;
  let lastRenderAt = 0;
  let lastRenderWallAt = 0;
  /** 60장의 박자에서 다음에 그릴 시각. */
  let activeBeatMs = 0;
  let nextWakeDeadlineMs = 0;
  let lastWakeIntervalMs = 0;
  let wokeFromThrottledTimer = false;
  let idleThrottled = false;
  let lastHasActiveTransition = false;
  let lastHasWorkMotion = false;
  const resolveBaseDpr = (scaleFactor: number): number => {
    const raw = Number.isFinite(scaleFactor) && scaleFactor > 0
      ? scaleFactor
      : (typeof window !== "undefined" && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1);
    return Math.max(1, Math.min(MAX_DPR, raw));
  };
  let baseDpr = resolveBaseDpr(simulation.workArea.scaleFactor);
  let motionLevel: ConsoleMotionLevel = options.motion ?? DEFAULT_CONSOLE_MOTION_LEVEL;
  let interactionLocked = false;
  let held = false;
  let badgeHovering = false;
  let renderState: CompanionRenderState = hostVisible && !documentHidden && !paused ? "empty-stopped" : "hidden-stopped";
  let lastRendererInfo: CompanionRendererInfoSnapshot = {
    calls: 0,
    triangles: 0,
    geometries: 0,
    textures: 0,
    programs: 0,
  };
  let projectedHit: CompanionActorProjection | null = null;
  let emittedHit: CompanionActorProjection | null = null;
  let lastMarkerKey = "";
  let notices: readonly CompanionNotice[] = [];
  let showsFinished = false;
  /** 선 자세로 그린 첫 장을 아직 알리지 않았다. */
  let owesStood = false;

  let pointerPassthrough = true;
  let lastPointerPos: { readonly x: number; readonly y: number } | null = null;
  let externalPointerInside = false;
  /** 제독이 나타나기 전에 받은 커서. 그대로 멈춰 있으면 다시 오지 않으므로, 나타난 뒤 한 번 더 알린다. */
  let externalPointerEarly = false;
  let activeGesture: ActivePointerGesture | null = null;

  let roamDueAt = 0;
  /** 기다리는 다음 행동이 처음 뜬 뒤의 첫 산책인지. */
  let roamIsFirst = false;
  /** 바로 그려야 했던 마지막 때. */
  let liveSinceMs = 0;
  let tape: Tape | null = null;
  let tapeStreak = 0;
  let tapeBytes = 0;
  let tapeSettleMs = TAPE_SETTLE_MS;
  let yieldUntilMs = 0;
  /** 화면에 나간 최근 자세. 리그를 지금으로 되돌릴 때 다시 밟는다. */
  let shown: Pick<TapeFrame, "at" | "elapsedSec" | "pose">[] = [];
  let stillSheet: {
    readonly handle: CompanionStillSheetHandle;
    playing: boolean;
    mountedAtWallMs: number;
    mountedElapsedSec: number;
  } | null = null;
  let stillSheetRejected = false;

  const isEffectivelyVisible = (): boolean =>
    !disposed && hostVisible && !documentHidden && !paused && !contextLost;

  const clearIdleWakeTimer = (): void => {
    if (idleWakeTimer !== null) {
      cancelTimer(idleWakeTimer);
      idleWakeTimer = null;
    }
  };

  const clearRoamTimer = (): void => {
    if (roamTimer !== null) {
      cancelTimer(roamTimer);
      roamTimer = null;
    }
  };

  /** 「가만히」·배터리 정지 중 순수 유휴(일하거나 부르지 않음)인가. */
  const isStillIdlePose = (pose: CompanionActorPoseState | null): boolean =>
    pose !== null
    && simulation.getBehaviorPreferences().motionMode === "still"
    && (pose.spec.state === "idle" || (pose.spec.admiralStarState === "complete" && pose.spec.state === "done"))
    && !pose.spec.needsAttention
    && pose.spec.admiralStarState !== "working"
    && pose.behaviorKind === "idle";

  const stillLoopSecFor = (pose: CompanionActorPoseState | null): number =>
    !rendersSmooth() && isStillIdlePose(pose) ? COMPANION_STILL_LOOP_SEC : 0;

  const renderContext = (
    at: number,
    workTimeSec?: number,
    pose: CompanionActorPoseState | null = simulation.getPose(),
  ): CompanionRenderContext => {
    const loopSec = stillLoopSecFor(pose);
    return {
      width: simulation.workArea.width,
      height: simulation.workArea.height,
      elapsedSec: at,
      theme,
      fuzz,
      workTimeSec,
      ...(loopSec > 0 ? { loopSec } : {}),
    };
  };

  const dropStillSheet = (resetRejected = false): void => {
    if (resetRejected) stillSheetRejected = false;
    const current = stillSheet;
    if (!current) return;
    stillSheet = null;
    if (current.playing) {
      const wallDeltaSec = Math.max(0, (now() - current.mountedAtWallMs) / 1000);
      elapsedSec = current.mountedElapsedSec + wallDeltaSec;
      lastTickMs = 0;
      lastRenderAt = 0;
      nextWakeDeadlineMs = 0;
      lastWakeIntervalMs = 0;
    }
    current.handle.dispose();
  };

  const keepOutKey = (): string => JSON.stringify(options.roamConfig?.keepOut?.().map((zone) =>
    [zone.left, zone.top, zone.right, zone.bottom].map((edge) => Math.round(edge / 4))) ?? []);

  const remember = (frame: Pick<TapeFrame, "at" | "elapsedSec" | "pose">): void => {
    shown.push(frame);
    while (shown[0]!.at < frame.at - TAPE_HISTORY_MS) shown.shift();
  };

  /** `from` 다음 한 장을 그린다. 시뮬레이션은 `from`의 상태여야 한다. */
  const recordFrame = (from: TapeFrame, wallOffsetMs: number): TapeFrame => {
    const interval = from.high
      ? COMPANION_ACTIVE_FRAME_INTERVAL_MS
      : from.calm
        ? COMPANION_CALM_FRAME_INTERVAL_MS
        : COMPANION_IDLE_FRAME_INTERVAL_MS;
    const at = from.at + interval;
    const elapsed = from.elapsedSec + interval / 1000;
    let roamInMs = from.roamInMs === null ? null : from.roamInMs - interval;
    let isFirst = from.roamIsFirst;
    if (roamInMs !== null && roamInMs <= 0) {
      const began = isFirst ? simulation.startWalk() : simulation.startAutonomousBeat();
      isFirst = false;
      roamInMs = began ? null : simulation.nextRestDelayMs();
    }
    if (simulation.hasActiveMotion() || simulation.hasCalmMotion()) simulation.step(interval / 1000);
    const pose = simulation.getPose()!;
    const drawn = rendererAdapter.tape!.record(pose, renderContext(elapsed, (at + wallOffsetMs) / 1000, pose));
    const high = simulation.hasHighRateMotion() || drawn.hasActiveTransition;
    const calm = simulation.hasCalmMotion() || drawn.hasWorkMotion;
    if (high || calm) roamInMs = null;
    else if (roamInMs === null) roamInMs = simulation.nextRestDelayMs();
    return {
      at,
      elapsedSec: elapsed,
      sim: simulation.capture()!,
      pose,
      projection: drawn.projection,
      picture: drawn.picture,
      calm,
      high,
      hasWorkMotion: drawn.hasWorkMotion,
      roamInMs,
      roamIsFirst: isFirst,
      keepOut: pose.moving && !from.pose.moving && options.roamConfig?.keepOut ? keepOutKey() : null,
    };
  };

  /** `untilMs`까지 앞을 그려 둔다. 한 묶음을 그릴 때마다 시뮬레이션을 지금으로 되돌려 놓는다. */
  const recordAhead = async (current: Tape, untilMs: number): Promise<void> => {
    const adapter = rendererAdapter.tape!;
    const alive = (): boolean => tape === current && isEffectivelyVisible();
    current.recording = true;
    while (alive() && current.tail.at < untilMs && tapeBytes < TAPE_MAX_BYTES) {
      const waitMs = Math.min(yieldUntilMs - now(), current.tail.at - now() - TAPE_RESERVE_MS);
      if (waitMs > 0) {
        await new Promise<void>((resolve) => { scheduleTimer(resolve, waitMs); });
        continue;
      }
      const present = simulation.capture();
      if (!present) break;
      const wallOffsetMs = Date.now() - now();
      const batch: TapeFrame[] = [];
      const count = adapter.begin(TAPE_BATCH);
      simulation.restore(current.tail.sim);
      while (batch.length < count) {
        current.tail = recordFrame(current.tail, wallOffsetMs);
        batch.push(current.tail);
      }
      simulation.restore(present);
      current.frames.push(...batch);
      if (!(await adapter.finish(alive))) break;
      for (const frame of batch) {
        if (tape === current) tapeBytes += frame.picture?.bytes ?? 0;
        else freePicture(frame.picture);
      }
    }
    if (tape === current || tape === null) adapter.rest();
    current.recording = false;
  };

  const tapeLengthMs = (): number => TAPE_LENGTHS_MS[Math.min(tapeStreak, TAPE_LENGTHS_MS.length - 1)]!;

  /** 방금 바로 그린 한 장에서 이어서 앞을 그려 두기 시작한다. */
  const startTape = (sampleMs: number): void => {
    if (!rendererAdapter.tape || tape) return;
    const sim = simulation.capture();
    const pose = simulation.getPose();
    if (!sim || !pose) return;
    rendererAdapter.tape.hold();
    const frame: TapeFrame = {
      at: sampleMs,
      elapsedSec,
      sim,
      pose,
      projection: projectedHit,
      picture: null,
      calm: hasCalmMotion(),
      high: false,
      hasWorkMotion: lastHasWorkMotion,
      roamInMs: roamTimer === null ? null : Math.max(0, roamDueAt - now()),
      roamIsFirst,
      keepOut: null,
    };
    clearRoamTimer();
    clearIdleWakeTimer();
    tapeBytes = 0;
    tape = { startedAt: sampleMs, frames: [frame], tail: frame, recording: false };
    void recordAhead(tape, sampleMs + tapeLengthMs());
    scheduleTapeFrame(tape);
  };

  /** 넘기기를 그만두고 바로 그리는 길로 돌아온다. 리그는 앞을 그리느라 가 있던 자리에서 지금으로 되돌린다. */
  const dropTape = (): void => {
    const current = tape;
    if (!current) return;
    tape = null;
    tapeStreak = 0;
    tapeBytes = 0;
    tapeSettleMs = now() - current.startedAt < TAPE_WORTH_MS ? Math.min(TAPE_SETTLE_MAX_MS, tapeSettleMs * 3) : TAPE_SETTLE_MS;
    const frame = current.frames[0]!;
    const wallOffsetMs = Date.now() - now();
    for (const past of shown) {
      rendererAdapter.tape!.prime(past.pose, renderContext(past.elapsedSec, (past.at + wallOffsetMs) / 1000));
    }
    for (const { picture } of current.frames) freePicture(picture);
    lastTickMs = frame.at;
    elapsedSec = frame.elapsedSec;
    nextWakeDeadlineMs = 0;
    lastWakeIntervalMs = 0;
    if (frame.roamInMs !== null && !interactionLocked && !held) {
      scheduleRoamTimer(Math.max(0, frame.roamInMs - (now() - frame.at)), frame.roamIsFirst);
    }
  };

  const scheduleTapeFrame = (current: Tape): void => {
    if (rafId !== 0 || idleWakeTimer !== null) return;
    const next = current.frames[1];
    const waitMs = next?.picture?.image ? next.at - now() - TAPE_EARLY_MS : 8;
    // 빠른 동작은 타이머를 거치면 화면 갱신을 놓친다.
    if (waitMs < COMPANION_ACTIVE_FRAME_INTERVAL_MS && next?.picture?.image) {
      rafId = raf(tick);
      return;
    }
    idleWakeTimer = scheduleTimer(() => {
      idleWakeTimer = null;
      if (isEffectivelyVisible() && rafId === 0) rafId = raf(tick);
    }, Math.max(1, Math.round(waitMs)));
  };

  /** 제시간이 된 그림을 보인다. 바로 그려야 하면 `false`다. */
  const playTape = (current: Tape, nowMs: number): boolean => {
    const { frames } = current;
    let index = 0;
    for (let next = frames[1]; next?.picture?.image && next.at <= nowMs + TAPE_EARLY_MS; next = frames[index + 1]) {
      // 그려 둔 길이 그새 생긴 비켜야 할 자리를 지난다.
      if (next.keepOut !== null && next.keepOut !== keepOutKey()) return false;
      index += 1;
    }
    if (index === 0) {
      if ((frames[1] ?? current.tail).at + TAPE_LATE_MS < nowMs) return false;
    } else {
      const frame = frames[index]!;
      for (let at = 1; at <= index; at += 1) remember(frames[at]!);
      for (const passed of frames.splice(0, index)) {
        tapeBytes -= passed.picture?.bytes ?? 0;
        freePicture(passed.picture);
      }
      simulation.restore(frame.sim);
      projectedHit = frame.projection;
      elapsedSec = frame.elapsedSec;
      lastTickMs = frame.at;
      lastHasWorkMotion = frame.hasWorkMotion;
      lastRenderAt = nowMs;
      lastRenderWallAt = now();
      idleThrottled = !frame.calm && !frame.high;
      renderState = frame.high ? "transition" : frame.calm ? "calm-motion" : "idle-animating";
      rendererAdapter.tape!.show(frame.picture!);
      emitOverlayMarker();
      if (lastPointerPos !== null) updatePointerHitAt(lastPointerPos.x, lastPointerPos.y, false);
    }
    if (!current.recording && current.tail.at - nowMs < TAPE_REFILL_MS) {
      tapeStreak += 1;
      void recordAhead(current, current.tail.at + tapeLengthMs());
    }
    return true;
  };

  const clearCompilePrewarmTimer = (): void => {
    if (compilePrewarmTimer !== null) {
      cancelTimer(compilePrewarmTimer);
      compilePrewarmTimer = null;
    }
  };

  const triggerCompileAsyncPrewarm = (): void => {
    if (compileAsyncStarted || disposed || contextLost) return;
    if (typeof rendererAdapter.prewarmAsync !== "function") return;
    const pose = simulation.getPose();
    if (!pose) return;
    compileAsyncStarted = true;
    clearCompilePrewarmTimer();
    let settled = false;
    const finishPrewarm = (done: boolean): void => {
      if (settled) return;
      settled = true;
      clearCompilePrewarmTimer();
      if (disposed || contextLost) return;
      if (done) {
        compileAsyncDone = true;
      }
      dirty = true;
      ensureFrameScheduled();
    };
    compilePrewarmTimer = scheduleTimer(() => finishPrewarm(false), 900);
    void rendererAdapter
      .prewarmAsync(pose, simulation.workArea.width, simulation.workArea.height)
      .then(() => {
        if (!disposed && !contextLost) {
          compileAsyncDone = true;
        }
        finishPrewarm(true);
      })
      .catch(() => {
        finishPrewarm(false);
      });
  };

  const stopRaf = (): void => {
    if (rafId !== 0) {
      cancelRaf(rafId);
      rafId = 0;
    }
    clearIdleWakeTimer();
    lastTickMs = 0;
    nextWakeDeadlineMs = 0;
    lastWakeIntervalMs = 0;
    wokeFromThrottledTimer = false;
  };

  const setPassthrough = (next: boolean): void => {
    // 드래그·누름 제스처, 컨텍스트 메뉴, 또는 배지 호버 중에는 포인터 통과를 절대 true로 풀지 않고 고정한다.
    const effective = activeGesture !== null || interactionLocked || badgeHovering ? false : next;
    if (pointerPassthrough === effective) return;
    pointerPassthrough = effective;
    options.callbacks?.onPointerPassthroughChange?.(effective);
  };

  const resolveHit = (pose: CompanionActorPoseState): CompanionActorProjection => projectedHit ?? {
    hitX: pose.hitX,
    hitY: pose.hitY,
    hitRadius: pose.hitRadius,
    topY: pose.hitY - pose.hitRadius * 0.85,
  };

  const emitActorHit = (): void => {
    const hit = isEffectivelyVisible() && simulation.hasActor() ? projectedHit : null;
    const shift = hit ? simulation.getShift() : null;
    const next = hit ? { ...hit, ...(shift ? { bound: { x: Math.round(hit.hitX + shift.x), y: Math.round(hit.hitY + shift.y) } } : {}) } : null;
    if (
      next?.hitX === emittedHit?.hitX && next?.hitY === emittedHit?.hitY && next?.hitRadius === emittedHit?.hitRadius
      && next?.topY === emittedHit?.topY && next?.propRects === emittedHit?.propRects
      && next?.bound?.x === emittedHit?.bound?.x && next?.bound?.y === emittedHit?.bound?.y
    ) return;
    emittedHit = next;
    options.onActorHitChange?.(next);
  };

  const emitOverlayMarker = (drawnPose?: CompanionActorPoseState | null): void => {
    emitActorHit();
    if (!options.onOverlayMarkerChange) return;
    const pose = isEffectivelyVisible() ? drawnPose ?? simulation.getPose() : null;
    // 채팅이 열려 있으면 창이 이름을 보여 주므로 바탕화면 이름표는 띄우지 않는다.
    const isHovered = pose !== null && pose.isHovered && !pose.dragging && !pose.isSelected && !interactionLocked;
    // 보고가 끝난 것은 배지로 알리지 않으므로 소식과 호버가 없어도 머리 위 자리를 알린다.
    if (!pose || (!isHovered && notices.length === 0 && !showsFinished && pose.spec.admiralStarState !== "complete")) {
      if (lastMarkerKey === "") return;
      lastMarkerKey = "";
      options.onOverlayMarkerChange(null);
      return;
    }
    const { width, height } = simulation.workArea;
    const hit = resolveHit(pose);
    const x = Math.round(Math.max(0, Math.min(width, hit.hitX)) * 2) / 2;
    const y = Math.round(Math.max(0, Math.min(height, hit.topY ?? hit.hitY - hit.hitRadius * 0.85)) * 2) / 2;
    const marker: CompanionOverlayMarker = {
      name: pose.spec.name,
      xRatio: x / width,
      yRatio: y / height,
      footYRatio: Math.round(Math.min(height, pose.y + pose.actorSizePx * 0.12)) / height,
      actorSizePx: pose.actorSizePx,
      isHovered,
      isReportReady: pose.spec.admiralStarState === "complete" && !pose.isSelected,
    };
    const key = JSON.stringify(marker);
    if (key === lastMarkerKey) return;
    lastMarkerKey = key;
    options.onOverlayMarkerChange(marker);
  };

  const pickPoseAt = (clientX: number, clientY: number): CompanionActorPoseState | null => {
    const pose = simulation.getPose();
    if (!pose) return null;
    const hit = resolveHit(pose);
    return Math.hypot(clientX - hit.hitX, clientY - hit.hitY) <= hit.hitRadius ? pose : null;
  };

  const setHovered = (hovered: boolean): boolean => {
    // 메뉴나 배지·목록으로 커서가 옮겨 가도 제독은 그 자리에 선다.
    if (!simulation.setHovered(hovered || interactionLocked || held || badgeHovering)) return false;
    dirty = true;
    emitOverlayMarker();
    return true;
  };

  const updatePointerHitAt = (clientX: number, clientY: number, scheduleOnChange: boolean): boolean => {
    const hit = pickPoseAt(clientX, clientY) !== null;
    if (setHovered(hit) && scheduleOnChange) ensureFrameScheduled();
    setPassthrough(!hit);
    return hit;
  };

  const anchorAt = (pose: CompanionActorPoseState, hit: Pick<CompanionActorProjection, "hitX" | "hitY">): CompanionAnchorPoint => ({
    x: Math.max(0, Math.min(simulation.workArea.width, Math.round(hit.hitX))),
    y: Math.max(0, Math.min(simulation.workArea.height, Math.round(hit.hitY))),
    actorSize: pose.actorSizePx,
  });

  const requestChat = (open?: CompanionChatOpenMode | CompanionChatSubject): CompanionChatRequest | null => {
    const pose = simulation.getPose();
    if (!pose) return null;
    // 퀵 입력이 될지 채팅으로 떠날지 아직 모른다. 정해진 뒤에 인사하거나 떠난다.
    if (!options.onStood && simulation.setSelected(true)) {
      dirty = true;
      ensureFrameScheduled();
    }
    const drawn = resolveHit(pose);
    const hit = options.onStood ? { ...drawn, hitY: drawn.restY ?? pose.hitY } : drawn;
    const notice = typeof open === "object" ? open : undefined;
    const openMode = notice ? notice.kind === "ask" ? "ask" : "chat" : open as CompanionChatOpenMode | undefined;
    const request: CompanionChatRequest = {
      connectionId: notice?.connectionId ?? pose.spec.connectionId,
      anchor: anchorAt(pose, hit),
      openAsk: openMode === "ask" || (openMode === undefined
        && notices.some((item) => item.kind === "ask" && item.connectionId === pose.spec.connectionId)),
      ...(openMode !== undefined ? { openMode } : {}),
      ...(notice ? { notice: { kind: notice.kind, id: notice.id } } : {}),
    };
    options.callbacks?.onOpenChat?.(request);
    return request;
  };

  const scheduleRoamTimer = (delayMs: number | null, initialRoam = false): void => {
    clearRoamTimer();
    if (
      !isEffectivelyVisible()
      || delayMs === null
      || activeGesture !== null
    ) {
      return;
    }
    roamDueAt = now() + Math.max(0, delayMs);
    roamIsFirst = initialRoam;
    roamTimer = scheduleTimer(() => {
      roamTimer = null;
      roamIsFirst = false;
      if (!isEffectivelyVisible() || activeGesture !== null) return;
      const started = initialRoam ? simulation.startWalk() : simulation.startAutonomousBeat();
      if (started) {
        dirty = true;
        ensureFrameScheduled();
      } else {
        const nextDelay = simulation.nextRestDelayMs();
        if (nextDelay !== null) {
          scheduleRoamTimer(nextDelay, false);
        }
      }
    }, Math.max(0, delayMs));
  };

  const renderSingleFrame = (nowMs: number, pose: CompanionActorPoseState | null): void => {
    const result = rendererAdapter.render(pose, renderContext(elapsedSec, undefined, pose));
    lastRendererInfo = result.info;
    projectedHit = result.projection;
    lastHasActiveTransition = result.hasActiveTransition === true;
    lastHasWorkMotion = result.hasWorkMotion === true;
    framesRendered += 1;
    lastRenderAt = nowMs;
    const wallNowMs = now();
    lastRenderWallAt = Number.isFinite(wallNowMs) ? Math.max(nowMs, wallNowMs) : nowMs;
    emitOverlayMarker(pose);
  };

  const hasActiveHighRateReason = (): boolean =>
    simulation.hasHighRateMotion()
    || activeGesture !== null
    || interactionLocked
    || simulation.isHovered()
    || lastHasActiveTransition;

  const needsHighRateRender = (): boolean =>
    dirty || hasActiveHighRateReason();

  /** 걷기와 일하는 몸짓은 20Hz로 그린다. */
  const hasCalmMotion = (): boolean => simulation.hasCalmMotion() || lastHasWorkMotion;

  /**
   * 부드러움을 켜면 무엇을 하든 60장으로 그린다. 가만히 서 있거나 배터리로 멈췄거나 움직임을 줄였어도 예외가 없다.
   * 앞서 그려 두는 그림은 이 장수로는 상한에 몇 초 만에 닿으므로 쓰지 않는다.
   */
  const rendersSmooth = (): boolean => motionLevel === "smooth";

  const canThrottleIdle = (): boolean =>
    !needsHighRateRender() && !hasCalmMotion();

  const isStillSheetEligible = (pose: CompanionActorPoseState | null): boolean =>
    rendererAdapter.stillSheet !== undefined
    && !stillSheetRejected
    && !rendersSmooth()
    && compileAsyncDone
    && isStillIdlePose(pose)
    && !needsHighRateRender()
    && !hasCalmMotion()
    && !lastHasActiveTransition
    && !lastHasWorkMotion;

  const ensureIdleRoamTimerScheduled = (): void => {
    if (roamTimer === null && activeGesture === null && !interactionLocked && !held) {
      if (!hasStartedFirstRoam) {
        hasStartedFirstRoam = true;
        scheduleRoamTimer(initialRoamDelayMs, true);
      } else {
        scheduleRoamTimer(simulation.nextRestDelayMs(), false);
      }
    }
  };

  const scheduleThrottledWake = (
    intervalMs: number,
    referenceNowMs?: number,
    afterRender = true,
  ): void => {
    if (!isEffectivelyVisible()) {
      stopRaf();
      clearRoamTimer();
      renderState = "hidden-stopped";
      return;
    }
    if (!simulation.hasActor() && !projectedHit) {
      clearIdleWakeTimer();
      renderState = "empty-stopped";
      return;
    }
    if (rafId !== 0 || idleWakeTimer !== null) return;
    const frameOriginMs = referenceNowMs !== undefined && Number.isFinite(referenceNowMs) ? referenceNowMs : now();
    const wallNowMs = now();
    const currentMs = Number.isFinite(wallNowMs) ? Math.max(frameOriginMs, wallNowMs) : frameOriginMs;
    // P1: Chromium의 rAF BeginMainFrame 타임스탬프가 performance.now()보다 최대 1 vsync(~16.7ms) 뒤처질 수 있다.
    // deadline을 wall-clock(currentMs) 기준으로 전진시키고, afterRender=false 재스케줄 시에도
    // lastRenderAt + intervalMs 기준으로 데드라인을 전진시켜 12Hz·20Hz 모두 early_raf=0을 유지한다.
    const renderBaseMs = lastRenderAt > 0
      ? Math.max(lastRenderAt, lastRenderWallAt)
      : currentMs;
    const minAdvanceTarget = afterRender
      ? currentMs + Math.max(
        intervalMs * THROTTLED_WAKE_ADVANCE_RATIO,
        intervalMs * THROTTLED_WAKE_MIN_RATIO + IDLE_FRAME_GATE_TOLERANCE_MS,
      )
      : Math.max(
        renderBaseMs + intervalMs,
        currentMs + IDLE_FRAME_GATE_TOLERANCE_MS,
      );
    if (
      nextWakeDeadlineMs <= 0
      || lastWakeIntervalMs !== intervalMs
      || currentMs - nextWakeDeadlineMs > intervalMs * 2
      || nextWakeDeadlineMs - currentMs > intervalMs * 1.5
    ) {
      nextWakeDeadlineMs = afterRender ? currentMs + intervalMs : minAdvanceTarget;
    } else if (!afterRender && nextWakeDeadlineMs < minAdvanceTarget) {
      nextWakeDeadlineMs = minAdvanceTarget;
    } else {
      while (nextWakeDeadlineMs < minAdvanceTarget) {
        nextWakeDeadlineMs += intervalMs;
      }
    }
    lastWakeIntervalMs = intervalMs;
    const delayMs = Math.max(1, Math.round(nextWakeDeadlineMs - currentMs));
    idleWakeTimer = scheduleTimer(() => {
      idleWakeTimer = null;
      if (!isEffectivelyVisible()) return;
      if (!simulation.hasActor() && !projectedHit) return;
      wokeFromThrottledTimer = true;
      if (rafId === 0) rafId = raf(tick);
    }, delayMs);
  };

  const tick = (frameTimeMs: number): void => {
    rafId = 0;
    rafTicks += 1;
    const fromThrottledTimer = wokeFromThrottledTimer;
    wokeFromThrottledTimer = false;

    if (!isEffectivelyVisible()) {
      clearIdleWakeTimer();
      clearRoamTimer();
      idleThrottled = false;
      nextWakeDeadlineMs = 0;
      lastWakeIntervalMs = 0;
      renderState = "hidden-stopped";
      emitOverlayMarker();
      return;
    }

    const sampleMs = Number.isFinite(frameTimeMs) ? frameTimeMs : now();
    const rawWallNowMs = now();
    const wallNowMs = Number.isFinite(rawWallNowMs) ? Math.max(sampleMs, rawWallNowMs) : sampleMs;

    if (stillSheet) {
      const currentPose = simulation.getPose();
      if (stillSheet.playing) {
        if (!dirty && isStillSheetEligible(currentPose)) return;
        dropStillSheet();
        liveSinceMs = sampleMs;
      } else if (!dirty && isStillSheetEligible(currentPose) && currentPose) {
        const dtBuild = lastTickMs > 0 ? Math.min(0.1, Math.max(0, (sampleMs - lastTickMs) / 1000)) : 0;
        lastTickMs = sampleMs;
        elapsedSec += dtBuild;
        const done = stillSheet.handle.step(STILL_SHEET_BATCH, currentPose, renderContext(elapsedSec, undefined, currentPose));
        if (done) {
          const loopMs = COMPANION_STILL_LOOP_SEC * 1000;
          const phaseMs = ((elapsedSec % COMPANION_STILL_LOOP_SEC + COMPANION_STILL_LOOP_SEC) % COMPANION_STILL_LOOP_SEC) * 1000;
          if (stillSheet.handle.mount(phaseMs % loopMs)) {
            stillSheet.playing = true;
            stillSheet.mountedAtWallMs = now();
            stillSheet.mountedElapsedSec = elapsedSec;
            clearIdleWakeTimer();
            clearRoamTimer();
            idleThrottled = true;
            renderState = "idle-animating";
            return;
          }
          dropStillSheet();
          stillSheetRejected = true;
        } else {
          // 시트를 나눠 그리는 동안에도 화면의 라이브 캔버스는 현재 시각의 모습으로 유지한다.
          renderSingleFrame(sampleMs, currentPose);
          if (rafId === 0) rafId = raf(tick);
          return;
        }
      } else {
        dropStillSheet();
        liveSinceMs = sampleMs;
      }
    }

    if (tape) {
      if (!dirty && !activeGesture && !interactionLocked && !simulation.isHovered() && playTape(tape, sampleMs)) {
        if (dirty) ensureFrameScheduled();
        else scheduleTapeFrame(tape);
        return;
      }
      dropTape();
      liveSinceMs = sampleMs;
      lastRenderAt = 0;
    }

    if (!simulation.hasActor()) {
      if (dirty) renderSingleFrame(sampleMs, null); // Clear the last silhouette and release its rig.
      dirty = false;
      lastTickMs = 0;
      idleThrottled = false;
      nextWakeDeadlineMs = 0;
      lastWakeIntervalMs = 0;
      lastHasActiveTransition = false;
      lastHasWorkMotion = false;
      clearIdleWakeTimer();
      clearRoamTimer();
      renderState = "empty-stopped";
      emitOverlayMarker();
      return;
    }

    // 3단 렌더 티어 게이트: 순수 유휴(12Hz) / 산책·유휴 동작(20Hz) / 사람이 부른 반응(60Hz 상한).
    // 부드러움을 켜면 셋 다 60장이다.
    const smooth = rendersSmooth();
    const activeHighRateNow = hasActiveHighRateReason();
    const highRateNow = dirty || activeHighRateNow;
    const calmNow = !highRateNow && hasCalmMotion();
    const idleNow = !highRateNow && !calmNow;

    if (!smooth && idleNow && framesRendered > 0 && lastRenderAt > 0) {
      const sinceFrameMs = sampleMs - lastRenderAt;
      const sinceWallMs = lastRenderWallAt > 0 ? wallNowMs - lastRenderWallAt : sinceFrameMs;
      const sinceLastRenderMs = fromThrottledTimer ? Math.max(sinceFrameMs, sinceWallMs) : sinceFrameMs;
      const minGateMs = fromThrottledTimer
        ? COMPANION_IDLE_FRAME_INTERVAL_MS * THROTTLED_WAKE_MIN_RATIO
        : COMPANION_IDLE_FRAME_INTERVAL_MS - IDLE_FRAME_GATE_TOLERANCE_MS;
      if (sinceLastRenderMs >= 0 && sinceLastRenderMs < minGateMs) {
        idleThrottled = true;
        renderState = "idle-animating";
        ensureIdleRoamTimerScheduled();
        scheduleThrottledWake(COMPANION_IDLE_FRAME_INTERVAL_MS, sampleMs, false);
        return;
      }
    }

    if (!smooth && calmNow && framesRendered > 0 && lastRenderAt > 0) {
      const sinceFrameMs = sampleMs - lastRenderAt;
      const sinceWallMs = lastRenderWallAt > 0 ? wallNowMs - lastRenderWallAt : sinceFrameMs;
      const sinceLastRenderMs = fromThrottledTimer ? Math.max(sinceFrameMs, sinceWallMs) : sinceFrameMs;
      const minGateMs = fromThrottledTimer
        ? COMPANION_CALM_FRAME_INTERVAL_MS * THROTTLED_WAKE_MIN_RATIO
        : COMPANION_CALM_FRAME_INTERVAL_MS * CALM_UNTHROTTLED_GATE_RATIO;
      if (sinceLastRenderMs >= 0 && sinceLastRenderMs < minGateMs) {
        idleThrottled = false;
        renderState = "calm-motion";
        clearRoamTimer();
        scheduleThrottledWake(COMPANION_CALM_FRAME_INTERVAL_MS, sampleMs, false);
        return;
      }
    }

    // 마지막에 그린 때부터 재면 화면 갱신의 정수 배로만 걸러져 75Hz는 38장, 144Hz는 48장이 된다.
    // 다음에 그릴 시각을 이어 가며 세어 어느 주사율에서든 평균 60장을 지킨다.
    if ((smooth || activeHighRateNow) && framesRendered > 0 && lastRenderAt > 0) {
      const earlyMs = activeBeatMs - sampleMs;
      if (earlyMs > ACTIVE_FRAME_GATE_TOLERANCE_MS && earlyMs <= COMPANION_ACTIVE_FRAME_INTERVAL_MS) {
        idleThrottled = false;
        nextWakeDeadlineMs = 0;
        lastWakeIntervalMs = 0;
        ensureFrameScheduled();
        return;
      }
    }
    // 60Hz 언저리의 화면이 조금 이르게 와도 거르지 않도록 이른 만큼은 박자를 당기고, 한 장 넘게 늦었으면 지금부터 다시 센다.
    const beatMs = Math.min(activeBeatMs, sampleMs) + COMPANION_ACTIVE_FRAME_INTERVAL_MS;
    activeBeatMs = beatMs > sampleMs ? beatMs : sampleMs + COMPANION_ACTIVE_FRAME_INTERVAL_MS;

    if (activeHighRateNow) {
      nextWakeDeadlineMs = 0;
      lastWakeIntervalMs = 0;
    }
    const rawDtSec = lastTickMs > 0 ? Math.max(0, (sampleMs - lastTickMs) / 1000) : 0;
    const dtSec = Math.min(0.1, rawDtSec);
    lastTickMs = sampleMs;
    elapsedSec += dtSec;

    const stepped = dtSec > 0 && (simulation.hasActiveMotion() || simulation.hasCalmMotion()) && simulation.step(dtSec);
    const updateHit = stepped || dirty;
    dirty = false;
    const drawnPose = simulation.getPose();
    renderSingleFrame(sampleMs, drawnPose);
    if (rendererAdapter.tape && drawnPose) {
      remember({ at: sampleMs, elapsedSec, pose: drawnPose });
    }
    if (owesStood && simulation.hasStood()) {
      owesStood = false;
      options.onStood?.();
    }
    if (updateHit && lastPointerPos !== null && activeGesture === null) {
      const onActor = updatePointerHitAt(lastPointerPos.x, lastPointerPos.y, false);
      if (externalPointerEarly && externalPointerInside && simulation.hasActor()) {
        externalPointerEarly = false;
        options.onExternalPointer?.(lastPointerPos, onActor);
      }
    }
    if (highRateNow) liveSinceMs = sampleMs;
    else if (
      !stillSheet
      && drawnPose
      && isStillSheetEligible(drawnPose)
      && sampleMs - liveSinceMs >= STILL_SHEET_SETTLE_MS
      && now() >= yieldUntilMs
    ) {
      const ctx = renderContext(elapsedSec, undefined, drawnPose);
      const handle = rendererAdapter.stillSheet!.begin(
        drawnPose,
        ctx,
        COMPANION_STILL_SHEET_FRAMES,
        COMPANION_STILL_LOOP_SEC * 1000,
      );
      // begin()의 범위 탐색이 라이브 캔버스를 건드렸으므로 현재 시각의 모습을 복원한다.
      rendererAdapter.render(drawnPose, ctx);
      if (handle) {
        stillSheet = { handle, playing: false, mountedAtWallMs: 0, mountedElapsedSec: 0 };
        clearIdleWakeTimer();
        clearRoamTimer();
        if (rafId === 0) rafId = raf(tick);
        return;
      }
      stillSheetRejected = true;
    }
    if (
      !highRateNow
      && !stillSheet
      && !smooth
      && compileAsyncDone
      && !needsHighRateRender()
      && (!isStillIdlePose(drawnPose) || stillSheetRejected || rendererAdapter.stillSheet === undefined)
      && sampleMs - liveSinceMs >= tapeSettleMs
      && now() >= yieldUntilMs
    ) {
      ensureIdleRoamTimerScheduled();
      startTape(sampleMs);
      if (tape) return;
    }
    if (simulation.hasHighRateMotion()) {
      idleThrottled = false;
      nextWakeDeadlineMs = 0;
      lastWakeIntervalMs = 0;
      renderState = "transition";
      clearRoamTimer();
      ensureFrameScheduled();
    } else if (lastHasActiveTransition) {
      idleThrottled = false;
      nextWakeDeadlineMs = 0;
      lastWakeIntervalMs = 0;
      renderState = "transition";
      ensureIdleRoamTimerScheduled();
      ensureFrameScheduled();
    } else if (
      hasCalmMotion()
      && activeGesture === null
      && !interactionLocked
      && !simulation.isHovered()
    ) {
      idleThrottled = false;
      renderState = "calm-motion";
      clearRoamTimer();
      if (smooth) ensureFrameScheduled();
      else scheduleThrottledWake(COMPANION_CALM_FRAME_INTERVAL_MS, sampleMs);
    } else if (canThrottleIdle()) {
      idleThrottled = !smooth;
      renderState = "idle-animating";
      ensureIdleRoamTimerScheduled();
      if (smooth) ensureFrameScheduled();
      else scheduleThrottledWake(COMPANION_IDLE_FRAME_INTERVAL_MS, sampleMs);
    } else {
      idleThrottled = false;
      nextWakeDeadlineMs = 0;
      lastWakeIntervalMs = 0;
      renderState = "idle-animating";
      ensureIdleRoamTimerScheduled();
      ensureFrameScheduled();
    }
  };

  const ensureFrameScheduled = (): void => {
    if (!isEffectivelyVisible()) {
      dropStillSheet();
      stopRaf();
      clearRoamTimer();
      renderState = "hidden-stopped";
      return;
    }
    if (!simulation.hasActor() && !projectedHit) {
      dropStillSheet();
      clearIdleWakeTimer();
      renderState = "empty-stopped";
      return;
    }
    if (stillSheet && (dirty || !isStillSheetEligible(simulation.getPose()))) {
      dropStillSheet();
    }
    // 포인터·드래그·상태 전환 등 활성 이벤트가 들어오면 대기 중인 83ms 유휴 타이머를 즉시 취소하고 다음 프레임에 복귀한다.
    clearIdleWakeTimer();
    if (rafId === 0) rafId = raf(tick);
  };

  const abortActiveGesture = (renderSettle: boolean): void => {
    if (!activeGesture) return;
    const wasDragging = activeGesture.dragging;
    activeGesture = null;
    if (wasDragging) {
      simulation.endDrag();
      options.onDragStateChange?.(false);
      if (renderSettle && isEffectivelyVisible()) {
        dirty = true;
        ensureFrameScheduled();
      }
    }
  };

  const syncVisibilityState = (): void => {
    if (!isEffectivelyVisible()) {
      abortActiveGesture(false);
      dropStillSheet();
      dropTape();
      stopRaf();
      clearRoamTimer();
      idleThrottled = false;
      badgeHovering = false;
      renderState = "hidden-stopped";
      setPassthrough(true);
      emitOverlayMarker();
      return;
    }
    if (!compileAsyncStarted && simulation.hasActor()) {
      triggerCompileAsyncPrewarm();
    }
    dirty = true;
    ensureFrameScheduled();
  };

  const onVisibilityChange = (): void => {
    documentHidden = typeof document !== "undefined" ? document.hidden === true : false;
    syncVisibilityState();
  };

  const onContextLost = (event: Event): void => {
    event.preventDefault();
    contextLost = true;
    syncVisibilityState();
  };

  const onContextRestored = (): void => {
    contextLost = false;
    syncVisibilityState();
  };

  let reducedMotionQuery: MediaQueryList | null = null;
  let hostReducedMotion = false;
  const wantsReducedMotion = (): boolean => hostReducedMotion || reducedMotionQuery?.matches === true;
  const syncReducedMotion = (): void => simulation.setReducedMotion(wantsReducedMotion());
  const onReducedMotionChange = (): void => {
    if (disposed) return;
    syncReducedMotion();
    clearRoamTimer();
    dirty = true;
    ensureFrameScheduled();
  };
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    try {
      reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
      syncReducedMotion();
      if (typeof reducedMotionQuery.addEventListener === "function") {
        reducedMotionQuery.addEventListener("change", onReducedMotionChange);
      }
    } catch {
      reducedMotionQuery = null;
    }
  }

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  if (typeof options.canvas.addEventListener === "function") {
    options.canvas.addEventListener("webglcontextlost", onContextLost);
    options.canvas.addEventListener("webglcontextrestored", onContextRestored);
  }

  const readAdmiralPerf = (): CompanionActorPerfEntry | null => {
    const pose = simulation.getPose();
    if (!pose) return null;
    const hit = resolveHit(pose);
    const round1 = (value: number): number => Math.round(value * 10) / 10;
    return {
      connectionId: pose.spec.connectionId,
      name: pose.spec.name,
      x: round1(pose.x),
      y: round1(pose.y),
      hitX: round1(hit.hitX),
      hitY: round1(hit.hitY),
      restY: round1(hit.restY ?? pose.hitY),
      hitRadius: round1(hit.hitRadius),
      moving: pose.moving,
      starState: pose.spec.admiralStarState,
      worldAnim: pose.worldAnim,
      expression: pose.expression,
      askCount: pose.spec.askCount,
      hat: pose.spec.hat,
      dragging: pose.dragging,
      hovered: pose.isHovered,
      selected: pose.isSelected,
      behaviorKind: pose.behaviorKind,
      actorSizePx: pose.actorSizePx,
      rigScale: Math.round(resolveCompanionActorScale(simulation.workArea.height, pose.actorSizePx) * 1000) / 1000,
    };
  };

  const getPerfStats = (): CompanionRenderPerfStats => {
    const targetFps =
      renderState === "hidden-stopped" || renderState === "empty-stopped"
        ? 0
        : rendersSmooth()
          ? COMPANION_ACTIVE_TARGET_FPS
          : renderState === "calm-motion"
            ? COMPANION_CALM_TARGET_FPS
            : idleThrottled
              ? COMPANION_IDLE_TARGET_FPS
              : COMPANION_ACTIVE_TARGET_FPS;

    return {
      framesRendered,
      rafTicks,
      rafActive: rafId !== 0 || idleWakeTimer !== null,
      renderState,
      idleThrottled,
      targetFps,
      effectiveDpr: baseDpr,
      visible: hostVisible && !documentHidden,
      paused,
      pointerPassthrough,
      lastRenderAt,
      behaviorPreferences: simulation.getBehaviorPreferences(),
      batteryStillActive,
      compileAsyncDone,
      renderer: { ...lastRendererInfo },
      tape: tape && { aheadMs: Math.round(tape.tail.at - now()), bytes: tapeBytes, recording: tape.recording },
      admiral: readAdmiralPerf(),
    };
  };

  const runNow = (start: () => boolean): boolean => {
    if (disposed || !isEffectivelyVisible()) return false;
    clearRoamTimer();
    if (!start()) return false;
    hasStartedFirstRoam = true;
    dirty = true;
    ensureFrameScheduled();
    return true;
  };

  if (options.exposeWindowPerf !== false && typeof window !== "undefined") {
    window.__fleetCompanionPerf = getPerfStats;
  }

  return {
    syncAdmiral(spec) {
      if (disposed || !simulation.syncAdmiral(spec)) return;
      dropStillSheet(true);
      if (!spec) {
        activeGesture = null;
        options.onDragStateChange?.(false);
        hasStartedFirstRoam = false;
        clearRoamTimer();
        setPassthrough(true);
      } else if (!compileAsyncStarted && !paused && !contextLost) {
        // 콘솔 창이 열려 제독이 아직 화면에 나오기 전에도 셰이더를 미리 엮어 첫 닫기 지연을 없앤다.
        triggerCompileAsyncPrewarm();
      }
      dirty = true;
      ensureFrameScheduled();
    },

    setWorkArea(area, dragPointer) {
      if (disposed) return;
      const held = dragPointer && activeGesture?.dragging ? activeGesture : null;
      const changed = simulation.setWorkArea(
        area,
        held ? { x: dragPointer!.x + held.offsetX, y: dragPointer!.y + held.offsetY } : undefined,
      );
      if (held) lastPointerPos = dragPointer!;
      const nextDpr = resolveBaseDpr(area.scaleFactor);
      const rescaled = nextDpr !== baseDpr;
      baseDpr = nextDpr;
      rendererAdapter.resize(simulation.workArea.width, simulation.workArea.height, nextDpr);
      if (changed || rescaled) {
        dropStillSheet(true);
        dirty = true;
        ensureFrameScheduled();
      }
    },

    setTheme(nextTheme) {
      if (disposed || theme === nextTheme) return;
      theme = nextTheme;
      dropStillSheet(true);
      dirty = true;
      ensureFrameScheduled();
    },

    setFuzz(nextFuzz) {
      if (disposed) return;
      const sanitized = sanitizeAvatarFuzz(nextFuzz) ?? DEFAULT_AVATAR_FUZZ;
      if (fuzz === sanitized) return;
      fuzz = sanitized;
      dropStillSheet(true);
      dirty = true;
      ensureFrameScheduled();
    },

    setVisible(nextVisible) {
      if (disposed || hostVisible === nextVisible) return;
      hostVisible = nextVisible;
      syncVisibilityState();
    },

    setPaused(nextPaused) {
      if (disposed || paused === nextPaused) return;
      paused = nextPaused;
      syncVisibilityState();
    },

    setInteractionLocked(locked) {
      if (disposed || interactionLocked === locked) return;
      interactionLocked = locked;
      if (locked) {
        clearRoamTimer();
        if (!setHovered(true)) emitOverlayMarker();
        setPassthrough(false);
      } else if (lastPointerPos !== null && isEffectivelyVisible()) {
        updatePointerHitAt(lastPointerPos.x, lastPointerPos.y, false);
      } else {
        setHovered(false);
        setPassthrough(true);
      }
      ensureFrameScheduled();
    },

    setHeld(next) {
      if (disposed || held === next) return;
      held = next;
      if (next) clearRoamTimer();
      const hovered = lastPointerPos !== null && isEffectivelyVisible() && pickPoseAt(lastPointerPos.x, lastPointerPos.y) !== null;
      setHovered(hovered);
      ensureFrameScheduled();
    },

    yieldToTalk() {
      yieldUntilMs = now() + TAPE_YIELD_MS;
    },

    setSelected(selected, leaving = false) {
      if (disposed) return;
      owesStood = leaving;
      // 이미 서 있어도 한 장 그려야 알린다.
      if (!simulation.setSelected(selected, leaving) && !leaving) return;
      emitOverlayMarker();
      dirty = true;
      ensureFrameScheduled();
    },

    openChat(open) {
      return disposed ? null : requestChat(open);
    },

    setNotices(next) {
      if (disposed) return;
      notices = next;
      emitOverlayMarker();
    },

    setShowsFinished(next) {
      if (disposed || showsFinished === next) return;
      showsFinished = next;
      emitOverlayMarker();
    },

    handlePointerDown(clientX, clientY, pointerId) {
      if (disposed || !isEffectivelyVisible()) return false;
      lastPointerPos = { x: clientX, y: clientY };
      const hit = pickPoseAt(clientX, clientY);
      if (!hit) {
        if (activeGesture === null) setPassthrough(true);
        return false;
      }

      clearRoamTimer();
      activeGesture = {
        pointerId: pointerId ?? null,
        downX: clientX,
        downY: clientY,
        offsetX: hit.x - clientX,
        offsetY: hit.y - clientY,
        dragging: false,
      };
      // 누름 즉시 포인터 통과를 false로 고정해 드래그 이탈 시에도 이벤트를 놓치지 않는다.
      setPassthrough(false);
      const hoverChanged = setHovered(true);
      const paused = simulation.pauseForPointer();
      if (paused) dirty = true;
      if (hoverChanged || paused || idleThrottled || idleWakeTimer !== null) ensureFrameScheduled();
      return true;
    },

    handlePointerMove(clientX, clientY, pointerId) {
      if (disposed || !isEffectivelyVisible()) {
        abortActiveGesture(false);
        setPassthrough(true);
        return false;
      }
      lastPointerPos = { x: clientX, y: clientY };
      if (activeGesture === null) return updatePointerHitAt(clientX, clientY, true);
      if (activeGesture.pointerId !== null && pointerId !== undefined && pointerId !== activeGesture.pointerId) {
        return true;
      }
      setPassthrough(false);
      const targetX = clientX + activeGesture.offsetX;
      const targetY = clientY + activeGesture.offsetY;
      if (!activeGesture.dragging) {
        if (Math.hypot(clientX - activeGesture.downX, clientY - activeGesture.downY) >= COMPANION_DRAG_THRESHOLD_PX) {
          activeGesture.dragging = true;
          simulation.beginDrag(targetX, targetY);
          options.onDragStateChange?.(true);
          dirty = true;
          ensureFrameScheduled();
        }
      } else if (simulation.updateDrag(targetX, targetY)) {
        dirty = true;
        ensureFrameScheduled();
      }
      return true;
    },

    handlePointerUp(clientX, clientY, pointerId) {
      if (disposed || !activeGesture) return null;
      if (activeGesture.pointerId !== null && pointerId !== undefined && pointerId !== activeGesture.pointerId) {
        return null;
      }
      const { dragging } = activeGesture;
      activeGesture = null;
      lastPointerPos = { x: clientX, y: clientY };

      if (dragging) {
        // 끌기는 자리만 옮기고 대화를 열지 않는다.
        const position = simulation.endDrag();
        options.onDragStateChange?.(false);
        const pose = simulation.getPose();
        // 마지막으로 그린 자리는 놓으며 안으로 들어오기 전의 것일 수 있다.
        if (position && pose) options.callbacks?.onPositionChange?.(position, anchorAt(pose, pose));
        dirty = true;
        ensureFrameScheduled();
        updatePointerHitAt(clientX, clientY, false);
        return null;
      }
      if (!isEffectivelyVisible()) {
        setPassthrough(true);
        return null;
      }
      const request = requestChat();
      updatePointerHitAt(clientX, clientY, false);
      return request;
    },

    handlePointerCancel(pointerId) {
      if (disposed || !activeGesture) return;
      if (
        activeGesture.pointerId !== null
        && pointerId !== undefined
        && pointerId !== activeGesture.pointerId
      ) {
        return;
      }
      abortActiveGesture(true);
      if (lastPointerPos !== null && isEffectivelyVisible()) {
        updatePointerHitAt(lastPointerPos.x, lastPointerPos.y, false);
      } else {
        setPassthrough(true);
      }
    },

    handlePointerLeave() {
      // 드래그·누름 중에는 포인터가 캔버스 가장자리를 스쳐도 포인터 통과를 풀지 않는다.
      // 호스트 외부 커서 동기화(macOS)가 오버레이 내부 좌표를 유지 중이면 DOM mouseleave/blur가
      // lastPointerPos·호버·통과 상태를 지우지 않게 하고, 이탈 판정은 syncExternalPointer(null) 한 권위로 일원화한다.
      if (activeGesture !== null || externalPointerInside) return;
      lastPointerPos = null;
      if (setHovered(false)) ensureFrameScheduled();
      setPassthrough(true);
    },

    syncExternalPointer(pointer) {
      if (disposed) return;
      if (pointer !== null && (!Number.isFinite(pointer.x) || !Number.isFinite(pointer.y))) return;
      const nextPointer = pointer !== null ? { x: pointer.x, y: pointer.y } : null;
      externalPointerInside = nextPointer !== null;
      externalPointerEarly = nextPointer !== null && (!isEffectivelyVisible() || !simulation.hasActor());
      // 네이티브 누름·드래그 제스처가 진행 중이면 외부 커서 위치 갱신이 간섭하지 않는다.
      if (activeGesture !== null) return;
      if (!isEffectivelyVisible()) {
        lastPointerPos = nextPointer;
        setPassthrough(true);
        return;
      }
      if (nextPointer === null) {
        options.onExternalPointer?.(null, false);
        if (lastPointerPos === null && pointerPassthrough) return;
        lastPointerPos = null;
        if (setHovered(false)) ensureFrameScheduled();
        setPassthrough(true);
        return;
      }
      lastPointerPos = nextPointer;
      const onActor = updatePointerHitAt(nextPointer.x, nextPointer.y, true);
      options.onExternalPointer?.(nextPointer, onActor);
    },

    pickAdmiralAt(clientX, clientY) {
      const pose = pickPoseAt(clientX, clientY);
      return pose ? resolveHit(pose) : null;
    },

    startWalkNow() {
      return runNow(() => simulation.startWalk());
    },

    triggerBehavior(action) {
      return runNow(() => simulation.triggerBehavior(action));
    },

    dropAt({ x, y }) {
      const from = simulation.getPose();
      if (disposed || activeGesture !== null || !from) return;
      clearRoamTimer();
      simulation.beginDrag(x, y + from.y - from.hitY);
      const position = simulation.endDrag();
      const pose = simulation.getPose();
      if (position && pose) options.callbacks?.onPositionChange?.(position, anchorAt(pose, pose));
      dirty = true;
      ensureFrameScheduled();
    },

    setPosition(position) {
      if (disposed) return false;
      clearRoamTimer();
      const moved = simulation.setPosition(position);
      if (moved && isEffectivelyVisible()) {
        emitActorHit();
        dirty = true;
        ensureFrameScheduled();
      }
      return moved;
    },

    resetPosition() {
      if (disposed) return false;
      clearRoamTimer();
      const moved = simulation.resetPosition();
      if (moved && isEffectivelyVisible()) {
        dirty = true;
        ensureFrameScheduled();
      }
      return moved;
    },

    getStandingPoint: () => simulation.getStandingPoint(),

    leaveKeepOut() {
      if (disposed || activeGesture !== null || interactionLocked || held || !isEffectivelyVisible()) return;
      if (!simulation.leaveKeepOut()) return;
      clearRoamTimer();
      // 첫 프레임을 그리기 전에 갈 길부터 알린다. Windows의 창 모양이 그림보다 늦게 바뀐다.
      emitActorHit();
      dirty = true;
      ensureFrameScheduled();
    },

    setBehaviorPreferences(prefs: CompanionBehaviorPreferences) {
      if (disposed) return;
      if (!simulation.setBehaviorPreferences(prefs)) return;
      dropStillSheet(true);
      clearRoamTimer();
      emitOverlayMarker();
      dirty = true;
      ensureFrameScheduled();
    },

    setMotion(nextMotion: ConsoleMotionLevel) {
      if (disposed || motionLevel === nextMotion) return;
      motionLevel = nextMotion;
      dropStillSheet(true);
      dropTape();
      dirty = true;
      ensureFrameScheduled();
    },

    setBatteryStillActive(active: boolean) {
      if (disposed) return;
      batteryStillActive = Boolean(active);
    },

    setReducedMotion(reduced: boolean) {
      if (disposed || hostReducedMotion === reduced) return;
      hostReducedMotion = reduced;
      syncReducedMotion();
      clearRoamTimer();
      dirty = true;
      ensureFrameScheduled();
    },

    setBadgeHovering(hovering: boolean) {
      if (disposed || badgeHovering === hovering) return;
      badgeHovering = hovering;
      if (hovering) {
        if (setHovered(true)) ensureFrameScheduled();
        setPassthrough(false);
      } else if (!activeGesture && !interactionLocked) {
        if (lastPointerPos !== null && isEffectivelyVisible()) {
          updatePointerHitAt(lastPointerPos.x, lastPointerPos.y, false);
        } else {
          setHovered(false);
          setPassthrough(true);
        }
      }
    },

    getPointer: () => lastPointerPos,

    stopRoamNow() {
      if (disposed) return;
      abortActiveGesture(false);
      clearRoamTimer();
      hasStartedFirstRoam = true;
      if (simulation.stopAllMovement()) {
        dirty = true;
        ensureFrameScheduled();
      }
    },

    getPerfStats,

    dispose() {
      if (disposed) return;
      disposed = true;
      dropStillSheet();
      tape = null;
      externalPointerInside = false;
      badgeHovering = false;
      activeGesture = null;
      stopRaf();
      clearRoamTimer();
      clearCompilePrewarmTimer();
      idleThrottled = false;
      setPassthrough(true);
      emitOverlayMarker();
      if (reducedMotionQuery !== null && typeof reducedMotionQuery.removeEventListener === "function") {
        reducedMotionQuery.removeEventListener("change", onReducedMotionChange);
        reducedMotionQuery = null;
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      if (typeof options.canvas.removeEventListener === "function") {
        options.canvas.removeEventListener("webglcontextlost", onContextLost);
        options.canvas.removeEventListener("webglcontextrestored", onContextRestored);
      }
      if (typeof window !== "undefined" && window.__fleetCompanionPerf === getPerfStats) {
        delete window.__fleetCompanionPerf;
      }
      rendererAdapter.dispose();
    },
  };
}
