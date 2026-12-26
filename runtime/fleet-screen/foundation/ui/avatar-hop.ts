/**
 * 아바타 포물선 이동(입장·퇴장·되돌리기)의 공용 컨트롤러.
 *
 * 작전 입안 갑판, 더 월드, 제독 채팅이 같은 궤적과 속도로 아바타 하나를 옮기기 위해 React 없이 DOM 요소에 직접 건다.
 * `(x, y)`는 호스트가 고른 단일 좌표계에서 아바타 발 중앙의 좌표이고, `size`는 화면 크기(px)다.
 * 현재 걸린 이동량(`offset`)만 기억하고 매번 `base() + offset`으로 보이는 자리를 계산하므로,
 * 도착한 뒤 `base`가 바뀌어도(갑판 이동·폭 변경·창 크기 변경) 옛 자리로 튀지 않는다.
 */

export const AVATAR_HOP_MIN_MS = 340;
export const AVATAR_HOP_MAX_MS = 620;
export const AVATAR_HOP_FOLD_MS = 340;
export const AVATAR_HOP_ARC_MIN_PX = 26;
export const AVATAR_HOP_ARC_MAX_PX = 70;
export const AVATAR_HOP_ARC_RATIO = 0.12;
export const AVATAR_HOP_MS_PER_PX = 0.5;

const DEFAULT_ORIGIN = "50% 100%";
const DEFAULT_SNAP_DISTANCE_PX = 4;
const DEFAULT_SNAP_SIZE_PX = 1;
const SCALE_EPSILON = 0.001;

/** 아바타가 놓일 한 자리. `x, y`는 발 중앙 좌표, `size`는 화면 크기(px). */
export interface AvatarHopSpot {
  readonly x: number;
  readonly y: number;
  readonly size: number;
}

/** 고정 자리 또는 매 프레임 다시 읽는 함수. `null`이면 도착 자리를 알 때까지 출발 자리에서 기다린다. */
export type AvatarHopTarget = AvatarHopSpot | (() => AvatarHopSpot | null);

/** 이동이 끝난 이유. `arrived`만 실제 도착이고, 교체·중단은 `cancelled`, 화면 사라짐은 `disposed`다. */
export type AvatarHopOutcome = "arrived" | "cancelled" | "disposed";

/** 처음 `start`의 출발은 `"from"`, 도착은 `"to"`이며 여러 번 `reverse()`해도 기준이 유지된다. */
export type AvatarHopSide = "to" | "from";

export interface AvatarHopResult {
  readonly outcome: AvatarHopOutcome;
  /** 도착한(또는 향하던) 쪽. */
  readonly at: AvatarHopSide;
  /** 끝난 순간 그려진 자리. 아직 자리를 알지 못해 기다리다 끝났으면 `null`. */
  readonly spot: AvatarHopSpot | null;
}

export type AvatarHopKind = "hop" | "fold";
export type AvatarHopRest = "auto" | "hold" | "clear";

export interface AvatarHopOptions {
  /** 요소가 `transform: none`일 때 발 중앙 좌표와 크기. 크기 변화는 `origin`(기본 발 중앙) 기준이다. */
  readonly base: AvatarHopSpot | (() => AvatarHopSpot);
  /** 크기 변화의 기준점(`transform-origin`). 기본값 `"50% 100%"`. */
  readonly origin?: string;
  /** 도착 처리할 거리 문턱(px). 기본값 `4`. */
  readonly snapThresholdPx?: number;
}

export interface AvatarHopStartOptions {
  /** 출발 자리. 생략하면 지금 화면에 보이는 자리(`base() + 현재 이동량`)에서 이어 출발한다. */
  readonly from?: AvatarHopSpot | (() => AvatarHopSpot);
  /** 도착 자리. 함수면 매 프레임 다시 읽으며, `null`인 동안은 출발 자리에서 기다린다. */
  readonly to: AvatarHopTarget;
  /** `hop`은 거리 비례(340~620ms), `fold`는 고정 340ms. `durationMs`가 있으면 그 값을 쓴다. */
  readonly kind?: AvatarHopKind;
  readonly durationMs?: number;
  /** 도착 뒤 `transform` 처리. `auto`(기본)는 `base`와 같을 때만 비우고 다르면 유지한다. */
  readonly rest?: AvatarHopRest;
  /** 움직임 줄이기 여부. 생략하면 OS `prefers-reduced-motion: reduce`만 확인한다. */
  readonly reducedMotion?: boolean;
  /** 한 프레임에 진행할 최대 비행 시각(ms). 생략하면 기존 벽시계 기준을 그대로 쓴다. */
  readonly maxStepMs?: number;
  /** 도착·취소·사라짐 중 정확히 한 번만 불린다. */
  readonly onDone?: (result: AvatarHopResult) => void;
}

