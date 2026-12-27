import type { WorldOutfit } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import type { createPropPainter } from "./admiral-prop-painter.js";
import type { AdmiralStarState } from "@fleet-console/protocol/features/admiral/shared/contracts";
import type { IdentityTone } from "@fleet-console/protocol/features/workspace/shared/identity-tones";
import { MAX_GL_SIZE, type MongleRgb } from "@fleet-console/ui/mongle-3d-glsl";
import {
  currentAvatarFuzz,
  fitAtlasSurface,
  isCanvasHiddenByLayer,
  planAtlasBatches,
  type AtlasBatch,
} from "@fleet-console/ui/mongle-3d-renderer";
import {
  buildSheet,
  canPlaySheet,
  changesOnlyPacing,
  clearIdleSheets,
  detachPlacement,
  keepsOwnMotion,
  playInterlude,
  playSheet,
  prefersLightMotion,
  releaseSheet,
  removePlacement,
  takeIdleSheet,
  type DrawnFrames,
  type FrameSheet,
  type SheetBuilder,
  type SheetCrop,
  type SheetPlacement,
} from "@fleet-console/ui/frame-sheet";
import { onHiddenRest } from "@fleet-console/ui/hidden-rest";
import { admiralLoopSec, computeLoopedAdmiralRig, withLoopedAdmiralRhythm } from "./admiral-loop.js";
import { admiralWorkSlot, admiralWorkTime } from "../../the-world/shared/admiral-work-motion.js";
import {
  ADMIRAL_CAPE_CODE,
  ADMIRAL_FRAG_SRC,
  ADMIRAL_HAT_CODE,
  ADMIRAL_IDLE_TRICKS,
  ADMIRAL_PITCH,
  ADMIRAL_POSE_TRANSITION_MS,
  ADMIRAL_STATE_CODE,
  ADMIRAL_TRICK_DURATION_MS,
  ADMIRAL_TRICK_MAX_INTERVAL_MS,
  ADMIRAL_TRICK_MIN_INTERVAL_MS,
  ADMIRAL_VERT_SRC,
  ADMIRAL_YAW,
  computeAdmiralRig,
  createEmptyAdmiralRig,
  resolveAdmiralStarRgb,
  type AdmiralAnimRig,
  type AdmiralAttentionTone,
  type AdmiralAvatarCape,
  type AdmiralAvatarHat,
  type AdmiralStarTrick,
  type ComputeAdmiralRigInput,
} from "./admiral-3d-glsl.js";

/**
 * Admiral 3D 별빛 요정(황금 왕관 기본 착용) 공용 오프스크린 WebGL2 렌더러.
 *
 * 하나의 공유 WebGL2 컨텍스트(`OffscreenCanvas` 또는 숨김 `<canvas>`)로 사이드바(20px)·카드레일(26px)·
 * 상단 아바타 헤더(80px) 등 여러 마운트 인스턴스를 아틀라스 묶음 렌더링해 각 캔버스에 복사한다.
 * - IntersectionObserver·숨은 탭·inert 레이어를 존중해 보이지 않는 캔버스의 GPU 비용을 0으로 유지한다.
 * - `prefers-reduced-motion: reduce` 및 `data-state-motion="inactive"`에서는 랜덤 트릭·회전을 중단하고 정적 자세를 유지한다.
 * - `data-state-motion="stepped"`에서는 저빈도 페이싱(작업/트릭 30fps, 대기 10fps)을 유지한다.
 * - 쉬는·끝난·부르는 모습이 이어지면 한 바퀴를 프레임 시트로 만들어 올리고 그리기를 멈춘다. 쉬는 동안의 재주도 저마다
 *   시트로 만들어 끼워 튼다. 일하는 몸짓은 바퀴가 없어 지금처럼 직접 그린다.
 * - WebGL2 불가 환경(jsdom 등)에서는 예외 없이 2D 캔버스 폴백(`data-star-renderer="fallback"`)으로 안전 전환한다.
 */

export interface Admiral3DSpec {
  readonly outfit?: WorldOutfit | undefined;
  readonly awaitingWardrobe?: boolean;
  readonly state: AdmiralStarState;
  readonly activity: string | null;
  readonly attentionTone: AdmiralAttentionTone;
  readonly hat: AdmiralAvatarHat;
  readonly tone: IdentityTone;
  readonly cape: AdmiralAvatarCape;
  readonly size: number;
}

export type AdmiralRendererKind = "webgl2" | "fallback";
export type AdmiralMotionMode = "active" | "stepped" | "frozen";
export type AdmiralStarPhase = "static" | "idle" | "working" | "complete" | "attention" | "trick";

export interface AdmiralRenderStats {
  frames: number;
  timerWakes: number;
  draws: number;
  sharedDraws: number;
  snapshots: number;
  copies: number;
  fallbackDraws: number;
  tricksStarted: number;
}

interface FramePacing {
  readonly gate: number;
  readonly period: number;
  readonly anchored: boolean;
}

const EVERY_FRAME: FramePacing = { gate: 0, period: 0, anchored: false };
const STEPPED_ACTIVE_PACING: FramePacing = { gate: 1000 / 30 - 4, period: 1000 / 30, anchored: true };
const STEPPED_IDLE_PACING: FramePacing = { gate: 100 - 4, period: 100, anchored: true };
const SMALL_IDLE_PACING: FramePacing = { gate: 34, period: 1000 / 30, anchored: false };

const ATLAS_MAX_SIZE = 1024;
const ATLAS_GRANULE = 64;
const WAKE_EARLY_MS = 4;
const RAF_CHAIN_MS = 20;
const LINK_POLL_MS = 40;
const MIN_INTERSECTION = 0.000001;
const FRAME_ATTR_INTERVAL_MS = 500;
/** 이만큼 같은 모습이면 시트를 만든다. */
const SHEET_SETTLE_MS = 800;
const SHEET_FULL_FPS = 120;
const FRAG_SRC_LOOPED = withLoopedAdmiralRhythm(ADMIRAL_FRAG_SRC);

interface Uniforms {
  readonly uTime: WebGLUniformLocation | null;
  readonly uFuzz: WebGLUniformLocation | null;
  readonly uYaw: WebGLUniformLocation | null;
  readonly uPitch: WebGLUniformLocation | null;
  readonly uState: WebGLUniformLocation | null;
  readonly uAttentionTone: WebGLUniformLocation | null;
  readonly uHat: WebGLUniformLocation | null;
  readonly uCape: WebGLUniformLocation | null;
  readonly uMini: WebGLUniformLocation | null;
  readonly uLightBg: WebGLUniformLocation | null;
  readonly uBaseCol: WebGLUniformLocation | null;
  readonly uFragOffset: WebGLUniformLocation | null;
  readonly uLoopZero: WebGLUniformLocation | null;
  readonly uLoop: WebGLUniformLocation | null;
  readonly uRig0: WebGLUniformLocation | null;
  readonly uRig1: WebGLUniformLocation | null;
  readonly uRig2: WebGLUniformLocation | null;
  readonly uRig3: WebGLUniformLocation | null;
  readonly uRig4: WebGLUniformLocation | null;
  readonly uRigExprMode: WebGLUniformLocation | null;
}

interface ParallelShaderCompileExt {
  readonly COMPLETION_STATUS_KHR: number;
}

type ProgramSlot =
  | { readonly status: "linking"; readonly program: WebGLProgram; readonly vs: WebGLShader; readonly fs: WebGLShader }
  | { readonly status: "ready"; readonly program: WebGLProgram; readonly uniforms: Uniforms }
  | { readonly status: "failed" };

type GlSurface = HTMLCanvasElement | OffscreenCanvas;

interface SharedEngine {
  surface: GlSurface;
  gl: WebGL2RenderingContext;
  parallelCompile: ParallelShaderCompileExt | null;
  program: ProgramSlot | null;
  equipped?: ProgramSlot | null;
  bitmapSnapshot: boolean;
  oversizedSince: number | null;
}

type PropPainter = Awaited<ReturnType<typeof createPropPainter>>;
type Equipped = { key: string; painter: PropPainter; slot: Extract<ProgramSlot, { status: "ready" }> };
const PROP_EXTENT = 1.6;

interface DrawParams {
  readonly equipped?: Equipped | undefined;
  readonly time: number;
  readonly fuzz: number;
  readonly state: number;
  readonly attentionTone: number;
  readonly hat: number;
  readonly cape: number;
  readonly mini: number;
  readonly lightBg: number;
  readonly loop: number;
  readonly color: MongleRgb;
  readonly rig: AdmiralAnimRig;
}

interface DrawJob {
  readonly key: string;
  readonly res: number;
  readonly params: DrawParams;
  readonly targets: MountedAdmiral[];
}

