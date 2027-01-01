import type { EffectiveCommodoreHat } from "@fleet-console/protocol/features/the-world/shared/world-state-contract";
import {
  DEFAULT_AVATAR_FUZZ,
  MAX_AVATAR_FUZZ,
  MIN_AVATAR_FUZZ,
  type MongleActivity,
  type MongleRole,
  type MongleShape,
  type MongleState,
  type QuakerMorph,
} from "@fleet-console/protocol/features/commodore/shared/avatars";
import type { IdentityTone } from "@fleet-console/protocol/features/commodore/shared/identity-tones";
import {
  MONGLE_ACTIVITY_CODE as ACTIVITY_CODE,
  MONGLE_ROLE_CODE as ROLE_CODE,
  MONGLE_SHAPE_CODE as SHAPE_CODE,
  MONGLE_STATE_CODE as STATE_CODE,
  PLUSH_VIVID_TONES,
  QUAKER_MORPH_CODE as QUAKER_CODE,
  QUAKER_PASTEL_TONES,
  type MongleRgb as Rgb,
  FLEET_PASTEL_TONES,
  MAX_GL_SIZE,
  PHASE_STEP,
  PITCH,
  POSE_TRANSITION_MS,
  YAW,
} from "../look/mongle-palette.js";
import { buildFragSrc, VERT_SRC } from "../look/mongle-glsl.js";
import { MONGLE_HAT_COVERED, resolveMongleHatCode } from "../look/hat-glsl.js";
import { MONGLE_PROP_LIFT, PROP_EXTENT } from "../look/surface-values.js";
import { computeMonglePortraitRig, type MonglePortraitRig } from "../motion/mongle-portrait-motion.js";
import type { PropBody } from "../props/prop-outfit.js";
import type { PortraitOutfit, PropPainter } from "./portrait-outfit.js";
import {
  buildSheet,
  canPlaySheet,
  changesOnlyPacing,
  clearIdleSheets,
  keepsOwnMotion,
  playSheet,
  prefersLightMotion,
  prefersSmoothMotion,
  releaseSheet,
  removePlacement,
  takeIdleSheet,
  type DrawnFrames,
  type FrameSheet,
  type SheetBuilder,
  type SheetCrop,
  type SheetFrame,
  type SheetPlacement,
  type SheetShadow,
} from "@fleet-console/ui/frame-sheet";
import { onHiddenRest } from "@fleet-console/ui/hidden-rest";
import {
  ATLAS_GRANULE,
  ATLAS_MAX_SIZE,
  EVERY_FRAME,
  LINK_POLL_MS,
  MIN_INTERSECTION,
  RAF_CHAIN_MS,
  SHEET_FULL_FPS,
  SMALL_IDLE_PACING,
  SMOOTH_60_FPS,
  SMOOTH_60_INTERVAL_MS,
  STEPPED_ACTIVE_PACING,
  STEPPED_IDLE_PACING,
  WAKE_EARLY_MS,
  advanceSmoothBeat,
  type FramePacing,
  type GlSurface,
  type NextDue,
  type ParallelShaderCompileExt,
} from "./render-budget.js";
import { mongleLoopSec, withLoopedRhythm } from "./mongle-loop.js";

/**
 * 3D 플러시 아바타 공용 WebGL2 렌더러.
 *
 * 일반 몽글(1–15)은 사령관에게 Plush Vivid, 지휘관·구성원에게 Fleet Pastel 팔레트를 역할에 따라 자동 적용하고
 * 미니멀 눈으로 그리며, 진급 퀘이커 사령관(토리·보리·도리)은 Fleet Pastel 팔레트 + 약모·휘장·견장·날개짓을
 * 하나의 공유 오프스크린 WebGL2 컨텍스트로 렌더링해 각 아바타 캔버스에 복사한다. 한 프레임에 그릴 모습은 아틀라스에
 * 모아 그리고(같은 모습은 한 번만) 묶음마다 스냅숏 한 번으로 나눠 붙이며, 그릴 것이 없으면 루프를 재운다.
 * 뷰포트 밖(IntersectionObserver)·숨은 탭·OS 감속 모션을 존중하고, 가벼운 모션(`data-state-motion="stepped"`, 비포커스
 * 감속 포함)에서는 그리기 예산을 나눈다 — 작업 중·사람 호출 아바타는 활동별 모션을 초당 30번, 살아 있는 자리의 나머지는
 * 숨쉬기를 초당 10번 안팎으로 그리고, 대화 기록 표식은 세운다. 목록에 아바타가 수십 개 서 있어도 GPU 비용을 낮게 유지한다.
 *
 * 같은 모습이 잠시 이어지면 한 바퀴를 프레임 시트(`frame-sheet.ts`)로 만들어 캔버스 위에 올리고 그리기를 멈춘다. 상태가 바뀌면
 * 바뀌는 동안만 다시 직접 그린다. 직접 그릴 때도 시트와 같은 바퀴로 움직여 바꿔 끼우는 순간이 이어진다.
 */

const CALLING_STATES: ReadonlySet<MongleState> = new Set(["awaiting", "decision", "review", "error"]);

const FRAG_SRC: Readonly<Record<ShaderVariant, () => string>> = {
  mongle: () => withLoopedRhythm(buildFragSrc(false)),
  quaker: () => withLoopedRhythm(buildFragSrc(true)),
  mongleDressed: () => withLoopedRhythm(buildFragSrc(false, true)),
  quakerDressed: () => withLoopedRhythm(buildFragSrc(true, true)),
};

/** 이만큼 같은 모습이면 시트를 만든다. 도구가 잇따라 바뀌는 동안 시트를 헛되이 만들지 않게 한다. */
const SHEET_SETTLE_MS = 1500;
/** 넓게 그린 그림을 얼굴의 크기와 자리에 맞춘다. */
const DRESSED_FRAME: SheetFrame = { extent: PROP_EXTENT, lift: Number(MONGLE_PROP_LIFT) / 2 };
const DRESSED_TRANSFORM = `translateY(${-DRESSED_FRAME.lift * 100}%) scale(${PROP_EXTENT})`;
const DRESS_IDLE_TIMEOUT_MS = 300;
/** 소품까지 그리는 시트는 한 장이 무겁다. 만드는 동안 화면이 끊기지 않게 조금씩 그리고, 장수도 줄인다. */
const DRESSED_SHEET = { maxFps: 60, maxBatch: 12, maxProbes: 24 } as const;

export interface Mongle3DSpec {
  readonly baseId: number;
  readonly shape: MongleShape;
  readonly tone: IdentityTone;
  readonly quaker: QuakerMorph | null;
  readonly role: MongleRole;
  readonly state: MongleState;
  readonly activity: MongleActivity | null;
  readonly hat?: EffectiveCommodoreHat | null | undefined;
  readonly outfit?: PortraitOutfit | undefined;
  readonly size: number;
  readonly tempo: number;
  readonly mini: boolean;
  readonly hideBadge: boolean;
  /**
   * 아바타가 선 자리. `live` 는 사이드바·머리 칩처럼 지금 상태를 보여 주는 자리, `transcript` 는 대화 기록 줄마다 반복되는
   * 발화자 표식이다. 대화 표식은 쉬는 동안 늘 정지하고, 가벼운 모션에서는 작업 중·호출이 아니면 정지한다.
   */
  readonly placement: MonglePlacement;
  /** 겹쳐 서는 작은 아바타의 그림자를 그림에 담는다. */
  readonly shadow?: boolean;
}

export type MonglePlacement = "live" | "transcript";

/** 그리기 예산 등급 — 계측 카운터가 등급별 복사 횟수를 센다. */
type BudgetTier = "active" | "idle" | "frozen";

type ShaderVariant = "mongle" | "quaker" | "mongleDressed" | "quakerDressed";

/** 한 몸에 맞춘 차림 한 벌. 같은 차림을 한 아바타가 모두 나눠 쓴다. */
interface Dress {
  readonly key: string;
  painter: PropPainter | null;
  status: "loading" | "ready" | "failed";
  users: number;
}

interface Uniforms {
  readonly uTime: WebGLUniformLocation | null;
  readonly uTempo: WebGLUniformLocation | null;
  readonly uPhase: WebGLUniformLocation | null;
  readonly uFuzz: WebGLUniformLocation | null;
  readonly uYaw: WebGLUniformLocation | null;
  readonly uPitch: WebGLUniformLocation | null;
  readonly uShape: WebGLUniformLocation | null;
  readonly uQuaker: WebGLUniformLocation | null;
  readonly uState: WebGLUniformLocation | null;
  readonly uActivity: WebGLUniformLocation | null;
  readonly uPrevState: WebGLUniformLocation | null;
  readonly uPrevActivity: WebGLUniformLocation | null;
  readonly uTransBlend: WebGLUniformLocation | null;
  readonly uRole: WebGLUniformLocation | null;
  readonly uHat: WebGLUniformLocation | null;
  readonly uMini: WebGLUniformLocation | null;
  readonly uStatic: WebGLUniformLocation | null;
  readonly uLightBg: WebGLUniformLocation | null;
  readonly uBaseCol: WebGLUniformLocation | null;
  readonly uFragOffset: WebGLUniformLocation | null;
  readonly uLoopZero: WebGLUniformLocation | null;
  readonly uLoop: WebGLUniformLocation | null;
  readonly uPrevLoop: WebGLUniformLocation | null;
  readonly uLoopMix: WebGLUniformLocation | null;
  readonly uRig: readonly (WebGLUniformLocation | null)[];
}

type ProgramSlot =
  | { readonly status: "linking"; readonly program: WebGLProgram; readonly vs: WebGLShader; readonly fs: WebGLShader }
  | { readonly status: "ready"; readonly program: WebGLProgram; readonly uniforms: Uniforms }
  | { readonly status: "failed" };