export interface AvatarHopReverseOptions extends Omit<AvatarHopStartOptions, "from" | "to"> {
  /** 되돌아갈 자리를 새로 넘기거나 함수로 다시 읽을 때 쓴다. 생략하면 직전 끝점(함수 포함)을 쓴다. */
  readonly to?: AvatarHopTarget;
}

export interface AvatarHopHandle {
  /** 새 이동을 시작한다. 뛰는 중이면 이전 이동에 `cancelled`를 한 번 알리고 현재 자리·크기에서 방향을 바꾼다. */
  start(options: AvatarHopStartOptions): void;
  /**
   * 현재 보이는 자리·크기에서 반대 끝점으로 바로 되돌아간다. 연속 호출해도 원래 양 끝점(`"from"`/`"to"`)을 유지하고,
   * 아직 도착 자리를 기다리는 중이면 바로 `"from"` 도착(`arrived`)으로 끝난다.
   */
  reverse(options?: AvatarHopReverseOptions): void;
  /** 진행 중인 이동을 멈추고 `cancelled`를 한 번 알린다. 현재 보이는 자리와 크기는 유지한다. */
  cancel(): void;
  /** 지금 화면에 보이는 자리(`base() + 현재 이동량`). 시작 전이면 `null`. */
  current(): AvatarHopSpot | null;
  /** 이동 중이거나 도착 자리를 기다리는 중인지. */
  isActive(): boolean;
  /** 화면이 사라질 때 호출한다. 진행 중이면 `disposed`를 한 번 알리고 예약된 프레임과 스타일을 정리한다. */
  dispose(): void;
}

export function computeAvatarHopDurationMs(distancePx: number, kind: AvatarHopKind = "hop"): number {
  if (kind === "fold") return AVATAR_HOP_FOLD_MS;
  return Math.min(AVATAR_HOP_MAX_MS, AVATAR_HOP_MIN_MS + Math.max(0, distancePx) * AVATAR_HOP_MS_PER_PX);
}

export function computeAvatarHopArcPx(distancePx: number): number {
  return Math.min(AVATAR_HOP_ARC_MAX_PX, AVATAR_HOP_ARC_MIN_PX + Math.max(0, distancePx) * AVATAR_HOP_ARC_RATIO);
}

/** CSS `ease-in-out` (`cubic-bezier(0.42, 0, 0.58, 1)`)와 같은 곡선이다. */
function cubicBezierEaseInOut(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const cx = 3 * 0.42;
  const bx = 3 * (0.58 - 0.42) - cx;
  const ax = 1 - cx - bx;
  const cy = 0;
  const by = 3;
  const ay = 1 - cy - by;
  const sampleX = (u: number): number => ((ax * u + bx) * u + cx) * u;
  const sampleDx = (u: number): number => (3 * ax * u + 2 * bx) * u + cx;
  let lo = 0;
  let hi = 1;
  let u = t;
  for (let i = 0; i < 8; i += 1) {
    const err = sampleX(u) - t;
    if (Math.abs(err) < 1e-6) break;
    if (err < 0) lo = u;
    else hi = u;
    const dx = sampleDx(u);
    if (Math.abs(dx) < 1e-6) u = (lo + hi) * 0.5;
    else {
      const next = u - err / dx;
      u = next >= lo && next <= hi ? next : (lo + hi) * 0.5;
    }
  }
  return ((ay * u + by) * u + cy) * u;
}

/**
 * 출발 시 이미 떠 있는 높이(`fromLift`)를 이어받아 튀지 않으면서, 연속으로 되돌려도 포물선이 점점 높아지지 않게 한다.
 * 바닥에서 출발하면(`fromLift = 0`) 기존 입안과 똑같은 `sin(πk) * up`이다.
 */
function hopLiftAt(k: number, up: number, fromLift: number): number {
  if (fromLift <= 0) return Math.sin(Math.PI * k) * up;
  return fromLift * Math.cos(Math.PI * 0.5 * k) + Math.sin(Math.PI * k) * Math.max(0, up - fromLift);
}