interface MountedAdmiral {
  firstAttempt?: number;
  props?: { outfit: WorldOutfit; deadline: number; engine: SharedEngine; ready?: Equipped } | undefined;
  readonly canvas: HTMLCanvasElement;
  readonly observed: boolean;
  spec: Admiral3DSpec;
  lastRenderedAt: number;
  frozenKey: string | null;
  lastDrawKey: string | null;
  ctx: CanvasRenderingContext2D | null | undefined;
  prevState: AdmiralStarState;
  transProgress: number;
  transStartedAt: number;
  /** 지금 칸을 시작할 때의 활동. 칸이 바뀔 때만 새 활동을 따른다. */
  workActivity: string | null;
  workSlot: number | null;
  activeTrick: AdmiralStarTrick;
  lastTrick: Exclude<AdmiralStarTrick, "none"> | null;
  trickStartedAt: number;
  trickDurationMs: number;
  nextTrickAt: number | null;
  trickCount: number;
  renderedFrames: number;
  lastFrameAttrAt: number;
  domRenderer: AdmiralRendererKind | null;
  domTrick: AdmiralStarTrick | null;
  domTrickCount: number;
  domMotion: AdmiralMotionMode | null;
  domPhase: AdmiralStarPhase | null;
  /** 바퀴에 맞추지 않고 원래 박자로 그리는 자리. */
  readonly ownMotion: boolean;
  settledSince: number;
  /** 지금 모습에 맞는 시트의 열쇠. */
  wantedSheet: string | null;
  rejectedSheet: string | null;
  placement: SheetPlacement | null;
  sheetRetired: boolean;
  trickSheets: Map<ActiveTrick, FrameSheet>;
  interlude: SheetPlacement | null;
}

type ActiveTrick = Exclude<AdmiralStarTrick, "none">;

interface NextDue {
  gate: number;
  target: number;
}

let engine: SharedEngine | null = null;
let engineUnavailable = false;
let prewarmedEngine: SharedEngine | null = null;
let prewarmTimerId: ReturnType<typeof setTimeout> | null = null;
let rafId: number | null = null;
let timerId: ReturnType<typeof setTimeout> | null = null;
let wakeTarget: number | null = null;
let chainedFrom: number | null = null;
let vsyncMs: number | null = null;
let startTime = 0;
let documentObserved = false;
let intersectionObserver: IntersectionObserver | null = null;
let osReducedMotion = false;
let randomSource: () => number = () => Math.random();

const mounted = new Map<HTMLCanvasElement, MountedAdmiral>();
const intersecting = new Set<MountedAdmiral>();
const visible = new Set<MountedAdmiral>();

const renderStats: AdmiralRenderStats = {
  frames: 0,
  timerWakes: 0,
  draws: 0,
  sharedDraws: 0,
  snapshots: 0,
  copies: 0,
  fallbackDraws: 0,
  tricksStarted: 0,
};

if (typeof globalThis !== "undefined") {
  (globalThis as { __fleetAdmiralRenderStats?: AdmiralRenderStats }).__fleetAdmiralRenderStats = renderStats;
}

export function readAdmiralRenderStats(): AdmiralRenderStats {
  return { ...renderStats };
}

/** 테스트 전용 난수 주입기(운영에서는 기본 `Math.random` 유지). */
export function setAdmiralTrickRandomForTest(fn: (() => number) | null): void {
  randomSource = fn ?? (() => Math.random());
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function isLightTheme(): boolean {
  return typeof document !== "undefined" && document.documentElement?.dataset?.theme === "light";
}

function isPacingStepped(): boolean {
  return typeof document !== "undefined" && document.documentElement?.dataset?.avatarPacing === "stepped";
}

function currentMotionMode(): AdmiralMotionMode {
  if (osReducedMotion) return "frozen";
  const ds = typeof document !== "undefined" ? document.documentElement?.dataset?.stateMotion : undefined;
  if (ds === "inactive") return "frozen";
  if (ds === "stepped") return "stepped";
  return "active";
}

function resolvePhase(state: AdmiralStarState, trick: AdmiralStarTrick, motion: AdmiralMotionMode): AdmiralStarPhase {
  if (motion === "frozen") return "static";
  if (state === "idle" && trick !== "none") return "trick";
  return state;
}

function syncCanvasDom(
  entry: MountedAdmiral,
  rendererKind: AdmiralRendererKind,
  motion: AdmiralMotionMode,
  now: number,
  frameIncremented: boolean,
): void {
  const ds = (entry.canvas.closest?.<HTMLElement>("[data-admiral-avatar]") ?? entry.canvas).dataset;
  if (!ds) return;
  if (entry.domRenderer !== rendererKind) {
    entry.domRenderer = rendererKind;
    ds.starRenderer = rendererKind;
  }
  if (entry.domTrick !== entry.activeTrick) {
    entry.domTrick = entry.activeTrick;
    ds.starTrick = entry.activeTrick;
  }
  if (entry.domTrickCount !== entry.trickCount) {
    entry.domTrickCount = entry.trickCount;
    ds.starTrickCount = String(entry.trickCount);
  }
  if (entry.domMotion !== motion) {
    entry.domMotion = motion;
    ds.starMotion = motion;
  }
  const phase = resolvePhase(entry.spec.state, entry.activeTrick, motion);
  if (entry.domPhase !== phase) {
    entry.domPhase = phase;
    ds.starPhase = phase;
  }
  if (frameIncremented) {
    if (entry.renderedFrames === 1 || (motion !== "frozen" && now - entry.lastFrameAttrAt >= FRAME_ATTR_INTERVAL_MS)) {
      entry.lastFrameAttrAt = now;
      ds.starFrames = String(entry.renderedFrames);
    }
  }
}

function nextTrickIntervalMs(): number {
  const r = Math.min(0.999999, Math.max(0, randomSource()));
  return ADMIRAL_TRICK_MIN_INTERVAL_MS + r * (ADMIRAL_TRICK_MAX_INTERVAL_MS - ADMIRAL_TRICK_MIN_INTERVAL_MS);
}

function pickNextIdleTrick(lastTrick: Exclude<AdmiralStarTrick, "none"> | null): Exclude<AdmiralStarTrick, "none"> {
  const candidates = lastTrick
    ? ADMIRAL_IDLE_TRICKS.filter((t) => t !== lastTrick)
    : ADMIRAL_IDLE_TRICKS;
  const r = Math.min(0.999999, Math.max(0, randomSource()));
  const idx = Math.floor(r * candidates.length);
  return candidates[idx] ?? ADMIRAL_IDLE_TRICKS[0]!;
}

function resetEntryTrick(entry: MountedAdmiral): void {
  entry.activeTrick = "none";
  entry.trickStartedAt = 0;
  entry.trickDurationMs = 0;
  entry.nextTrickAt = null;
}

function advanceIdleTrick(entry: MountedAdmiral, now: number, frozen: boolean): number {
  if (frozen || entry.spec.state !== "idle") {
    if (entry.activeTrick !== "none" || entry.nextTrickAt !== null) {
      resetEntryTrick(entry);
    }
    return 0;
  }

  if (entry.activeTrick !== "none") {
    const progress = (now - entry.trickStartedAt) / Math.max(1, entry.trickDurationMs);
    if (progress >= 1) {
      entry.activeTrick = "none";
      entry.trickStartedAt = 0;
      entry.trickDurationMs = 0;
      entry.nextTrickAt = now + nextTrickIntervalMs();
      return 0;
    }
    return Math.max(0, progress);
  }

  if (entry.nextTrickAt === null) {
    entry.nextTrickAt = now + nextTrickIntervalMs();
    return 0;
  }

  if (now >= entry.nextTrickAt) {
    const chosen = pickNextIdleTrick(entry.lastTrick);
    entry.activeTrick = chosen;
    entry.lastTrick = chosen;
    entry.trickStartedAt = now;
    entry.trickDurationMs = ADMIRAL_TRICK_DURATION_MS[chosen];
    entry.nextTrickAt = null;
    entry.trickCount += 1;
    renderStats.tricksStarted += 1;
    return 0;
  }

  return 0;
}

function releaseProps(entry: MountedAdmiral): void {
  entry.props?.ready?.painter.dispose();
  entry.props = undefined;
}

// Retain the previous frame during a swap. An unavailable asset must never block a handoff.
function syncProps(entry: MountedAdmiral, engine: SharedEngine): void {
  const outfit = entry.spec.outfit;
  if (entry.props?.outfit === outfit && (!entry.props || entry.props.engine === engine)) return;
  releaseProps(entry);
  if (!outfit) return;
  const pending: NonNullable<MountedAdmiral["props"]> = { outfit, engine, deadline: nowMs() + 2500 };
  entry.props = pending;
  const load = async () => {
    let slot = ensureProgram(engine, "equipped");
    const { createPropPainter } = await import("./admiral-prop-painter.js");
    while (slot?.status === "linking" && entry.props === pending) {
      await new Promise(requestAnimationFrame);
      slot = ensureProgram(engine, "equipped");
    }
    if (entry.props !== pending || slot?.status !== "ready") return;
    const painter = await createPropPainter(engine.gl, outfit);
    if (entry.props !== pending) {
      painter.dispose();
      return;
    }
    pending.ready = { key: JSON.stringify(outfit), painter, slot };
    entry.frozenKey = null;
    entry.lastDrawKey = null;
    retireSheet(entry);
    scheduleLoop();
  };
  void load().catch(() => { /* Keep the ordinary avatar if a graphics resource is unavailable. */ });
}

function releaseCanvasBacking(entry: MountedAdmiral): void {
  leaveSheet(entry);
  entry.wantedSheet = null;
  entry.ctx = undefined;
  entry.frozenKey = null;
  entry.lastDrawKey = null;
  if (entry.canvas.width !== 0) entry.canvas.width = 0;
  if (entry.canvas.height !== 0) entry.canvas.height = 0;
}

function refreshVisibility(entries: Iterable<MountedAdmiral>): void {
  const newlyVisible: MountedAdmiral[] = [];
  const toRelease: MountedAdmiral[] = [];
  for (const entry of entries) {
    if (intersecting.has(entry) && !isCanvasHiddenByLayer(entry.canvas)) {
      if (visible.has(entry)) continue;
      visible.add(entry);
      newlyVisible.push(entry);
    } else if (visible.delete(entry)) {
      toRelease.push(entry);
    }
  }
  for (const entry of toRelease) {
    resetEntryTrick(entry);
    releaseCanvasBacking(entry);
  }
  if (newlyVisible.length > 0) renderEntriesNow(newlyVisible);
  if (visible.size === 0) stopLoop();
}

function handleIntersectionEntries(entries: readonly IntersectionObserverEntry[]): void {
  const changed = new Set<MountedAdmiral>();
  for (const item of entries) {
    const entry = mounted.get(item.target as HTMLCanvasElement);
    if (!entry?.observed) continue;
    if (item.isIntersecting && (item.intersectionRatio ?? 1) >= MIN_INTERSECTION) {
      intersecting.add(entry);
    } else {
      intersecting.delete(entry);
    }
    changed.add(entry);
  }
  refreshVisibility(changed);
}

function invalidateAllStatic(keepSheets = false): void {
  const motion = currentMotionMode();
  if (!keepSheets) {
    clearIdleSheets();
    dropSheetWork();
  }
  for (const entry of mounted.values()) {
    if (!keepSheets) {
      entry.rejectedSheet = null;
      retireSheet(entry);
    }
    entry.frozenKey = null;
    entry.lastDrawKey = null;
    if (motion === "frozen") resetEntryTrick(entry);
  }
  scheduleLoop();
}

function ensureDocumentObservers(): void {
  if (documentObserved || typeof window === "undefined" || typeof document === "undefined") return;
  documentObserved = true;

  if (typeof window.matchMedia === "function") {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    osReducedMotion = query.matches;
    query.addEventListener?.("change", (event) => {
      osReducedMotion = event.matches;
      invalidateAllStatic();
    });
  }

  document.addEventListener?.("visibilitychange", () => {
    if (document.hidden) {
      stopLoop();
    } else {
      scheduleLoop();
    }
  });
  onHiddenRest(releaseSheets);

  if (typeof MutationObserver !== "undefined" && document.documentElement) {
    const observer = new MutationObserver((records) => {
      invalidateAllStatic(changesOnlyPacing(records));
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-state-motion", "data-avatar-pacing", "data-light-motion"],
    });

    const layers = new MutationObserver(() => refreshVisibility(intersecting));
    layers.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ["inert", "data-avatar-occluded"] });
    const onOpacityChange = (event: TransitionEvent) => {
      if (event.propertyName === "opacity" && event.target instanceof Element && event.target.hasAttribute("inert")) {
        refreshVisibility(intersecting);
      }
    };
    document.addEventListener?.("transitionend", onOpacityChange, true);
    document.addEventListener?.("transitioncancel", onOpacityChange, true);
  }

  if (typeof IntersectionObserver !== "undefined") {
    intersectionObserver = new IntersectionObserver(handleIntersectionEntries, { threshold: MIN_INTERSECTION });
  }
}