interface MountedAvatar {
  readonly canvas: HTMLCanvasElement;
  readonly observed: boolean;
  spec: Mongle3DSpec;
  hadZeroRect: boolean;
  lastRenderedAt: number;
  smoothBeatMs: number;
  frozenSpec: Mongle3DSpec | null;
  lastDrawKey: string | null;
  ctx: CanvasRenderingContext2D | null | undefined;
  tier: BudgetTier;
  prevState: MongleState;
  prevActivity: MongleActivity | null;
  transProgress: number;
  transStartedAt: number;
  /** 바퀴에 맞추지 않고 원래 박자로 그리는 자리. */
  readonly ownMotion: boolean;
  /** 지금 모습이 이어지기 시작한 때. 여기서 `SHEET_SETTLE_MS`가 지나면 시트를 만든다. */
  settledSince: number;
  placement: SheetPlacement | null;
  /** 지금 모습에 맞는 시트의 열쇠. 모습이 바뀌면 만들던 시트를 버린다. */
  wantedSheet: string | null;
  sheetRetired: boolean;
  /** 이 모습의 시트는 상한을 넘어 만들지 않기로 했다. */
  rejectedSheet: string | null;
  /** 지금 입고 그리는 차림. */
  dress: Dress | null;
  /** 불러오는 중인 다음 차림. 다 되면 갈아입고, 그동안은 지금 모습을 이어 그린다. */
  nextDress: Dress | null;
  dressedFor: { readonly outfit: PortraitOutfit | undefined; readonly body: PropBody; readonly engine: SharedEngine } | null;
}

interface SharedEngine {
  surface: GlSurface;
  gl: WebGL2RenderingContext;
  parallelCompile: ParallelShaderCompileExt | null;
  programs: Record<ShaderVariant, ProgramSlot | null>;
  activeProgram: WebGLProgram | null;
  readonly dresses: Map<string, Dress>;
  /** OffscreenCanvas 면 한 묶음을 `transferToImageBitmap()` 한 번으로 떠서 모든 아바타 캔버스에 나눠 붙인다. */
  bitmapSnapshot: boolean;
  /** 아틀라스가 필요한 크기보다 크게 남아 있기 시작한 시각 — 잠깐의 큰 묶음 뒤에 바로 줄였다 늘리는 재할당을 막는다. */
  oversizedSince: number | null;
}

/** 한 번 그린 모습 — 같은 모습(사양+시각+해상도)의 아바타는 이 결과 하나를 함께 복사한다. */
interface DrawJob {
  readonly key: string;
  readonly variant: ShaderVariant;
  readonly res: number;
  readonly params: DrawParams;
  readonly targets: MountedAvatar[];
}

interface DrawParams {
  readonly time: number;
  readonly tempo: number;
  readonly phase: number;
  readonly fuzz: number;
  readonly shape: number;
  readonly quaker: number;
  readonly state: number;
  readonly activity: number;
  readonly prevState: number;
  readonly prevActivity: number;
  readonly transBlend: number;
  readonly role: number;
  readonly hat: number;
  readonly mini: number;
  readonly frozen: number;
  readonly lightBg: number;
  readonly color: Rgb;
  readonly loop: number;
  readonly prevLoop: number;
  readonly rigInput: Pick<Mongle3DSpec, "state" | "activity"> & Pick<MountedAvatar, "prevState" | "prevActivity">;
  readonly dress: Dress | null;
}

export interface AtlasSlot {
  /** 입력 배열에서의 위치. */
  readonly index: number;
  /** 아틀라스 좌상단 기준 픽셀 좌표(2D 캔버스 좌표계). */
  readonly x: number;
  readonly y: number;
}

export interface AtlasBatch {
  readonly width: number;
  readonly height: number;
  readonly slots: readonly AtlasSlot[];
}

/** 개발용 계측 — 누적 횟수다. 두 시점의 차이를 경과 시간으로 나눠 초당 횟수를 낸다. */
export interface MongleRenderStats {
  /** rAF 콜백으로 렌더 루프가 깨어난 횟수. */
  frames: number;
  /** 잠든 루프를 다음 그릴 시각에 맞춰 타이머가 깨운 횟수(이어서 rAF 한 번을 요청한다). */
  timerWakes: number;
  /** 셰이더 호출(drawArrays) 횟수 — 같은 모습은 한 번만 센다. */
  draws: number;
  /** 같은 모습을 다시 그리지 않고 공유한 아바타 수. */
  sharedDraws: number;
  /** WebGL 아틀라스 스냅숏(묶음) 횟수 — OffscreenCanvas 에서는 transferToImageBitmap 횟수와 같다. */
  snapshots: number;
  /** 아바타 2D 캔버스로의 drawImage 횟수. */
  copies: number;
  /** copies 중 작업 중·사람 호출(running·awaiting·decision·review·error) 아바타 몫. */
  copiesActive: number;
  /** copies 중 그 밖에 움직이는(숨쉬는) 아바타 몫. */
  copiesIdle: number;
  /** copies 중 정지 자세를 (상태·테마가 바뀌어) 다시 그린 몫. */
  copiesFrozen: number;
  /** 다 만든 시트 수와 시트에 그린 프레임 수. */
  sheets: number;
  sheetFrames: number;
}

const ATLAS_SHRINK_AFTER_MS = 2000;
let engine: SharedEngine | null = null;
let engineUnavailable = false;
let rafId: number | null = null;
let timerId: ReturnType<typeof setTimeout> | null = null;
/** 타이머가 깨운 목표 시각(rAF 타임스탬프 기준). 그 타이머가 청한 프레임에서 한 번 쓰고 비운다. */
let wakeTarget: number | null = null;
/** rAF 를 바로 이어 청한 프레임의 타임스탬프 — 다음 프레임과의 간격으로 vsync 주기를 잰다. */
let chainedFrom: number | null = null;
/**
 * 지금까지 본 가장 짧은 연속 프레임 간격(= vsync 주기 추정). 모르면 null. 실제보다 길게 잡지 않으므로(최솟값) 이 안쪽에서 이어
 * 청한 rAF 는 늘 그릴 것이 있다. 주사율이 낮아지면 짧게 남은 값은 이어 가기를 줄일 뿐 헛걸음을 만들지 않는다.
 */
let vsyncMs: number | null = null;
let startTime = 0;
let fuzzSetting = DEFAULT_AVATAR_FUZZ;
let fuzzPreview: number | null = null;
let documentObserved = false;
let intersectionObserver: IntersectionObserver | null = null;
let osReducedMotion = false;
const mounted = new Map<HTMLCanvasElement, MountedAvatar>();
const intersecting = new Set<MountedAvatar>();
const visible = new Set<MountedAvatar>();
/** 스크롤 직후 IO가 교차를 확인하기 전에 한 번만 채운 캔버스. 반복 그리기에는 참여하지 않는다. */
const prefilled = new Set<MountedAvatar>();
let mountedVersion = 0;
let idleReleaseTimer: ReturnType<typeof setTimeout> | null = null;
let scrollerEntriesCache = new WeakMap<Element, { readonly version: number; readonly entries: readonly MountedAvatar[] }>();

/** 정지(frozen) 아바타 2D 스프라이트 소형 LRU 캐시 — 빠른 스크롤 점프 시 WebGL 재드로우·GPU 동기화 없이 즉시 복사한다. */
const FROZEN_SPRITE_CACHE_LIMIT = 64;
const frozenSprites = new Map<string, HTMLCanvasElement>();
const EMPTY_MOUNTED_ENTRIES: readonly MountedAvatar[] = [];
/** 불투명 상위 표면이 완전히 덮은 레이어(`data-avatar-occluded="true"`)나 투명해진 inert 레이어 아래에서는 그리지 않는다. */
export function isCanvasHiddenByLayer(canvas: HTMLCanvasElement): boolean {
  if (typeof document === "undefined" || (canvas.ownerDocument && canvas.ownerDocument !== document)) return false;
  if (canvas.closest?.('[data-avatar-occluded="true"]')) return true;
  let layer = canvas.closest?.("[inert]");
  while (layer) {
    if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
      if (window.getComputedStyle(layer).opacity === "0") return true;
    }
    layer = layer.parentElement?.closest("[inert]") ?? null;
  }
  return false;
}

function refreshVisibility(entries: Iterable<MountedAvatar>): void {
  const newlyVisible: MountedAvatar[] = [];
  const toRelease: MountedAvatar[] = [];
  for (const entry of entries) {
    if (intersecting.has(entry) && !isCanvasHiddenByLayer(entry.canvas)) {
      if (visible.has(entry)) continue;
      visible.add(entry);
      newlyVisible.push(entry);
    } else if (visible.delete(entry) || prefilled.has(entry)) {
      toRelease.push(entry);
    }
    prefilled.delete(entry);
  }
  for (const entry of toRelease) releaseCanvasBacking(entry);
  if (newlyVisible.length > 0) renderEntriesNow(newlyVisible);
  if (visible.size === 0) stopLoop();
}

function handleIntersectionEntries(entries: readonly IntersectionObserverEntry[]): void {
  const changed = new Set<MountedAvatar>();
  for (const item of entries) {
    const entry = mounted.get(item.target as HTMLCanvasElement);
    if (!entry?.observed) continue;
    if (item.isIntersecting && (item.intersectionRatio ?? 1) >= MIN_INTERSECTION) {
      if (entry.hadZeroRect) {
        entry.hadZeroRect = false;
        mountedVersion += 1;
      }
      intersecting.add(entry);
    } else {
      intersecting.delete(entry);
    }
    changed.add(entry);
  }
  refreshVisibility(changed);
}

function clearFrozenSprites(): void {
  for (const sprite of frozenSprites.values()) {
    sprite.width = 0;
    sprite.height = 0;
  }
  frozenSprites.clear();
}

function getFrozenSprite(key: string): HTMLCanvasElement | undefined {
  const hit = frozenSprites.get(key);
  if (!hit) return undefined;
  frozenSprites.delete(key);
  frozenSprites.set(key, hit);
  return hit;
}

