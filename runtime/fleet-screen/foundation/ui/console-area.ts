import * as React from "react";
import type { PopupLayerSlot, SlotValue } from "../../slots/index.js";

/** Console 영역 폭의 1%(CSS px 길이)를 싣는 커스텀 속성(계약 v0.42 6.3 규칙 1). */
export const CONSOLE_AREA_VW_PROPERTY = "--console-vw";

export interface ConsoleAreaRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export type ConsoleAreaResizeListener = (rect: ConsoleAreaRect) => void;

const EMPTY_RECT: ConsoleAreaRect = {
  left: 0,
  top: 0,
  right: 0,
  bottom: 0,
  width: 0,
  height: 0,
};

let boundElement: HTMLElement | null = null;
let sharedObserver: ResizeObserver | null = null;
let observedWindow: Window | null = null;
let cachedRect: ConsoleAreaRect = EMPTY_RECT;
let resizeSuspended = false;
let motionTargetWidth: number | null = null;

const resizeListeners = new Set<ConsoleAreaResizeListener>();
const motionTargetWidthListeners = new Set<() => void>();

let boundPopupRoot: HTMLElement | null = null;
const popupRootListeners = new Set<() => void>();

function rectEquals(a: ConsoleAreaRect, b: ConsoleAreaRect): boolean {
  return a.left === b.left
    && a.top === b.top
    && a.right === b.right
    && a.bottom === b.bottom
    && a.width === b.width
    && a.height === b.height;
}

function resolveWindow(fallbackWindow?: Window | null): Window | null {
  if (fallbackWindow) return fallbackWindow;
  if (boundElement?.ownerDocument?.defaultView) return boundElement.ownerDocument.defaultView;
  return typeof window !== "undefined" ? window : null;
}

function windowFallbackRect(win: Window | null): ConsoleAreaRect {
  if (!win) return EMPTY_RECT;
  const width = Number.isFinite(win.innerWidth) && win.innerWidth > 0 ? win.innerWidth : 0;
  const height = Number.isFinite(win.innerHeight) && win.innerHeight > 0 ? win.innerHeight : 0;
  return {
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    width,
    height,
  };
}

function readBorderBoxRect(el: HTMLElement, entry?: ResizeObserverEntry): ConsoleAreaRect {
  const domRect = el.getBoundingClientRect();
  let width = 0;
  let height = 0;

  // 테두리 상자 폭을 우선 읽는다(사령관 조건: 안전 영역 패딩이 있어도 content-box가 아닌 border-box가 100vw와 일치).
  if (entry?.borderBoxSize && entry.borderBoxSize.length > 0) {
    const firstBox = entry.borderBoxSize[0]!;
    if (Number.isFinite(firstBox.inlineSize) && firstBox.inlineSize > 0) {
      width = firstBox.inlineSize;
    }
    if (Number.isFinite(firstBox.blockSize) && firstBox.blockSize > 0) {
      height = firstBox.blockSize;
    }
  }

  if (width <= 0 && Number.isFinite(domRect.width) && domRect.width > 0) {
    width = domRect.width;
  }
  if (height <= 0 && Number.isFinite(domRect.height) && domRect.height > 0) {
    height = domRect.height;
  }

  if (width <= 0 && Number.isFinite(el.offsetWidth) && el.offsetWidth > 0) {
    width = el.offsetWidth;
  }
  if (height <= 0 && Number.isFinite(el.offsetHeight) && el.offsetHeight > 0) {
    height = el.offsetHeight;
  }

  const win = el.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
  if (width <= 0 && height <= 0) {
    return windowFallbackRect(win);
  }
  if (height <= 0 && win && Number.isFinite(win.innerHeight) && win.innerHeight > 0) {
    height = win.innerHeight;
  }
  if (width <= 0 && win && Number.isFinite(win.innerWidth) && win.innerWidth > 0) {
    width = win.innerWidth;
  }

  const left = Number.isFinite(domRect.left) ? domRect.left : 0;
  const top = Number.isFinite(domRect.top) ? domRect.top : 0;
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
  };
}

