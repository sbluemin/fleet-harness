import type { BrowserWindowBoundsStore, SavedBrowserWindowBounds } from "./desktop-state.js";

export const DEFAULT_WINDOW_WIDTH = 1440;
export const DEFAULT_WINDOW_HEIGHT = 900;
export const MIN_WINDOW_WIDTH = 900;
export const MIN_WINDOW_HEIGHT = 560;

export interface WindowBoundsRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface BrowserWindowDisplayLike {
  readonly workArea: WindowBoundsRect;
}

const MIN_VISIBLE_OVERLAP_PX = 64;
const BOUNDS_SAVE_DEBOUNCE_MS = 250;

function overlapMetrics(a: WindowBoundsRect, b: WindowBoundsRect): { readonly width: number; readonly height: number; readonly area: number } {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const width = Math.max(0, right - left);
  const height = Math.max(0, bottom - top);
  return { width, height, area: width * height };
}

function pointInsideRect(x: number, y: number, rect: WindowBoundsRect): boolean {
  return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

/**
 * 저장해 둔 플릿 브라우저 창의 자리와 크기를 현재 연결된 모니터 작업 영역에 맞춰 복원한다.
 * - 저장된 자리가 보이는 모니터와 겹치면 그 모니터 작업 영역 안으로만 안전하게 맞춘다.
 * - 저장된 모니터가 사라져 어떤 모니터와도 겹치지 않으면 주 모니터 작업 영역 가운데에 맞춘다.
 */
export function fitBrowserWindowBounds(
  saved: SavedBrowserWindowBounds,
  displays: readonly BrowserWindowDisplayLike[],
  primaryDisplay: BrowserWindowDisplayLike,
): SavedBrowserWindowBounds {
  const savedRect: WindowBoundsRect = {
    x: Math.round(saved.x),
    y: Math.round(saved.y),
    width: Math.max(1, Math.round(saved.width)),
    height: Math.max(1, Math.round(saved.height)),
  };
  const centerX = savedRect.x + savedRect.width / 2;
  const centerY = savedRect.y + savedRect.height / 2;

  let matchedWorkArea: WindowBoundsRect | null = null;
  let bestArea = 0;
  for (const display of displays) {
    const area = display.workArea;
    if (area.width <= 0 || area.height <= 0) continue;
    const overlap = overlapMetrics(savedRect, area);
    const hasMeaningfulOverlap =
      (overlap.width >= Math.min(MIN_VISIBLE_OVERLAP_PX, savedRect.width)
        && overlap.height >= Math.min(MIN_VISIBLE_OVERLAP_PX, savedRect.height))
      || pointInsideRect(centerX, centerY, area);
    if (hasMeaningfulOverlap && overlap.area > bestArea) {
      bestArea = overlap.area;
      matchedWorkArea = area;
    }
  }

  const workArea = matchedWorkArea ?? primaryDisplay.workArea;
  const minW = Math.min(MIN_WINDOW_WIDTH, Math.max(1, Math.round(workArea.width)));
  const minH = Math.min(MIN_WINDOW_HEIGHT, Math.max(1, Math.round(workArea.height)));
  const maxW = Math.max(1, Math.round(workArea.width));
  const maxH = Math.max(1, Math.round(workArea.height));
  const width = Math.min(maxW, Math.max(minW, savedRect.width));
  const height = Math.min(maxH, Math.max(minH, savedRect.height));

  const x = matchedWorkArea
    ? Math.min(workArea.x + maxW - width, Math.max(workArea.x, savedRect.x))
    : workArea.x + Math.round((maxW - width) / 2);
  const y = matchedWorkArea
    ? Math.min(workArea.y + maxH - height, Math.max(workArea.y, savedRect.y))
    : workArea.y + Math.round((maxH - height) / 2);

  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
    ...(saved.maximized ? { maximized: true } : {}),
  };
}

export interface TrackableBrowserWindowLike {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  isMaximized(): boolean;
  isFullScreen(): boolean;
  getNormalBounds(): WindowBoundsRect;
  on(event: "move" | "resize" | "maximize" | "unmaximize" | "close", listener: () => void): unknown;
  once(event: "closed", listener: () => void): unknown;
}

function sameSavedBounds(a: SavedBrowserWindowBounds | null, b: SavedBrowserWindowBounds): boolean {
  if (!a) return false;
  return (
    Math.abs(a.x - b.x) <= 1
    && Math.abs(a.y - b.y) <= 1
    && Math.abs(a.width - b.width) <= 1
    && Math.abs(a.height - b.height) <= 1
    && Boolean(a.maximized) === Boolean(b.maximized)
  );
}

/**
 * 독립 플릿 브라우저 창의 이동·크기 조절·최대화·닫힘을 추적해 자리와 크기를 저장한다.
 * `closed` 뒤에는 창을 절대 건드리지 않고, 모든 콜백에서 `isDestroyed()`를 먼저 확인한다.
 */
export function attachBrowserWindowBoundsPersistence(
  win: TrackableBrowserWindowLike,
  store: BrowserWindowBoundsStore,
  initialBounds: SavedBrowserWindowBounds | null,
  options?: {
    readonly setTimeout?: typeof globalThis.setTimeout;
    readonly clearTimeout?: typeof globalThis.clearTimeout;
    readonly debounceMs?: number;
  },
): { readonly flush: () => void; readonly dispose: () => void } {
  const schedule = options?.setTimeout ?? globalThis.setTimeout;
  const cancel = options?.clearTimeout ?? globalThis.clearTimeout;
  const debounceMs = options?.debounceMs ?? BOUNDS_SAVE_DEBOUNCE_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  let lastSaved: SavedBrowserWindowBounds | null = initialBounds ?? (
    !win.isDestroyed()
      ? (() => {
        const b = win.getNormalBounds();
        return { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) };
      })()
      : null
  );

  const clearTimer = (): void => {
    if (timer !== null) {
      cancel(timer);
      timer = null;
    }
  };

  const captureAndSave = (): void => {
    clearTimer();
    if (disposed || win.isDestroyed()) return;
    if (win.isMinimized() || win.isFullScreen()) return;
    const normal = win.getNormalBounds();
    if (!Number.isFinite(normal.x) || !Number.isFinite(normal.y) || normal.width <= 0 || normal.height <= 0) return;
    const maximized = win.isMaximized();
    const next: SavedBrowserWindowBounds = {
      x: Math.round(normal.x),
      y: Math.round(normal.y),
      width: Math.round(normal.width),
      height: Math.round(normal.height),
      ...(maximized ? { maximized: true } : {}),
    };
    if (sameSavedBounds(lastSaved, next)) return;
    lastSaved = next;
    store.save(next);
  };

  const scheduleSave = (): void => {
    if (disposed || win.isDestroyed()) return;
    clearTimer();
    timer = schedule(() => {
      timer = null;
      captureAndSave();
    }, debounceMs);
  };

  win.on("move", scheduleSave);
  win.on("resize", scheduleSave);
  win.on("maximize", captureAndSave);
  win.on("unmaximize", captureAndSave);
  win.on("close", captureAndSave);
  win.once("closed", () => {
    disposed = true;
    clearTimer();
  });

  return {
    flush: captureAndSave,
    dispose: () => {
      disposed = true;
      clearTimer();
    },
  };
}