function putFrozenSprite(key: string, source: CanvasImageSource, x: number, y: number, res: number): void {
  if (typeof document === "undefined" || typeof document.createElement !== "function") return;
  let sprite = frozenSprites.get(key);
  if (!sprite) {
    if (frozenSprites.size >= FROZEN_SPRITE_CACHE_LIMIT) {
      const oldestKey = frozenSprites.keys().next().value;
      if (oldestKey !== undefined) {
        const oldest = frozenSprites.get(oldestKey);
        if (oldest) {
          oldest.width = 0;
          oldest.height = 0;
        }
        frozenSprites.delete(oldestKey);
      }
    }
    sprite = document.createElement("canvas");
  } else {
    frozenSprites.delete(key);
  }
  if (sprite.width !== res || sprite.height !== res) {
    sprite.width = res;
    sprite.height = res;
  }
  const ctx = sprite.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, res, res);
  ctx.drawImage(source, x, y, res, res, 0, 0, res, res);
  frozenSprites.set(key, sprite);
}

function getScrollerEntries(scroller: Element): readonly MountedAvatar[] {
  const cached = scrollerEntriesCache.get(scroller);
  if (cached && cached.version === mountedVersion) return cached.entries;
  if (typeof scroller.querySelector === "function" && !scroller.querySelector(".mongle-avatar > canvas")) {
    scrollerEntriesCache.set(scroller, { version: mountedVersion, entries: EMPTY_MOUNTED_ENTRIES });
    return EMPTY_MOUNTED_ENTRIES;
  }
  const measured: { entry: MountedAvatar; top: number }[] = [];
  for (const entry of mounted.values()) {
    if (!entry.observed || !scroller.contains(entry.canvas)) continue;
    const rect = entry.canvas.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      entry.hadZeroRect = true;
      continue;
    }
    entry.hadZeroRect = false;
    measured.push({ entry, top: rect.top });
  }
  measured.sort((a, b) => a.top - b.top);
  const entries = measured.map((item) => item.entry);
  scrollerEntriesCache.set(scroller, { version: mountedVersion, entries });
  return entries;
}

const renderStats: MongleRenderStats = {
  frames: 0,
  timerWakes: 0,
  draws: 0,
  sharedDraws: 0,
  snapshots: 0,
  copies: 0,
  copiesActive: 0,
  copiesIdle: 0,
  copiesFrozen: 0,
  sheets: 0,
  sheetFrames: 0,
};
if (typeof globalThis !== "undefined") {
  (globalThis as { __fleetMongleRenderStats?: MongleRenderStats }).__fleetMongleRenderStats = renderStats;
}

/** 계측 값의 복사본. 실측은 `globalThis.__fleetMongleRenderStats` 를 두 번 읽어 차이를 낸다. */
export function readMongleRenderStats(): MongleRenderStats {
  return { ...renderStats };
}

function clampFuzz(value: number): number {
  return Math.max(MIN_AVATAR_FUZZ, Math.min(MAX_AVATAR_FUZZ, value));
}

export function currentAvatarFuzz(): number {
  return fuzzPreview ?? fuzzSetting;
}

/** 서버 설정의 솜결 값을 반영한다. */
export function setAvatarFuzzSetting(value: number): void {
  const next = clampFuzz(value);
  if (fuzzSetting === next) return;
  fuzzSetting = next;
  invalidateAllStatic();
}

/** 설정 슬라이더 드래그 중 즉각 미리보기 — 저장 완료 또는 닫힐 때 null 로 해제한다. */
export function setAvatarFuzzPreview(value: number | null): void {
  const next = value === null ? null : clampFuzz(value);
  if (fuzzPreview === next) return;
  fuzzPreview = next;
  invalidateAllStatic();
}

function invalidateAllStatic(keepSheets = false): void {
  clearFrozenSprites();
  if (!keepSheets) {
    clearIdleSheets();
    dropSheetWork();
  }
  for (const entry of mounted.values()) {
    entry.frozenSpec = null;
    if (keepSheets) continue;
    entry.rejectedSheet = null;
    retireSheet(entry);
  }
  scheduleLoop();
}

function isLightTheme(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.theme === "light";
}

function isSmoothMotion(): boolean {
  return typeof document !== "undefined" && document.documentElement?.dataset?.motionLevel === "smooth";
}

function isSteppedMotion(): boolean {
  if (typeof document === "undefined") return false;
  const ds = document.documentElement?.dataset;
  return ds?.stateMotion === "stepped" || ds?.avatarPacing === "stepped";
}

/** 작업 중이거나 사람을 부르는 아바타 — 가벼운 모션에서도 활동별 모션을 초당 30번 그린다. */
function isActiveSpec(spec: Mongle3DSpec): boolean {
  return spec.state === "running" || CALLING_STATES.has(spec.state);
}

function isMotionFrozenFor(spec: Mongle3DSpec, stepped: boolean, smooth: boolean): boolean {
  if (!smooth && osReducedMotion) return true;
  if (spec.state === "fresh") return true;
  if (spec.placement === "transcript" && (spec.state === "idle" || (stepped && !isActiveSpec(spec)))) return true;
  return false;
}

/** 움직이는 아바타의 그리기 박자. gate 0 이면 매 rAF 프레임 그린다. */
function framePacingFor(spec: Mongle3DSpec, stepped: boolean): FramePacing {
  if (stepped) return isActiveSpec(spec) ? STEPPED_ACTIVE_PACING : STEPPED_IDLE_PACING;
  return spec.state === "idle" && spec.size < 36 ? SMALL_IDLE_PACING : EVERY_FRAME;
}

function ensureDocumentObservers(): void {
  if (documentObserved || typeof window === "undefined" || typeof document === "undefined") return;
  documentObserved = true;

  if (typeof window.matchMedia === "function") {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    osReducedMotion = query.matches;
    query.addEventListener("change", (event) => {
      osReducedMotion = event.matches;
      invalidateAllStatic();
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) scheduleLoop();
  });
  onHiddenRest(releaseSheets);

  if (typeof MutationObserver !== "undefined") {
    const observer = new MutationObserver((records) => {
      invalidateAllStatic(changesOnlyPacing(records));
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-state-motion", "data-avatar-pacing", "data-light-motion", "data-motion-level"],
    });

    // 교차 영역이 그대로인 채 앞 패널이 열리고 닫힐 때도 복귀 첫 화면에 최신 사양을 반영한다.
    const layers = new MutationObserver(() => refreshVisibility(intersecting));
    layers.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ["inert", "data-avatar-occluded"] });
    const onOpacityChange = (event: TransitionEvent) => {
      if (event.propertyName === "opacity" && event.target instanceof Element && event.target.hasAttribute("inert")) {
        refreshVisibility(intersecting);
      }
    };
    document.addEventListener("transitionend", onOpacityChange, true);
    document.addEventListener("transitioncancel", onOpacityChange, true);
  }

  if (typeof IntersectionObserver !== "undefined") {
    // 뷰포트를 루트로 삼아 중첩 스크롤러 바깥의 클립도 반영한다. 가장자리만 닿았다가 면적이 생길 때도 알림을 받는다.
    intersectionObserver = new IntersectionObserver(handleIntersectionEntries, { threshold: MIN_INTERSECTION });

    const lowerBoundByBottom = (list: readonly MountedAvatar[], enterTop: number): { index: number; sawZeroRect: boolean } => {
      let lo = 0;
      let hi = list.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const r = list[mid]!.canvas.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) return { index: 0, sawZeroRect: true };
        if (r.bottom <= enterTop) lo = mid + 1;
        else hi = mid;
      }
      return { index: lo, sawZeroRect: false };
    };

    document.addEventListener(
      "scroll",
      (event) => {
        if (mounted.size === intersecting.size || document.hidden) return;
        const scroller = event.target instanceof Element ? event.target : document.scrollingElement;
        if (!scroller) return;
        let entries = getScrollerEntries(scroller);
        if (entries.length === 0) return;

        // 1. 순수 읽기 단계: 스크롤러 클립 사각형 + Y-정렬 이분 탐색으로 뷰포트 안쪽만 읽고 DOM 쓰기를 섞지 않는다.
        const sRect = scroller.getBoundingClientRect();
        const enterTop = Math.max(0, sRect.top);
        const enterBottom = Math.min(window.innerHeight, sRect.bottom);
        const enterLeft = Math.max(0, sRect.left);
        const enterRight = Math.min(window.innerWidth, sRect.right);
        if (enterTop >= enterBottom || enterLeft >= enterRight) return;

        let search = lowerBoundByBottom(entries, enterTop);
        if (search.sawZeroRect) {
          mountedVersion += 1;
          entries = getScrollerEntries(scroller);
          if (entries.length === 0) return;
          search = lowerBoundByBottom(entries, enterTop);
        }

        const newlyVisible: MountedAvatar[] = [];
        let pastBottomStreak = 0;
        for (let i = Math.max(0, search.index - 4); i < entries.length; i += 1) {
          const entry = entries[i]!;
          if (intersecting.has(entry) || prefilled.has(entry)) continue;
          const rect = entry.canvas.getBoundingClientRect();
          if (rect.width === 0 && rect.height === 0) continue;
          if (rect.top >= enterBottom) {
            pastBottomStreak += 1;
            if (pastBottomStreak >= 4) break;
            continue;
          }
          pastBottomStreak = 0;
          if (rect.bottom > enterTop && rect.right > enterLeft && rect.left < enterRight
            && !isCanvasHiddenByLayer(entry.canvas)) {
            prefilled.add(entry);
            newlyVisible.push(entry);
          }
        }

        // 2. 첫 페인트만 미리 채운다. 중첩 클립 등으로 실제 교차하지 않은 캔버스는 유휴 때 회수한다.
        if (newlyVisible.length > 0) renderEntriesNow(newlyVisible);
        if (prefilled.size === 0) return;
        if (idleReleaseTimer !== null) clearTimeout(idleReleaseTimer);
        idleReleaseTimer = setTimeout(() => {
          idleReleaseTimer = null;
          for (const entry of prefilled) releaseCanvasBacking(entry);
          prefilled.clear();
        }, 250);
      },
      { capture: true, passive: true },
    );
  }
}