function readUniforms(gl: WebGL2RenderingContext, program: WebGLProgram): Uniforms {
  return {
    uTime: gl.getUniformLocation(program, "uTime"),
    uFuzz: gl.getUniformLocation(program, "uFuzz"),
    uYaw: gl.getUniformLocation(program, "uYaw"),
    uPitch: gl.getUniformLocation(program, "uPitch"),
    uState: gl.getUniformLocation(program, "uState"),
    uAttentionTone: gl.getUniformLocation(program, "uAttentionTone"),
    uHat: gl.getUniformLocation(program, "uHat"),
    uCape: gl.getUniformLocation(program, "uCape"),
    uMini: gl.getUniformLocation(program, "uMini"),
    uLightBg: gl.getUniformLocation(program, "uLightBg"),
    uBaseCol: gl.getUniformLocation(program, "uBaseCol"),
    uFragOffset: gl.getUniformLocation(program, "uFragOffset"),
    uLoopZero: gl.getUniformLocation(program, "uLoopZero"),
    uLoop: gl.getUniformLocation(program, "uLoop"),
    uRig0: gl.getUniformLocation(program, "uRig0"),
    uRig1: gl.getUniformLocation(program, "uRig1"),
    uRig2: gl.getUniformLocation(program, "uRig2"),
    uRig3: gl.getUniformLocation(program, "uRig3"),
    uRig4: gl.getUniformLocation(program, "uRig4"),
    uRigExprMode: gl.getUniformLocation(program, "uRigExprMode"),
  };
}

function finalizeProgramSlot(
  activeEngine: SharedEngine,
  program: WebGLProgram,
  vs: WebGLShader,
  fs: WebGLShader,
  key: "program" | "equipped",
): ProgramSlot | null {
  const { gl } = activeEngine;
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    if (gl.isContextLost?.() === true) {
      activeEngine[key] = null;
      return null;
    }
    const failed: ProgramSlot = { status: "failed" };
    activeEngine[key] = failed;
    return failed;
  }
  const ready: ProgramSlot = { status: "ready", program, uniforms: readUniforms(gl, program) };
  activeEngine[key] = ready;
  return ready;
}

function ensureProgram(activeEngine: SharedEngine, key: "program" | "equipped" = "program"): ProgramSlot | null {
  const existing = activeEngine[key];
  const { gl, parallelCompile } = activeEngine;
  if (existing) {
    if (existing.status !== "linking") return existing;
    if (parallelCompile && gl.isContextLost?.() !== true) {
      if (!gl.getProgramParameter(existing.program, parallelCompile.COMPLETION_STATUS_KHR)) {
        return existing;
      }
    }
    return finalizeProgramSlot(activeEngine, existing.program, existing.vs, existing.fs, key);
  }

  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  const program = gl.createProgram();
  if (!vs || !fs || !program) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    if (program) gl.deleteProgram(program);
    if (gl.isContextLost?.() === true) return null;
    const failed: ProgramSlot = { status: "failed" };
    activeEngine[key] = failed;
    return failed;
  }

  gl.shaderSource(vs, ADMIRAL_VERT_SRC);
  gl.compileShader(vs);
  gl.shaderSource(fs, key === "program" ? FRAG_SRC_LOOPED
    : FRAG_SRC_LOOPED.replace("#version 300 es", "#version 300 es\n#define ADMIRAL_PROP_DEPTH 1"));
  gl.compileShader(fs);
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);

  if (parallelCompile && gl.isContextLost?.() !== true) {
    if (!gl.getProgramParameter(program, parallelCompile.COMPLETION_STATUS_KHR)) {
      const linking: ProgramSlot = { status: "linking", program, vs, fs };
      activeEngine[key] = linking;
      return linking;
    }
  }

  return finalizeProgramSlot(activeEngine, program, vs, fs, key);
}

const GL_ATTRIBUTES = {
  alpha: true,
  antialias: typeof window !== "undefined" && window.devicePixelRatio <= 1.25,
  premultipliedAlpha: false,
  powerPreference: "low-power",
} as const;

function createSurface(): { surface: GlSurface; gl: WebGL2RenderingContext; bitmapSnapshot: boolean } | null {
  try {
    if (typeof OffscreenCanvas !== "undefined" && typeof OffscreenCanvas.prototype.transferToImageBitmap === "function") {
      const surface = new OffscreenCanvas(ATLAS_GRANULE, ATLAS_GRANULE);
      const gl = surface.getContext("webgl2", { ...GL_ATTRIBUTES, preserveDrawingBuffer: false }) as WebGL2RenderingContext | null;
      if (gl) return { surface, gl, bitmapSnapshot: true };
    }
  } catch {
    // OffscreenCanvas WebGL2 미지원 시 숨김 DOM 캔버스로 폴백
  }
  if (typeof document === "undefined" || typeof document.createElement !== "function") return null;
  try {
    const surface = document.createElement("canvas");
    surface.width = ATLAS_GRANULE;
    surface.height = ATLAS_GRANULE;
    const gl = surface.getContext("webgl2", { ...GL_ATTRIBUTES, preserveDrawingBuffer: true });
    if (gl) return { surface, gl, bitmapSnapshot: false };
  } catch {
    return null;
  }
  return null;
}

