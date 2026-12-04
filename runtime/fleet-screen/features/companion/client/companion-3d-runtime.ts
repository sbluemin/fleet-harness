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
  CompanionOverlayHostCallbacks,
  CompanionRendererInfoSnapshot,
  CompanionRenderPerfStats,
  CompanionRenderState,
  CompanionWorkArea,
} from "../shared/companion-types.js";
import {
  createCompanionRoamSimulation,
  resolveCompanionActorSizePx,
  type CompanionRoamConfig,
  type CompanionRoamSimulation,
} from "./companion-roam-simulation.js";

/**
 * 데스크톱 컴패니언 투명 배경 3D 오버레이 런타임.
 *
 * - 기존 `mongle-actor-rig.ts`의 three.js 몽글 3D 리그만 재사용한다(2D 대체 캐릭터 없음).
 * - 카메라 거리(`camDist < 16`)를 작업 영역 전역에서 유지해 기존 SDF 셰이더의 솜결 LOD를 무수정 활용한다.
 * - 이벤트 기반 렌더링: 이동·상태 변화·선택/호버·리사이즈 때만 그리고, 모든 캐릭터가 정지하거나
 *   창이 숨겨지면 `requestAnimationFrame` 루프를 완전히 중단한다.
 * - 측정용 경량 카운터(`window.__fleetCompanionPerf`)를 노출한다.
 */

const CAMERA_FOV_DEG = 36;
const CAMERA_POS_X = 0;
const CAMERA_POS_Y = 2.0;
const CAMERA_POS_Z = 12.2;
const INITIAL_ROAM_DELAY_MS = 900;
const MAX_DPR = 2;

export interface CompanionActorProjection {
  readonly hitX: number;
  readonly hitY: number;
  readonly hitRadius: number;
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
  setTheme(theme: "dark" | "light"): void;
  setFuzz(fuzz: number): void;
  setVisible(visible: boolean): void;
  setPaused(paused: boolean): void;
  setSelectedCommodore(commodoreId: string | null): void;
  handlePointerMove(clientX: number, clientY: number): string | null;
  handlePointerLeave(): void;
  handlePointerClick(clientX: number, clientY: number): CompanionActorSelection | null;
  pickActorAt(clientX: number, clientY: number): string | null;
  startRoamNow(): boolean;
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
    premultipliedAlpha: false,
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

  const computeActorScale = (width: number, height: number): number => {
    const camDist = Math.hypot(CAMERA_POS_X, CAMERA_POS_Y, CAMERA_POS_Z);
    const visibleHeightWorld = 2 * camDist * Math.tan((CAMERA_FOV_DEG * Math.PI) / 360);
    const targetHeightPx = resolveCompanionActorSizePx(width, height);
    const worldUnitsPerPx = visibleHeightWorld / Math.max(120, height);
    return Math.max(0.32, Math.min(0.88, (targetHeightPx * worldUnitsPerPx) / 1.45));
  };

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

      const actorScale = computeActorScale(width, height);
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