function readUniforms(gl: WebGL2RenderingContext, program: WebGLProgram): Uniforms {
  return {
    uTime: gl.getUniformLocation(program, "uTime"),
    uTempo: gl.getUniformLocation(program, "uTempo"),
    uPhase: gl.getUniformLocation(program, "uPhase"),
    uFuzz: gl.getUniformLocation(program, "uFuzz"),
    uYaw: gl.getUniformLocation(program, "uYaw"),
    uPitch: gl.getUniformLocation(program, "uPitch"),
    uShape: gl.getUniformLocation(program, "uShape"),
    uQuaker: gl.getUniformLocation(program, "uQuaker"),
    uState: gl.getUniformLocation(program, "uState"),
    uActivity: gl.getUniformLocation(program, "uActivity"),
    uPrevState: gl.getUniformLocation(program, "uPrevState"),
    uPrevActivity: gl.getUniformLocation(program, "uPrevActivity"),
    uTransBlend: gl.getUniformLocation(program, "uTransBlend"),
    uRole: gl.getUniformLocation(program, "uRole"),
    uHat: gl.getUniformLocation(program, "uHat"),
    uMini: gl.getUniformLocation(program, "uMini"),
    uStatic: gl.getUniformLocation(program, "uStatic"),
    uLightBg: gl.getUniformLocation(program, "uLightBg"),
    uBaseCol: gl.getUniformLocation(program, "uBaseCol"),
    uFragOffset: gl.getUniformLocation(program, "uFragOffset"),
    uLoopZero: gl.getUniformLocation(program, "uLoopZero"),
    uLoop: gl.getUniformLocation(program, "uLoop"),
    uPrevLoop: gl.getUniformLocation(program, "uPrevLoop"),
    uLoopMix: gl.getUniformLocation(program, "uLoopMix"),
    uRig: [0, 1, 2, 3, 4].map((index) => gl.getUniformLocation(program, `uRig${index}`)),
  };
}

function finalizeProgramSlot(
  activeEngine: SharedEngine,
  variant: ShaderVariant,
  program: WebGLProgram,
  vs: WebGLShader,
  fs: WebGLShader,
): ProgramSlot | null {
  const { gl } = activeEngine;
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    if (gl.isContextLost?.() === true) {
      activeEngine.programs[variant] = null;
      return null;
    }
    const failed: ProgramSlot = { status: "failed" };
    activeEngine.programs[variant] = failed;
    return failed;
  }
  const ready: ProgramSlot = { status: "ready", program, uniforms: readUniforms(gl, program) };
  activeEngine.programs[variant] = ready;
  return ready;
}

/**
 * 변형별(일반 몽글 / 퀘이커) WebGL 프로그램을 필요 시점에 1회 생성한다.
 * `KHR_parallel_shader_compile` 지원 시 메인 스레드를 막지 않고 백그라운드 링크 완료를 폴링한다.
 */
function ensureProgram(activeEngine: SharedEngine, variant: ShaderVariant): ProgramSlot | null {
  const existing = activeEngine.programs[variant];
  const { gl, parallelCompile } = activeEngine;
  if (existing) {
    if (existing.status !== "linking") return existing;
    if (parallelCompile && gl.isContextLost?.() !== true) {
      if (!gl.getProgramParameter(existing.program, parallelCompile.COMPLETION_STATUS_KHR)) {
        return existing;
      }
    }
    return finalizeProgramSlot(activeEngine, variant, existing.program, existing.vs, existing.fs);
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
    activeEngine.programs[variant] = failed;
    return failed;
  }

  gl.shaderSource(vs, VERT_SRC);
  gl.compileShader(vs);
  gl.shaderSource(fs, FRAG_SRC[variant]());
  gl.compileShader(fs);
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);

  if (parallelCompile && gl.isContextLost?.() !== true) {
    if (!gl.getProgramParameter(program, parallelCompile.COMPLETION_STATUS_KHR)) {
      const linking: ProgramSlot = { status: "linking", program, vs, fs };
      activeEngine.programs[variant] = linking;
      return linking;
    }
  }

  return finalizeProgramSlot(activeEngine, variant, program, vs, fs);
}

const GL_ATTRIBUTES = {
  alpha: true,
  antialias: false,
  premultipliedAlpha: false,
  powerPreference: "low-power",
} as const;

/**
 * 공용 WebGL 표면. OffscreenCanvas 를 쓸 수 있으면 묶음마다 비트맵 한 장으로 넘겨받아(복사 없이 버퍼를 넘김)
 * 아바타 캔버스마다 WebGL 스냅숏을 다시 뜨지 않게 하고, 없으면 예전처럼 DOM 캔버스에서 바로 복사한다.
 */
function createSurface(): { surface: GlSurface; gl: WebGL2RenderingContext; bitmapSnapshot: boolean } | null {
  if (typeof OffscreenCanvas !== "undefined" && typeof OffscreenCanvas.prototype.transferToImageBitmap === "function") {
    const surface = new OffscreenCanvas(ATLAS_GRANULE, ATLAS_GRANULE);
    const gl = surface.getContext("webgl2", { ...GL_ATTRIBUTES, preserveDrawingBuffer: false }) as WebGL2RenderingContext | null;
    if (gl) return { surface, gl, bitmapSnapshot: true };
  }
  const surface = document.createElement("canvas");
  surface.width = ATLAS_GRANULE;
  surface.height = ATLAS_GRANULE;
  const gl = surface.getContext("webgl2", { ...GL_ATTRIBUTES, preserveDrawingBuffer: true });
  if (gl) return { surface, gl, bitmapSnapshot: false };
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

  const rawExt = gl.getExtension("KHR_parallel_shader_compile") as ParallelShaderCompileExt | null | undefined;
  const parallelCompile = rawExt && typeof rawExt.COMPLETION_STATUS_KHR === "number" ? rawExt : null;

  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.enable(gl.SCISSOR_TEST);
  gl.clearColor(0, 0, 0, 0);

  surface.addEventListener("webglcontextlost", (event: Event) => {
    event.preventDefault();
    engine = null;
    clearFrozenSprites();
    stopLoop();
  });
  surface.addEventListener("webglcontextrestored", () => {
    engine = null;
    engineUnavailable = false;
    invalidateAllStatic();
  });

  engine = {
    surface,
    gl,
    parallelCompile,
    programs: { mongle: null, quaker: null, mongleDressed: null, quakerDressed: null },
    activeProgram: null,
    dresses: new Map(),
    bitmapSnapshot,
    oversizedSince: null,
  };
  if (startTime === 0) startTime = typeof performance !== "undefined" ? performance.now() : Date.now();
  return engine;
}

function resolveCanvasResolution(size: number): number {
  const dpr = typeof window !== "undefined" ? Math.min(window.devicePixelRatio || 1, 2.5) : 1;
  const target = Math.ceil(Math.max(12, size) * dpr);
  if (size <= 24) return Math.min(Math.max(target, 56), 72);
  if (size <= 48) return Math.min(Math.max(target, 84), 128);
  return Math.min(Math.max(target, 144), MAX_GL_SIZE);
}

function entryResolution({ spec, dress }: MountedAvatar): number {
  const res = resolveCanvasResolution(spec.size);
  return dress ? Math.ceil(res * PROP_EXTENT) : res;
}

/** 그림 한 픽셀 칸이 화면 1px에 몇 개 들어가는가. */
function entryScale(entry: MountedAvatar, res: number): number {
  return res / (entry.spec.size * (entry.dress ? PROP_EXTENT : 1));
}

/** 소품을 읽고 셰이더를 엮는 일은 화면을 잠깐 막는다. 얼굴들이 첫 그림을 그린 뒤에 시작한다. */
function whenIdle(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === "function") requestIdleCallback(() => resolve(), { timeout: DRESS_IDLE_TIMEOUT_MS });
    else setTimeout(resolve, 50);
  });
}

function takeDress(activeEngine: SharedEngine, outfit: PortraitOutfit, body: PropBody): Dress {
  const key = `${body}|${outfit.key}`;
  const shared = activeEngine.dresses.get(key);
  if (shared) {
    shared.users += 1;
    return shared;
  }
  const dress: Dress = { key, painter: null, status: "loading", users: 1 };
  activeEngine.dresses.set(key, dress);
  whenIdle().then(() => outfit.paint(activeEngine.gl, body)).then((painter) => {
    // 소품을 그리면서 버퍼와 프로그램을 바꿨다.
    activeEngine.activeProgram = null;
    if (dress.users === 0) {
      painter.dispose();
      return;
    }
    dress.painter = painter;
    dress.status = "ready";
    scheduleLoop();
  }).catch(() => {
    // 소품을 읽지 못해도 기본 외형은 남긴다. 다음에 입을 때 다시 읽는다.
    dress.status = "failed";
    if (activeEngine.dresses.get(key) === dress) activeEngine.dresses.delete(key);
    scheduleLoop();
  });
  return dress;
}

function dropDress(activeEngine: SharedEngine, dress: Dress | null): void {
  if (!dress || --dress.users > 0) return;
  if (activeEngine.dresses.get(dress.key) === dress) activeEngine.dresses.delete(dress.key);
  if (activeEngine === engine) dress.painter?.dispose();
  dress.painter = null;
}

function undress(entry: MountedAvatar): void {
  if (!entry.dressedFor) return;
  dropDress(entry.dressedFor.engine, entry.dress);
  dropDress(entry.dressedFor.engine, entry.nextDress);
  entry.dress = null;
  entry.nextDress = null;
  entry.dressedFor = null;
}