function initEngine(): SharedEngine | null {
  if (engine) return engine;
  if (engineUnavailable || typeof document === "undefined") return null;

  const created = createSurface();
  if (!created) {
    engineUnavailable = true;
    return null;
  }
  const { surface, gl, bitmapSnapshot } = created;
  if (gl.isContextLost?.() === true) return null;

  const rawExt = gl.getExtension?.("KHR_parallel_shader_compile") as ParallelShaderCompileExt | null | undefined;
  const parallelCompile = rawExt && typeof rawExt.COMPLETION_STATUS_KHR === "number" ? rawExt : null;

  const vao = gl.createVertexArray?.();
  if (vao) gl.bindVertexArray(vao);
  gl.enable(gl.SCISSOR_TEST);
  gl.clearColor(0, 0, 0, 0);

  surface.addEventListener?.("webglcontextlost", (event: Event) => {
    event.preventDefault?.();
    if (prewarmTimerId !== null) {
      clearTimeout(prewarmTimerId);
      prewarmTimerId = null;
    }
    prewarmedEngine = null;
    engine = null;
    stopLoop();
  });
  surface.addEventListener?.("webglcontextrestored", () => {
    engine = null;
    engineUnavailable = false;
    invalidateAllStatic();
  });

  engine = {
    surface,
    gl,
    parallelCompile,
    program: null,
    bitmapSnapshot,
    oversizedSince: null,
  };
  if (startTime === 0) startTime = nowMs();
  return engine;
}

function resolveCanvasResolution(size: number): number {
  const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2.5) : 1;
  const target = Math.ceil(Math.max(16, size) * dpr);
  if (size <= 24) return Math.min(Math.max(target, 56), 72);
  if (size <= 48) return Math.min(Math.max(target, 96), 144);
  return Math.min(Math.max(target, 160), MAX_GL_SIZE);
}

function portraitResolution(entry: MountedAdmiral): number {
  const res = resolveCanvasResolution(entry.spec.size);
  return entry.props?.ready ? Math.ceil(res * PROP_EXTENT) : res;
}

function drawKey(res: number, p: DrawParams): string {
  const r = p.rig;
  return `${p.equipped?.key ?? ""}|${res}|${p.time.toFixed(3)}|${p.fuzz.toFixed(2)}|${p.state}|${p.attentionTone}|${p.hat}|${p.cape}|${p.mini}|${p.lightBg}|${p.color.join(",")}|${r.offX.toFixed(3)},${r.offY.toFixed(3)},${r.roll.toFixed(3)},${r.yawAdd.toFixed(3)},${r.pitchAdd.toFixed(3)},${r.wingFlapL.toFixed(2)},${r.wingFlapR.toFixed(2)},${r.legStride.toFixed(2)},${r.hatBounce.toFixed(3)},${r.supermanPose.toFixed(2)},${r.fightPose.toFixed(3)},${r.auraBoost.toFixed(3)},${r.exprMode}`;
}

function applyUniforms(gl: WebGL2RenderingContext, u: Uniforms, p: DrawParams): void {
  const r = p.rig;
  gl.uniform1f(u.uTime, p.time);
  gl.uniform1f(u.uFuzz, p.fuzz);
  gl.uniform1f(u.uYaw, ADMIRAL_YAW);
  gl.uniform1f(u.uPitch, ADMIRAL_PITCH);
  gl.uniform1i(u.uState, p.state);
  gl.uniform1i(u.uAttentionTone, p.attentionTone);
  gl.uniform1i(u.uHat, p.equipped?.painter.head ? 6 : p.hat);
  gl.uniform1i(u.uCape, p.equipped?.painter.back ? 3 : p.cape);
  gl.uniform1i(u.uMini, p.mini);
  gl.uniform1f(u.uLoop, p.loop);
  gl.uniform1i(u.uLightBg, p.lightBg);
  gl.uniform3f(u.uBaseCol, p.color[0], p.color[1], p.color[2]);
  gl.uniform1i(u.uLoopZero, 0);
  gl.uniform4f(u.uRig0, r.offX, r.offY, r.offZ, r.roll);
  gl.uniform4f(u.uRig1, r.scaleX, r.scaleY, r.scaleZ, r.yawAdd);
  gl.uniform4f(u.uRig2, r.pitchAdd, r.eyeX, r.eyeY, r.eyeBlink);
  gl.uniform4f(u.uRig3, r.wingFlapL, r.wingFlapR, r.hatBounce, r.supermanPose);
  gl.uniform4f(u.uRig4, r.fightPose, r.legStride, r.auraBoost, r.blushAdd);
  gl.uniform1i(u.uRigExprMode, r.exprMode);
}

function get2DContextSafe(entry: MountedAdmiral): CanvasRenderingContext2D | null {
  if (entry.ctx !== undefined) return entry.ctx;
  try {
    entry.ctx = entry.canvas.getContext?.("2d") ?? null;
  } catch {
    entry.ctx = null;
  }
  return entry.ctx;
}

function copyToTarget(
  entry: MountedAdmiral,
  source: CanvasImageSource,
  x: number,
  y: number,
  res: number,
  motion: AdmiralMotionMode,
  now: number,
): void {
  const { canvas } = entry;
  if (canvas.width !== res || canvas.height !== res) {
    canvas.width = res;
    canvas.height = res;
  }
  const ctx = get2DContextSafe(entry);
  if (ctx) {
    ctx.clearRect(0, 0, res, res);
    ctx.drawImage(source, x, y, res, res, 0, 0, res, res);
    // 새 모습을 그린 뒤에 시트를 걷어야 빈 순간이 없다.
    leaveSheet(entry);
    renderStats.copies += 1;
  }
  entry.renderedFrames += 1;
  syncCanvasDom(entry, "webgl2", motion, now, true);
}

function copyBatch(
  batch: AtlasBatch,
  jobs: readonly DrawJob[],
  source: CanvasImageSource,
  motion: AdmiralMotionMode,
  now: number,
): void {
  for (const slot of batch.slots) {
    const job = jobs[slot.index];
    if (!job) continue;
    for (const target of job.targets) {
      copyToTarget(target, source, slot.x, slot.y, job.res, motion, now);
    }
  }
}

function drawFrame(
  gl: WebGL2RenderingContext,
  body: Extract<ProgramSlot, { status: "ready" }>,
  params: DrawParams,
  x: number,
  y: number,
): void {
  const equipped = params.equipped;
  const slot = equipped?.slot ?? body;
  if (equipped) {
    gl.useProgram(slot.program);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
  }
  gl.clear(equipped ? gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT : gl.COLOR_BUFFER_BIT);
  applyUniforms(gl, slot.uniforms, params);
  gl.uniform2f(slot.uniforms.uFragOffset, x, y);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  if (equipped) {
    equipped.painter.draw(params.rig, params.time, params.loop);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(body.program);
  }
}

function renderJobs(
  activeEngine: SharedEngine,
  programSlot: Extract<ProgramSlot, { status: "ready" }>,
  jobs: readonly DrawJob[],
  motion: AdmiralMotionMode,
  now: number,
): void {
  const { gl } = activeEngine;
  gl.useProgram(programSlot.program);
  for (const batch of planAtlasBatches(jobs.map((job) => job.res), ATLAS_MAX_SIZE)) {
    fitAtlasSurface(activeEngine, batch.width, batch.height, now);
    const surfaceHeight = activeEngine.surface.height;
    for (const slot of batch.slots) {
      const job = jobs[slot.index];
      if (!job) continue;
      const vpY = surfaceHeight - slot.y - job.res;
      gl.viewport(slot.x, vpY, job.res, job.res);
      gl.scissor(slot.x, vpY, job.res, job.res);
      drawFrame(gl, programSlot, job.params, -slot.x, MAX_GL_SIZE - job.res - vpY);
      renderStats.draws += 1;
      renderStats.sharedDraws += job.targets.length - 1;
    }

    renderStats.snapshots += 1;
    if (activeEngine.bitmapSnapshot) {
      const bitmap = (activeEngine.surface as OffscreenCanvas).transferToImageBitmap();
      try {
        copyBatch(batch, jobs, bitmap, motion, now);
      } finally {
        bitmap.close();
      }
    } else {
      copyBatch(batch, jobs, activeEngine.surface as HTMLCanvasElement, motion, now);
    }
  }
}

/** 지금 시트가 더는 맞지 않는다. 다음 그리기에서 새 모습을 캔버스에 그린 뒤 걷힌다. */
function retireSheet(entry: MountedAdmiral): void {
  entry.wantedSheet = null;
  entry.sheetRetired = entry.placement !== null;
}

