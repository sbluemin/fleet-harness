import {
  ACESFilmicToneMapping,
  AmbientLight,
  DirectionalLight,
  DoubleSide,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  RingGeometry,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from "three";

import {
  areAdmiralStylesEqual,
  DEFAULT_ADMIRAL_STYLE,
} from "@fleet-console/protocol/features/admiral/shared/contracts";
import {
  hasCommodoreHatClearance,
} from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import {
  DEFAULT_AVATAR_FUZZ,
  sanitizeAvatarFuzz,
} from "@fleet-console/protocol/features/workspace/shared/avatars";

import {
  acquireSharedMongleRigResources,
  createMongleActorRig,
  releaseSharedMongleRigResources,
  type MongleActorRig,
} from "../../the-world/client/engine/mongle-actor-rig.js";
import {
  buildWorldActorRigSignature,
  type WorldAdmiralHat,
} from "../../the-world/shared/world-actor-identity.js";
import {
  COMPANION_ADMIRAL_ACTOR_ID,
  buildCompanionActorKey,
  type CompanionActorPerfEntry,
  type CompanionActorPoseState,
  type CompanionActorSelection,
  type CompanionActorSpec,
  type CompanionAnchorPoint,
  type CompanionAttentionKind,
  type CompanionBehaviorPreferences,
  type CompanionChatOpenMode,
  type CompanionCommandReactionKind,
  type CompanionOverlayHostCallbacks,
  type CompanionOverlayMarker,
  type CompanionRendererInfoSnapshot,
  type CompanionRenderPerfStats,
  type CompanionRenderState,
  type CompanionSavedActorPosition,
  type CompanionWorkArea,
} from "../shared/companion-types.js";
import {
  createCompanionRoamSimulation,
  pickCompanionHitTarget,
  COMPANION_SIZE_DIVISOR,
  resolveCompanionActorSizePx,
  type CompanionAutonomousAction,
  type CompanionRoamConfig,
  type CompanionRoamSimulation,
} from "./companion-roam-simulation.js";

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
const MIN_ACTOR_SCALE = 0.32 / COMPANION_SIZE_DIVISOR;
const MAX_ACTOR_SCALE = 0.88 / COMPANION_SIZE_DIVISOR;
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
const CALM_MAX_DPR = 1.25;
const IDLE_DPR_DOWNSCALE_DELAY_MS = 1_500;
const MAX_NEARBY_ANCHORS = 32;

/**
 * 작업 영역 크기에 대응하는 3D 몽글 리그 실제 배율(1차 기준의 선형 약 1/2.5).
 */
export function resolveCompanionActorScale(width: number, height: number): number {
  const safeHeight = Math.max(120, Math.round(height));
  const camDist = Math.hypot(CAMERA_POS_X, CAMERA_POS_Y, CAMERA_POS_Z);
  const visibleHeightWorld = 2 * camDist * Math.tan((CAMERA_FOV_DEG * Math.PI) / 360);
  const targetHeightPx = resolveCompanionActorSizePx(width, safeHeight);
  const worldUnitsPerPx = visibleHeightWorld / safeHeight;
  return Math.max(MIN_ACTOR_SCALE, Math.min(MAX_ACTOR_SCALE, (targetHeightPx * worldUnitsPerPx) / 1.45));
}

export interface CompanionActorProjection {
  readonly actorKey?: string | undefined;
  readonly hitX: number;
  readonly hitY: number;
  readonly hitRadius: number;
  readonly topY?: number | undefined;
}

export interface CompanionSceneRendererAdapter {
  resize(width: number, height: number, dpr: number): void;
  prewarmAsync?(
    poses: readonly CompanionActorPoseState[],
    width: number,
    height: number,
  ): Promise<boolean>;
  render(
    poses: readonly CompanionActorPoseState[],
    context: {
      readonly width: number;
      readonly height: number;
      readonly elapsedSec: number;
      readonly theme: "dark" | "light";
      readonly fuzz: number;
    },
  ): {
    readonly info: CompanionRendererInfoSnapshot;
    readonly projections: ReadonlyMap<string, CompanionActorProjection>;
    readonly hasActiveTransition?: boolean | undefined;
  };
  dispose(): void;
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
  readonly batteryStillActive?: boolean | undefined;
  readonly callbacks?: CompanionOverlayHostCallbacks | undefined;
  readonly onDragStateChange?: ((dragging: boolean) => void) | undefined;
  readonly retainHover?: (key: string, x: number, y: number, face: CompanionActorProjection) => boolean;
  readonly onOverlayMarkersChange?: ((markers: readonly CompanionOverlayMarker[], faces: readonly CompanionActorProjection[]) => void) | undefined;
  /** 테스트에서 WebGL 없는 Node 환경으로 동일 스케줄러·카운터를 검증할 때만 주입한다. */
  readonly createRendererAdapter?: ((canvas: HTMLCanvasElement, initialArea: CompanionWorkArea) => CompanionSceneRendererAdapter) | undefined;
  readonly requestAnimationFrameImpl?: ((cb: FrameRequestCallback) => number) | undefined;
  readonly cancelAnimationFrameImpl?: ((id: number) => void) | undefined;
  readonly setTimeoutImpl?: typeof globalThis.setTimeout | undefined;
  readonly clearTimeoutImpl?: typeof globalThis.clearTimeout | undefined;
  readonly nowImpl?: (() => number) | undefined;
  readonly exposeWindowPerf?: boolean | undefined;
}

export interface CompanionPickedActorTarget {
  readonly actorKey: string;
  readonly commodoreId: string;
  readonly connectionId: string;
  readonly name: string;
  readonly hitX: number;
  readonly hitY: number;
}

export interface Companion3dRuntimeHandle {
  syncActors(specs: readonly CompanionActorSpec[]): void;
  setWorkArea(area: CompanionWorkArea): void;
  setHomeConnectionId(connectionId: string | null): void;
  setSavedActorPositions(positions: Readonly<Record<string, CompanionSavedActorPosition>> | undefined): void;
  setTheme(theme: "dark" | "light"): void;
  setFuzz(fuzz: number): void;
  setVisible(visible: boolean): void;
  setPaused(paused: boolean): void;
  setInteractionLocked(locked: boolean): void;
  setBehaviorPreferences(prefs: CompanionBehaviorPreferences): void;
  setBatteryStillActive(active: boolean): void;
  setBadgeHovering(hovering: boolean): void;
  triggerCommandReaction(
    commodoreId: string,
    kind: CompanionCommandReactionKind,
    connectionId?: string | null,
  ): boolean;
  selectActorByKey(actorKey: string, openMode?: CompanionChatOpenMode): CompanionActorSelection | null;
  setActorPinned(actorKey: string, pinned: boolean): boolean;
  setSelectedCommodore(commodoreId: string | null, connectionId?: string | null): void;
  handlePointerDown(clientX: number, clientY: number, pointerId?: number): string | null;
  handlePointerMove(clientX: number, clientY: number, pointerId?: number): string | null;
  handlePointerUp(clientX: number, clientY: number, pointerId?: number): CompanionActorSelection | null;
  handlePointerCancel(pointerId?: number): void;
  handlePointerLeave(): void;
  syncExternalPointer(pointer: { readonly x: number; readonly y: number } | null): void;
  handlePointerClick(clientX: number, clientY: number): CompanionActorSelection | null;
  handleContextMenu(clientX: number, clientY: number): string | null;
  pickActorAt(clientX: number, clientY: number): string | null;
  pickActorTargetAt(clientX: number, clientY: number): CompanionPickedActorTarget | null;
  startRoamNow(): boolean;
  startAutonomousCycleNow(): boolean;
  triggerActorBehavior(commodoreId: string, action: CompanionAutonomousAction, connectionId?: string | null): boolean;
  stepAsideActor(commodoreId: string, avoidX: number, avoidY: number, connectionId?: string | null): boolean;
  gatherToEdge(): boolean;
  resetPositions(): boolean;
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
  readonly signature: string;
  readonly rig: MongleActorRig;
  hat: WorldAdmiralHat | null;
  snowWeather: number;
  style?: CompanionActorSpec["admiralStyle"];
}

interface ActivePointerGesture {
  readonly pointerId: number | null;
  readonly actorKey: string;
  readonly commodoreId: string;
  readonly connectionId: string;
  readonly downX: number;
  readonly downY: number;
  readonly offsetX: number;
  readonly offsetY: number;
  dragging: boolean;
}

function buildRigSignature(spec: CompanionActorSpec, scale: number): string {
  const qScale = Math.round(scale * 1000);
  if (spec.actorKind === "admiral") return `admiral:${qScale}`;
  return `${buildWorldActorRigSignature(spec)}:${qScale}`;
}

function createThreeCompanionRendererAdapter(
  canvas: HTMLCanvasElement,
  initialArea: CompanionWorkArea,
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
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.98;
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.shadowMap.enabled = false;
  renderer.info.autoReset = false;

  acquireSharedMongleRigResources();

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

  const ambientLight = new AmbientLight(0xffffff, 0.95);
  scene.add(ambientLight);
  const keyLight = new DirectionalLight(0xfff8eb, 1.25);
  keyLight.position.set(4.5, 9.5, 6.5);
  scene.add(keyLight);

  // V1: 채팅창이 열린 대상 사령관 발밑에 은은한 3D 선택 링을 표시한다(공유 리그 무수정).
  const selectionRingGeo = new RingGeometry(0.56, 0.72, 32);
  const selectionRingMat = new MeshBasicMaterial({
    color: 0x60a5fa,
    transparent: true,
    opacity: 0.65,
    side: DoubleSide,
    depthWrite: false,
  });
  const selectionRingMesh = new Mesh(selectionRingGeo, selectionRingMat);
  selectionRingMesh.visible = false;
  selectionRingMesh.renderOrder = 2;
  scene.add(selectionRingMesh);

  const rigs = new Map<string, RigEntry>();
  const sunDir = new Vector3(0.42, 0.86, 0.56).normalize();
  const warmLightDir = new Vector3(0.68, 0.45, 0.58).normalize();
  const worldTint = new Vector3(1, 1, 1);
  const viewProj = new Matrix4();
  const rayScratch = new Vector3();
  const centerScratch = new Vector3();
  const topScratch = new Vector3();

  let viewportW = Math.max(120, Math.round(initialArea.width));
  let viewportH = Math.max(120, Math.round(initialArea.height));
  let adapterDisposed = false;
  let compileAsyncStarted = false;
  let compileAsyncDone = false;

  const syncRigs = (poses: readonly CompanionActorPoseState[], actorScale: number): void => {
    const activeIds = new Set<string>();

    for (let i = 0; i < poses.length; i += 1) {
      const pose = poses[i]!;
      const id = pose.actorKey;
      activeIds.add(id);
      const sig = buildRigSignature(pose.spec, actorScale);
      const style = pose.spec.actorKind === "admiral"
        ? pose.spec.admiralStyle ?? DEFAULT_ADMIRAL_STYLE : undefined;
      const existing = rigs.get(id);
      if (!existing || existing.signature !== sig) {
        if (existing) {
          scene.remove(existing.rig.group);
          existing.rig.dispose();
        }
        const rig = createMongleActorRig({
          baseId: pose.spec.baseId,
          shape: pose.spec.shape,
          tone: pose.spec.tone,
          quaker: pose.spec.quaker,
          starlight: Boolean(style),
          role: "commodore",
          scale: actorScale,
        });
        const snowWeather = !style && pose.spec.weatherMode === "snow" ? 1 : 0;
        if (style) {
          rig.setAdmiralStyle(style.tone, style.hat, style.cape);
        } else {
          rig.setHat(pose.spec.hat);
          rig.setSnowWeather(snowWeather);
        }
        scene.add(rig.group);
        rigs.set(id, { signature: sig, rig, hat: pose.spec.hat, snowWeather, style });
      } else if (style) {
        if (!existing.style || !areAdmiralStylesEqual(existing.style, style)) {
          existing.rig.setAdmiralStyle(style.tone, style.hat, style.cape);
          existing.style = style;
        }
      } else {
        if (existing.hat !== pose.spec.hat) {
          existing.rig.setHat(pose.spec.hat);
          existing.hat = pose.spec.hat;
        }
        const snowWeather = pose.spec.weatherMode === "snow" ? 1 : 0;
        if (existing.snowWeather !== snowWeather) {
          existing.rig.setSnowWeather(snowWeather);
          existing.snowWeather = snowWeather;
        }
      }
    }

    for (const [id, entry] of [...rigs.entries()]) {
      if (!activeIds.has(id)) {
        scene.remove(entry.rig.group);
        entry.rig.dispose();
        rigs.delete(id);
      }
    }
  };

  const applySize = (width: number, height: number, dpr: number): void => {
    viewportW = Math.max(120, Math.round(width));
    viewportH = Math.max(120, Math.round(height));
    const safeDpr = Math.max(1, Math.min(MAX_DPR, Number.isFinite(dpr) && dpr > 0 ? dpr : 1));
    renderer.setPixelRatio(safeDpr);
    renderer.setSize(viewportW, viewportH, false);
    camera.aspect = viewportW / viewportH;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  };

  applySize(initialArea.width, initialArea.height, initialArea.scaleFactor);

  const screenToWorldOnDepthPlane = (
    px: number,
    py: number,
    width: number,
    height: number,
    planeZ: number,
  ): { readonly wx: number; readonly wy: number; readonly wz: number } => {
    const ndcX = (px / width) * 2 - 1;
    const ndcY = -((py / height) * 2 - 1);
    rayScratch.set(ndcX, ndcY, 0.5).unproject(camera).sub(camera.position).normalize();
    const denom = Math.abs(rayScratch.z) > 1e-5 ? rayScratch.z : -1;
    const t = (planeZ - camera.position.z) / denom;
    return {
      wx: camera.position.x + rayScratch.x * t,
      wy: camera.position.y + rayScratch.y * t,
      wz: planeZ,
    };
  };

  return {
    resize(width, height, dpr) {
      applySize(width, height, dpr);
    },

    prewarmAsync(poses, width, height) {
      if (adapterDisposed) return Promise.resolve(false);
      if (compileAsyncStarted) return Promise.resolve(compileAsyncDone);
      compileAsyncStarted = true;
      const safeW = Math.max(120, Math.round(width));
      const safeH = Math.max(120, Math.round(height));
      if (safeW !== viewportW || safeH !== viewportH) {
        applySize(safeW, safeH, renderer.getPixelRatio());
      }
      if (poses.length > 0) {
        syncRigs(poses, resolveCompanionActorScale(safeW, safeH));
      }
      camera.updateMatrixWorld();
      const compileFn = (renderer as { compileAsync?: (s: Scene, c: PerspectiveCamera) => Promise<unknown> }).compileAsync;
      if (typeof compileFn !== "function") {
        compileAsyncDone = true;
        return Promise.resolve(true);
      }
      const prevTarget = renderer.getRenderTarget();
      renderer.setRenderTarget(null);
      let task: Promise<unknown>;
      try {
        task = Promise.resolve(compileFn.call(renderer, scene, camera));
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

    render(poses, context) {
      const width = Math.max(120, Math.round(context.width));
      const height = Math.max(120, Math.round(context.height));
      if (width !== viewportW || height !== viewportH) {
        applySize(width, height, renderer.getPixelRatio());
      }

      const actorScale = resolveCompanionActorScale(width, height);
      syncRigs(poses, actorScale);

      camera.updateMatrixWorld();
      viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      if (context.theme === "light") {
        worldTint.set(1.04, 1.03, 1.01);
      } else {
        worldTint.set(1.0, 1.0, 1.0);
      }

      const projections = new Map<string, CompanionActorProjection>();
      let hasActiveTransition = false;
      let selectedRingTarget: {
        readonly wx: number;
        readonly wy: number;
        readonly wz: number;
        readonly contactTilt: number;
      } | null = null;

      for (let i = 0; i < poses.length; i += 1) {
        const pose = poses[i]!;
        const entry = rigs.get(pose.actorKey);
        if (!entry) continue;

        // 화면 하단 캐릭터가 상단 캐릭터보다 살짝 앞으로 오도록 얕은 깊이 정렬을 적용한다.
        const depthZ = ((pose.y / height) - 0.5) * 0.45;
        const worldPos = screenToWorldOnDepthPlane(pose.x, pose.y, width, height, depthZ);
        const scaledLiftY = pose.liftY * actorScale;
        const camElev = Math.atan2(CAMERA_POS_Y - worldPos.wy, Math.max(0.5, CAMERA_POS_Z - worldPos.wz));
        const contactTilt = Math.max(0, 0.44 - camElev);
        const isDarkTheme = context.theme === "dark";

        if (pose.isSelected) {
          selectedRingTarget = { wx: worldPos.wx, wy: worldPos.wy, wz: worldPos.wz, contactTilt };
        }

        entry.rig.updatePose({
          x: worldPos.wx,
          groundY: worldPos.wy,
          liftY: scaledLiftY,
          z: worldPos.wz,
          yaw: pose.yaw,
          state: pose.spec.state,
          activity: pose.spec.activity,
          carrying: false,
          needsAttention: pose.spec.needsAttention,
          isSelected: pose.isSelected,
          isNearPlayer: false,
          isHovered: pose.isHovered || pose.dragging,
          sceneNight: isDarkTheme ? 0.38 : 0,
          warmLightDir,
          warmLightStrength: isDarkTheme ? 0.24 : 0,
          contactTilt,
          contactOffsetY: 0.014 * actorScale,
          elapsed: context.elapsedSec,
          fuzz: context.fuzz,
          sunDir,
          worldTint,
          viewProj,
          admiralStarState: entry.style ? pose.spec.admiralStarState ?? "idle" : undefined,
          admiralTrail: entry.style?.trail,
          worldAnim: pose.worldAnim,
          expression: pose.expression,
          blush: pose.blush,
          animPhase: pose.animPhase,
          moveSpeed: pose.moveSpeed,
          jumpVel: pose.jumpVel,
        });
        if (entry.rig.isHoverTransitioning()) {
          hasActiveTransition = true;
        }

        const centerY = worldPos.wy + scaledLiftY + 0.62 * actorScale;
        const hasHat = hasCommodoreHatClearance(pose.spec.hat, pose.spec.weatherMode);
        const topHeightFactor = hasHat ? 1.44 : 1.28;
        centerScratch.set(worldPos.wx, centerY, worldPos.wz).project(camera);
        topScratch.set(worldPos.wx, worldPos.wy + scaledLiftY + topHeightFactor * actorScale, worldPos.wz).project(camera);

        const hitX = (centerScratch.x * 0.5 + 0.5) * width;
        const hitY = (-centerScratch.y * 0.5 + 0.5) * height;
        const topY = (-topScratch.y * 0.5 + 0.5) * height;
        const halfH = Math.abs(hitY - topY);
        const hitRadius = Math.max(22, Math.min(30, Math.round(halfH * 1.3)));
        projections.set(pose.actorKey, { hitX, hitY, hitRadius, topY });
      }

      if (selectedRingTarget !== null) {
        const pulse = 1 + Math.sin(context.elapsedSec * 3.2) * 0.045;
        selectionRingMesh.visible = true;
        selectionRingMesh.position.set(
          selectedRingTarget.wx,
          selectedRingTarget.wy + 0.012 * actorScale,
          selectedRingTarget.wz,
        );
        selectionRingMesh.scale.setScalar(actorScale * pulse);
        selectionRingMesh.rotation.set(-Math.PI / 2 + selectedRingTarget.contactTilt, 0, 0);
        selectionRingMat.opacity = context.theme === "light" ? 0.56 : 0.68;
      } else {
        selectionRingMesh.visible = false;
      }

      renderer.info.reset();
      renderer.render(scene, camera);

      return {
        info: {
          calls: renderer.info.render.calls,
          triangles: renderer.info.render.triangles,
          geometries: renderer.info.memory.geometries,
          textures: renderer.info.memory.textures,
          programs: renderer.info.programs?.length ?? 0,
        },
        projections,
        hasActiveTransition,
      };
    },

    dispose() {
      adapterDisposed = true;
      for (const entry of rigs.values()) {
        scene.remove(entry.rig.group);
        entry.rig.dispose();
      }
      rigs.clear();
      scene.remove(selectionRingMesh);
      selectionRingGeo.dispose();
      selectionRingMat.dispose();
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
  const rendererAdapter = (options.createRendererAdapter ?? createThreeCompanionRendererAdapter)(
    options.canvas,
    simulation.workArea,
  );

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
  let nextWakeDeadlineMs = 0;
  let lastWakeIntervalMs = 0;
  let wokeFromThrottledTimer = false;
  let idleThrottled = false;
  let idleSinceMs = 0;
  let lastHasActiveTransition = false;
  const resolveBaseDpr = (scaleFactor: number): number => {
    const raw = Number.isFinite(scaleFactor) && scaleFactor > 0
      ? scaleFactor
      : (typeof window !== "undefined" && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1);
    return Math.max(1, Math.min(MAX_DPR, raw));
  };
  let baseDpr = resolveBaseDpr(simulation.workArea.scaleFactor);
  let appliedDpr = baseDpr;
  let interactionLocked = false;
  let badgeHovering = false;
  let renderState: CompanionRenderState = hostVisible && !documentHidden && !paused ? "empty-stopped" : "hidden-stopped";
  let lastRendererInfo: CompanionRendererInfoSnapshot = {
    calls: 0,
    triangles: 0,
    geometries: 0,
    textures: 0,
    programs: 0,
  };
  let projectedHitMap: ReadonlyMap<string, CompanionActorProjection> = new Map();
  let lastEmittedMarkersKey = "";

  let pointerPassthrough = true;
  let lastPointerPos: { readonly x: number; readonly y: number } | null = null;
  let externalPointerInside = false;
  let activeGesture: ActivePointerGesture | null = null;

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

  const clearCompilePrewarmTimer = (): void => {
    if (compilePrewarmTimer !== null) {
      cancelTimer(compilePrewarmTimer);
      compilePrewarmTimer = null;
    }
  };

  const triggerCompileAsyncPrewarm = (): void => {
    if (compileAsyncStarted || disposed || contextLost) return;
    if (typeof rendererAdapter.prewarmAsync !== "function") return;
    const poses = simulation.getActorPoses();
    if (poses.length === 0) return;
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
      .prewarmAsync(poses, simulation.workArea.width, simulation.workArea.height)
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
    idleSinceMs = 0;
  };

  const setPassthrough = (next: boolean): void => {
    // 드래그·누름 제스처, 컨텍스트 메뉴, 또는 배지 호버 중에는 포인터 통과를 절대 true로 풀지 않고 고정한다.
    const effective = activeGesture !== null || interactionLocked || badgeHovering ? false : next;
    if (pointerPassthrough === effective) return;
    pointerPassthrough = effective;
    options.callbacks?.onPointerPassthroughChange?.(effective);
  };

  const applyEffectiveDpr = (targetDpr: number): void => {
    const safeDpr = Math.max(1, Math.min(MAX_DPR, targetDpr));
    if (Math.abs(appliedDpr - safeDpr) < 0.01) return;
    appliedDpr = safeDpr;
    rendererAdapter.resize(simulation.workArea.width, simulation.workArea.height, safeDpr);
  };

  const resolveProjectedHit = (pose: CompanionActorPoseState): CompanionActorProjection => {
    return projectedHitMap.get(pose.actorKey)
      ?? projectedHitMap.get(pose.spec.commodoreId)
      ?? {
        hitX: pose.hitX,
        hitY: pose.hitY,
        hitRadius: pose.hitRadius,
        topY: pose.hitY - pose.hitRadius * 0.85,
      };
  };

  const emitOverlayMarkers = (clear = false): void => {
    if (!options.onOverlayMarkersChange) return;
    if (clear || !isEffectivelyVisible()) {
      if (lastEmittedMarkersKey !== "") {
        lastEmittedMarkersKey = "";
        options.onOverlayMarkersChange([], []);
      }
      return;
    }
    const poses = simulation.getActorPoses();
    const prefs = simulation.getBehaviorPreferences();
    const width = Math.max(1, simulation.workArea.width);
    const height = Math.max(1, simulation.workArea.height);
    const markers: CompanionOverlayMarker[] = [];
    let key = "";
    for (let i = 0; i < poses.length; i += 1) {
      const pose = poses[i]!;
      const isHovered = pose.isHovered && !pose.dragging;
      const isSelected = pose.isSelected;
      const meta = simulation.getActorMeta(pose.actorKey);
      const hoverFrozen = meta.hoverFrozen;
      const askCount = Math.max(0, pose.spec.askCount);
      const approvalCount = Math.max(0, pose.spec.approvalCount ?? 0);
      const hasObjectiveAttention = pose.spec.hasObjectiveAttention === true;
      const hasSecondaryAttention = hasObjectiveAttention || approvalCount > 0;
      const needsAttention = pose.spec.needsAttention || askCount > 0 || hasSecondaryAttention;
      const hasErrorState = pose.spec.hasErrorState === true || pose.spec.state === "error";
      const showRemoteIndicator = prefs.remoteIndicatorEnabled
        && Boolean(pose.spec.connectionKind && pose.spec.connectionKind !== "home");
      const showAlwaysNametag = prefs.alwaysShowNametag && !isSelected;
      const hasHat = hasCommodoreHatClearance(pose.spec.hat, pose.spec.weatherMode);
      const attentionKind: CompanionAttentionKind | null = !needsAttention
        ? null
        : askCount > 0 && hasSecondaryAttention
          ? "both"
          : askCount > 0
            ? "ask"
            : "objective";
      if (
        !needsAttention
        && !hasErrorState
        && !isHovered
        && !isSelected
        && !showRemoteIndicator
        && !showAlwaysNametag
      ) {
        continue;
      }
      const proj = resolveProjectedHit(pose);
      const rawTopY = proj.topY ?? (proj.hitY - proj.hitRadius * 0.85);
      const qx = Math.round(Math.max(0, Math.min(width, proj.hitX)) * 2) / 2;
      const qy = Math.round(Math.max(0, Math.min(height, rawTopY)) * 2) / 2;
      const xRatio = qx / width;
      const yRatio = qy / height;
      markers.push({
        actorKey: pose.actorKey,
        connectionId: pose.spec.connectionId,
        connectionKind: pose.spec.connectionKind,
        connectionLabel: pose.spec.connectionLabel,
        commodoreId: pose.spec.commodoreId,
        name: pose.spec.name,
        xRatio,
        yRatio,
        needsAttention,
        askCount,
        approvalCount,
        hasObjectiveAttention,
        hasErrorState,
        hasHat,
        attentionKind,
        isHovered,
        isSelected,
        hoverFrozen,
      });
      key += `${pose.actorKey}:${pose.spec.name}:${qx}:${qy}:${attentionKind ?? "none"}:${askCount}:${approvalCount}:${hasErrorState ? 1 : 0}:${showRemoteIndicator ? 1 : 0}:${showAlwaysNametag ? 1 : 0}:${hasHat ? 1 : 0}:${isHovered ? 1 : 0}:${isSelected ? 1 : 0}:${hoverFrozen ? 1 : 0}|`;
    }
    // 이름표가 보일 때만 배지 없는 이웃까지 배치 계산에 포함한다.
    const faces = (prefs.alwaysShowNametag || markers.some((marker) => marker.isHovered && !marker.isSelected))
      ? poses.map((pose) => ({ ...resolveProjectedHit(pose), actorKey: pose.actorKey }))
      : [];
    for (const face of faces) {
      key += `${Math.round(face.hitX)},${Math.round(face.hitY)},${face.hitRadius}|`;
    }
    if (key !== lastEmittedMarkersKey) {
      lastEmittedMarkersKey = key;
      options.onOverlayMarkersChange(markers, faces);
    }
  };

  const pickPoseAt = (clientX: number, clientY: number): CompanionActorPoseState | null => {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
    const poses = simulation.getActorPoses();
    if (poses.length === 0) return null;
    const candidates = poses.map((pose) => {
      const hit = resolveProjectedHit(pose);
      return {
        item: pose,
        y: pose.y,
        hitX: hit.hitX,
        hitY: hit.hitY,
        hitRadius: hit.hitRadius,
      };
    });
    return pickCompanionHitTarget(candidates, clientX, clientY);
  };

  const updatePointerHitAt = (
    clientX: number,
    clientY: number,
    scheduleOnChange: boolean,
  ): CompanionActorPoseState | null => {
    const hitPose = pickPoseAt(clientX, clientY);
    // Keep the actor still while crossing to its label. The gap stays click-through.
    const previous = simulation.getHoveredActorKey();
    const face = !hitPose && previous ? projectedHitMap.get(previous) : undefined;
    const nextHoverKey = hitPose?.actorKey
      ?? (previous && face && options.retainHover?.(previous, clientX, clientY, face) ? previous : null);
    if (simulation.setHoveredCommodore(nextHoverKey)) {
      dirty = true;
      emitOverlayMarkers();
      if (scheduleOnChange) {
        ensureFrameScheduled();
      }
    }
    setPassthrough(hitPose === null);
    return hitPose;
  };

  const emitSelectionForActor = (actorKey: string): CompanionActorSelection | null => {
    const poses = simulation.getActorPoses();
    const hit = poses.find((pose) => pose.actorKey === actorKey)
      ?? poses.find((pose) => pose.spec.commodoreId === actorKey);
    if (!hit) return null;

    simulation.setSelectedCommodore(hit.actorKey);
    dirty = true;
    ensureFrameScheduled();

    const projected = resolveProjectedHit(hit);
    const nearbyAnchors: CompanionAnchorPoint[] = [];
    for (let i = 0; i < poses.length; i += 1) {
      const other = poses[i]!;
      if (other.actorKey === hit.actorKey) continue;
      const otherProj = resolveProjectedHit(other);
      nearbyAnchors.push({
        x: Math.max(0, Math.min(simulation.workArea.width, Math.round(otherProj.hitX))),
        y: Math.max(0, Math.min(simulation.workArea.height, Math.round(otherProj.hitY))),
      });
      if (nearbyAnchors.length >= MAX_NEARBY_ANCHORS) break;
    }

    const selection: CompanionActorSelection = {
      ...(hit.spec.actorKind === "admiral" ? { admiral: true } : {}),
      commodoreId: hit.spec.commodoreId,
      connectionId: hit.spec.connectionId,
      anchor: {
        x: Math.max(0, Math.min(simulation.workArea.width, Math.round(projected.hitX))),
        y: Math.max(0, Math.min(simulation.workArea.height, Math.round(projected.hitY))),
      },
      nearbyAnchors,
      displayLabel: hit.spec.name,
      openAsk: hit.spec.askCount > 0,
    };
    options.callbacks?.onSelectCommodore?.(selection);
    return selection;
  };

  const scheduleRoamTimer = (delayMs: number | null, initialRoam = false): void => {
    clearRoamTimer();
    if (
      !isEffectivelyVisible()
      || delayMs === null
      || simulation.getActorCount() === 0
      || activeGesture !== null
    ) {
      return;
    }
    roamTimer = scheduleTimer(() => {
      roamTimer = null;
      if (!isEffectivelyVisible() || activeGesture !== null) return;
      const started = initialRoam ? simulation.startRoamCycle() : simulation.startAutonomousCycle();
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

  const renderSingleFrame = (nowMs: number): void => {
    const poses = simulation.getActorPoses();
    const result = rendererAdapter.render(poses, {
      width: simulation.workArea.width,
      height: simulation.workArea.height,
      elapsedSec,
      theme,
      fuzz,
    });
    lastRendererInfo = result.info;
    projectedHitMap = result.projections;
    lastHasActiveTransition = result.hasActiveTransition === true;
    framesRendered += 1;
    lastRenderAt = nowMs;
    const wallNowMs = now();
    lastRenderWallAt = Number.isFinite(wallNowMs) ? Math.max(nowMs, wallNowMs) : nowMs;
    emitOverlayMarkers();
  };

  const hasActiveHighRateReason = (): boolean =>
    simulation.hasHighRateMotion()
    || activeGesture !== null
    || interactionLocked
    || simulation.getHoveredActorKey() !== null
    || lastHasActiveTransition;

  const needsHighRateRender = (): boolean =>
    dirty || hasActiveHighRateReason();

  const canThrottleIdle = (): boolean =>
    !needsHighRateRender() && !simulation.hasCalmMotion();

  const ensureIdleRoamTimerScheduled = (): void => {
    if (roamTimer === null && activeGesture === null && !interactionLocked) {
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
    if (!simulation.getActorCount() && !projectedHitMap.size) {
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
      if (!simulation.getActorCount() && !projectedHitMap.size) return;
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
      idleSinceMs = 0;
      nextWakeDeadlineMs = 0;
      lastWakeIntervalMs = 0;
      renderState = "hidden-stopped";
      emitOverlayMarkers(true);
      return;
    }

    const sampleMs = Number.isFinite(frameTimeMs) ? frameTimeMs : now();
    const rawWallNowMs = now();
    const wallNowMs = Number.isFinite(rawWallNowMs) ? Math.max(sampleMs, rawWallNowMs) : sampleMs;

    if (simulation.getActorCount() === 0) {
      if (dirty) renderSingleFrame(sampleMs); // Clear the last silhouette and release its rig.
      dirty = false;
      lastTickMs = 0;
      idleThrottled = false;
      idleSinceMs = 0;
      nextWakeDeadlineMs = 0;
      lastWakeIntervalMs = 0;
      lastHasActiveTransition = false;
      clearIdleWakeTimer();
      clearRoamTimer();
      renderState = "empty-stopped";
      emitOverlayMarkers(true);
      return;
    }

    // 3단 렌더 티어 게이트: 순수 유휴(12Hz) / 저속 산책·교류·작업 포즈·지휘 리액션(20Hz) / 활성 반응(60Hz 상한).
    const activeHighRateNow = hasActiveHighRateReason();
    const highRateNow = dirty || activeHighRateNow;
    const calmNow = !highRateNow && simulation.hasCalmMotion();
    const idleNow = !highRateNow && !calmNow;

    if (idleNow && framesRendered > 0 && lastRenderAt > 0) {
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

    if (calmNow && framesRendered > 0 && lastRenderAt > 0) {
      const sinceFrameMs = sampleMs - lastRenderAt;
      const sinceWallMs = lastRenderWallAt > 0 ? wallNowMs - lastRenderWallAt : sinceFrameMs;
      const sinceLastRenderMs = fromThrottledTimer ? Math.max(sinceFrameMs, sinceWallMs) : sinceFrameMs;
      const minGateMs = fromThrottledTimer
        ? COMPANION_CALM_FRAME_INTERVAL_MS * THROTTLED_WAKE_MIN_RATIO
        : COMPANION_CALM_FRAME_INTERVAL_MS * CALM_UNTHROTTLED_GATE_RATIO;
      if (sinceLastRenderMs >= 0 && sinceLastRenderMs < minGateMs) {
        idleThrottled = false;
        idleSinceMs = 0;
        renderState = "calm-motion";
        clearRoamTimer();
        scheduleThrottledWake(COMPANION_CALM_FRAME_INTERVAL_MS, sampleMs, false);
        return;
      }
    }

    // 120~158Hz 고주사율 모니터에서도 활성 렌더가 60fps를 초과하지 않도록 상한 게이트를 둔다.
    // dirty 단독 갱신(모드 전환·스펙 동기화)은 60fps 승격 없이 즉시 1프레임만 그리고 해당 티어로 복귀한다.
    if (activeHighRateNow && framesRendered > 0 && lastRenderAt > 0) {
      const sinceLastRenderMs = sampleMs - lastRenderAt;
      if (sinceLastRenderMs >= 0 && sinceLastRenderMs < COMPANION_ACTIVE_FRAME_INTERVAL_MS - ACTIVE_FRAME_GATE_TOLERANCE_MS) {
        idleThrottled = false;
        idleSinceMs = 0;
        nextWakeDeadlineMs = 0;
        lastWakeIntervalMs = 0;
        ensureFrameScheduled();
        return;
      }
    }

    // P1: Retina 고해상도 DPR 절전 정책:
    // - 호버/드래그/활성 반응(isHighRateDprTier): 원래 고선명 baseDpr 유지
    // - 저속 산책·교류·작업 포즈(hasCalmMotion): Retina(>=2x)에서 1.25x 상한으로 GPU 필레이트 절감
    // - 순수 유휴(idleNow): 1.5초 후 1x로 다운스케일
    if (activeHighRateNow) {
      nextWakeDeadlineMs = 0;
      lastWakeIntervalMs = 0;
    }
    const isHighRateDprTier =
      simulation.hasHighRateMotion()
      || activeGesture !== null
      || interactionLocked
      || simulation.getHoveredActorKey() !== null
      || lastHasActiveTransition;
    if (isHighRateDprTier) {
      idleSinceMs = 0;
      applyEffectiveDpr(baseDpr);
    } else if (simulation.hasCalmMotion()) {
      idleSinceMs = 0;
      applyEffectiveDpr(baseDpr >= 2 ? Math.min(baseDpr, CALM_MAX_DPR) : baseDpr);
    } else if (baseDpr > 1 && idleSinceMs > 0 && sampleMs - idleSinceMs >= IDLE_DPR_DOWNSCALE_DELAY_MS) {
      applyEffectiveDpr(1);
    }

    const dtSec = lastTickMs > 0 ? Math.max(0, Math.min(0.1, (sampleMs - lastTickMs) / 1000)) : 0;
    lastTickMs = sampleMs;
    elapsedSec += dtSec;

    const stepped = dtSec > 0 && (simulation.hasActiveMotion() || simulation.hasCalmMotion()) && simulation.step(dtSec);
    const updateHit = stepped || dirty;
    dirty = false;
    renderSingleFrame(sampleMs);
    if (updateHit && lastPointerPos !== null && activeGesture === null) {
      updatePointerHitAt(lastPointerPos.x, lastPointerPos.y, false);
    }
    if (simulation.hasHighRateMotion()) {
      idleThrottled = false;
      idleSinceMs = 0;
      nextWakeDeadlineMs = 0;
      lastWakeIntervalMs = 0;
      renderState = simulation.getMovingCount() > 0 ? "moving" : "transition";
      clearRoamTimer();
      ensureFrameScheduled();
    } else if (lastHasActiveTransition) {
      idleThrottled = false;
      idleSinceMs = 0;
      nextWakeDeadlineMs = 0;
      lastWakeIntervalMs = 0;
      renderState = "transition";
      ensureIdleRoamTimerScheduled();
      ensureFrameScheduled();
    } else if (
      simulation.hasCalmMotion()
      && activeGesture === null
      && !interactionLocked
      && simulation.getHoveredActorKey() === null
    ) {
      idleThrottled = false;
      idleSinceMs = 0;
      renderState = "calm-motion";
      clearRoamTimer();
      scheduleThrottledWake(COMPANION_CALM_FRAME_INTERVAL_MS, sampleMs);
    } else if (canThrottleIdle()) {
      // 고칠 것 1 (aeac3e05): idleThrottled=true 상태에서 setWorkArea 등으로 idleSinceMs가 리셋돼도 반드시 재무장한다.
      if (!idleThrottled || idleSinceMs <= 0) {
        idleSinceMs = sampleMs;
      }
      idleThrottled = true;
      renderState = "idle-animating";
      ensureIdleRoamTimerScheduled();
      scheduleThrottledWake(COMPANION_IDLE_FRAME_INTERVAL_MS, sampleMs);
    } else {
      idleThrottled = false;
      idleSinceMs = 0;
      nextWakeDeadlineMs = 0;
      lastWakeIntervalMs = 0;
      renderState = simulation.getMovingCount() > 0 ? "moving" : "idle-animating";
      ensureIdleRoamTimerScheduled();
      ensureFrameScheduled();
    }
  };

  const ensureFrameScheduled = (): void => {
    if (!isEffectivelyVisible()) {
      stopRaf();
      clearRoamTimer();
      renderState = "hidden-stopped";
      return;
    }
    if (!simulation.getActorCount() && !projectedHitMap.size) {
      clearIdleWakeTimer();
      renderState = "empty-stopped";
      return;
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
      simulation.cancelDrag();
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
      stopRaf();
      clearRoamTimer();
      idleThrottled = false;
      badgeHovering = false;
      renderState = "hidden-stopped";
      setPassthrough(true);
      emitOverlayMarkers(true);
      return;
    }
    if (!compileAsyncStarted && simulation.getActorCount() > 0) {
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

  let canvasResizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== "undefined" && typeof Element !== "undefined" && options.canvas instanceof Element) {
    canvasResizeObserver = new ResizeObserver((entries) => {
      if (disposed) return;
      const entry = entries[entries.length - 1];
      if (!entry) return;
      const nextWidth = Math.round(entry.contentRect.width);
      const nextHeight = Math.round(entry.contentRect.height);
      if (nextWidth <= 0 || nextHeight <= 0) return;
      if (nextWidth === simulation.workArea.width && nextHeight === simulation.workArea.height) return;
      simulation.setWorkArea({
        ...simulation.workArea,
        width: nextWidth,
        height: nextHeight,
      });
      rendererAdapter.resize(simulation.workArea.width, simulation.workArea.height, appliedDpr);
      dirty = true;
      ensureFrameScheduled();
    });
    canvasResizeObserver.observe(options.canvas);
  }

  let reducedMotionQuery: MediaQueryList | null = null;
  const onReducedMotionChange = (event: MediaQueryListEvent): void => {
    if (disposed) return;
    simulation.setReducedMotion(event.matches);
  };
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    try {
      reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
      simulation.setReducedMotion(reducedMotionQuery.matches);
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

  const getPerfStats = (): CompanionRenderPerfStats => {
    const poses = simulation.getActorPoses();
    const safeBounds = simulation.getSafeBounds();
    const rigScale = Math.round(resolveCompanionActorScale(simulation.workArea.width, simulation.workArea.height) * 1000) / 1000;
    const actors: CompanionActorPerfEntry[] = poses.map((pose) => {
      const hit = resolveProjectedHit(pose);
      const meta = simulation.getActorMeta(pose.actorKey);
      return {
        actorKey: pose.actorKey,
        commodoreId: pose.spec.commodoreId,
        connectionId: pose.spec.connectionId,
        connectionKind: pose.spec.connectionKind,
        name: pose.spec.name,
        x: Math.round(pose.x * 10) / 10,
        y: Math.round(pose.y * 10) / 10,
        hitX: Math.round(hit.hitX * 10) / 10,
        hitY: Math.round(hit.hitY * 10) / 10,
        hitRadius: Math.round(hit.hitRadius * 10) / 10,
        moving: pose.moving,
        state: pose.spec.state,
        worldAnim: pose.worldAnim,
        expression: pose.expression,
        needsAttention: pose.spec.needsAttention,
        askCount: pose.spec.askCount,
        approvalCount: pose.spec.approvalCount ?? 0,
        hasObjectiveAttention: pose.spec.hasObjectiveAttention === true,
        hasErrorState: pose.spec.hasErrorState === true || pose.spec.state === "error",
        hat: pose.spec.hat,
        weatherMode: pose.spec.weatherMode,
        dragging: pose.dragging,
        snappedEdge: pose.snappedEdge,
        pinned: meta.pinned,
        hoverFrozen: meta.hoverFrozen,
        interactingWithActorKey: meta.interactingWithActorKey,
        behaviorKind: pose.behaviorKind,
        reactionKind: meta.reactionKind,
        actorSizePx: safeBounds.actorSizePx,
        rigScale,
      };
    });

    const targetFps =
      renderState === "hidden-stopped" || renderState === "empty-stopped"
        ? 0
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
      effectiveDpr: appliedDpr,
      visible: hostVisible && !documentHidden,
      paused,
      actorCount: simulation.getActorCount(),
      movingActorCount: simulation.getMovingCount(),
      selectedCommodoreId: simulation.getSelectedCommodoreId(),
      selectedConnectionId: simulation.getSelectedConnectionId(),
      selectedActorKey: simulation.getSelectedActorKey(),
      hoveredCommodoreId: simulation.getHoveredCommodoreId(),
      hoveredConnectionId: simulation.getHoveredConnectionId(),
      hoveredActorKey: simulation.getHoveredActorKey(),
      draggingCommodoreId: simulation.getDraggingCommodoreId(),
      draggingConnectionId: simulation.getDraggingConnectionId(),
      draggingActorKey: simulation.getDraggingActorKey(),
      pointerPassthrough,
      lastRenderAt,
      pairInteractionCount: simulation.getPairInteractionCount(),
      behaviorPreferences: simulation.getBehaviorPreferences(),
      batteryStillActive,
      compileAsyncDone,
      renderer: { ...lastRendererInfo },
      actors,
    };
  };

  if (options.exposeWindowPerf !== false && typeof window !== "undefined") {
    window.__fleetCompanionPerf = getPerfStats;
  }

  return {
    syncActors(specs) {
      if (disposed) return;
      const prevCount = simulation.getActorCount();
      const changed = simulation.syncActors(specs);
      if (
        activeGesture
        && !specs.some((spec) => buildCompanionActorKey(spec.connectionId, spec.commodoreId) === activeGesture!.actorKey)
      ) {
        abortActiveGesture(false);
        setPassthrough(true);
      }
      if (!changed && prevCount === specs.length) return;
      if (simulation.getActorCount() === 0) {
        hasStartedFirstRoam = false;
        clearRoamTimer();
        setPassthrough(true);
      } else if (!compileAsyncStarted && isEffectivelyVisible()) {
        triggerCompileAsyncPrewarm();
      }
      dirty = true;
      ensureFrameScheduled();
    },

    setWorkArea(area) {
      if (disposed) return;
      const changed = simulation.setWorkArea(area);
      const nextBaseDpr = resolveBaseDpr(area.scaleFactor);
      const prevAppliedDpr = appliedDpr;
      baseDpr = nextBaseDpr;
      appliedDpr = nextBaseDpr;
      // 고칠 것 1 (aeac3e05): 이미 idleThrottled=true인 상태에서 동적 setWorkArea가 호출돼도
      // idleThrottled/idleSinceMs를 함께 재무장해 1.5s 유휴 후 effectiveDpr=1x 다운스케일을 보장한다.
      idleThrottled = false;
      idleSinceMs = 0;
      nextWakeDeadlineMs = 0;
      lastWakeIntervalMs = 0;
      rendererAdapter.resize(simulation.workArea.width, simulation.workArea.height, nextBaseDpr);
      if (changed || Math.abs(prevAppliedDpr - nextBaseDpr) >= 0.01) {
        dirty = true;
        ensureFrameScheduled();
      }
    },

    setHomeConnectionId(connectionId) {
      if (disposed) return;
      simulation.setHomeConnectionId(connectionId);
    },

    setSavedActorPositions(positions) {
      if (disposed) return;
      if (!simulation.setSavedActorPositions(positions)) return;
      dirty = true;
      ensureFrameScheduled();
    },

    setTheme(nextTheme) {
      if (disposed || theme === nextTheme) return;
      theme = nextTheme;
      dirty = true;
      ensureFrameScheduled();
    },

    setFuzz(nextFuzz) {
      if (disposed) return;
      const sanitized = sanitizeAvatarFuzz(nextFuzz) ?? DEFAULT_AVATAR_FUZZ;
      if (fuzz === sanitized) return;
      fuzz = sanitized;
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
        setPassthrough(false);
      } else if (lastPointerPos !== null && isEffectivelyVisible()) {
        updatePointerHitAt(lastPointerPos.x, lastPointerPos.y, false);
      } else {
        setPassthrough(true);
      }
    },

    setSelectedCommodore(commodoreId, connectionId) {
      if (disposed) return;
      if (!simulation.setSelectedCommodore(commodoreId, connectionId)) return;
      dirty = true;
      ensureFrameScheduled();
    },

    handlePointerDown(clientX, clientY, pointerId) {
      if (disposed || !isEffectivelyVisible()) return null;
      lastPointerPos = { x: clientX, y: clientY };
      const hit = pickPoseAt(clientX, clientY);
      if (!hit) {
        if (activeGesture === null) {
          setPassthrough(true);
        }
        return null;
      }

      clearRoamTimer();
      activeGesture = {
        pointerId: pointerId ?? null,
        actorKey: hit.actorKey,
        commodoreId: hit.spec.commodoreId,
        connectionId: hit.spec.connectionId,
        downX: clientX,
        downY: clientY,
        offsetX: hit.x - clientX,
        offsetY: hit.y - clientY,
        dragging: false,
      };
      // 누름 즉시 포인터 통과를 false로 고정해 드래그 이탈 시에도 이벤트를 놓치지 않는다.
      setPassthrough(false);
      const hoverChanged = simulation.setHoveredCommodore(hit.actorKey);
      const pausedActor = simulation.pauseActorForPointer(hit.actorKey);
      if (hoverChanged || pausedActor) {
        dirty = true;
      }
      if (hoverChanged || pausedActor || idleThrottled || idleWakeTimer !== null) {
        ensureFrameScheduled();
      }
      return hit.spec.commodoreId;
    },

    handlePointerMove(clientX, clientY, pointerId) {
      if (disposed || !isEffectivelyVisible()) {
        abortActiveGesture(false);
        setPassthrough(true);
        return null;
      }
      lastPointerPos = { x: clientX, y: clientY };

      if (activeGesture !== null) {
        if (
          activeGesture.pointerId !== null
          && pointerId !== undefined
          && pointerId !== activeGesture.pointerId
        ) {
          return activeGesture.commodoreId;
        }
        setPassthrough(false);
        const targetX = clientX + activeGesture.offsetX;
        const targetY = clientY + activeGesture.offsetY;
        if (!activeGesture.dragging) {
          if (Math.hypot(clientX - activeGesture.downX, clientY - activeGesture.downY) >= COMPANION_DRAG_THRESHOLD_PX) {
            activeGesture.dragging = true;
            simulation.beginDrag(activeGesture.actorKey, targetX, targetY);
            options.onDragStateChange?.(true);
            dirty = true;
            ensureFrameScheduled();
          }
        } else if (simulation.updateDrag(activeGesture.actorKey, targetX, targetY)) {
          dirty = true;
          ensureFrameScheduled();
        }
        return activeGesture.commodoreId;
      }

      const hit = updatePointerHitAt(clientX, clientY, true);
      simulation.setPointerPosition(lastPointerPos);
      return hit ? hit.spec.commodoreId : null;
    },

    handlePointerUp(clientX, clientY, pointerId) {
      if (disposed || !activeGesture) return null;
      if (
        activeGesture.pointerId !== null
        && pointerId !== undefined
        && pointerId !== activeGesture.pointerId
      ) {
        return null;
      }

      const gesture = activeGesture;
      activeGesture = null;
      lastPointerPos = { x: clientX, y: clientY };

      if (gesture.dragging) {
        const dragResult = simulation.endDrag(gesture.actorKey);
        options.onDragStateChange?.(false);
        if (dragResult) {
          options.callbacks?.onActorPositionChange?.({
            commodoreId: dragResult.commodoreId,
            connectionId: dragResult.connectionId,
            xRatio: dragResult.xRatio,
            yRatio: dragResult.yRatio,
            snappedEdge: dragResult.snappedEdge,
            ...(dragResult.pinned ? { pinned: true } : {}),
          });
        }
        dirty = true;
        ensureFrameScheduled();
        updatePointerHitAt(clientX, clientY, false);
        // 드래그는 이동·스냅만 수행하며 대화 팝업을 열지 않는다.
        return null;
      }

      if (!isEffectivelyVisible()) {
        setPassthrough(true);
        return null;
      }

      const selection = emitSelectionForActor(gesture.actorKey);
      updatePointerHitAt(clientX, clientY, false);
      return selection;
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
      simulation.setPointerPosition(null);
      if (simulation.setHoveredCommodore(null)) {
        dirty = true;
        emitOverlayMarkers();
        ensureFrameScheduled();
      }
      setPassthrough(true);
    },

    syncExternalPointer(pointer) {
      if (disposed) return;
      if (pointer !== null && (!Number.isFinite(pointer.x) || !Number.isFinite(pointer.y))) return;
      const nextPointer = pointer !== null ? { x: pointer.x, y: pointer.y } : null;
      externalPointerInside = nextPointer !== null;
      // 네이티브 누름·드래그 제스처가 진행 중이면 외부 커서 위치 갱신이 간섭하지 않는다.
      if (activeGesture !== null) return;
      if (!isEffectivelyVisible()) {
        lastPointerPos = nextPointer;
        setPassthrough(true);
        return;
      }
      if (nextPointer === null) {
        simulation.setPointerPosition(null);
        if (lastPointerPos === null && pointerPassthrough) return;
        lastPointerPos = null;
        if (simulation.setHoveredCommodore(null)) {
          dirty = true;
          emitOverlayMarkers();
          ensureFrameScheduled();
        }
        setPassthrough(true);
        return;
      }
      lastPointerPos = nextPointer;
      updatePointerHitAt(nextPointer.x, nextPointer.y, true);
      simulation.setPointerPosition(nextPointer);
    },

    handlePointerClick(clientX, clientY) {
      if (disposed || !isEffectivelyVisible()) return null;
      lastPointerPos = { x: clientX, y: clientY };
      const hit = pickPoseAt(clientX, clientY);
      if (!hit) {
        setPassthrough(true);
        return null;
      }
      return emitSelectionForActor(hit.actorKey);
    },

    handleContextMenu(clientX, clientY) {
      if (disposed || !isEffectivelyVisible() || activeGesture?.dragging) return null;
      lastPointerPos = { x: clientX, y: clientY };
      const hit = pickPoseAt(clientX, clientY);
      if (!hit) return null;
      if (!simulation.stepAside(hit.actorKey, clientX, clientY)) return null;
      dirty = true;
      ensureFrameScheduled();
      return hit.spec.commodoreId;
    },

    pickActorAt(clientX, clientY) {
      const hit = pickPoseAt(clientX, clientY);
      return hit ? hit.spec.commodoreId : null;
    },

    pickActorTargetAt(clientX, clientY) {
      const hit = pickPoseAt(clientX, clientY);
      if (!hit) return null;
      const proj = resolveProjectedHit(hit);
      return {
        actorKey: hit.actorKey,
        commodoreId: hit.spec.commodoreId,
        connectionId: hit.spec.connectionId,
        name: hit.spec.name,
        hitX: proj.hitX,
        hitY: proj.hitY,
      };
    },

    startRoamNow() {
      if (disposed || !isEffectivelyVisible()) return false;
      clearRoamTimer();
      const started = simulation.startRoamCycle();
      if (started) {
        hasStartedFirstRoam = true;
        dirty = true;
        ensureFrameScheduled();
      }
      return started;
    },

    startAutonomousCycleNow() {
      if (disposed || !isEffectivelyVisible()) return false;
      clearRoamTimer();
      const started = simulation.startAutonomousCycle();
      if (started) {
        hasStartedFirstRoam = true;
        dirty = true;
        ensureFrameScheduled();
      }
      return started;
    },

    triggerActorBehavior(commodoreId, action, connectionId) {
      if (disposed || !isEffectivelyVisible()) return false;
      clearRoamTimer();
      const started = simulation.triggerActorBehavior(commodoreId, action, connectionId);
      if (started) {
        hasStartedFirstRoam = true;
        dirty = true;
        ensureFrameScheduled();
      }
      return started;
    },

    stepAsideActor(commodoreId, avoidX, avoidY, connectionId) {
      if (disposed || !isEffectivelyVisible()) return false;
      clearRoamTimer();
      const started = simulation.stepAside(commodoreId, avoidX, avoidY, connectionId);
      if (started) {
        dirty = true;
        ensureFrameScheduled();
      }
      return started;
    },

    gatherToEdge() {
      if (disposed) return false;
      clearRoamTimer();
      const moved = simulation.gatherToEdge();
      if (moved && isEffectivelyVisible()) {
        dirty = true;
        ensureFrameScheduled();
      }
      return moved;
    },

    resetPositions() {
      if (disposed) return false;
      clearRoamTimer();
      const moved = simulation.resetPositions();
      if (moved && isEffectivelyVisible()) {
        dirty = true;
        ensureFrameScheduled();
      }
      return moved;
    },

    setBehaviorPreferences(prefs: CompanionBehaviorPreferences) {
      if (disposed) return;
      if (!simulation.setBehaviorPreferences(prefs)) return;
      clearRoamTimer();
      emitOverlayMarkers();
      dirty = true;
      ensureFrameScheduled();
    },

    setBatteryStillActive(active: boolean) {
      if (disposed) return;
      batteryStillActive = Boolean(active);
    },

    triggerCommandReaction(commodoreId, kind, connectionId) {
      if (disposed || !isEffectivelyVisible()) return false;
      const started = simulation.triggerCommandReaction(commodoreId, kind, connectionId);
      if (started) {
        dirty = true;
        ensureFrameScheduled();
      }
      return started;
    },

    setBadgeHovering(hovering: boolean) {
      if (disposed || badgeHovering === hovering) return;
      badgeHovering = hovering;
      if (hovering) {
        setPassthrough(false);
      } else if (!activeGesture && !interactionLocked) {
        if (lastPointerPos !== null && isEffectivelyVisible()) {
          updatePointerHitAt(lastPointerPos.x, lastPointerPos.y, false);
        } else {
          setPassthrough(true);
        }
      }
    },

    selectActorByKey(actorKey: string, openMode?: CompanionChatOpenMode): CompanionActorSelection | null {
      if (disposed) return null;
      const stats = getPerfStats();
      const target = stats.actors.find((a) => (a.actorKey ?? buildCompanionActorKey(a.connectionId, a.commodoreId)) === actorKey);
      if (!target) return null;
      if (simulation.setSelectedCommodore(actorKey)) {
        dirty = true;
        ensureFrameScheduled();
      }
      const nearbyAnchors: CompanionAnchorPoint[] = [];
      for (const other of stats.actors) {
        const otherKey = other.actorKey ?? buildCompanionActorKey(other.connectionId, other.commodoreId);
        if (otherKey === actorKey) continue;
        nearbyAnchors.push({ x: Math.round(other.hitX), y: Math.round(other.hitY) });
        if (nearbyAnchors.length >= MAX_NEARBY_ANCHORS) break;
      }
      const selection: CompanionActorSelection = {
        ...(target.commodoreId === COMPANION_ADMIRAL_ACTOR_ID ? { admiral: true } : {}),
        commodoreId: target.commodoreId,
        connectionId: target.connectionId,
        anchor: { x: Math.round(target.hitX), y: Math.round(target.hitY) },
        nearbyAnchors,
        displayLabel: target.name,
        openAsk: openMode === "ask" || (openMode === undefined && target.askCount > 0),
        ...(openMode !== undefined ? { openMode } : {}),
      };
      options.callbacks?.onSelectCommodore?.(selection);
      return selection;
    },

    setActorPinned(actorKey: string, pinned: boolean) {
      if (disposed) return false;
      const change = simulation.setActorPinned(actorKey, pinned);
      if (!change) return false;
      options.callbacks?.onActorPositionChange?.(change);
      dirty = true;
      ensureFrameScheduled();
      return true;
    },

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
      externalPointerInside = false;
      badgeHovering = false;
      activeGesture = null;
      stopRaf();
      clearRoamTimer();
      clearCompilePrewarmTimer();
      idleThrottled = false;
      setPassthrough(true);
      emitOverlayMarkers(true);
      if (reducedMotionQuery !== null && typeof reducedMotionQuery.removeEventListener === "function") {
        reducedMotionQuery.removeEventListener("change", onReducedMotionChange);
        reducedMotionQuery = null;
      }
      if (canvasResizeObserver !== null) {
        canvasResizeObserver.disconnect();
        canvasResizeObserver = null;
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