/** 사양의 차림을 따라간다. 준비된 차림으로만 갈아입으므로 그 사이에 빈 순간이 없고, 처음 여는 자리는 맨몸부터 그린다. */
function syncDress(entry: MountedAvatar, activeEngine: SharedEngine): void {
  const { outfit, quaker, shape } = entry.spec;
  const body = quaker ? "quaker" : shape;
  const last = entry.dressedFor;
  if (last?.outfit !== outfit || last?.body !== body || last?.engine !== activeEngine) {
    if (!outfit && !last) return;
    if (last && last.engine !== activeEngine) undress(entry);
    const next = outfit ? takeDress(activeEngine, outfit, body) : null;
    dropDress(activeEngine, entry.nextDress);
    entry.nextDress = next;
    entry.dressedFor = { outfit, body, engine: activeEngine };
    if (!next) changeDress(entry, activeEngine, null);
  }
  if (!entry.nextDress || entry.nextDress.status === "loading") return;
  const next = entry.nextDress;
  entry.nextDress = null;
  if (next.status === "failed") dropDress(activeEngine, next);
  changeDress(entry, activeEngine, next.status === "failed" ? null : next);
}

function changeDress(entry: MountedAvatar, activeEngine: SharedEngine, dress: Dress | null): void {
  const old = entry.dress;
  entry.dress = dress;
  dropDress(activeEngine, old);
  if (old === dress) return;
  entry.frozenSpec = null;
  entry.lastDrawKey = null;
  entry.lastRenderedAt = 0;
  retireSheet(entry);
}

function resolveDrawParams(
  entry: MountedAvatar,
  frozen: boolean,
  time: number,
  lightBg: boolean,
  fuzz: number,
): DrawParams {
  const { spec } = entry;
  const stateCode = STATE_CODE[spec.state];
  const activityCode = spec.activity ? ACTIVITY_CODE[spec.activity] : 0;
  const transBlend = frozen ? 1 : entry.transProgress;
  return {
    time,
    tempo: spec.tempo,
    phase: spec.baseId * PHASE_STEP,
    fuzz,
    shape: spec.quaker ? 10 : SHAPE_CODE[spec.shape],
    quaker: spec.quaker ? QUAKER_CODE[spec.quaker] : 0,
    state: stateCode,
    activity: activityCode,
    prevState: transBlend >= 1 ? stateCode : STATE_CODE[entry.prevState],
    prevActivity: transBlend >= 1 ? activityCode : (entry.prevActivity ? ACTIVITY_CODE[entry.prevActivity] : 0),
    transBlend,
    role: spec.hideBadge && spec.role === "commodore" ? 2 : ROLE_CODE[spec.role],
    hat: entry.dress?.painter?.head ? MONGLE_HAT_COVERED : resolveMongleHatCode(spec.hat),
    mini: spec.mini ? 1 : 0,
    frozen: frozen ? 1 : 0,
    lightBg: lightBg ? 1 : 0,
    loop: entry.ownMotion ? 0 : mongleLoopSec(spec.state, spec.activity),
    prevLoop: entry.ownMotion ? 0 : transBlend >= 1 ? mongleLoopSec(spec.state, spec.activity) : mongleLoopSec(entry.prevState, entry.prevActivity),
    color: spec.quaker
      ? QUAKER_PASTEL_TONES[spec.quaker]
      : spec.role === "commodore"
        ? PLUSH_VIVID_TONES[spec.tone]
        : FLEET_PASTEL_TONES[spec.tone],
    rigInput: { state: spec.state, activity: spec.activity, prevState: entry.prevState, prevActivity: entry.prevActivity },
    dress: entry.dress,
  };
}

/** 셰이더에 넘기는 값 전부와 해상도로 만든 열쇠 — 같으면 픽셀이 같으므로 한 번만 그린다. */
function drawKey(res: number, p: DrawParams): string {
  return `${res}|${p.time}|${p.tempo}|${p.phase}|${p.fuzz}|${p.shape}|${p.quaker}|${p.state}|${p.activity}|${p.prevState}|${p.prevActivity}|${p.transBlend}|${p.role}|${p.hat}|${p.mini}|${p.frozen}|${p.lightBg}|${p.color.join(",")}|${p.dress?.key ?? ""}`;
}

function rigOf({ time, tempo, phase, loop, prevLoop, transBlend, frozen, quaker, mini, rigInput }: DrawParams): MonglePortraitRig {
  return computeMonglePortraitRig({
    ...rigInput, loop, prevLoop, transBlend, timeSec: poseTime(time, phase, tempo), frozen: frozen === 1, quaker: quaker > 0, mini: mini === 1,
  });
}

/** 셰이더의 `t`와 같다. */
function poseTime(time: number, phase: number, tempo: number): number {
  return (time + phase) / Math.max(tempo, 0.5);
}

/**
 * 이번 프레임에 그릴 해상도들을 아틀라스 묶음으로 배치한다(큰 것부터 선반 채우기). 한 묶음이 `maxSize` 를 넘으면
 * 다음 묶음으로 넘긴다. 각 묶음은 WebGL 스냅숏 한 번으로 아바타 캔버스들에 복사된다.
 */
export function planAtlasBatches(resolutions: readonly number[], maxSize: number = ATLAS_MAX_SIZE): AtlasBatch[] {
  const order = resolutions.map((_, index) => index).sort((a, b) => (resolutions[b] ?? 0) - (resolutions[a] ?? 0) || a - b);
  const batches: { width: number; height: number; slots: AtlasSlot[] }[] = [];
  let current: { width: number; height: number; slots: AtlasSlot[] } | null = null;
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  for (const index of order) {
    const res = Math.min(resolutions[index] ?? 0, maxSize);
    if (current && x + res > maxSize) {
      y += rowHeight;
      x = 0;
      rowHeight = 0;
    }
    if (!current || y + res > maxSize) {
      current = { width: 0, height: 0, slots: [] };
      batches.push(current);
      x = 0;
      y = 0;
      rowHeight = 0;
    }
    current.slots.push({ index, x, y });
    x += res;
    rowHeight = Math.max(rowHeight, res);
    current.width = Math.max(current.width, x);
    current.height = Math.max(current.height, y + rowHeight);
  }
  return batches;
}

function ceilToGranule(value: number): number {
  return Math.min(ATLAS_MAX_SIZE, Math.max(ATLAS_GRANULE, Math.ceil(value / ATLAS_GRANULE) * ATLAS_GRANULE));
}

/** 아틀라스 표면 크기를 맞춘다. 키우는 건 바로, 줄이는 건 넉넉한 상태가 잠시 이어진 뒤에만 한다. */
export function fitAtlasSurface(
  activeEngine: Pick<SharedEngine, "surface" | "oversizedSince">,
  width: number,
  height: number,
  now: number,
): void {
  const { surface } = activeEngine;
  const needW = ceilToGranule(width);
  const needH = ceilToGranule(height);
  if (surface.width < needW || surface.height < needH) {
    surface.width = Math.max(surface.width, needW);
    surface.height = Math.max(surface.height, needH);
    activeEngine.oversizedSince = null;
    return;
  }
  if (surface.width * surface.height > 4 * needW * needH) {
    if (activeEngine.oversizedSince === null) {
      activeEngine.oversizedSince = now;
    } else if (now - activeEngine.oversizedSince >= ATLAS_SHRINK_AFTER_MS) {
      surface.width = needW;
      surface.height = needH;
      activeEngine.oversizedSince = null;
    }
    return;
  }
  activeEngine.oversizedSince = null;
}

function applyUniforms(gl: WebGL2RenderingContext, uniforms: Uniforms, p: DrawParams, r: MonglePortraitRig): void {
  gl.uniform1f(uniforms.uTime, p.time);
  gl.uniform1f(uniforms.uTempo, p.tempo);
  gl.uniform1f(uniforms.uPhase, p.phase);
  gl.uniform1f(uniforms.uFuzz, p.fuzz);
  gl.uniform1f(uniforms.uYaw, YAW);
  gl.uniform1f(uniforms.uPitch, PITCH);
  gl.uniform1i(uniforms.uShape, p.shape);
  gl.uniform1i(uniforms.uQuaker, p.quaker);
  gl.uniform1i(uniforms.uState, p.state);
  gl.uniform1i(uniforms.uActivity, p.activity);
  gl.uniform1i(uniforms.uPrevState, p.prevState);
  gl.uniform1i(uniforms.uPrevActivity, p.prevActivity);
  gl.uniform1f(uniforms.uTransBlend, p.transBlend);
  gl.uniform1i(uniforms.uRole, p.role);
  gl.uniform1i(uniforms.uHat, p.hat);
  gl.uniform1i(uniforms.uMini, p.mini);
  gl.uniform1i(uniforms.uStatic, p.frozen);
  gl.uniform1i(uniforms.uLightBg, p.lightBg);
  gl.uniform3f(uniforms.uBaseCol, p.color[0], p.color[1], p.color[2]);
  gl.uniform1i(uniforms.uLoopZero, 0);
  gl.uniform1f(uniforms.uLoop, p.loop);
  gl.uniform1f(uniforms.uPrevLoop, p.prevLoop);
  gl.uniform1f(uniforms.uLoopMix, p.transBlend * p.transBlend * (3 - 2 * p.transBlend));
  gl.uniform4f(uniforms.uRig[0]!, r.offX, r.offY, r.offZ, r.roll);
  gl.uniform4f(uniforms.uRig[1]!, r.scaleX, r.scaleY, r.scaleZ, r.yawAdd);
  gl.uniform4f(uniforms.uRig[2]!, r.pitchAdd, r.eyeX, r.eyeY, r.eyeBlink);
  gl.uniform4f(uniforms.uRig[3]!, r.floorGlow, r.floorScale, r.floorShiftX, r.wingFlapL);
  gl.uniform4f(uniforms.uRig[4]!, r.wingFlapR, r.wingFwdL, r.wingFwdR, 0);
}