function leaveSheet(entry: MountedAdmiral): void {
  // 자리가 모자라 내리는 시트는 다시 쓰지 않으니 들고 있지 않는다.
  const keep = entry.placement?.sheet.key !== entry.rejectedSheet;
  if (entry.interlude) detachPlacement(entry.interlude);
  entry.interlude = null;
  for (const sheet of entry.trickSheets.values()) releaseSheet(sheet, keep);
  entry.trickSheets.clear();
  if (!entry.placement) return;
  removePlacement(entry.placement, keep);
  entry.placement = null;
  entry.sheetRetired = false;
  entry.lastDrawKey = null;
  entry.canvas.style.visibility = "";
}

function enterSheet(entry: MountedAdmiral, sheet: FrameSheet): void {
  const host = entry.canvas.parentElement;
  if (!host) {
    releaseSheet(sheet, true);
    return;
  }
  leaveSheet(entry);
  entry.placement = playSheet(host, sheet, startTime);
  entry.canvas.style.visibility = "hidden";
}

/** 만들고 있는 시트 한 장. 재주는 쉬는 바퀴가 올라간 뒤에 하나씩 만든다. */
let sheetWork: { readonly entry: MountedAdmiral; readonly builder: SheetBuilder; readonly trick: ActiveTrick | null } | null = null;

function dropSheetWork(): void {
  sheetWork?.builder.cancel();
  sheetWork = null;
}

/** 시트를 모두 놓는다. 캔버스에 남은 마지막 그림이 드러나고, 다시 보이는 첫 프레임에 지금 모습을 그린다. */
function releaseSheets(): void {
  dropSheetWork();
  for (const entry of mounted.values()) {
    if (entry.placement) resetEntryTrick(entry);
    leaveSheet(entry);
    entry.wantedSheet = null;
  }
  clearIdleSheets();
}

function drawSheetFrames(
  paramsAt: (frame: number) => DrawParams,
  frames: readonly number[],
  res: number,
  crop: SheetCrop,
  columns: number,
): DrawnFrames | null {
  const activeEngine = engine;
  const slot = activeEngine?.program;
  if (!activeEngine || slot?.status !== "ready") return null;
  const { gl } = activeEngine;
  fitAtlasSurface(activeEngine, columns * crop.width, Math.ceil(frames.length / columns) * crop.height, nowMs());
  gl.useProgram(slot.program);
  const surfaceHeight = activeEngine.surface.height;
  frames.forEach((frame, index) => {
    const x = (index % columns) * crop.width;
    const y = Math.floor(index / columns) * crop.height;
    const viewportX = x - crop.x;
    const viewportY = surfaceHeight - (y - crop.y) - res;
    gl.viewport(viewportX, viewportY, res, res);
    gl.scissor(x, surfaceHeight - y - crop.height, crop.width, crop.height);
    drawFrame(gl, slot, paramsAt(frame), -viewportX, MAX_GL_SIZE - res - viewportY);
  });
  return {
    source: () => activeEngine.bitmapSnapshot
      ? (activeEngine.surface as OffscreenCanvas).transferToImageBitmap()
      : (activeEngine.surface as HTMLCanvasElement),
    read: (width, height) => {
      const pixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, surfaceHeight - height, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return pixels;
    },
  };
}

function advanceSheetWork(activeEngine: SharedEngine): void {
  if (!sheetWork) return;
  const { entry, builder, trick } = sheetWork;
  if (!visible.has(entry) || entry.wantedSheet === null || !builder.key.startsWith(entry.wantedSheet)) {
    dropSheetWork();
    return;
  }
  const result = builder.step();
  if (!result) return;
  sheetWork = null;
  activeEngine.surface.width = ATLAS_GRANULE;
  activeEngine.surface.height = ATLAS_GRANULE;
  if (result === "failed") {
    // 재주를 담을 자리가 없으면 쉬는 바퀴도 두지 않는다. 재주마다 다시 그리면 줄어드는 것이 없다.
    entry.rejectedSheet = entry.wantedSheet;
    entry.sheetRetired = entry.placement !== null;
    return;
  }
  if (trick) entry.trickSheets.set(trick, result);
  else enterSheet(entry, result);
}

/** 쉬는 바퀴 위에 끼워 틀 재주 가운데 아직 없는 것을 찾거나 만들기 시작한다. */
function considerTrickSheets(entry: MountedAdmiral, params: DrawParams, res: number, fps: number): void {
  if (params.equipped) fps = Math.min(fps, 60);
  const base = entry.wantedSheet;
  if (base === null || sheetWork) return;
  for (const trick of ADMIRAL_IDLE_TRICKS) {
    if (entry.trickSheets.has(trick)) continue;
    const key = `${base}|${trick}`;
    const ready = takeIdleSheet(key);
    if (ready) {
      entry.trickSheets.set(trick, ready);
      continue;
    }
    const durationMs = ADMIRAL_TRICK_DURATION_MS[trick];
    const frames = Math.ceil((durationMs / 1000) * fps);
    const paramsAt = (frame: number): DrawParams => ({
      ...params,
      time: (frame / frames) * (durationMs / 1000),
      rig: computeLoopedAdmiralRig({
        state: "idle", prevState: "idle", transBlend: 1, attentionTone: "warn", timeSec: 0, frozen: false, trick, trickProgress: frame / frames,
      }),
    });
    sheetWork = {
      entry,
      trick,
      builder: buildSheet({
        key, res, frames, durationMs, surfaceMax: ATLAS_MAX_SIZE, maxBatch: params.equipped ? 2 : undefined,
        maxProbes: params.equipped ? 24 : undefined,
        draw: (indices, size, crop, columns) => drawSheetFrames(paramsAt, indices, size, crop, columns),
      }),
    };
    return;
  }
}

/** 같은 모습이 이어지는 제독의 시트를 찾거나 만들기 시작한다. */
function considerSheet(entry: MountedAdmiral, params: DrawParams, res: number, fps: number, now: number): number {
  if (params.equipped) fps = Math.min(fps, 60);
  const { state, attentionTone } = entry.spec;
  const key = [
    "admiral", params.equipped?.key ?? "", fps, res, state, attentionTone, params.hat, params.cape, params.mini, params.lightBg, params.fuzz, params.color.join(","),
  ].join("|");
  if (entry.wantedSheet !== key) {
    entry.wantedSheet = key;
    entry.settledSince = now;
  }
  // 재주를 담을 자리가 없어 내린 바퀴는 남아 있어도 다시 올리지 않는다. 올렸다 내리기를 되풀이한다.
  if (entry.rejectedSheet === key) return Number.POSITIVE_INFINITY;
  const ready = takeIdleSheet(key);
  if (ready) {
    enterSheet(entry, ready);
    return Number.POSITIVE_INFINITY;
  }
  const wait = entry.settledSince + SHEET_SETTLE_MS - now;
  if (wait > 0) return wait;
  if (sheetWork) return 0;
  const frames = Math.ceil(params.loop * fps);
  const paramsAt = (frame: number): DrawParams => {
    const timeSec = (frame / frames) * params.loop;
    return {
      ...params,
      time: timeSec,
      rig: computeLoopedAdmiralRig({ state, prevState: state, transBlend: 1, attentionTone, timeSec, frozen: false, trick: "none", trickProgress: 0 }),
    };
  };
  sheetWork = {
    entry,
    trick: null,
    builder: buildSheet({
      key, res, frames, durationMs: params.loop * 1000, surfaceMax: ATLAS_MAX_SIZE, maxBatch: params.equipped ? 2 : undefined,
      maxProbes: params.equipped ? 16 : undefined,
      draw: (indices, size, crop, columns) => drawSheetFrames(paramsAt, indices, size, crop, columns),
    }),
  };
  return 0;
}

/** 시트로 도는 제독의 재주를 제때 튼다. 다음에 살필 때까지 남은 시간을 돌려준다. */
function runSheetTricks(entry: MountedAdmiral, now: number, motion: AdmiralMotionMode): number {
  if (entry.spec.state !== "idle") return Number.POSITIVE_INFINITY;
  const running = entry.activeTrick;
  advanceIdleTrick(entry, now, false);
  if (entry.activeTrick !== running) {
    if (entry.interlude) detachPlacement(entry.interlude);
    entry.interlude = null;
    if (entry.activeTrick !== "none") {
      const sheet = entry.trickSheets.get(entry.activeTrick);
      if (!sheet || !entry.placement) {
        // 아직 만들지 못한 재주는 직접 그린다.
        entry.sheetRetired = true;
        return 0;
      }
      entry.interlude = playInterlude(entry.placement, sheet);
    }
    syncCanvasDom(entry, "webgl2", motion, now, false);
  }
  return entry.activeTrick === "none"
    ? Math.max(0, (entry.nextTrickAt ?? now) - now)
    : Math.max(0, entry.trickStartedAt + entry.trickDurationMs - now);
}

/**
 * WebGL2를 쓸 수 없는 환경(jsdom · 소프트웨어 GPU 비활성 등)을 위한 2D 캔버스 안전 폴백.
 * 5각 쿠션 별빛 요정 + 황금 왕관 + 상태별 표정·후광을 그대로 그린다.
 */