function prefersReducedMotion(view: Window | null): boolean {
  return typeof view?.matchMedia === "function" && view.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function readSpot(value: AvatarHopSpot | (() => AvatarHopSpot)): AvatarHopSpot {
  return typeof value === "function" ? value() : value;
}

function readTarget(value: AvatarHopTarget): AvatarHopSpot | null {
  return typeof value === "function" ? value() : value;
}

function distanceOf(a: AvatarHopSpot, b: AvatarHopSpot): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

interface Offset {
  readonly dx: number;
  readonly dy: number;
  readonly scale: number;
}

const ZERO_OFFSET: Offset = { dx: 0, dy: 0, scale: 1 };

interface ActiveFlight {
  readonly from: AvatarHopSpot;
  readonly fromLineY: number;
  readonly fromLift: number;
  readonly to: AvatarHopTarget;
  readonly at: AvatarHopSide;
  readonly kind: AvatarHopKind;
  readonly durationMs: number | undefined;
  readonly rest: AvatarHopRest;
  readonly reduced: boolean;
  readonly maxStepMs: number | undefined;
  readonly onDone: ((result: AvatarHopResult) => void) | undefined;
  duration: number;
  maxWallMs: number;
  startTime: number | null;
  lastTickTime: number;
  elapsedMs: number;
  lastTo: AvatarHopSpot | null;
  settled: boolean;
}

export function createAvatarHop(element: HTMLElement, options: AvatarHopOptions): AvatarHopHandle {
  const doc = element.ownerDocument;
  const view = doc.defaultView;
  const origin = options.origin ?? DEFAULT_ORIGIN;
  const snapDistance = options.snapThresholdPx ?? DEFAULT_SNAP_DISTANCE_PX;
  const savedTransform = element.style.transform;
  const savedOrigin = element.style.transformOrigin;
  let styled = false;
  let started = false;
  let disposed = false;
  let watchingHidden = false;
  let frameId: number | null = null;
  let active: ActiveFlight | null = null;
  let offset: Offset = ZERO_OFFSET;
  let lift = 0;
  let pair: { readonly from: AvatarHopTarget; readonly to: AvatarHopTarget } | null = null;
  let lastSide: AvatarHopSide = "to";

  const visibleSpot = (base: AvatarHopSpot): AvatarHopSpot => ({
    x: base.x + offset.dx,
    y: base.y + offset.dy,
    size: base.size * offset.scale,
  });

  const stopFrame = (): void => {
    if (frameId === null) return;
    view?.cancelAnimationFrame(frameId);
    frameId = null;
  };

  const onVisibilityChange = (): void => {
    if (!doc.hidden || !active || active.settled) return;
    // 창이 숨어 rAF가 멈추면 도착 알림이 오지 않아 아바타가 둘이 되거나 사라질 수 있다.
    const target = active.lastTo ?? readTarget(active.to);
    if (!target) return;
    applyRest(target, readSpot(options.base), active.rest);
    settle(active, "arrived", target);
  };

  const setWatchingHidden = (next: boolean): void => {
    if (watchingHidden === next) return;
    watchingHidden = next;
    if (next) doc.addEventListener("visibilitychange", onVisibilityChange);
    else doc.removeEventListener("visibilitychange", onVisibilityChange);
  };

  const restoreStyle = (): void => {
    offset = ZERO_OFFSET;
    lift = 0;
    if (!styled) return;
    element.style.transform = savedTransform;
    element.style.transformOrigin = savedOrigin;
    styled = false;
  };

  const applySpot = (spot: AvatarHopSpot, base: AvatarHopSpot, nextLift = 0): void => {
    started = true;
    const dx = spot.x - base.x;
    const dy = spot.y - base.y;
    const scale = base.size > 0 ? spot.size / base.size : 1;
    offset = { dx, dy, scale };
    lift = nextLift;
    styled = true;
    element.style.transformOrigin = origin;
    element.style.transform = Math.abs(scale - 1) < SCALE_EPSILON
      ? `translate(${dx}px, ${dy}px)`
      : `translate(${dx}px, ${dy}px) scale(${scale})`;
  };

  const applyRest = (spot: AvatarHopSpot, base: AvatarHopSpot, rest: AvatarHopRest): void => {
    started = true;
    if (rest === "clear") {
      restoreStyle();
      return;
    }
    if (rest === "auto" && distanceOf(spot, base) < 0.01 && Math.abs(spot.size - base.size) < 0.01) {
      restoreStyle();
      return;
    }
    applySpot(spot, base, 0);
  };

  const settle = (flight: ActiveFlight, outcome: AvatarHopOutcome, spot: AvatarHopSpot | null): void => {
    if (flight.settled) return;
    flight.settled = true;
    if (active === flight) {
      active = null;
      stopFrame();
      setWatchingHidden(false);
    }
    flight.onDone?.({ outcome, at: flight.at, spot });
  };

  const nowMs = (): number => view?.performance?.now() ?? Date.now();

  const isNear = (a: AvatarHopSpot, b: AvatarHopSpot): boolean =>
    distanceOf(a, b) < snapDistance && Math.abs(b.size - a.size) < DEFAULT_SNAP_SIZE_PX;

  const scheduleFrame = (): void => {
    if (frameId !== null || disposed || !active) return;
    if (typeof view?.requestAnimationFrame !== "function") return;
    frameId = view.requestAnimationFrame(tick);
  };

  const beginWithTarget = (flight: ActiveFlight, target: AvatarHopSpot, now: number): void => {
    flight.lastTo = target;
    const base = readSpot(options.base);
    if (flight.reduced || doc.hidden || isNear(flight.from, target) || typeof view?.requestAnimationFrame !== "function") {
      applyRest(target, base, flight.rest);
      settle(flight, "arrived", target);
      return;
    }
    const far = distanceOf(flight.from, target);
    flight.duration = flight.durationMs ?? computeAvatarHopDurationMs(far, flight.kind);
    if (flight.duration <= 0) {
      applyRest(target, base, flight.rest);
      settle(flight, "arrived", target);
      return;
    }
    flight.startTime = now;
    flight.lastTickTime = now;
    flight.elapsedMs = 0;
    flight.maxWallMs = flight.duration * 2.5;
    applySpot(flight.from, base, flight.fromLift);
    setWatchingHidden(true);
    scheduleFrame();
  };

  const tick = (now: number): void => {
    frameId = null;
    const flight = active;
    if (!flight || flight.settled || disposed) return;
    const read = readTarget(flight.to);
    if (flight.startTime === null) {
      if (read === null) {
        scheduleFrame();
        return;
      }
      beginWithTarget(flight, read, now);
      return;
    }
    const target = read ?? flight.lastTo;
    if (!target) {
      scheduleFrame();
      return;
    }
    flight.lastTo = target;
    const base = readSpot(options.base);
    let t: number;
    if (flight.maxStepMs !== undefined) {
      const rawDt = Math.max(0, now - flight.lastTickTime);
      flight.lastTickTime = now;
      flight.elapsedMs += Math.min(rawDt, flight.maxStepMs);
      const wallElapsed = now - flight.startTime;
      t = wallElapsed >= flight.maxWallMs
        ? 1
        : Math.min(1, Math.max(0, flight.elapsedMs / flight.duration));
    } else {
      t = Math.min(1, Math.max(0, (now - flight.startTime) / flight.duration));
    }
    if (t >= 1) {
      applyRest(target, base, flight.rest);
      settle(flight, "arrived", target);
      return;
    }
    const k = cubicBezierEaseInOut(t);
    const far = Math.hypot(target.x - flight.from.x, target.y - flight.fromLineY);
    const up = computeAvatarHopArcPx(far);
    const nextLift = hopLiftAt(k, up, flight.fromLift);
    const lineY = flight.fromLineY + (target.y - flight.fromLineY) * k;
    const spot: AvatarHopSpot = {
      x: flight.from.x + (target.x - flight.from.x) * k,
      y: lineY - nextLift,
      size: flight.from.size + (target.size - flight.from.size) * k,
    };
    applySpot(spot, base, nextLift);
    scheduleFrame();
  };

  const launch = (
    startOptions: Omit<AvatarHopStartOptions, "from" | "to">,
    to: AvatarHopTarget,
    at: AvatarHopSide,
    fromSpot: AvatarHopSpot,
    fromLineY: number,
    fromLift: number,
    nextPair: { readonly from: AvatarHopTarget; readonly to: AvatarHopTarget },
  ): void => {
    if (disposed) return;
    const previous = active;
    const previousSpot = previous && started ? visibleSpot(readSpot(options.base)) : null;
    stopFrame();
    const flight: ActiveFlight = {
      from: fromSpot,
      fromLineY,
      fromLift,
      to,
      at,
      kind: startOptions.kind ?? "hop",
      durationMs: startOptions.durationMs,
      rest: startOptions.rest ?? "auto",
      reduced: startOptions.reducedMotion ?? prefersReducedMotion(view),
      maxStepMs: typeof startOptions.maxStepMs === "number" && Number.isFinite(startOptions.maxStepMs) && startOptions.maxStepMs > 0
        ? startOptions.maxStepMs
        : undefined,
      onDone: startOptions.onDone,
      duration: 0,
      maxWallMs: 0,
      startTime: null,
      lastTickTime: 0,
      elapsedMs: 0,
      lastTo: null,
      settled: false,
    };
    // 이전 onDone 안에서 다시 start()/reverse()/cancel()을 불러도 안쪽 이동이 덮이지 않게 새 이동을 먼저 세운다.
    active = flight;
    pair = nextPair;
    lastSide = at;
    if (previous) settle(previous, "cancelled", previousSpot);
    if (flight.settled || active !== flight || disposed) return;
    const target = readTarget(flight.to);
    if (target === null) {
      applySpot(flight.from, readSpot(options.base), flight.fromLift);
      setWatchingHidden(true);
      scheduleFrame();
      return;
    }
    beginWithTarget(flight, target, nowMs());
  };

  return {
    start(startOptions) {
      const base = readSpot(options.base);
      const explicitFrom = startOptions.from !== undefined;
      const fromSpot = explicitFrom ? readSpot(startOptions.from!) : visibleSpot(base);
      const fromLift = explicitFrom ? 0 : lift;
      const fromLineY = fromSpot.y + fromLift;
      const nextPair = { from: startOptions.from ?? fromSpot, to: startOptions.to };
      launch(startOptions, startOptions.to, "to", fromSpot, fromLineY, fromLift, nextPair);
    },
    reverse(reverseOptions = {}) {
      if (!pair || disposed) return;
      const previous = active;
      const nextSide: AvatarHopSide = lastSide === "to" ? "from" : "to";
      const nextTarget = reverseOptions.to ?? pair[nextSide];
      const nextPair = reverseOptions.to !== undefined
        ? (nextSide === "from" ? { ...pair, from: reverseOptions.to } : { ...pair, to: reverseOptions.to })
        : pair;
      const base = readSpot(options.base);
      // 아직 출발 자리를 떠나지 못한 대기 중이면 바로 반대쪽 도착으로 끝낸다.
      if (previous && previous.startTime === null) {
        const previousSpot = started ? visibleSpot(base) : null;
        const land = readTarget(nextTarget) ?? previous.from;
        const arrivedFlight: ActiveFlight = {
          from: previous.from,
          fromLineY: previous.fromLineY,
          fromLift: previous.fromLift,
          to: nextTarget,
          at: nextSide,
          kind: reverseOptions.kind ?? "fold",
          durationMs: reverseOptions.durationMs,
          rest: reverseOptions.rest ?? "auto",
          reduced: true,
          maxStepMs: undefined,
          onDone: reverseOptions.onDone,
          duration: 0,
          maxWallMs: 0,
          startTime: null,
          lastTickTime: 0,
          elapsedMs: 0,
          lastTo: land,
          settled: false,
        };
        active = arrivedFlight;
        pair = nextPair;
        lastSide = nextSide;
        settle(previous, "cancelled", previousSpot);
        if (arrivedFlight.settled || active !== arrivedFlight || disposed) return;
        applyRest(land, readSpot(options.base), arrivedFlight.rest);
        settle(arrivedFlight, "arrived", land);
        return;
      }
      const fromSpot = visibleSpot(base);
      const fromLift = lift;
      const fromLineY = fromSpot.y + fromLift;
      launch(
        { ...reverseOptions, kind: reverseOptions.kind ?? "fold" },
        nextTarget,
        nextSide,
        fromSpot,
        fromLineY,
        fromLift,
        nextPair,
      );
    },
    cancel() {
      const previous = active;
      if (!previous) return;
      const spot = started ? visibleSpot(readSpot(options.base)) : null;
      settle(previous, "cancelled", spot);
    },
    current() {
      return started ? visibleSpot(readSpot(options.base)) : null;
    },
    isActive() {
      return active !== null;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      const previous = active;
      const spot = started ? visibleSpot(readSpot(options.base)) : null;
      stopFrame();
      setWatchingHidden(false);
      if (previous) settle(previous, "disposed", spot);
      restoreStyle();
    },
  };
}