function writeConsoleVw(el: HTMLElement | null, width: number): void {
  if (!el || !Number.isFinite(width) || width <= 0) return;
  const next = `${width / 100}px`;
  if (el.style.getPropertyValue(CONSOLE_AREA_VW_PROPERTY) !== next) {
    el.style.setProperty(CONSOLE_AREA_VW_PROPERTY, next);
  }
}

function notifyResizeListeners(next: ConsoleAreaRect): void {
  for (const listener of [...resizeListeners]) {
    listener(next);
  }
}

function updateMeasurement(entry?: ResizeObserverEntry, forceNotify = false): ConsoleAreaRect {
  if (resizeSuspended && !forceNotify) {
    return cachedRect;
  }
  const next = boundElement && boundElement.isConnected
    ? readBorderBoxRect(boundElement, entry)
    : windowFallbackRect(resolveWindow());

  if (boundElement && boundElement.isConnected) {
    writeConsoleVw(boundElement, next.width);
  }

  const changed = !rectEquals(cachedRect, next);
  if (changed) {
    cachedRect = next;
  }
  if (changed || forceNotify) {
    notifyResizeListeners(cachedRect);
  }
  return cachedRect;
}

const handleWindowResize = (): void => {
  // 창 크기 변경 시에는 jsdom처럼 수치가 바뀌지 않아도 리스너에 알린다(dismissOnResize 등 유지).
  updateMeasurement(undefined, true);
};

function syncWindowResizeSubscription(): void {
  const needWindowListener = resizeListeners.size > 0 || boundElement !== null;
  const targetWindow = needWindowListener ? resolveWindow() : null;
  if (observedWindow === targetWindow) return;
  if (observedWindow) {
    observedWindow.removeEventListener("resize", handleWindowResize);
    observedWindow = null;
  }
  if (targetWindow) {
    targetWindow.addEventListener("resize", handleWindowResize);
    observedWindow = targetWindow;
  }
}

function disconnectObserver(): void {
  if (sharedObserver) {
    sharedObserver.disconnect();
    sharedObserver = null;
  }
}

/**
 * 현재 바인딩된 Console 영역 요소를 돌려준다. 아직 마운트되지 않았으면 `null`.
 */
export function getConsoleAreaElement(): HTMLElement | null {
  return boundElement && boundElement.isConnected ? boundElement : null;
}

/**
 * Console 영역의 현재 테두리 상자 사각형을 돌려준다(계약 v0.42 6.3 규칙 1).
 * Console 영역이 마운트되기 전(또는 단독 컴포넌트 시험)에는 창 뷰포트 사각형으로 폴백한다.
 */
export function getConsoleAreaRect(fallbackWindow?: Window | null): ConsoleAreaRect {
  if (boundElement && boundElement.isConnected) {
    if (resizeSuspended && cachedRect.width > 0) {
      return cachedRect;
    }
    const measured = readBorderBoxRect(boundElement);
    writeConsoleVw(boundElement, measured.width);
    if (!rectEquals(cachedRect, measured)) {
      cachedRect = measured;
    }
    return cachedRect;
  }
  const win = resolveWindow(fallbackWindow);
  const next = windowFallbackRect(win);
  if (!rectEquals(cachedRect, next)) {
    cachedRect = next;
  }
  return cachedRect;
}

/**
 * 브라우저 분할 칸 스프링 전환 중 `.console-area` ResizeObserver의 프레임당 리렌더 폭주를 억제한다.
 * 해제 시 현재 테두리 상자 크기를 1회 재측정해 모든 구독자를 최종 폭으로 동기화한다.
 */
export function setConsoleAreaResizeSuspended(suspended: boolean): void {
  if (resizeSuspended === suspended) return;
  resizeSuspended = suspended;
  if (!suspended) {
    updateMeasurement(undefined, false);
  }
}