/** 뷰포트와 가위를 맞춘 자리에 한 프레임을 그린다. */
function drawFrame(activeEngine: SharedEngine, slot: Extract<ProgramSlot, { status: "ready" }>, params: DrawParams, offsetX: number, offsetY: number): void {
  const { gl } = activeEngine;
  const { dress } = params;
  if (activeEngine.activeProgram !== slot.program) {
    gl.useProgram(slot.program);
    activeEngine.activeProgram = slot.program;
  }
  if (dress) {
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
  }
  gl.clear(dress ? gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT : gl.COLOR_BUFFER_BIT);
  const rig = rigOf(params);
  applyUniforms(gl, slot.uniforms, params, rig);
  // 예전 단일 캔버스(좌하단 원점, 320px)에서와 똑같은 gl_FragCoord 로 털 지터를 계산해 픽셀을 그대로 둔다.
  gl.uniform2f(slot.uniforms.uFragOffset, offsetX, offsetY);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  if (!dress) return;
  if (dress.painter) {
    const { time, tempo, phase, loop, frozen } = params;
    // 소품이 푸는 자세는 고개 방향이 이 셰이더와 반대다.
    dress.painter.draw({ ...rig, pitchAdd: -rig.pitchAdd, hatBounce: 0 }, frozen ? 0 : poseTime(time, phase, tempo), loop);
    activeEngine.activeProgram = null;
  }
  gl.disable(gl.DEPTH_TEST);
}

function copyToTarget(entry: MountedAvatar, source: CanvasImageSource, x: number, y: number, res: number): void {
  const { canvas } = entry;
  if (canvas.width !== res || canvas.height !== res) {
    canvas.width = res;
    canvas.height = res;
  }
  const transform = entry.dress ? DRESSED_TRANSFORM : "";
  if (canvas.style && canvas.style.transform !== transform) canvas.style.transform = transform;
  if (entry.ctx === undefined) entry.ctx = canvas.getContext("2d");
  const ctx = entry.ctx;
  if (!ctx) return;
  ctx.clearRect(0, 0, res, res);
  const shadow = entry.spec.shadow ? miniShadow(entryScale(entry, res)) : null;
  if (shadow) {
    ctx.shadowColor = shadow.color;
    ctx.shadowOffsetY = shadow.offsetY;
    ctx.shadowBlur = shadow.sigma * 2;
  }
  ctx.drawImage(source, x, y, res, res, 0, 0, res, res);
  if (shadow) ctx.shadowColor = "transparent";
  // 새 모습을 그린 뒤에 시트를 걷어야 빈 순간이 없다.
  leaveSheet(entry, true);
  renderStats.copies += 1;
  if (entry.tier === "active") renderStats.copiesActive += 1;
  else if (entry.tier === "idle") renderStats.copiesIdle += 1;
  else renderStats.copiesFrozen += 1;
}

/** 이번 프레임의 모습들을 아틀라스에 모아 그린 뒤, 묶음마다 스냅숏 한 번으로 아바타 캔버스에 나눠 붙인다. */
function renderJobs(activeEngine: SharedEngine, jobs: readonly DrawJob[], now: number): void {
  const { gl } = activeEngine;
  for (const batch of planAtlasBatches(jobs.map((job) => job.res))) {
    fitAtlasSurface(activeEngine, batch.width, batch.height, now);
    const surfaceHeight = activeEngine.surface.height;
    for (const slot of batch.slots) {
      const job = jobs[slot.index];
      if (!job) continue;
      const programSlot = activeEngine.programs[job.variant];
      if (!programSlot || programSlot.status !== "ready") continue;
      const vpY = surfaceHeight - slot.y - job.res;
      gl.viewport(slot.x, vpY, job.res, job.res);
      gl.scissor(slot.x, vpY, job.res, job.res);
      drawFrame(activeEngine, programSlot, job.params, -slot.x, MAX_GL_SIZE - job.res - vpY);
      renderStats.draws += 1;
      renderStats.sharedDraws += job.targets.length - 1;
    }

    renderStats.snapshots += 1;
    if (activeEngine.bitmapSnapshot) {
      const bitmap = (activeEngine.surface as OffscreenCanvas).transferToImageBitmap();
      try {
        copyBatch(batch, jobs, bitmap);
      } finally {
        bitmap.close();
      }
    } else {
      copyBatch(batch, jobs, activeEngine.surface as HTMLCanvasElement);
    }
  }
}

function copyBatch(batch: AtlasBatch, jobs: readonly DrawJob[], source: CanvasImageSource): void {
  for (const slot of batch.slots) {
    const job = jobs[slot.index];
    if (!job) continue;
    if (job.params.frozen === 1) putFrozenSprite(job.key, source, slot.x, slot.y, job.res);
    for (const target of job.targets) copyToTarget(target, source, slot.x, slot.y, job.res);
  }
}

/** 셰이더 값 가운데 시각과 전이만 뺀 열쇠. 같으면 한 바퀴의 모든 프레임이 같다. */
function sheetKeyFor(res: number, fps: number, p: DrawParams): string {
  return `${fps}|${drawKey(res, { ...p, time: 0, prevState: p.state, prevActivity: p.activity, prevLoop: p.loop, transBlend: 1 })}`;
}

/** 겹쳐 서는 작은 아바타의 그림자. CSS `drop-shadow(0 1px 1.5px rgb(0 0 0 / 22%))`와 같다. */
function miniShadow(scale: number): SheetShadow {
  return { offsetY: scale, sigma: 1.5 * scale, color: "rgb(0 0 0 / 22%)" };
}

/** 시트가 초당 넘기는 장수. 직접 그릴 때와 같다. 창이 뒤로 가서 느려진 동안에도 앞에 있을 때의 장수로 만든다. */
function sheetFpsFor({ spec, dress }: MountedAvatar): number {
  if (prefersSmoothMotion()) return SMOOTH_60_FPS;
  const { period } = framePacingFor(spec, prefersLightMotion());
  const fps = period > 0 ? 1000 / period : SHEET_FULL_FPS;
  return dress ? Math.min(fps, DRESSED_SHEET.maxFps) : fps;
}

function enterSheet(entry: MountedAvatar, sheet: FrameSheet): void {
  const host = entry.canvas.parentElement;
  if (!host) {
    releaseSheet(sheet, true);
    return;
  }
  leaveSheet(entry, true);
  entry.placement = playSheet(host, sheet, startTime, entry.dress ? DRESSED_FRAME : undefined);
  entry.canvas.style.visibility = "hidden";
}

/** 지금 시트가 더는 맞지 않는다. 다음 그리기에서 새 모습을 캔버스에 그린 뒤 걷힌다. */
function retireSheet(entry: MountedAvatar): void {
  entry.wantedSheet = null;
  entry.sheetRetired = entry.placement !== null;
}

function leaveSheet(entry: MountedAvatar, keep: boolean): void {
  if (!entry.placement) return;
  removePlacement(entry.placement, keep);
  entry.placement = null;
  entry.sheetRetired = false;
  entry.lastDrawKey = null;
  entry.canvas.style.visibility = "";
}

/** 만들고 있는 시트 한 장. 여러 프레임에 나눠 그리고, 그동안 아바타는 지금처럼 직접 그린다. */
let sheetWork: { readonly entry: MountedAvatar; readonly builder: SheetBuilder } | null = null;

function dropSheetWork(): void {
  sheetWork?.builder.cancel();
  sheetWork = null;
}

/** 시트를 모두 놓는다. 캔버스에 남은 마지막 그림이 드러나고, 다시 보이는 첫 프레임에 지금 모습을 그린다. */
function releaseSheets(): void {
  dropSheetWork();
  for (const entry of mounted.values()) {
    leaveSheet(entry, false);
    entry.wantedSheet = null;
  }
  clearIdleSheets();
}