function renderFallback2D(
  entry: MountedAdmiral,
  res: number,
  rig: AdmiralAnimRig,
  motion: AdmiralMotionMode,
  now: number,
): void {
  const { canvas, spec } = entry;
  if (canvas.width !== res || canvas.height !== res) {
    canvas.width = res;
    canvas.height = res;
  }
  const ctx = get2DContextSafe(entry);
  if (ctx && typeof ctx.save === "function") {
    const cx = res * 0.5 + rig.offX * res * 0.25;
    const cy = res * 0.56 - rig.offY * res * 0.25;
    const rOuter = res * 0.31;
    const rInner = res * 0.19;

    ctx.clearRect(0, 0, res, res);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(rig.roll);
    ctx.scale(rig.scaleX, rig.scaleY);

    // 상태별 별빛 후광
    const haloColor = spec.state === "attention"
      ? (spec.attentionTone === "coral" ? "rgba(252, 87, 92, 0.42)" : "rgba(255, 178, 40, 0.42)")
      : spec.state === "working"
        ? "rgba(96, 224, 248, 0.36)"
        : spec.state === "complete"
          ? "rgba(86, 232, 144, 0.36)"
          : "rgba(255, 224, 102, 0.28)";
    ctx.beginPath();
    ctx.arc(0, -res * 0.04, rOuter * 1.24, 0, Math.PI * 2);
    ctx.fillStyle = haloColor;
    ctx.fill();

    // 4종 망토 폴백 실루엣 (starlight / hero / forest / aurora)
    if (spec.cape !== "none") {
      const capeFill = spec.cape === "hero"
        ? "#a81c29"
        : spec.cape === "forest"
          ? "#1c5e38"
          : spec.cape === "aurora"
            ? "#44b8e6"
            : "#1a2454";
      ctx.beginPath();
      ctx.moveTo(-rOuter * 0.56, rOuter * 0.02);
      ctx.lineTo(rOuter * 0.56, rOuter * 0.02);
      ctx.lineTo(rOuter * 0.84, rOuter * 0.84);
      ctx.lineTo(-rOuter * 0.84, rOuter * 0.84);
      ctx.closePath();
      ctx.fillStyle = capeFill;
      ctx.fill();
    }

    // 5각 둥근 마시멜로 별 본체
    const rgb = resolveAdmiralStarRgb(spec.tone);
    ctx.beginPath();
    for (let i = 0; i < 10; i += 1) {
      const a = -Math.PI * 0.5 + (i * Math.PI) / 5;
      const rad = i % 2 === 0 ? rOuter : rInner;
      const px = Math.cos(a) * rad;
      const py = Math.sin(a) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = `rgb(${Math.round(rgb[0] * 255)}, ${Math.round(rgb[1] * 255)}, ${Math.round(rgb[2] * 255)})`;
    ctx.fill();

    // 5종 모자 폴백 (admiral / crown / explorer / flower_crown / none)
    const hatY = -rOuter * 0.86 - rig.hatBounce * res * 0.22;
    if (spec.hat === "admiral") {
      // 흰 해군 제독모 + 남색 밴드 + 챙 + 금색 닻 포인트
      ctx.beginPath();
      ctx.ellipse(0, hatY - rOuter * 0.14, rOuter * 0.72, rOuter * 0.28, 0, 0, Math.PI * 2);
      ctx.fillStyle = "#f2f0e8";
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(0, hatY + rOuter * 0.08, rOuter * 0.54, rOuter * 0.16, 0, 0, Math.PI * 2);
      ctx.fillStyle = "#243054";
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(0, hatY + rOuter * 0.20, rOuter * 0.44, rOuter * 0.08, 0, 0, Math.PI * 2);
      ctx.fillStyle = "#1a1f33";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, hatY + rOuter * 0.06, Math.max(1.2, rOuter * 0.10), 0, Math.PI * 2);
      ctx.fillStyle = "#f5bd34";
      ctx.fill();
    } else if (spec.hat === "crown") {
      const cw = rOuter * 0.68;
      const ch = rOuter * 0.44;
      ctx.beginPath();
      ctx.moveTo(-cw, hatY + ch * 0.4);
      ctx.lineTo(-cw * 0.85, hatY - ch * 0.45);
      ctx.lineTo(-cw * 0.32, hatY + ch * 0.05);
      ctx.lineTo(0, hatY - ch * 0.65);
      ctx.lineTo(cw * 0.32, hatY + ch * 0.05);
      ctx.lineTo(cw * 0.85, hatY - ch * 0.45);
      ctx.lineTo(cw, hatY + ch * 0.4);
      ctx.closePath();
      ctx.fillStyle = "#f5bd34";
      ctx.fill();
    } else if (spec.hat === "explorer") {
      // 갈색 챙모자 + 금색 띠 + 흰 깃털
      ctx.beginPath();
      ctx.ellipse(0, hatY + rOuter * 0.12, rOuter * 0.90, rOuter * 0.15, 0, 0, Math.PI * 2);
      ctx.fillStyle = "#8a542b";
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(0, hatY - rOuter * 0.10, rOuter * 0.50, rOuter * 0.30, 0, 0, Math.PI * 2);
      ctx.fillStyle = "#8a542b";
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(0, hatY + rOuter * 0.04, rOuter * 0.52, rOuter * 0.08, 0, 0, Math.PI * 2);
      ctx.fillStyle = "#f5bd34";
      ctx.fill();
    } else if (spec.hat === "flower_crown") {
      // 초록 덩굴 + 파스텔 들꽃 점
      ctx.beginPath();
      ctx.ellipse(0, hatY + rOuter * 0.08, rOuter * 0.62, rOuter * 0.14, 0, 0, Math.PI * 2);
      ctx.fillStyle = "#488f45";
      ctx.fill();
      const flowerColors = ["#faadc9", "#fce885", "#9edbfa", "#ccb3fa"];
      const flowerXs = [-0.46, -0.16, 0.16, 0.46];
      for (let i = 0; i < flowerXs.length; i += 1) {
        ctx.beginPath();
        ctx.arc(flowerXs[i]! * rOuter, hatY + rOuter * 0.04, Math.max(1.4, rOuter * 0.13), 0, Math.PI * 2);
        ctx.fillStyle = flowerColors[i]!;
        ctx.fill();
      }
    } else {
      // 모자 없음: 부유 별빛 입자
      ctx.beginPath();
      ctx.arc(-rOuter * 0.34, hatY - rOuter * 0.12, Math.max(1.2, rOuter * 0.09), 0, Math.PI * 2);
      ctx.arc(rOuter * 0.30, hatY - rOuter * 0.20, Math.max(1.0, rOuter * 0.07), 0, Math.PI * 2);
      ctx.fillStyle = "#ffe66b";
      ctx.fill();
    }

    // 세로 타원 눈 (표정 반영)
    ctx.fillStyle = "#191726";
    const eyeSep = rOuter * 0.26;
    const eyeH = Math.max(1.5, rOuter * 0.20 * rig.eyeBlink);
    const eyeW = Math.max(1.2, rOuter * 0.09);
    ctx.beginPath();
    ctx.ellipse(-eyeSep, -rOuter * 0.04, eyeW, eyeH, 0, 0, Math.PI * 2);
    ctx.ellipse(eyeSep, -rOuter * 0.04, eyeW, eyeH, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
    renderStats.fallbackDraws += 1;
  }
  entry.renderedFrames += 1;
  syncCanvasDom(entry, "fallback", motion, now, true);
}

/** 시트가 초당 넘기는 장수. 직접 그릴 때와 같다. 창이 뒤로 가서 느려진 동안에도 앞에 있을 때의 장수로 만든다. */
function sheetFpsFor(entry: MountedAdmiral, motion: AdmiralMotionMode): number {
  const { period } = framePacingFor(entry, prefersLightMotion() ? motion : "active", false);
  return period > 0 ? 1000 / period : SHEET_FULL_FPS;
}

function framePacingFor(entry: MountedAdmiral, motion: AdmiralMotionMode, behind = isPacingStepped()): FramePacing {
  const activeMotion = entry.spec.state !== "idle" || entry.activeTrick !== "none" || entry.transProgress < 1;
  if (motion === "stepped" || behind) {
    return activeMotion ? STEPPED_ACTIVE_PACING : STEPPED_IDLE_PACING;
  }
  if (!activeMotion && entry.spec.size <= 44) return SMALL_IDLE_PACING;
  return EVERY_FRAME;
}

function clearWakeTimer(): void {
  if (timerId !== null) clearTimeout(timerId);
  timerId = null;
}

function stopLoop(): void {
  if (rafId !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(rafId);
  }
  rafId = null;
  wakeTarget = null;
  chainedFrom = null;
  clearWakeTimer();
}

function requestFrame(): void {
  if (rafId !== null) return;
  if (typeof requestAnimationFrame === "function") {
    rafId = requestAnimationFrame(tick);
  }
}

function chainFrame(frameTime: number): void {
  if (rafId !== null) return;
  requestFrame();
  if (rafId !== null) chainedFrom = frameTime;
}

function sleepFor(plain: NextDue, anchored: NextDue, frameTime: number): void {
  if (!Number.isFinite(plain.gate) && !Number.isFinite(anchored.gate)) return;
  const wallNow = Math.max(frameTime, nowMs());
  if (Number.isFinite(plain.gate) && frameTime + plain.gate - wallNow <= RAF_CHAIN_MS) {
    chainFrame(frameTime);
    return;
  }
  const anchoredChain = vsyncMs !== null
    ? anchored.gate <= vsyncMs
    : frameTime + anchored.gate - wallNow <= RAF_CHAIN_MS;
  if (Number.isFinite(anchored.gate) && anchoredChain) {
    chainFrame(frameTime);
    return;
  }
  const target = frameTime + Math.min(plain.target, anchored.target);
  clearWakeTimer();
  timerId = setTimeout(() => {
    timerId = null;
    renderStats.timerWakes += 1;
    wakeTarget = target;
    requestFrame();
  }, Math.max(0, target - WAKE_EARLY_MS - wallNow));
}

function tick(now: number): void {
  rafId = null;
  const woken = wakeTarget;
  wakeTarget = null;
  if (chainedFrom !== null) {
    const gap = now - chainedFrom;
    if (gap > 2 && gap < 50) vsyncMs = vsyncMs === null ? gap : Math.min(vsyncMs, gap);
    chainedFrom = null;
  }
  renderStats.frames += 1;
  renderEntries(visible, now, woken, false);
}

function renderEntriesNow(entries: readonly MountedAdmiral[]): void {
  const frameTime = typeof document !== "undefined" ? document.timeline?.currentTime : undefined;
  const now = typeof frameTime === "number" ? frameTime : nowMs();
  renderEntries(entries, now, null, true);
}

function renderEntries(
  entries: Iterable<MountedAdmiral>,
  now: number,
  woken: number | null,
  immediate: boolean,
): void {
  if (typeof document !== "undefined" && document.hidden) return;
  if (startTime === 0) startTime = now;

  const activeEngine = initEngine();
  const programSlot = activeEngine && activeEngine.gl.isContextLost?.() !== true
    ? ensureProgram(activeEngine)
    : null;
  const useFallback = !activeEngine || !programSlot || programSlot.status === "failed";
  const isLinking = programSlot?.status === "linking";

  const elapsedSec = (now - startTime) * 0.001;
  const workTimeSec = admiralWorkTime();
  const lightBg = isLightTheme();
  const fuzz = currentAvatarFuzz();
  const motion = currentMotionMode();
  const frozen = motion === "frozen";
  const jobs = new Map<string, DrawJob>();
  /** 쉬는 바퀴는 올라갔고 재주 시트가 남았을 수 있는 제독. */
  const sheeted: MountedAdmiral[] = [];
  const plain: NextDue = { gate: Number.POSITIVE_INFINITY, target: Number.POSITIVE_INFINITY };
  const anchored: NextDue = { gate: Number.POSITIVE_INFINITY, target: Number.POSITIVE_INFINITY };

  for (const entry of entries) {
    const { spec, canvas } = entry;
    if (activeEngine && !useFallback) syncProps(entry, activeEngine);
    const equipped = entry.props?.ready;
    entry.firstAttempt ??= now;
    // PageDeck and chat both use data-star-frames to retire the outgoing actor.
    if (!useFallback && ((spec.awaitingWardrobe && now - entry.firstAttempt < 350)
      || (entry.props && !equipped && now < entry.props.deadline))) {
      plain.gate = Math.min(plain.gate, LINK_POLL_MS);
      plain.target = Math.min(plain.target, LINK_POLL_MS);
      continue;
    }
    const res = portraitResolution(entry);
    const ink = canvas.parentElement;
    if (ink?.classList.contains("admiral-avatar-ink") && (equipped || ink.style.transform)) {
      const transform = equipped ? `scale(${PROP_EXTENT})` : "";
      if (ink.style.transform !== transform) ink.style.transform = transform;
    }

    if (isLinking) {
      syncCanvasDom(entry, "webgl2", motion, now, false);
      continue;
    }

    if (entry.placement && !entry.sheetRetired && !frozen && entry.placement.sheet.res === res) {
      const due = runSheetTricks(entry, now, motion);
      if (!entry.sheetRetired) {
        plain.gate = Math.min(plain.gate, due);
        plain.target = Math.min(plain.target, due);
        if (spec.state === "idle") sheeted.push(entry);
        continue;
      }
    }

    const trickProgress = advanceIdleTrick(entry, now, frozen);
    const rendererKind: AdmiralRendererKind = useFallback ? "fallback" : "webgl2";

    if (frozen) {
      entry.prevState = spec.state;
      entry.transProgress = 1;
      const staticKey = `${rendererKind}|${res}|${spec.state}|${spec.activity ?? ""}|${spec.attentionTone}|${spec.hat}|${spec.cape}|${spec.tone}|${lightBg ? 1 : 0}|${fuzz.toFixed(2)}`;
      if (entry.frozenKey === staticKey && canvas.width === res && canvas.height === res) {
        syncCanvasDom(entry, rendererKind, motion, now, false);
        continue;
      }
      entry.frozenKey = staticKey;
      entry.lastRenderedAt = now;
    } else {
      if (entry.transProgress < 1) {
        entry.transProgress = Math.min(1, Math.max(0, (now - entry.transStartedAt) / ADMIRAL_POSE_TRANSITION_MS));
        if (entry.transProgress >= 1) {
          entry.prevState = spec.state;
        }
      }

      const pacing = framePacingFor(entry, motion);
      const entryNow = pacing.anchored && woken !== null ? Math.max(now, woken) : now;
      const sinceLast = entryNow - entry.lastRenderedAt;
      const next = pacing.anchored ? anchored : plain;
      if (!immediate && pacing.gate > 0 && sinceLast < pacing.gate) {
        next.gate = Math.min(next.gate, pacing.gate - sinceLast + (entryNow - now));
        next.target = Math.min(next.target, pacing.period - sinceLast + (entryNow - now));
        syncCanvasDom(entry, rendererKind, motion, now, false);
        continue;
      }
      entry.lastRenderedAt = entryNow;
      entry.frozenKey = null;
      next.gate = Math.min(next.gate, pacing.gate + (entryNow - now));
      next.target = Math.min(next.target, pacing.period + (entryNow - now));

      if (spec.state === "idle" && entry.activeTrick === "none" && entry.nextTrickAt !== null) {
        const untilTrick = Math.max(0, entry.nextTrickAt - now);
        next.target = Math.min(next.target, untilTrick);
      }
    }

    const workSlot = spec.state === "working" ? admiralWorkSlot(workTimeSec) : null;
    if (workSlot !== null && entry.workSlot !== workSlot) entry.workActivity = spec.activity;
    entry.workSlot = workSlot;

    const rigInput: ComputeAdmiralRigInput = {
      state: spec.state,
      prevState: entry.prevState,
      transBlend: frozen ? 1 : entry.transProgress,
      activity: entry.workActivity,
      attentionTone: spec.attentionTone,
      timeSec: frozen ? 0 : elapsedSec,
      workTimeSec,
      frozen,
      trick: entry.activeTrick,
      trickProgress,
    };
    const rig = entry.ownMotion ? computeAdmiralRig(createEmptyAdmiralRig(), rigInput) : computeLoopedAdmiralRig(rigInput);

    if (useFallback) {
      renderFallback2D(entry, res, rig, motion, now);
      continue;
    }

    const params: DrawParams = {
      equipped,
      time: frozen ? 0 : elapsedSec,
      fuzz,
      state: ADMIRAL_STATE_CODE[spec.state],
      attentionTone: spec.attentionTone === "coral" ? 1 : 0,
      hat: ADMIRAL_HAT_CODE[spec.hat],
      cape: ADMIRAL_CAPE_CODE[spec.cape],
      mini: spec.size <= 24 ? 1 : 0,
      lightBg: lightBg ? 1 : 0,
      loop: entry.ownMotion ? 0 : admiralLoopSec(spec.state),
      color: resolveAdmiralStarRgb(spec.tone),
      rig,
    };

    const steady = !frozen && !immediate && entry.transProgress >= 1 && entry.activeTrick === "none" && spec.state !== "working";
    if (steady && entry.observed && !entry.ownMotion && canPlaySheet(canvas)) {
      const due = considerSheet(entry, params, res, sheetFpsFor(entry, motion), now);
      if (entry.placement && !entry.sheetRetired) {
        plain.gate = 0;
        plain.target = 0;
        continue;
      }
      plain.target = Math.min(plain.target, Math.max(0, due));
    }
    const key = drawKey(res, params);
    if (entry.lastDrawKey === key && canvas.width === res && canvas.height === res) {
      syncCanvasDom(entry, "webgl2", motion, now, false);
      continue;
    }
    entry.lastDrawKey = key;

    const existing = jobs.get(key);
    if (existing) existing.targets.push(entry);
    else jobs.set(key, { key, res, params, targets: [entry] });
  }

  if (isLinking) {
    plain.gate = Math.min(plain.gate, LINK_POLL_MS);
    plain.target = Math.min(plain.target, LINK_POLL_MS);
  }
  if (!useFallback && activeEngine && programSlot?.status === "ready" && jobs.size > 0) {
    renderJobs(activeEngine, programSlot, [...jobs.values()], motion, now);
  }

  if (!immediate && activeEngine && programSlot?.status === "ready") {
    for (const entry of sheeted) {
      const { spec } = entry;
      const trickFps = prefersLightMotion() ? 1000 / STEPPED_ACTIVE_PACING.period : SHEET_FULL_FPS;
      considerTrickSheets(entry, {
        equipped: entry.props?.ready,
        time: 0,
        fuzz,
        state: ADMIRAL_STATE_CODE[spec.state],
        attentionTone: 0,
        hat: ADMIRAL_HAT_CODE[spec.hat],
        cape: ADMIRAL_CAPE_CODE[spec.cape],
        mini: spec.size <= 24 ? 1 : 0,
        lightBg: lightBg ? 1 : 0,
        loop: admiralLoopSec(spec.state),
        color: resolveAdmiralStarRgb(spec.tone),
        rig: createEmptyAdmiralRig(),
      }, portraitResolution(entry), trickFps);
    }
    if (sheetWork) {
      advanceSheetWork(activeEngine);
      plain.gate = 0;
      plain.target = 0;
    }
  }

  if (!immediate) sleepFor(plain, anchored, now);
  else if (Number.isFinite(plain.gate) || Number.isFinite(anchored.gate)) scheduleLoop();
}

function scheduleLoop(): void {
  if (typeof document !== "undefined" && document.hidden) return;
  if (visible.size === 0 || rafId !== null) return;
  clearWakeTimer();
  requestFrame();
}

/**
 * 숨겨 둔 사전 생성 창에서 공용 WebGL2 컨텍스트·SDF 셰이더 프로그램·첫 GPU 파이프라인 상태를 1회 예열한다.
 * rAF 루프를 켜지 않고 끝내므로 유휴 CPU 비용이 없으며, 실패하거나 컨텍스트를 잃으면 첫 그리기 때 그대로 복구한다.
 */
export function prewarmAdmiral3D(): void {
  if (typeof window === "undefined" || typeof document === "undefined" || engineUnavailable) return;
  try {
    const activeEngine = initEngine();
    if (!activeEngine || activeEngine.gl.isContextLost?.() === true) return;
    if (prewarmedEngine === activeEngine) return;

    const finishWarmup = (slot: Extract<ProgramSlot, { status: "ready" }>): void => {
      if (engine !== activeEngine || activeEngine.gl.isContextLost?.() === true) return;
      prewarmedEngine = activeEngine;
      const { gl } = activeEngine;
      const res = ATLAS_GRANULE;
      if (activeEngine.surface.width < res || activeEngine.surface.height < res) {
        activeEngine.surface.width = Math.max(activeEngine.surface.width, res);
        activeEngine.surface.height = Math.max(activeEngine.surface.height, res);
      }
      gl.useProgram(slot.program);
      const vpY = activeEngine.surface.height - res;
      gl.viewport(0, vpY, res, res);
      gl.scissor(0, vpY, res, res);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const defaultParams: DrawParams = {
        time: 0,
        fuzz: currentAvatarFuzz(),
        state: ADMIRAL_STATE_CODE.idle,
        attentionTone: 0,
        hat: ADMIRAL_HAT_CODE.admiral,
        cape: ADMIRAL_CAPE_CODE.none,
        mini: 0,
        lightBg: isLightTheme() ? 1 : 0,
        loop: admiralLoopSec("idle"),
        color: resolveAdmiralStarRgb("amber"),
        rig: createEmptyAdmiralRig(),
      };
      applyUniforms(gl, slot.uniforms, defaultParams);
      gl.uniform2f(slot.uniforms.uFragOffset, 0, MAX_GL_SIZE - res - vpY);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.flush();
    };

    const slot = ensureProgram(activeEngine);
    if (slot?.status === "ready") {
      finishWarmup(slot);
      return;
    }
    if (slot?.status !== "linking") return;
    if (prewarmTimerId !== null) return;
    let remainingPolls = 125;
    const pollLink = (): void => {
      prewarmTimerId = null;
      if (engine !== activeEngine || activeEngine.gl.isContextLost?.() === true) return;
      if (visible.size > 0) return;
      const next = ensureProgram(activeEngine);
      if (next?.status === "ready") {
        finishWarmup(next);
        return;
      }
      if (next?.status === "linking" && --remainingPolls > 0) {
        prewarmTimerId = setTimeout(pollLink, LINK_POLL_MS);
      }
    };
    prewarmTimerId = setTimeout(pollLink, LINK_POLL_MS);
  } catch {
    // 예열 실패는 첫 가시 렌더 경로로 안전하게 폴백한다.
  }
}

/** 캔버스를 Admiral 3D 공용 렌더러에 등록하고 언마운트 정리 함수를 반환한다. */
export function mountAdmiral3DCanvas(canvas: HTMLCanvasElement, spec: Admiral3DSpec): () => void {
  ensureDocumentObservers();
  const inOwnDocument = typeof document !== "undefined" && (!canvas.ownerDocument || canvas.ownerDocument === document);
  const observed = intersectionObserver !== null && inOwnDocument;
  if (observed) {
    if (canvas.width !== 0) canvas.width = 0;
    if (canvas.height !== 0) canvas.height = 0;
  }

  const entry: MountedAdmiral = {
    canvas,
    observed,
    spec,
    lastRenderedAt: 0,
    frozenKey: null,
    lastDrawKey: null,
    ctx: undefined,
    prevState: spec.state,
    transProgress: 1,
    transStartedAt: 0,
    workActivity: null,
    workSlot: null,
    activeTrick: "none",
    lastTrick: null,
    trickStartedAt: 0,
    trickDurationMs: 0,
    nextTrickAt: null,
    trickCount: 0,
    renderedFrames: 0,
    lastFrameAttrAt: 0,
    domRenderer: null,
    domTrick: null,
    domTrickCount: -1,
    domMotion: null,
    domPhase: null,
    ownMotion: keepsOwnMotion(canvas),
    settledSince: 0,
    wantedSheet: null,
    rejectedSheet: null,
    placement: null,
    sheetRetired: false,
    trickSheets: new Map(),
    interlude: null,
  };

  mounted.set(canvas, entry);
  syncCanvasDom(entry, engineUnavailable ? "fallback" : "webgl2", currentMotionMode(), nowMs(), false);

  if (observed) {
    intersectionObserver?.observe(canvas);
  } else {
    intersecting.add(entry);
    if (!isCanvasHiddenByLayer(canvas)) visible.add(entry);
    if (typeof requestAnimationFrame === "function") {
      scheduleLoop();
    } else {
      // jsdom 등 rAF 미제공 환경에서도 초기 프레임을 즉시 안전 반영한다.
      renderEntriesNow([entry]);
    }
  }

  return () => {
    if (observed) intersectionObserver?.unobserve(canvas);
    mounted.delete(canvas);
    intersecting.delete(entry);
    visible.delete(entry);
    if (visible.size === 0) stopLoop();
    releaseCanvasBacking(entry);
    releaseProps(entry);
  };
}

/** 마운트된 Admiral 3D 캔버스의 상태·활동·모자·크기 사양을 갱신한다. */
export function updateAdmiral3DCanvas(canvas: HTMLCanvasElement, spec: Admiral3DSpec): void {
  const entry = mounted.get(canvas);
  if (!entry) return;
  const stateChanged = entry.spec.state !== spec.state;
  const motion = currentMotionMode();
  if (stateChanged) {
    if (motion === "frozen") {
      entry.prevState = spec.state;
      entry.transProgress = 1;
    } else {
      entry.prevState = entry.spec.state;
      entry.transProgress = 0;
      entry.transStartedAt = nowMs();
    }
    if (spec.state !== "idle") {
      resetEntryTrick(entry);
    }
  }
  if (entry.spec.outfit !== spec.outfit && JSON.stringify(entry.spec.outfit) !== JSON.stringify(spec.outfit)) {
    releaseProps(entry);
    const ds = canvas.closest?.<HTMLElement>("[data-admiral-avatar]")?.dataset;
    if (ds) delete ds.starFrames;
    entry.renderedFrames = 0;
  } else if (entry.props && spec.outfit) {
    entry.props.outfit = spec.outfit;
  }
  entry.spec = spec;
  entry.frozenKey = null;
  retireSheet(entry);
  syncCanvasDom(entry, entry.domRenderer ?? (engineUnavailable ? "fallback" : "webgl2"), motion, nowMs(), false);
  if (visible.has(entry)) {
    if (typeof requestAnimationFrame === "function") {
      scheduleLoop();
    } else {
      renderEntriesNow([entry]);
    }
  }
}