/**
 * 브라우저 칸이 닫히며 Console 영역이 확장될 때, 정착 목표 폭을 1회 예고한다.
 * 좁은 폭(드로어 모드)에서 넓은 폭(도킹 모드)으로 복귀하는 패널이 첫 프레임부터 같은 스프링에 동조할 수 있게 한다.
 */
export function setConsoleAreaMotionTargetWidth(width: number | null): void {
  const next = width !== null && Number.isFinite(width) && width > 0 ? width : null;
  if (motionTargetWidth === next) return;
  motionTargetWidth = next;
  for (const listener of [...motionTargetWidthListeners]) {
    listener();
  }
}

export function getConsoleAreaMotionTargetWidth(): number | null {
  return motionTargetWidth;
}

export function subscribeConsoleAreaMotionTargetWidth(listener: () => void): () => void {
  motionTargetWidthListeners.add(listener);
  return () => {
    motionTargetWidthListeners.delete(listener);
  };
}

export function useConsoleAreaMotionTargetWidth(): number | null {
  return React.useSyncExternalStore(
    subscribeConsoleAreaMotionTargetWidth,
    getConsoleAreaMotionTargetWidth,
    () => null,
  );
}

/** Console 영역의 현재 테두리 상자 폭(CSS px)을 돌려준다. */
export function getConsoleAreaWidth(fallbackWindow?: Window | null): number {
  return getConsoleAreaRect(fallbackWindow).width;
}

/** `position: fixed` 요소의 `left`·`top`이 재어지는 기준점(창 좌표, CSS px). */
export interface FixedOrigin {
  readonly x: number;
  readonly y: number;
}

/**
 * `position: fixed`인 `element`의 `left`·`top`이 어디서부터 재어지는지 돌려준다.
 * Console 영역은 `contain: layout`이라 그 안의 고정 위치 요소는 영역의 왼쪽 위를 기준으로 선다. 그러니
 * `getBoundingClientRect()`(창 좌표)로 잰 닻에서 고정 위치를 정할 때는 `닻.left - origin.x`처럼 빼서 쓴다.
 * 영역 밖(층 문서, 영역이 아직 없을 때)의 요소는 창이 기준이라 `{ x: 0, y: 0 }`이다.
 * 영역에는 테두리를 두지 않는다(테두리 상자의 왼쪽 위 = 고정 위치의 기준점).
 */
export function getFixedOrigin(element: Element | null | undefined): FixedOrigin {
  const area = getConsoleAreaElement();
  if (!element || !area || !area.contains(element)) return { x: 0, y: 0 };
  const rect = getConsoleAreaRect();
  return { x: rect.left, y: rect.top };
}

/**
 * Console 영역 크기 변화를 구독한다.
 * 모든 소비자가 단일 공유 `ResizeObserver`(테두리 상자 기준)와 창 `resize` 신호를 함께 쓴다.
 */
export function subscribeConsoleAreaResize(listener: ConsoleAreaResizeListener): () => void {
  resizeListeners.add(listener);
  syncWindowResizeSubscription();
  return () => {
    resizeListeners.delete(listener);
    syncWindowResizeSubscription();
  };
}

/** React 컴포넌트에서 Console 영역 사각형을 구독하는 훅. */
export function useConsoleAreaRect(): ConsoleAreaRect {
  return React.useSyncExternalStore(
    subscribeConsoleAreaResize,
    // 마운트와 영역 크기 변경 때 이미 측정한다. React가 커밋 도중 스냅숏을
    // 다시 확인할 때마다 전체 화면의 레이아웃을 강제로 계산하지 않는다.
    () => sharedObserver && boundElement?.isConnected ? cachedRect : getConsoleAreaRect(),
    () => EMPTY_RECT,
  );
}