      for (let i = 0; i < poses.length; i += 1) {
        const pose = poses[i]!;
        const entry = rigs.get(pose.spec.commodoreId);
        if (!entry) continue;

        // 화면 하단 캐릭터가 상단 캐릭터보다 살짝 앞으로 오도록 얕은 깊이 정렬을 적용한다.
        const depthZ = ((pose.y / height) - 0.5) * 0.45;
        const worldPos = screenToWorldOnDepthPlane(pose.x, pose.y, width, height, depthZ);

        entry.rig.updatePose({
          x: worldPos.wx,
          groundY: worldPos.wy,
          liftY: pose.liftY,
          z: worldPos.wz,
          yaw: pose.yaw,
          state: pose.spec.state,
          activity: pose.spec.activity,
          carrying: false,
          needsAttention: pose.spec.needsAttention,
          isSelected: pose.isSelected,
          isNearPlayer: pose.isHovered && !pose.isSelected,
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

        const centerY = worldPos.wy + pose.liftY + 0.62 * actorScale;
        centerScratch.set(worldPos.wx, centerY, worldPos.wz).project(camera);
        topScratch.set(worldPos.wx, worldPos.wy + pose.liftY + 1.28 * actorScale, worldPos.wz).project(camera);

        const hitX = (centerScratch.x * 0.5 + 0.5) * width;
        const hitY = (-centerScratch.y * 0.5 + 0.5) * height;
        const topY = (-topScratch.y * 0.5 + 0.5) * height;
        const halfH = Math.abs(hitY - topY);
        const hitRadius = Math.max(28, Math.round(halfH * 1.1));
        projections.set(pose.spec.commodoreId, { hitX, hitY, hitRadius });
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
  let roamTimer: ReturnType<typeof setTimeout> | null = null;
  let dirty = false;
  let hasStartedFirstRoam = false;
  let lastTickMs = 0;
  let elapsedSec = 0;

  let framesRendered = 0;
  let rafTicks = 0;
  let lastRenderAt = 0;
  let renderState: CompanionRenderState = hostVisible && !documentHidden && !paused ? "idle-stopped" : "hidden-stopped";
  let lastRendererInfo: CompanionRendererInfoSnapshot = {
    calls: 0,
    triangles: 0,
    geometries: 0,
    textures: 0,
    programs: 0,
  };
  let projectedHitMap: ReadonlyMap<string, CompanionActorProjection> = new Map();

  let pointerPassthrough = true;
  let lastPointerPos: { readonly x: number; readonly y: number } | null = null;

  const isEffectivelyVisible = (): boolean =>
    !disposed && hostVisible && !documentHidden && !paused && !contextLost;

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
    lastTickMs = 0;
  };

  const setPassthrough = (next: boolean): void => {
    if (pointerPassthrough === next) return;
    pointerPassthrough = next;
    options.callbacks?.onPointerPassthroughChange?.(next);
  };

  const resolveProjectedHit = (pose: CompanionActorPoseState): CompanionActorProjection => {
    return projectedHitMap.get(pose.spec.commodoreId) ?? {
      hitX: pose.hitX,
      hitY: pose.hitY,
      hitRadius: pose.hitRadius,
    };
  };

  const pickPoseAt = (clientX: number, clientY: number): CompanionActorPoseState | null => {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return null;
    const poses = simulation.getActorPoses();
    if (poses.length === 0) return null;
    const sorted = [...poses].sort((a, b) => b.y - a.y);
    for (let i = 0; i < sorted.length; i += 1) {
      const pose = sorted[i]!;
      const hit = resolveProjectedHit(pose);
      if (Math.hypot(clientX - hit.hitX, clientY - hit.hitY) <= hit.hitRadius) {
        return pose;
      }
    }
    return null;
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
      if (scheduleOnChange) {
        ensureFrameScheduled();
      }
    }
    setPassthrough(hitPose === null);
    return hitPose;
  };

  const scheduleRoamTimer = (delayMs: number | null): void => {
    clearRoamTimer();
    if (!isEffectivelyVisible() || delayMs === null || simulation.getActorCount() === 0) return;
    roamTimer = scheduleTimer(() => {
      roamTimer = null;
      if (!isEffectivelyVisible()) return;
      if (simulation.startRoamCycle()) {
        dirty = true;
        ensureFrameScheduled();
      } else {
        const nextDelay = simulation.nextRestDelayMs();
        if (nextDelay !== null) {
          scheduleRoamTimer(nextDelay);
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
    framesRendered += 1;
    lastRenderAt = nowMs;
  };

  const tick = (frameTimeMs: number): void => {
    rafId = 0;
    rafTicks += 1;

    if (!isEffectivelyVisible()) {
      clearRoamTimer();
      renderState = "hidden-stopped";
      return;
    }

    const sampleMs = Number.isFinite(frameTimeMs) ? frameTimeMs : now();
    const dtSec = lastTickMs > 0 ? Math.max(0, Math.min(0.1, (sampleMs - lastTickMs) / 1000)) : 0;
    lastTickMs = sampleMs;
    elapsedSec += dtSec;

    const stepped = dtSec > 0 ? simulation.step(dtSec) : false;

    if (stepped || dirty) {
      dirty = false;
      renderSingleFrame(sampleMs);
      if (lastPointerPos !== null) {
        updatePointerHitAt(lastPointerPos.x, lastPointerPos.y, false);
      }
    }

    if (simulation.needsAnimationFrame() || dirty) {
      renderState = simulation.getMovingCount() > 0 ? "moving" : "transition";
      clearRoamTimer();
      rafId = raf(tick);
      return;
    }

    // 이동·전환이 모두 끝나면 연속 rAF 루프를 즉시 중단한다.
    lastTickMs = 0;
    renderState = "idle-stopped";
    if (!hasStartedFirstRoam && simulation.getActorCount() > 0) {
      hasStartedFirstRoam = true;
      scheduleRoamTimer(initialRoamDelayMs);
    } else {
      scheduleRoamTimer(simulation.nextRestDelayMs());
    }
  };

  const ensureFrameScheduled = (): void => {
    if (!isEffectivelyVisible()) {
      stopRaf();
      clearRoamTimer();
      renderState = "hidden-stopped";
      return;
    }
    if (rafId !== 0) return;
    rafId = raf(tick);
  };

  const syncVisibilityState = (): void => {
    if (!isEffectivelyVisible()) {
      stopRaf();
      clearRoamTimer();
      renderState = "hidden-stopped";
      setPassthrough(true);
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
      };
    });

    return {
      framesRendered,
      rafTicks,
      rafActive: rafId !== 0,
      renderState,
      visible: hostVisible && !documentHidden,
      paused,
      actorCount: simulation.getActorCount(),
      movingActorCount: simulation.getMovingCount(),
      selectedCommodoreId: simulation.getSelectedCommodoreId(),
      hoveredCommodoreId: simulation.getHoveredCommodoreId(),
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

    handlePointerMove(clientX, clientY) {
      if (disposed || !isEffectivelyVisible()) {
        setPassthrough(true);
        return null;
      }
      lastPointerPos = { x: clientX, y: clientY };
      const hit = updatePointerHitAt(clientX, clientY, true);
      return hit ? hit.spec.commodoreId : null;
    },

    handlePointerLeave() {
      lastPointerPos = null;
      if (simulation.setHoveredCommodore(null)) {
        dirty = true;
        ensureFrameScheduled();
      }
      setPassthrough(true);
    },

    handlePointerClick(clientX, clientY) {
      if (disposed || !isEffectivelyVisible()) return null;
      lastPointerPos = { x: clientX, y: clientY };
      const hit = pickPoseAt(clientX, clientY);
      if (!hit) {
        setPassthrough(true);
        return null;
      }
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

    stopRoamNow() {
      if (disposed) return;
      clearRoamTimer();
      hasStartedFirstRoam = true;
      const changed = simulation.stopAllMovement();
      if (changed && isEffectivelyVisible()) {
        dirty = true;
        ensureFrameScheduled();
      } else {
        stopRaf();
        if (isEffectivelyVisible()) {
          renderState = "idle-stopped";
        }
      }
    },

    getPerfStats,

    dispose() {
      if (disposed) return;
      disposed = true;
      stopRaf();
      clearRoamTimer();
      setPassthrough(true);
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