/** 한 바퀴 가운데 몇 프레임을 WebGL 표면에 그린다. */
function drawSheetFrames(
  variant: ShaderVariant,
  params: DrawParams,
  frameSec: number,
  frames: readonly number[],
  res: number,
  crop: SheetCrop,
  columns: number,
): DrawnFrames | null {
  const activeEngine = engine;
  const slot = activeEngine?.programs[variant];
  if (!activeEngine || slot?.status !== "ready") return null;
  const { gl } = activeEngine;
  fitAtlasSurface(activeEngine, columns * crop.width, Math.ceil(frames.length / columns) * crop.height, performance.now());
  const surfaceHeight = activeEngine.surface.height;
  frames.forEach((frame, index) => {
    const x = (index % columns) * crop.width;
    const y = Math.floor(index / columns) * crop.height;
    const viewportX = x - crop.x;
    const viewportY = surfaceHeight - (y - crop.y) - res;
    gl.viewport(viewportX, viewportY, res, res);
    gl.scissor(x, surfaceHeight - y - crop.height, crop.width, crop.height);
    drawFrame(activeEngine, slot, { ...params, time: frame * frameSec }, -viewportX, MAX_GL_SIZE - res - viewportY);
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

/** 시트를 조금 더 그린다. 다 그리면 아바타에 올린다. */
function advanceSheetWork(activeEngine: SharedEngine): void {
  if (!sheetWork) return;
  const { entry, builder } = sheetWork;
  if (!visible.has(entry) || entry.wantedSheet !== builder.key) {
    dropSheetWork();
    return;
  }
  const result = builder.step();
  if (!result) return;
  sheetWork = null;
  // 모두 시트로 돌면 루프가 잠들어 `fitAtlasSurface`가 줄일 기회가 없다. 다음에 필요하면 다시 커진다.
  activeEngine.surface.width = ATLAS_GRANULE;
  activeEngine.surface.height = ATLAS_GRANULE;
  if (result === "failed") {
    entry.rejectedSheet = builder.key;
    return;
  }
  renderStats.sheets += 1;
  renderStats.sheetFrames += result.frames;
  enterSheet(entry, result);
}

/** 같은 모습이 이어지는 아바타의 시트를 찾거나 만들기 시작한다. */
function considerSheet(entry: MountedAvatar, params: DrawParams, res: number, variant: ShaderVariant, now: number): number {
  const fps = sheetFpsFor(entry);
  const shadow = entry.spec.shadow ? miniShadow(entryScale(entry, res)) : null;
  const key = `${sheetKeyFor(res, fps, params)}${shadow ? `|shadow${shadow.sigma}` : ""}`;
  if (entry.wantedSheet !== key) {
    entry.wantedSheet = key;
    entry.settledSince = now;
  }
  const ready = takeIdleSheet(key);
  if (ready) {
    enterSheet(entry, ready);
    return Number.POSITIVE_INFINITY;
  }
  if (entry.rejectedSheet === key) return Number.POSITIVE_INFINITY;
  const wait = entry.settledSince + SHEET_SETTLE_MS - now;
  if (wait > 0) return wait;
  if (sheetWork) return 0;
  const periodSec = params.loop * params.tempo;
  const frames = Math.ceil(periodSec * fps);
  sheetWork = {
    entry,
    builder: buildSheet({
      key,
      res,
      frames,
      durationMs: periodSec * 1000,
      surfaceMax: ATLAS_MAX_SIZE,
      ...(params.dress ? { maxBatch: DRESSED_SHEET.maxBatch, maxProbes: DRESSED_SHEET.maxProbes } : {}),
      shadow,
      draw: (indices, size, crop, columns) => drawSheetFrames(variant, params, periodSec / frames, indices, size, crop, columns),
    }),
  };
  return 0;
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

/** 다음 프레임을 바로 이어 청한다. 그 프레임에서 두 타임스탬프의 간격으로 vsync 주기를 잰다. */
function chainFrame(frameTime: number): void {
  if (rafId !== null) return;
  requestFrame();
  if (rafId !== null) chainedFrom = frameTime;
}

/**
 * 다음 그릴 때까지 루프를 재운다. `plain` 은 부드러운 모드 박자(타임스탬프만 보는) 아바타, `anchored` 는 가벼운 모션 예산
 * 등급이다. Infinity 면 깨울 일이 생길 때(scheduleLoop)까지 잔다.
 *
 * 예산 등급은 다음 그릴 시각이 바로 다음 vsync 안쪽일 때만 rAF 를 잇고, 아니면 타이머로 잔다. 고정 여유(RAF_CHAIN_MS)로 이으면
 * 120Hz 에서는 그 사이 vsync 마다 그릴 것 없는 프레임이 끼어든다(30fps 묶음 둘이 16ms 떨어지면 묶음마다 한 번씩 헛걸음).
 */
function sleepFor(plain: NextDue, anchored: NextDue, frameTime: number): void {
  if (!Number.isFinite(plain.gate) && !Number.isFinite(anchored.gate)) return;
  // 남은 시간은 지금 시각으로 잰다 — 지난 vsync 타임스탬프로 불린 프레임에서는 타임스탬프 기준 거리가 실제보다 짧다.
  // rAF 타임스탬프와 performance.now() 는 같은 시계다.
  const wallNow = typeof performance !== "undefined" ? Math.max(frameTime, performance.now()) : frameTime;
  if (Number.isFinite(plain.gate) && frameTime + plain.gate - wallNow <= RAF_CHAIN_MS) {
    chainFrame(frameTime);
    return;
  }
  // 이어 청한 프레임의 타임스탬프는 frameTime 에서 vsync 한 칸 뒤다 — 그때 gate 를 넘으면 그 프레임은 반드시 그린다. vsync 주기를
  // 아직 모르면 예전 여유로 한 번 이어 주기를 잰다(처음 한 번은 헛걸음할 수 있다).
  const anchoredChain = vsyncMs !== null ? anchored.gate <= vsyncMs : frameTime + anchored.gate - wallNow <= RAF_CHAIN_MS;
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

/** 스크롤·패널 복귀는 박자만 건너뛴다. 같은 화면의 rAF와 셰이더 시각·전환 진행률을 공유한다. */
function renderEntriesNow(entries: readonly MountedAvatar[]): void {
  const frameTime = document.timeline?.currentTime;
  const now = typeof frameTime === "number" ? frameTime : typeof performance !== "undefined" ? performance.now() : Date.now();
  renderEntries(entries, now, null, true);
}

function rgbToCss(rgb: Rgb, shade = 1): string {
  const r = Math.max(0, Math.min(255, Math.round(rgb[0] * 255 * shade)));
  const g = Math.max(0, Math.min(255, Math.round(rgb[1] * 255 * shade)));
  const b = Math.max(0, Math.min(255, Math.round(rgb[2] * 255 * shade)));
  return `rgb(${r}, ${g}, ${b})`;
}

/** WebGL2를 사용할 수 없는 환경의 2D 캔버스 폴백 렌더러(일반 몽글·퀘이커·선물 모자 4종·벗김·산타모자). */
function drawFallback2DHat(
  ctx: CanvasRenderingContext2D,
  res: number,
  hat: EffectiveCommodoreHat | null | undefined,
  quaker: QuakerMorph | null,
): void {
  const cx = res * 0.5;
  const topY = res * 0.28;
  const u = res / 64;
  if (hat === "none") return;
  if (hat === "santa") {
    ctx.fillStyle = "#d6242c";
    ctx.beginPath();
    ctx.moveTo(cx - 13 * u, topY + 2 * u);
    ctx.quadraticCurveTo(cx + 2 * u, topY - 17 * u, cx + 16 * u, topY - 4 * u);
    ctx.lineTo(cx + 12 * u, topY + 2 * u);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#f7f8fc";
    ctx.beginPath();
    ctx.ellipse(cx, topY + 2 * u, 14 * u, 4.2 * u, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx + 16 * u, topY - 3 * u, 4 * u, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  if (hat === "admiral" || (hat == null && quaker !== null)) {
    ctx.fillStyle = "#f4f2ec";
    ctx.beginPath();
    ctx.ellipse(cx, topY - 4 * u, 16 * u, 7 * u, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#29334d";
    ctx.fillRect(cx - 12 * u, topY - 1 * u, 24 * u, 5 * u);
    ctx.fillStyle = "#1c2233";
    ctx.beginPath();
    ctx.ellipse(cx, topY + 4 * u, 13 * u, 2.8 * u, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#f2b842";
    ctx.beginPath();
    ctx.arc(cx, topY + 1.5 * u, 2.2 * u, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  if (hat === "crown") {
    ctx.fillStyle = "#f2b842";
    ctx.beginPath();
    ctx.moveTo(cx - 12 * u, topY + 3 * u);
    ctx.lineTo(cx - 13 * u, topY - 9 * u);
    ctx.lineTo(cx - 5 * u, topY - 3 * u);
    ctx.lineTo(cx, topY - 12 * u);
    ctx.lineTo(cx + 5 * u, topY - 3 * u);
    ctx.lineTo(cx + 13 * u, topY - 9 * u);
    ctx.lineTo(cx + 12 * u, topY + 3 * u);
    ctx.closePath();
    ctx.fill();
    return;
  }
  if (hat === "explorer") {
    ctx.fillStyle = "#734729";
    ctx.beginPath();
    ctx.ellipse(cx, topY + 2 * u, 20 * u, 4 * u, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(cx, topY - 4 * u, 11 * u, 8 * u, 0, Math.PI, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#f2b842";
    ctx.fillRect(cx - 11 * u, topY - 1 * u, 22 * u, 2.5 * u);
    return;
  }
  if (hat === "flower_crown") {
    ctx.strokeStyle = "#3c8542";
    ctx.lineWidth = Math.max(1.5, 2.5 * u);
    ctx.beginPath();
    ctx.ellipse(cx, topY + 1 * u, 13 * u, 3.8 * u, 0, 0, Math.PI * 2);
    ctx.stroke();
    const spots = [-10, -4, 3, 9];
    for (const dx of spots) {
      ctx.fillStyle = "#fac7dc";
      ctx.beginPath();
      ctx.arc(cx + dx * u, topY + 1 * u, 3.2 * u, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#f2b842";
      ctx.beginPath();
      ctx.arc(cx + dx * u, topY + 1 * u, 1.3 * u, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function renderEntries2DFallback(entries: Iterable<MountedAvatar>, lightBg: boolean, fuzz: number): void {
  for (const entry of entries) {
    const { spec, canvas } = entry;
    const res = resolveCanvasResolution(spec.size);
    const params = resolveDrawParams(entry, true, 0, lightBg, fuzz);
    const key = `2d|${drawKey(res, params)}`;
    if (entry.lastDrawKey === key && canvas.width === res && canvas.height === res) continue;
    entry.lastDrawKey = key;
    if (canvas.width !== res || canvas.height !== res) {
      canvas.width = res;
      canvas.height = res;
    }
    if (entry.ctx === undefined) entry.ctx = canvas.getContext("2d");
    const ctx = entry.ctx;
    if (!ctx) continue;
    ctx.clearRect(0, 0, res, res);
    const cx = res * 0.5;
    const cy = res * 0.56;
    const r = res * 0.30;
    ctx.fillStyle = rgbToCss(params.color);
    ctx.beginPath();
    ctx.ellipse(cx, cy, r, r * 0.92, 0, 0, Math.PI * 2);
    ctx.fill();
    // 눈
    ctx.fillStyle = spec.quaker === "bori" ? "#c24d57" : "#1a1824";
    const eyeY = cy - r * 0.08;
    const eyeSep = r * 0.34;
    const eyeR = Math.max(1.2, r * 0.14);
    ctx.beginPath();
    ctx.arc(cx - eyeSep, eyeY, eyeR, 0, Math.PI * 2);
    ctx.arc(cx + eyeSep, eyeY, eyeR, 0, Math.PI * 2);
    ctx.fill();
    drawFallback2DHat(ctx, res, spec.hat, spec.quaker);
    renderStats.copies += 1;
    renderStats.copiesFrozen += 1;
  }
}

function renderEntries(entries: Iterable<MountedAvatar>, now: number, woken: number | null, immediate: boolean): void {
  if (typeof document !== "undefined" && document.hidden) return;
  const lightBg = isLightTheme();
  const fuzz = currentAvatarFuzz();
  const activeEngine = initEngine();
  if (!activeEngine) {
    if (engineUnavailable) renderEntries2DFallback(entries, lightBg, fuzz);
    return;
  }
  if (activeEngine.gl.isContextLost?.() === true) return;

  const elapsedSec = (now - startTime) * 0.001;
  const smooth = isSmoothMotion();
  const stepped = !smooth && isSteppedMotion();
  const jobs = new Map<string, DrawJob>();
  const plain: NextDue = { gate: Number.POSITIVE_INFINITY, target: Number.POSITIVE_INFINITY };
  const anchored: NextDue = { gate: Number.POSITIVE_INFINITY, target: Number.POSITIVE_INFINITY };
  let hasLinking = false;

  for (const entry of entries) {
    const { spec, canvas } = entry;
    const frozen = isMotionFrozenFor(spec, stepped, smooth);
    syncDress(entry, activeEngine);
    const res = entryResolution(entry);
    if (entry.placement && !entry.sheetRetired && !frozen && entry.placement.sheet.res === res) continue;
    if (frozen && entry.frozenSpec === spec && canvas.width === res && canvas.height === res) continue;

    const variant: ShaderVariant = entry.dress ? (spec.quaker ? "quakerDressed" : "mongleDressed") : spec.quaker ? "quaker" : "mongle";
    const programSlot = ensureProgram(activeEngine, variant);
    if (programSlot?.status === "failed" && entry.dress) {
      // 소품을 그릴 수 없는 기기에서는 맨몸으로 돌아간다.
      changeDress(entry, activeEngine, null);
      plain.gate = 0;
      plain.target = 0;
      continue;
    }
    if (!programSlot || programSlot.status === "failed") continue;
    if (programSlot.status === "linking") {
      hasLinking = true;
      continue;
    }

    if (frozen) {
      entry.prevState = spec.state;
      entry.prevActivity = spec.activity;
      entry.transProgress = 1;
      entry.frozenSpec = spec;
      entry.lastRenderedAt = now;
    } else {
      if (entry.transProgress < 1) {
        entry.transProgress = Math.min(1, Math.max(0, (now - entry.transStartedAt) / POSE_TRANSITION_MS));
        if (entry.transProgress >= 1) {
          entry.prevState = spec.state;
          entry.prevActivity = spec.activity;
        }
      }

      if (smooth) {
        if (!immediate) {
          const beat = advanceSmoothBeat(entry.smoothBeatMs, now);
          if (!beat.draw) {
            plain.gate = Math.min(plain.gate, beat.waitMs);
            plain.target = Math.min(plain.target, beat.waitMs);
            continue;
          }
          entry.smoothBeatMs = beat.nextBeatMs;
        } else {
          entry.smoothBeatMs = now + SMOOTH_60_INTERVAL_MS;
        }
        entry.lastRenderedAt = now;
        entry.frozenSpec = null;
        plain.gate = 0;
        plain.target = 0;
      } else {
        entry.smoothBeatMs = 0;
        const pacing = !stepped && entry.transProgress < 1 ? EVERY_FRAME : framePacingFor(spec, stepped);
        // 타이머가 깨운 프레임은 목표 시각에 닿은 것으로 본다(지난 vsync 타임스탬프로 불려도 헛걸음하지 않게).
        const entryNow = pacing.anchored && woken !== null ? Math.max(now, woken) : now;
        const sinceLast = entryNow - entry.lastRenderedAt;
        const next = pacing.anchored ? anchored : plain;
        if (!immediate && pacing.gate > 0 && sinceLast < pacing.gate) {
          next.gate = Math.min(next.gate, pacing.gate - sinceLast + (entryNow - now));
          next.target = Math.min(next.target, pacing.period - sinceLast + (entryNow - now));
          continue;
        }
        entry.lastRenderedAt = entryNow;
        entry.frozenSpec = null;
        next.gate = Math.min(next.gate, pacing.gate + (entryNow - now));
        next.target = Math.min(next.target, pacing.period + (entryNow - now));
      }
    }

    // 같은 프레임의 스크롤 선행 그리기·교차 알림·rAF가 겹쳐도 같은 캔버스에는 한 번만 복사한다.
    const params = resolveDrawParams(entry, frozen, frozen ? 0 : elapsedSec, lightBg, fuzz);
    if (!frozen && !immediate && entry.transProgress >= 1 && params.loop > 0 && entry.observed && canPlaySheet(canvas)) {
      const due = considerSheet(entry, params, res, variant, now);
      if (entry.placement && !entry.sheetRetired) continue;
      plain.target = Math.min(plain.target, Math.max(0, due));
    }
    const key = drawKey(res, params);
    if (entry.lastDrawKey === key && canvas.width === res && canvas.height === res) continue;
    entry.lastDrawKey = key;
    entry.tier = frozen ? "frozen" : isActiveSpec(spec) ? "active" : "idle";
    const cached = frozen ? getFrozenSprite(key) : undefined;
    if (cached) {
      copyToTarget(entry, cached, 0, 0, res);
      continue;
    }
    const job = jobs.get(key);
    if (job) job.targets.push(entry);
    else jobs.set(key, { key, variant, res, params, targets: [entry] });
  }

  if (hasLinking) {
    plain.gate = Math.min(plain.gate, LINK_POLL_MS);
    plain.target = Math.min(plain.target, LINK_POLL_MS);
  }
  if (jobs.size > 0) renderJobs(activeEngine, [...jobs.values()], now);
  if (!immediate && sheetWork) {
    advanceSheetWork(activeEngine);
    plain.gate = 0;
    plain.target = 0;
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

function releaseCanvasBacking(entry: MountedAvatar): void {
  leaveSheet(entry, true);
  entry.wantedSheet = null;
  entry.ctx = undefined;
  entry.frozenSpec = null;
  entry.lastDrawKey = null;
  if (entry.canvas.width !== 0) entry.canvas.width = 0;
  if (entry.canvas.height !== 0) entry.canvas.height = 0;
}

/** 캔버스를 공용 3D 플러시 렌더러에 등록하거나 사양을 갱신한다. */
export function mountMongle3DCanvas(canvas: HTMLCanvasElement, spec: Mongle3DSpec): () => void {
  ensureDocumentObservers();
  // Desktop PopupPortal처럼 별도 문서(ownerDocument !== document)에 붙은 캔버스는 주 문서의
  // IntersectionObserver가 가시성을 알리지 못하므로 지연하지 않고 바로 그린다.
  const inOwnDocument = typeof document !== "undefined" && (!canvas.ownerDocument || canvas.ownerDocument === document);
  const observed = intersectionObserver !== null && inOwnDocument;
  if (observed) {
    if (canvas.width !== 0) canvas.width = 0;
    if (canvas.height !== 0) canvas.height = 0;
  }
  const entry: MountedAvatar = {
    canvas,
    observed,
    spec,
    hadZeroRect: false,
    lastRenderedAt: 0,
    smoothBeatMs: 0,
    frozenSpec: null,
    lastDrawKey: null,
    ctx: undefined,
    tier: "idle",
    prevState: spec.state,
    prevActivity: spec.activity,
    transProgress: 1,
    transStartedAt: 0,
    ownMotion: keepsOwnMotion(canvas),
    settledSince: 0,
    placement: null,
    wantedSheet: null,
    sheetRetired: false,
    rejectedSheet: null,
    dress: null,
    nextDress: null,
    dressedFor: null,
  };
  mounted.set(canvas, entry);
  mountedVersion += 1;
  if (observed) intersectionObserver?.observe(canvas);
  else {
    intersecting.add(entry);
    if (!isCanvasHiddenByLayer(canvas)) visible.add(entry);
    scheduleLoop();
  }
  return () => {
    if (observed) intersectionObserver?.unobserve(canvas);
    mounted.delete(canvas);
    intersecting.delete(entry);
    visible.delete(entry);
    prefilled.delete(entry);
    if (visible.size === 0) stopLoop();
    mountedVersion += 1;
    // 이전 스크롤 캐시에 분리된 MountedAvatar/HTMLCanvasElement 참조가 남지 않도록 즉시 교체한다.
    scrollerEntriesCache = new WeakMap();
    releaseCanvasBacking(entry);
    undress(entry);
    if (mounted.size === 0) {
      if (idleReleaseTimer !== null) {
        clearTimeout(idleReleaseTimer);
        idleReleaseTimer = null;
      }
      clearFrozenSprites();
    }
  };
}

export function updateMongle3DCanvas(canvas: HTMLCanvasElement, spec: Mongle3DSpec): void {
  const entry = mounted.get(canvas);
  if (!entry) return;
  const poseChanged = entry.spec.state !== spec.state || entry.spec.activity !== spec.activity;
  if (poseChanged) {
    const smooth = isSmoothMotion();
    if (isMotionFrozenFor(spec, !smooth && isSteppedMotion(), smooth)) {
      entry.prevState = spec.state;
      entry.prevActivity = spec.activity;
      entry.transProgress = 1;
    } else {
      entry.prevState = entry.spec.state;
      entry.prevActivity = entry.spec.activity;
      entry.transProgress = 0;
      entry.transStartedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
    }
  }
  entry.spec = spec;
  // 시트를 걸어 둔 채로 다시 그리기 시작한다. 새 모습이 캔버스에 그려지면 그때 걷는다.
  retireSheet(entry);
  if (visible.has(entry)) scheduleLoop();
}