/**
 * `.console-area` 요소를 단일 공유 `ResizeObserver`에 묶고 첫 그리기 전에 `--console-vw`를 1회 기록한다.
 * 반환된 해제 함수는 언마운트 시 관찰자와 인라인 `--console-vw`를 정리한다.
 */
export function bindConsoleAreaElement(element: HTMLElement | null): () => void {
  if (!element) return () => undefined;

  disconnectObserver();
  boundElement = element;

  // 첫 그리기 전에 테두리 상자 폭을 읽어 `--console-vw`를 즉시 쓴다.
  const initial = readBorderBoxRect(element);
  writeConsoleVw(element, initial.width);
  const changedOnBind = !rectEquals(cachedRect, initial);
  cachedRect = initial;
  if (changedOnBind) {
    notifyResizeListeners(cachedRect);
  }

  const ObserverCtor = element.ownerDocument?.defaultView?.ResizeObserver
    ?? (typeof ResizeObserver !== "undefined" ? ResizeObserver : undefined);
  if (typeof ObserverCtor === "function") {
    const observer = new ObserverCtor((entries) => {
      if (boundElement !== element) return;
      const matched = entries.find((candidate) => candidate.target === element) ?? entries[0];
      updateMeasurement(matched, false);
    });
    try {
      observer.observe(element, { box: "border-box" });
    } catch {
      // `box` 옵션을 받지 않는 구형 엔진이나 테스트 스텁 폴백.
      observer.observe(element);
    }
    sharedObserver = observer;
  }

  syncWindowResizeSubscription();

  return () => {
    if (boundElement !== element) return;
    disconnectObserver();
    boundElement = null;
    resizeSuspended = false;
    motionTargetWidth = null;
    element.style.removeProperty(CONSOLE_AREA_VW_PROPERTY);
    syncWindowResizeSubscription();
  };
}

/** 현재 바인딩된 화면 문서 안 Console 영역 팝업 뿌리(`.console-area-popup-root`)를 돌려준다. */
export function getConsoleAreaPopupRoot(): HTMLElement | null {
  return boundPopupRoot && boundPopupRoot.isConnected ? boundPopupRoot : null;
}

export function subscribeConsoleAreaPopupRoot(listener: () => void): () => void {
  popupRootListeners.add(listener);
  return () => {
    popupRootListeners.delete(listener);
  };
}

function emitPopupRootChanged(): void {
  for (const listener of [...popupRootListeners]) {
    listener();
  }
}

/**
 * `.console-area` 직계 자손(`.console-shell` 형제)인 화면 문서 팝업 뿌리를 등록한다.
 */
export function bindConsoleAreaPopupRoot(element: HTMLElement | null): () => void {
  if (!element) return () => undefined;
  boundPopupRoot = element;
  emitPopupRootChanged();
  return () => {
    if (boundPopupRoot !== element) return;
    boundPopupRoot = null;
    emitPopupRootChanged();
  };
}

/**
 * 계약 v0.42 6.3 규칙 1: 화면 팝업을 화면 문서 안 Console 영역 팝업 뿌리에 그리는 `PopupLayerSlot`.
 * - `<App />`이 마운트되면 `.console-area > .console-area-popup-root`를 돌려주고,
 *   마운트 전(0연결·정지 화면 등)에는 `fallbackRoot`를 돌려준다.
 * - 별도 오버레이 뷰가 아닌 화면 문서 안이므로 `hold()`/`show()`는 외부 `slots.popups`를 건드리지 않는다.
 */
export function createConsoleAreaPopupSlot(
  getFallbackRoot: () => HTMLElement | null,
): PopupLayerSlot {
  const root: SlotValue<HTMLElement | null> = {
    get: () => getConsoleAreaPopupRoot() ?? getFallbackRoot(),
    subscribe: (listener) => subscribeConsoleAreaPopupRoot(listener),
  };
  return {
    root,
    hold: () => () => undefined,
    show: () => () => undefined,
  };
}
