import {
  ACESFilmicToneMapping,
  AmbientLight,
  DirectionalLight,
  Matrix4,
  PerspectiveCamera,
  Scene,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from "three";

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
import type {
  CompanionActorPerfEntry,
  CompanionActorPoseState,
  CompanionActorSelection,
  CompanionActorSpec,
  CompanionAttentionKind,
  CompanionOverlayHostCallbacks,
  CompanionOverlayMarker,
  CompanionRendererInfoSnapshot,
  CompanionRenderPerfStats,
  CompanionRenderState,
  CompanionSavedActorPosition,
  CompanionWorkArea,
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
export const COMPANION_ACTIVE_TARGET_FPS = 60;
export const COMPANION_ACTIVE_FRAME_INTERVAL_MS = 1000 / COMPANION_ACTIVE_TARGET_FPS;
const ACTIVE_FRAME_GATE_TOLERANCE_MS = 1.0;
const IDLE_FRAME_GATE_TOLERANCE_MS = 2.0;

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
  readonly hitX: number;
  readonly hitY: number;
  readonly hitRadius: number;
  readonly topY?: number | undefined;
}

export interface CompanionSceneRendererAdapter {
  resize(width: number, height: number, dpr: number): void;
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
  readonly callbacks?: CompanionOverlayHostCallbacks | undefined;
  readonly onDragStateChange?: ((dragging: boolean) => void) | undefined;
  readonly onOverlayMarkersChange?: ((markers: readonly CompanionOverlayMarker[]) => void) | undefined;
  /** 테스트에서 WebGL 없는 Node 환경으로 동일 스케줄러·카운터를 검증할 때만 주입한다. */
  readonly createRendererAdapter?: ((canvas: HTMLCanvasElement, initialArea: CompanionWorkArea) => CompanionSceneRendererAdapter) | undefined;
  readonly requestAnimationFrameImpl?: ((cb: FrameRequestCallback) => number) | undefined;
  readonly cancelAnimationFrameImpl?: ((id: number) => void) | undefined;
  readonly setTimeoutImpl?: typeof globalThis.setTimeout | undefined;
  readonly clearTimeoutImpl?: typeof globalThis.clearTimeout | undefined;
  readonly nowImpl?: (() => number) | undefined;
  readonly exposeWindowPerf?: boolean | undefined;
}

export interface Companion3dRuntimeHandle {
  syncActors(specs: readonly CompanionActorSpec[]): void;
  setWorkArea(area: CompanionWorkArea): void;
  setSavedActorPositions(positions: Readonly<Record<string, CompanionSavedActorPosition>> | undefined): void;
  setTheme(theme: "dark" | "light"): void;
  setFuzz(fuzz: number): void;
  setVisible(visible: boolean): void;
  setPaused(paused: boolean): void;
  setSelectedCommodore(commodoreId: string | null): void;
  handlePointerDown(clientX: number, clientY: number, pointerId?: number): string | null;
  handlePointerMove(clientX: number, clientY: number, pointerId?: number): string | null;
  handlePointerUp(clientX: number, clientY: number, pointerId?: number): CompanionActorSelection | null;
  handlePointerCancel(pointerId?: number): void;
  handlePointerLeave(): void;
  syncExternalPointer(pointer: { readonly x: number; readonly y: number } | null): void;
  handlePointerClick(clientX: number, clientY: number): CompanionActorSelection | null;
  handleContextMenu(clientX: number, clientY: number): string | null;
  pickActorAt(clientX: number, clientY: number): string | null;
  startRoamNow(): boolean;
  startAutonomousCycleNow(): boolean;
  triggerActorBehavior(commodoreId: string, action: CompanionAutonomousAction): boolean;
  stepAsideActor(commodoreId: string, avoidX: number, avoidY: number): boolean;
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
}

interface ActivePointerGesture {
  readonly pointerId: number | null;
  readonly commodoreId: string;
  readonly downX: number;
  readonly downY: number;
  readonly offsetX: number;
  readonly offsetY: number;
  dragging: boolean;
}

function buildRigSignature(spec: CompanionActorSpec, scale: number): string {
  const qScale = Math.round(scale * 1000);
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

    render(poses, context) {
      const width = Math.max(120, Math.round(context.width));
      const height = Math.max(120, Math.round(context.height));
      if (width !== viewportW || height !== viewportH) {
        applySize(width, height, renderer.getPixelRatio());
      }

      const actorScale = resolveCompanionActorScale(width, height);
      const activeIds = new Set<string>();

      for (let i = 0; i < poses.length; i += 1) {
        const pose = poses[i]!;
        const id = pose.spec.commodoreId;
        activeIds.add(id);
        const sig = buildRigSignature(pose.spec, actorScale);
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
            role: pose.spec.role,
            scale: actorScale,
          });
          rig.setHat(pose.spec.hat);
          scene.add(rig.group);
          rigs.set(id, { signature: sig, rig, hat: pose.spec.hat });
        } else if (existing.hat !== pose.spec.hat) {
          existing.rig.setHat(pose.spec.hat);
          existing.hat = pose.spec.hat;
        }
      }

      for (const [id, entry] of [...rigs.entries()]) {
        if (!activeIds.has(id)) {
          scene.remove(entry.rig.group);
          entry.rig.dispose();
          rigs.delete(id);
        }
      }

      camera.updateMatrixWorld();
      viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      if (context.theme === "light") {
        worldTint.set(1.04, 1.03, 1.01);
      } else {
        worldTint.set(1.0, 1.0, 1.0);
      }

      const projections = new Map<string, CompanionActorProjection>();
      let hasActiveTransition = false;

      for (let i = 0; i < poses.length; i += 1) {
        const pose = poses[i]!;
        const entry = rigs.get(pose.spec.commodoreId);
        if (!entry) continue;

        // 화면 하단 캐릭터가 상단 캐릭터보다 살짝 앞으로 오도록 얕은 깊이 정렬을 적용한다.
        const depthZ = ((pose.y / height) - 0.5) * 0.45;
        const worldPos = screenToWorldOnDepthPlane(pose.x, pose.y, width, height, depthZ);
        const scaledLiftY = pose.liftY * actorScale;
        const camElev = Math.atan2(CAMERA_POS_Y - worldPos.wy, Math.max(0.5, CAMERA_POS_Z - worldPos.wz));
        const contactTilt = Math.max(0, 0.44 - camElev);
        const isDarkTheme = context.theme === "dark";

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
        centerScratch.set(worldPos.wx, centerY, worldPos.wz).project(camera);
        topScratch.set(worldPos.wx, worldPos.wy + scaledLiftY + 1.28 * actorScale, worldPos.wz).project(camera);

        const hitX = (centerScratch.x * 0.5 + 0.5) * width;
        const hitY = (-centerScratch.y * 0.5 + 0.5) * height;
        const topY = (-topScratch.y * 0.5 + 0.5) * height;
        const halfH = Math.abs(hitY - topY);
        const hitRadius = Math.max(22, Math.min(30, Math.round(halfH * 1.3)));
        projections.set(pose.spec.commodoreId, { hitX, hitY, hitRadius, topY });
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
      for (const entry of rigs.values()) {
        scene.remove(entry.rig.group);
        entry.rig.dispose();
      }
      rigs.clear();
      releaseSharedMongleRigResources();
      renderer.dispose();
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
    options.roamConfig,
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
  let idleThrottled = false;
  let lastHasActiveTransition = false;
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

  const stopRaf = (): void => {
    if (rafId !== 0) {
      cancelRaf(rafId);
      rafId = 0;
    }
    clearIdleWakeTimer();
    lastTickMs = 0;
  };

  const setPassthrough = (next: boolean): void => {
    // 드래그·누름 제스처가 진행 중이면 포인터 통과를 절대 true로 풀지 않고 고정한다.
    const effective = activeGesture !== null ? false : next;
    if (pointerPassthrough === effective) return;
    pointerPassthrough = effective;
    options.callbacks?.onPointerPassthroughChange?.(effective);
  };

  const resolveProjectedHit = (pose: CompanionActorPoseState): CompanionActorProjection => {
    return projectedHitMap.get(pose.spec.commodoreId) ?? {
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
        options.onOverlayMarkersChange([]);
      }
      return;
    }
    const poses = simulation.getActorPoses();
    const width = Math.max(1, simulation.workArea.width);
    const height = Math.max(1, simulation.workArea.height);
    const markers: CompanionOverlayMarker[] = [];
    let key = "";
    for (let i = 0; i < poses.length; i += 1) {
      const pose = poses[i]!;
      const isHovered = pose.isHovered && !pose.dragging;
      const askCount = Math.max(0, pose.spec.askCount);
      const needsAttention = pose.spec.needsAttention || askCount > 0;
      const attentionKind: CompanionAttentionKind | null = !needsAttention
        ? null
        : askCount > 0
          ? "ask"
          : "objective";
      if (!needsAttention && !isHovered) continue;
      const proj = resolveProjectedHit(pose);
      const rawTopY = proj.topY ?? (proj.hitY - proj.hitRadius * 0.85);
      const qx = Math.round(Math.max(0, Math.min(width, proj.hitX)) * 2) / 2;
      const qy = Math.round(Math.max(0, Math.min(height, rawTopY)) * 2) / 2;
      const xRatio = qx / width;
      const yRatio = qy / height;
      markers.push({
        commodoreId: pose.spec.commodoreId,
        name: pose.spec.name,
        xRatio,
        yRatio,
        needsAttention,
        askCount,
        attentionKind,
        isHovered,
      });
      key += `${pose.spec.commodoreId}:${pose.spec.name}:${qx}:${qy}:${attentionKind ?? "none"}:${askCount}:${isHovered ? 1 : 0}|`;
    }
    if (key !== lastEmittedMarkersKey) {
      lastEmittedMarkersKey = key;
      options.onOverlayMarkersChange(markers);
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
    const nextHoverId = hitPose ? hitPose.spec.commodoreId : null;
    if (simulation.setHoveredCommodore(nextHoverId)) {
      dirty = true;
      emitOverlayMarkers();
      if (scheduleOnChange) {
        ensureFrameScheduled();
      }
    }
    setPassthrough(hitPose === null);
    return hitPose;
  };

  const emitSelectionForActor = (commodoreId: string): CompanionActorSelection | null => {
    const poses = simulation.getActorPoses();
    const hit = poses.find((pose) => pose.spec.commodoreId === commodoreId);
    if (!hit) return null;

    simulation.setSelectedCommodore(hit.spec.commodoreId);
    dirty = true;
    ensureFrameScheduled();

    const projected = resolveProjectedHit(hit);
    const selection: CompanionActorSelection = {
      commodoreId: hit.spec.commodoreId,
      anchor: {
        x: Math.max(0, Math.min(simulation.workArea.width, Math.round(projected.hitX))),
        y: Math.max(0, Math.min(simulation.workArea.height, Math.round(projected.hitY))),
      },
      displayLabel: hit.spec.name,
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
    emitOverlayMarkers();
  };

  const canThrottleIdle = (): boolean =>
    !dirty
    && !simulation.hasActiveMotion()
    && activeGesture === null
    && simulation.getHoveredCommodoreId() === null
    && !lastHasActiveTransition;

  const ensureIdleRoamTimerScheduled = (): void => {
    if (roamTimer === null && activeGesture === null) {
      if (!hasStartedFirstRoam) {
        hasStartedFirstRoam = true;
        scheduleRoamTimer(initialRoamDelayMs, true);
      } else {
        scheduleRoamTimer(simulation.nextRestDelayMs(), false);
      }
    }
  };

  const scheduleIdleWake = (referenceNowMs?: number): void => {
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
    const currentMs = referenceNowMs !== undefined && Number.isFinite(referenceNowMs) ? referenceNowMs : now();
    const elapsedSinceRender = lastRenderAt > 0 ? Math.max(0, currentMs - lastRenderAt) : 0;
    const delayMs = Math.max(1, Math.round(COMPANION_IDLE_FRAME_INTERVAL_MS - elapsedSinceRender));
    idleWakeTimer = scheduleTimer(() => {
      idleWakeTimer = null;
      if (!isEffectivelyVisible()) return;
      if (!simulation.getActorCount() && !projectedHitMap.size) return;
      if (rafId === 0) rafId = raf(tick);
    }, delayMs);
  };

  const tick = (frameTimeMs: number): void => {
    rafId = 0;
    rafTicks += 1;

    if (!isEffectivelyVisible()) {
      clearIdleWakeTimer();
      clearRoamTimer();
      idleThrottled = false;
      renderState = "hidden-stopped";
      emitOverlayMarkers(true);
      return;
    }

    const sampleMs = Number.isFinite(frameTimeMs) ? frameTimeMs : now();

    if (simulation.getActorCount() === 0) {
      if (dirty) renderSingleFrame(sampleMs); // Clear the last silhouette and release its rig.
      dirty = false;
      lastTickMs = 0;
      idleThrottled = false;
      lastHasActiveTransition = false;
      clearIdleWakeTimer();
      clearRoamTimer();
      renderState = "empty-stopped";
      emitOverlayMarkers(true);
      return;
    }

    // 정지 유휴 구간에서는 매 프레임 rAF를 공회전시키지 않고 setTimeout(~12Hz)으로만 깨어나
    // WebGL 렌더와 rAF 호출을 모두 저주파로 유지한다.
    const idleNow = canThrottleIdle();
    if (idleNow && framesRendered > 0 && lastRenderAt > 0) {
      const sinceLastRenderMs = sampleMs - lastRenderAt;
      if (sinceLastRenderMs >= 0 && sinceLastRenderMs < COMPANION_IDLE_FRAME_INTERVAL_MS - IDLE_FRAME_GATE_TOLERANCE_MS) {
        idleThrottled = true;
        renderState = "idle-animating";
        ensureIdleRoamTimerScheduled();
        scheduleIdleWake(sampleMs);
        return;
      }
    }

    // 120~158Hz 고주사율 모니터에서도 활성 렌더가 60fps를 초과하지 않도록 상한 게이트를 둔다.
    if (!idleNow && framesRendered > 0 && lastRenderAt > 0) {
      const sinceLastRenderMs = sampleMs - lastRenderAt;
      if (sinceLastRenderMs >= 0 && sinceLastRenderMs < COMPANION_ACTIVE_FRAME_INTERVAL_MS - ACTIVE_FRAME_GATE_TOLERANCE_MS) {
        idleThrottled = false;
        ensureFrameScheduled();
        return;
      }
    }

    const dtSec = lastTickMs > 0 ? Math.max(0, Math.min(0.1, (sampleMs - lastTickMs) / 1000)) : 0;
    lastTickMs = sampleMs;
    elapsedSec += dtSec;

    const stepped = dtSec > 0 && simulation.hasActiveMotion() && simulation.step(dtSec);
    const updateHit = stepped || dirty;
    dirty = false;
    renderSingleFrame(sampleMs);
    if (updateHit && lastPointerPos !== null && activeGesture === null) {
      updatePointerHitAt(lastPointerPos.x, lastPointerPos.y, false);
    }
    if (simulation.hasActiveMotion()) {
      idleThrottled = false;
      renderState = simulation.getMovingCount() > 0 ? "moving" : "transition";
      clearRoamTimer();
      ensureFrameScheduled();
    } else if (lastHasActiveTransition) {
      idleThrottled = false;
      renderState = "transition";
      ensureIdleRoamTimerScheduled();
      ensureFrameScheduled();
    } else if (canThrottleIdle()) {
      idleThrottled = true;
      renderState = "idle-animating";
      ensureIdleRoamTimerScheduled();
      scheduleIdleWake(sampleMs);
    } else {
      idleThrottled = false;
      renderState = "idle-animating";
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
      renderState = "hidden-stopped";
      setPassthrough(true);
      emitOverlayMarkers(true);
      return;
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
      return {
        commodoreId: pose.spec.commodoreId,
        connectionId: pose.spec.connectionId,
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
        dragging: pose.dragging,
        snappedEdge: pose.snappedEdge,
        behaviorKind: pose.behaviorKind,
        actorSizePx: safeBounds.actorSizePx,
        rigScale,
      };
    });

    const targetFps =
      renderState === "hidden-stopped" || renderState === "empty-stopped"
        ? 0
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
      visible: hostVisible && !documentHidden,
      paused,
      actorCount: simulation.getActorCount(),
      movingActorCount: simulation.getMovingCount(),
      selectedCommodoreId: simulation.getSelectedCommodoreId(),
      hoveredCommodoreId: simulation.getHoveredCommodoreId(),
      draggingCommodoreId: simulation.getDraggingCommodoreId(),
      pointerPassthrough,
      lastRenderAt,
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
      if (activeGesture && !specs.some((spec) => spec.commodoreId === activeGesture!.commodoreId)) {
        abortActiveGesture(false);
        setPassthrough(true);
      }
      if (!changed && prevCount === specs.length) return;
      if (simulation.getActorCount() === 0) {
        hasStartedFirstRoam = false;
        clearRoamTimer();
        setPassthrough(true);
      }
      dirty = true;
      ensureFrameScheduled();
    },

    setWorkArea(area) {
      if (disposed) return;
      const changed = simulation.setWorkArea(area);
      const dpr = area.scaleFactor > 0
        ? area.scaleFactor
        : (typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
      rendererAdapter.resize(simulation.workArea.width, simulation.workArea.height, dpr);
      if (changed) {
        dirty = true;
        ensureFrameScheduled();
      }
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

    setSelectedCommodore(commodoreId) {
      if (disposed) return;
      if (!simulation.setSelectedCommodore(commodoreId)) return;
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
        commodoreId: hit.spec.commodoreId,
        downX: clientX,
        downY: clientY,
        offsetX: hit.x - clientX,
        offsetY: hit.y - clientY,
        dragging: false,
      };
      // 누름 즉시 포인터 통과를 false로 고정해 드래그 이탈 시에도 이벤트를 놓치지 않는다.
      setPassthrough(false);
      const hoverChanged = simulation.setHoveredCommodore(hit.spec.commodoreId);
      const pausedActor = simulation.pauseActorForPointer(hit.spec.commodoreId);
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
            simulation.beginDrag(activeGesture.commodoreId, targetX, targetY);
            options.onDragStateChange?.(true);
            dirty = true;
            ensureFrameScheduled();
          }
        } else if (simulation.updateDrag(activeGesture.commodoreId, targetX, targetY)) {
          dirty = true;
          ensureFrameScheduled();
        }
        return activeGesture.commodoreId;
      }

      const hit = updatePointerHitAt(clientX, clientY, true);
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
        const dragResult = simulation.endDrag(gesture.commodoreId);
        options.onDragStateChange?.(false);
        if (dragResult) {
          options.callbacks?.onActorPositionChange?.({
            commodoreId: dragResult.commodoreId,
            xRatio: dragResult.xRatio,
            yRatio: dragResult.yRatio,
            snappedEdge: dragResult.snappedEdge,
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

      const selection = emitSelectionForActor(gesture.commodoreId);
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
    },

    handlePointerClick(clientX, clientY) {
      if (disposed || !isEffectivelyVisible()) return null;
      lastPointerPos = { x: clientX, y: clientY };
      const hit = pickPoseAt(clientX, clientY);
      if (!hit) {
        setPassthrough(true);
        return null;
      }
      return emitSelectionForActor(hit.spec.commodoreId);
    },

    handleContextMenu(clientX, clientY) {
      if (disposed || !isEffectivelyVisible() || activeGesture?.dragging) return null;
      lastPointerPos = { x: clientX, y: clientY };
      const hit = pickPoseAt(clientX, clientY);
      if (!hit) return null;
      if (!simulation.stepAside(hit.spec.commodoreId, clientX, clientY)) return null;
      dirty = true;
      ensureFrameScheduled();
      return hit.spec.commodoreId;
    },

    pickActorAt(clientX, clientY) {
      const hit = pickPoseAt(clientX, clientY);
      return hit ? hit.spec.commodoreId : null;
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

    triggerActorBehavior(commodoreId, action) {
      if (disposed || !isEffectivelyVisible()) return false;
      clearRoamTimer();
      const started = simulation.triggerActorBehavior(commodoreId, action);
      if (started) {
        hasStartedFirstRoam = true;
        dirty = true;
        ensureFrameScheduled();
      }
      return started;
    },

    stepAsideActor(commodoreId, avoidX, avoidY) {
      if (disposed || !isEffectivelyVisible()) return false;
      clearRoamTimer();
      const started = simulation.stepAside(commodoreId, avoidX, avoidY);
      if (started) {
        dirty = true;
        ensureFrameScheduled();
      }
      return started;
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
      activeGesture = null;
      stopRaf();
      clearRoamTimer();
      idleThrottled = false;
      setPassthrough(true);
      emitOverlayMarkers(true);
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
