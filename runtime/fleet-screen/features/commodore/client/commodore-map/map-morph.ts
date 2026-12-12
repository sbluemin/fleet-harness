import {
  createContext,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";

import {
  getDisplaySettingsStoreState,
  useDeviceDisplaySettingsStore,
} from "../../../settings/client/global-settings-store.js";
import type { MapProjectedNode, MapRenderer } from "./map-renderers.js";

/** 닫히는 중인 지도 화면에서 전역 키 리스너와 입력을 즉시 비활성화하기 위한 활성 문맥. */
export const CommodoreMapActiveContext = createContext(true);

export type MorphStatus = "closed" | "opening" | "open" | "closing";

export interface MorphRect {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

export interface MorphOrigin {
  readonly rect: MorphRect;
  readonly radius: number;
}

export interface MorphPresenceItem<T> {
  readonly key: string;
  readonly value: T;
}

const SPRING_RATE = 22;
const SPRING_DT_MAX = 0.055;
const SPRING_POS_EPS = 0.001;
const SPRING_VEL_EPS = 0.022;
const PENDING_ORIGIN_TTL_MS = 600;
const FALLBACK_INSET_PX = 10;

interface PendingToggleOrigin {
  readonly commodoreId: string;
  readonly origin: MorphOrigin;
  readonly at: number;
}

/** Companion처럼 열기 직후 레일이 언마운트되는 호스트에서 클릭 직전 칩 실측 좌표를 1회만 이어 받는다. */
const pendingToggleOrigins = new WeakMap<Element, PendingToggleOrigin>();

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function readOsReducedMotion(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** OS `prefers-reduced-motion`과 앱 설정 `lightMotion`을 함께 반영한다. */
export function useMapReducedMotion(): boolean {
  const settings = useDeviceDisplaySettingsStore();
  const [osReduced, setOsReduced] = useState(readOsReducedMotion);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = (): void => setOsReduced(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);
  return osReduced
    || getDisplaySettingsStoreState().state?.lightMotion === true
    || settings.state?.lightMotion === true;
}

interface MorphSpring {
  setTarget(next: 0 | 1, immediate: boolean): void;
  restartOpen(immediate: boolean): void;
  dispose(): void;
}

/**
 * `#3224` `anchored-popover.ts`와 같은 임계 감쇠 스프링(`rate = 22`).
 * 반전 시 직전 위치와 속도를 그대로 보존하며 정착하면 rAF를 즉시 중단한다.
 */
function createMorphSpring(options: {
  readonly initial: 0 | 1;
  readonly getWindow: () => Window | null;
  readonly onPaint: (t: number, alpha: number) => void;
  readonly onSettled: (target: 0 | 1) => void;
}): MorphSpring {
  let position: number = options.initial;
  let velocity = 0;
  let target: 0 | 1 = options.initial;
  let last = 0;
  let frame: number | null = null;
  let disposed = false;

  const paint = (): void => {
    const t = Math.max(0, Math.min(1, position));
    options.onPaint(t, Math.max(0, (t - 0.33) / 0.67));
  };

  const cancel = (): void => {
    if (frame !== null) {
      options.getWindow()?.cancelAnimationFrame(frame);
      frame = null;
    }
  };

  const settle = (): void => {
    cancel();
    position = target;
    velocity = 0;
    if (disposed) return;
    paint();
    options.onSettled(target);
  };

  const tick = (now: number): void => {
    frame = null;
    if (disposed) return;
    const win = options.getWindow();
    if (!win) return settle();
    const dt = Math.min(SPRING_DT_MAX, Math.max(0, (now - last) / 1000));
    last = now;
    const delta = position - target;
    const decay = Math.exp(-SPRING_RATE * dt);
    const blend = velocity + SPRING_RATE * delta;
    position = target + (delta + blend * dt) * decay;
    velocity = (velocity - SPRING_RATE * blend * dt) * decay;
    if (Math.abs(position - target) < SPRING_POS_EPS && Math.abs(velocity) < SPRING_VEL_EPS) return settle();
    paint();
    frame = win.requestAnimationFrame(tick);
  };

  const drive = (immediate: boolean): void => {
    if (disposed) return;
    const win = options.getWindow();
    if (immediate || !win?.requestAnimationFrame) return settle();
    paint();
    if (frame !== null) return;
    last = win.performance.now();
    frame = win.requestAnimationFrame(tick);
  };

  return {
    setTarget(next, immediate) {
      if (disposed) return;
      target = next;
      if (immediate) return settle();
      if (frame === null && Math.abs(position - target) < SPRING_POS_EPS && Math.abs(velocity) < SPRING_VEL_EPS) {
        return settle();
      }
      drive(false);
    },
    restartOpen(immediate) {
      if (disposed) return;
      position = 0;
      velocity = 0;
      target = 1;
      drive(immediate);
    },
    dispose() {
      disposed = true;
      cancel();
    },
  };
}

function readBorderRadiusPx(el: HTMLElement, fallback: number): number {
  const win = el.ownerDocument.defaultView;
  if (!win?.getComputedStyle) return fallback;
  const parsed = Number.parseFloat(win.getComputedStyle(el).borderTopLeftRadius);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function rectOf(el: Element): MorphRect {
  const r = el.getBoundingClientRect();
  return { top: r.top, right: r.right, bottom: r.bottom, left: r.left, width: r.width, height: r.height };
}

function measureVisibleToggle(el: HTMLElement): MorphOrigin | null {
  if (!el.isConnected || el.closest("[inert]") !== null) return null;
  const win = el.ownerDocument.defaultView;
  if (win?.getComputedStyle) {
    const cs = win.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return null;
    const opacity = Number.parseFloat(cs.opacity);
    if (Number.isFinite(opacity) && opacity <= 0.05) return null;
  }
  const rect = rectOf(el);
  if (rect.width <= 0 || rect.height <= 0) return null;
  let top = rect.top;
  let bottom = rect.bottom;
  const stack = el.closest(".context-rail-stack");
  if (stack) {
    const s = stack.getBoundingClientRect();
    if (s.width <= 0 || s.height <= 0) return null;
    top = Math.max(top, s.top);
    bottom = Math.min(bottom, s.bottom);
    if (bottom - top < 4) return null;
  }
  return {
    rect: { top, right: rect.right, bottom, left: rect.left, width: rect.width, height: bottom - top },
    radius: readBorderRadiusPx(el, 12),
  };
}

/** 우측 카드/헤더 전환 단추 클릭 직전 실측 좌표를 같은 칸 범위(`WeakMap`)에 잠시 기록한다. */
export function recordMapToggleOrigin(button: HTMLButtonElement | null, commodoreId: string): void {
  if (!button) return;
  const scope = button.closest(".conversation-main") ?? button.closest(".conversation-column");
  if (!scope) return;
  const origin = measureVisibleToggle(button);
  if (!origin) return;
  pendingToggleOrigins.set(scope, { commodoreId, origin, at: nowMs() });
}

/** 같은 칸 범위의 1회용 열기 스냅샷을 소비한다(Companion 레일 숨김 전용). */
export function consumeMapToggleOrigin(surface: HTMLElement, commodoreId: string): MorphOrigin | null {
  for (const scope of [surface.closest(".conversation-main"), surface.closest(".conversation-column")]) {
    if (!scope) continue;
    const pending = pendingToggleOrigins.get(scope);
    if (!pending) continue;
    pendingToggleOrigins.delete(scope);
    if (pending.commodoreId === commodoreId && nowMs() - pending.at <= PENDING_ORIGIN_TTL_MS) {
      return pending.origin;
    }
  }
  return null;
}

/** 현재 대화 칸(`.conversation-main` 우선, 없으면 `.conversation-column`) 안의 가시 전환 단추만 찾는다. */
export function findLiveMapToggleOrigin(surface: HTMLElement, commodoreId: string): MorphOrigin | null {
  const main = surface.closest(".conversation-main");
  if (main) {
    for (const node of main.querySelectorAll<HTMLElement>("[data-map-commodore]")) {
      if (node.dataset.mapCommodore !== commodoreId) continue;
      const origin = measureVisibleToggle(node);
      if (origin) return origin;
    }
  }
  const col = surface.closest(".conversation-column");
  if (col) {
    for (const node of col.querySelectorAll<HTMLElement>("[data-map-commodore]")) {
      if (node.dataset.mapCommodore !== commodoreId) continue;
      const nodeMain = node.closest(".conversation-main");
      if (nodeMain !== null && nodeMain !== main) continue;
      const origin = measureVisibleToggle(node);
      if (origin) return origin;
    }
  }
  return null;
}

/** 무대 기준 현재 투영 좌표(`renderer.project(id)`)로 노드의 가시 원 좌표를 계산한다. */
export function resolveMapNodeOrigin(
  nodeId: string,
  stage: HTMLElement | null,
  renderer: MapRenderer | null,
  visibleIds: ReadonlySet<string>,
  buttonRefs: ReadonlyMap<string, HTMLButtonElement>,
): MorphOrigin | null {
  if (!stage || !stage.isConnected || !visibleIds.has(nodeId)) return null;
  const stageRect = stage.getBoundingClientRect();
  if (stageRect.width <= 0 || stageRect.height <= 0) return null;
  const scaleX = stage.offsetWidth > 0 ? stageRect.width / stage.offsetWidth : 1;
  const scaleY = stage.offsetHeight > 0 ? stageRect.height / stage.offsetHeight : 1;
  const innerLeft = stageRect.left + stage.clientLeft * scaleX;
  const innerTop = stageRect.top + stage.clientTop * scaleY;
  const innerW = stage.clientWidth || stageRect.width;
  const innerH = stage.clientHeight || stageRect.height;

  if (renderer) {
    let point: MapProjectedNode | null = null;
    try {
      point = renderer.project(nodeId);
    } catch {
      point = null;
    }
    if (!point || !point.visible || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
    if (point.x < 0 || point.x > innerW || point.y < 0 || point.y > innerH) return null;
    const rawR = Math.max(6, Math.min(48, Number.isFinite(point.radius) && point.radius > 0 ? point.radius : 10));
    const rx = rawR * scaleX;
    const ry = rawR * scaleY;
    const cx = innerLeft + point.x * scaleX;
    const cy = innerTop + point.y * scaleY;
    return {
      rect: { top: cy - ry, right: cx + rx, bottom: cy + ry, left: cx - rx, width: rx * 2, height: ry * 2 },
      radius: rawR,
    };
  }

  const button = buttonRefs.get(nodeId);
  if (
    !button
    || !button.isConnected
    || button.style.display === "none"
    || button.style.visibility === "hidden"
    || button.hasAttribute("aria-hidden")
  ) {
    return null;
  }
  const rect = rectOf(button);
  if (rect.width <= 0 || rect.height <= 0) return null;
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  if (cx < stageRect.left || cx > stageRect.right || cy < stageRect.top || cy > stageRect.bottom) return null;
  return { rect, radius: Math.max(rect.width, rect.height) / 2 };
}

const MORPH_CSS_VARS = [
  "--map-morph-a",
  "--map-morph-shell-a",
  "--map-morph-top",
  "--map-morph-right",
  "--map-morph-bottom",
  "--map-morph-left",
  "--map-morph-radius",
  "--map-morph-shift-x",
  "--map-morph-shift-y",
] as const;

function clearMorphVars(host: HTMLElement | null): void {
  if (!host) return;
  for (const name of MORPH_CSS_VARS) host.style.removeProperty(name);
}

function paintMorphFrame(
  host: HTMLElement,
  stage: HTMLElement,
  origin: MorphOrigin | null,
  endRadius: number,
  t: number,
  alpha: number,
  handoff: boolean,
): MorphOrigin | null {
  const hostRect = host.getBoundingClientRect();
  const stageRect = stage === host ? hostRect : stage.getBoundingClientRect();
  if (hostRect.width <= 0 || hostRect.height <= 0) return null;
  const sx = host.offsetWidth > 0 ? host.offsetWidth / hostRect.width : 1;
  const sy = host.offsetHeight > 0 ? host.offsetHeight / hostRect.height : 1;
  const eTop = (stageRect.top - hostRect.top) * sy;
  const eRight = (hostRect.right - stageRect.right) * sx;
  const eBottom = (hostRect.bottom - stageRect.bottom) * sy;
  const eLeft = (stageRect.left - hostRect.left) * sx;

  if (origin === null) {
    const pad = FALLBACK_INSET_PX * (1 - t);
    host.style.setProperty("--map-morph-a", String(t));
    host.style.setProperty("--map-morph-shell-a", String(t));
    host.style.setProperty("--map-morph-top", `${(eTop + pad).toFixed(2)}px`);
    host.style.setProperty("--map-morph-right", `${(eRight + pad).toFixed(2)}px`);
    host.style.setProperty("--map-morph-bottom", `${(eBottom + pad).toFixed(2)}px`);
    host.style.setProperty("--map-morph-left", `${(eLeft + pad).toFixed(2)}px`);
    host.style.setProperty("--map-morph-radius", `${Math.max(0, endRadius).toFixed(2)}px`);
    host.style.setProperty("--map-morph-shift-x", "0px");
    host.style.setProperty("--map-morph-shift-y", "6px");
    return null;
  }

  const sTop = (origin.rect.top - hostRect.top) * sy;
  const sRight = (hostRect.right - origin.rect.right) * sx;
  const sBottom = (hostRect.bottom - origin.rect.bottom) * sy;
  const sLeft = (origin.rect.left - hostRect.left) * sx;

  const top = sTop + (eTop - sTop) * t;
  const right = sRight + (eRight - sRight) * t;
  const bottom = sBottom + (eBottom - sBottom) * t;
  const left = sLeft + (eLeft - sLeft) * t;
  const radius = Math.max(0, origin.radius + (endRadius - origin.radius) * t);

  const dx = (origin.rect.left + origin.rect.width / 2) - (stageRect.left + stageRect.width / 2);
  const dy = (origin.rect.top + origin.rect.height / 2) - (stageRect.top + stageRect.height / 2);
  const dist = Math.hypot(dx, dy);
  const shiftX = dist > 1 ? (dx / dist) * 10 : 0;
  const shiftY = dist > 1 ? (dy / dist) * 10 : 0;

  host.style.setProperty("--map-morph-a", String(alpha));
  host.style.setProperty("--map-morph-shell-a", String(handoff ? 1 : Math.min(1, t * 3)));
  host.style.setProperty("--map-morph-top", `${top.toFixed(2)}px`);
  host.style.setProperty("--map-morph-right", `${right.toFixed(2)}px`);
  host.style.setProperty("--map-morph-bottom", `${bottom.toFixed(2)}px`);
  host.style.setProperty("--map-morph-left", `${left.toFixed(2)}px`);
  host.style.setProperty("--map-morph-radius", `${radius.toFixed(2)}px`);
  host.style.setProperty("--map-morph-shift-x", `${shiftX.toFixed(2)}px`);
  host.style.setProperty("--map-morph-shift-y", `${shiftY.toFixed(2)}px`);

  const curTop = hostRect.top + top / sy;
  const curRight = hostRect.right - right / sx;
  const curBottom = hostRect.bottom - bottom / sy;
  const curLeft = hostRect.left + left / sx;
  return {
    rect: {
      top: curTop,
      right: curRight,
      bottom: curBottom,
      left: curLeft,
      width: Math.max(0, curRight - curLeft),
      height: Math.max(0, curBottom - curTop),
    },
    radius,
  };
}

function blurIfInside(container: HTMLElement | null): void {
  if (!container) return;
  const active = container.ownerDocument.activeElement;
  if (active instanceof HTMLElement && container.contains(active)) active.blur();
}

export interface UseMorphPresenceOptions<T> {
  readonly resetKey: string;
  readonly active: MorphPresenceItem<T> | null;
  readonly reduced: boolean;
  readonly resolveOrigin: (host: HTMLElement, item: MorphPresenceItem<T>, opening: boolean) => MorphOrigin | null;
  readonly resolveStage?: (host: HTMLElement) => HTMLElement;
  readonly defaultRadius: number;
  readonly retainBackdropOnSwitch?: boolean;
}

/**
 * 지도 화면 전환과 노드 상세 전환이 함께 쓰는 단일 presence·스프링 훅.
 * - 열기/닫기 반전은 항상 같은 스프링에 `setTarget`만 바꿔 직전 위치·속도를 보존한다.
 * - 진행 중 다른 항목으로 교체되면 현재 그려진 도형에서 연속 인계해 0으로 점프하지 않는다.
 * - 대상이 사라지거나 가려지면 이전 좌표로 날지 않고 제자리 폴백으로 정착한다.
 */
export function useMorphPresence<T>(options: UseMorphPresenceOptions<T>) {
  const { resetKey, active, reduced, retainBackdropOnSwitch = false } = options;
  const hostRef = useRef<HTMLDivElement | null>(null);
  const springRef = useRef<MorphSpring | null>(null);
  const latestRef = useRef(options);
  const prevResetRef = useRef(resetKey);
  const prevActiveKeyRef = useRef<string | null>(active?.key ?? null);
  const retainedRef = useRef<MorphPresenceItem<T> | null>(active);
  const backdropRef = useRef<MorphPresenceItem<T> | null>(null);
  const statusRef = useRef<MorphStatus>(active ? "open" : "closed");
  const paintedBoxRef = useRef<MorphOrigin | null>(null);
  const handoffOriginRef = useRef<MorphOrigin | null>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);

  const resetChanged = prevResetRef.current !== resetKey;
  const prevStatus: MorphStatus = resetChanged ? (active ? "open" : "closed") : statusRef.current;
  const prevRetained = resetChanged ? null : retainedRef.current;
  const switching = !resetChanged && active !== null && prevActiveKeyRef.current !== null && prevActiveKeyRef.current !== active.key;
  const switchingFromClosing = !resetChanged && active !== null && prevStatus === "closing" && prevRetained !== null && prevRetained.key !== active.key;

  let status: MorphStatus = prevStatus;
  if (reduced || resetChanged) {
    status = active ? "open" : "closed";
  } else if (active !== null) {
    if (prevStatus === "closed" || prevStatus === "closing" || switching) status = "opening";
  } else if (prevStatus === "open" || prevStatus === "opening") {
    status = prevRetained !== null ? "closing" : "closed";
  }

  let backdrop: MorphPresenceItem<T> | null = null;
  if (retainBackdropOnSwitch && !reduced && !resetChanged && status === "opening") {
    if (switching && (prevStatus === "open" || prevStatus === "opening")) {
      backdrop = backdropRef.current ?? prevRetained;
    } else if (!switchingFromClosing) {
      backdrop = backdropRef.current;
    }
  }

  const present = active ?? (status === "closing" ? prevRetained : null);
  const presentKey = present?.key ?? null;
  const handoffKind = switchingFromClosing
    ? "midflight"
    : switching
      ? (prevStatus === "opening" ? "midflight" : "settled")
      : null;

  useInsertionEffect(() => {
    latestRef.current = options;
    prevResetRef.current = resetKey;
    prevActiveKeyRef.current = active?.key ?? null;
    statusRef.current = status;
    backdropRef.current = backdrop;
    if (active !== null) retainedRef.current = active;
    else if (status === "closed") retainedRef.current = null;
  });

  useLayoutEffect(() => () => {
    springRef.current?.dispose();
    springRef.current = null;
  }, []);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (reduced || resetChanged || !host || present === null || status === "closed") {
      springRef.current?.dispose();
      springRef.current = null;
      handoffOriginRef.current = null;
      paintedBoxRef.current = null;
      clearMorphVars(host);
      if (status === "closed") {
        retainedRef.current = null;
        backdropRef.current = null;
      }
      return;
    }

    if (status === "open") {
      springRef.current?.dispose();
      springRef.current = null;
      handoffOriginRef.current = null;
      paintedBoxRef.current = null;
      backdropRef.current = null;
      clearMorphVars(host);
      return;
    }

    const opening = status === "opening";
    const hostBox = host.getBoundingClientRect();
    if (hostBox.width <= 0 || hostBox.height <= 0) {
      springRef.current?.dispose();
      springRef.current = null;
      handoffOriginRef.current = null;
      paintedBoxRef.current = null;
      backdropRef.current = null;
      clearMorphVars(host);
      statusRef.current = opening ? "open" : "closed";
      if (!opening) retainedRef.current = null;
      redraw();
      return;
    }
    if (!opening) {
      blurIfInside(host);
      handoffOriginRef.current = null;
    } else if (handoffKind === "midflight") {
      // 진행 중 새 노드로 바뀌면 현재 화면에 그려진 도형에서 연속 인계한다.
      handoffOriginRef.current = paintedBoxRef.current;
    } else if (handoffKind === "settled") {
      handoffOriginRef.current = null;
    }

    const paint = (t: number, alpha: number): void => {
      const currentHost = hostRef.current;
      const currentItem = retainedRef.current;
      if (!currentHost || !currentHost.isConnected || !currentItem) return;
      const opts = latestRef.current;
      const stage = opts.resolveStage ? opts.resolveStage(currentHost) : currentHost;
      const endRadius = readBorderRadiusPx(stage, opts.defaultRadius);
      const isOpening = statusRef.current === "opening";
      const isHandoff = isOpening && handoffOriginRef.current !== null;
      const origin = isHandoff
        ? handoffOriginRef.current
        : opts.resolveOrigin(currentHost, currentItem, isOpening);
      paintedBoxRef.current = paintMorphFrame(currentHost, stage, origin, endRadius, t, alpha, isHandoff);
    };

    if (!springRef.current) {
      springRef.current = createMorphSpring({
        initial: opening ? 0 : 1,
        getWindow: () => hostRef.current?.ownerDocument.defaultView ?? null,
        onPaint: paint,
        onSettled: (target) => {
          springRef.current?.dispose();
          springRef.current = null;
          handoffOriginRef.current = null;
          paintedBoxRef.current = null;
          backdropRef.current = null;
          clearMorphVars(hostRef.current);
          statusRef.current = target === 1 ? "open" : "closed";
          if (target === 0) retainedRef.current = null;
          redraw();
        },
      });
    }

    if (opening && handoffKind !== null) {
      springRef.current.restartOpen(false);
    } else {
      springRef.current.setTarget(opening ? 1 : 0, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- present 객체 참조가 바뀌어도 key·status·handoffKind가 같으면 진행 중인 스프링을 유지한다.
  }, [handoffKind, presentKey, reduced, resetChanged, resetKey, status]);

  return {
    hostRef,
    status,
    present,
    backdrop,
    animating: status === "opening" || status === "closing",
    closing: status === "closing",
    mounted: status !== "closed" && present !== null,
  };
}
