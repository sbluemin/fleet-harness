import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

import { getOptionalScreenStorage } from "../../../../core/client/src/runtime/screen-runtime.js";

const DRAWER_WIDTH_STORAGE_KEY = "fleet.theWorld.drawerWidth.v1";
const DRAWER_MIN_WIDTH = 360;
const DRAWER_MAX_WIDTH = 1040;

function getDrawerStageWidth(el: HTMLElement | null): number {
  const stage = el?.closest<HTMLElement>(".the-world-root") ?? null;
  if (stage && stage.clientWidth > 0) return stage.clientWidth;
  if (typeof window === "undefined") return 1440;
  return window.innerWidth || 1440;
}

function clampDrawerWidth(width: number, stageWidth = getDrawerStageWidth(null)): number {
  const maxAllowed = Math.min(DRAWER_MAX_WIDTH, Math.max(DRAWER_MIN_WIDTH, Math.floor(stageWidth * 0.85)));
  return Math.round(Math.max(DRAWER_MIN_WIDTH, Math.min(maxAllowed, width)));
}

function loadDrawerWidth(): number | null {
  try {
    const raw = getOptionalScreenStorage()?.device.get(DRAWER_WIDTH_STORAGE_KEY) ?? null;
    if (!raw) return null;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < DRAWER_MIN_WIDTH) return null;
    return Math.round(Math.max(DRAWER_MIN_WIDTH, Math.min(DRAWER_MAX_WIDTH, parsed)));
  } catch {
    return null;
  }
}

function persistDrawerWidth(width: number | null): void {
  try {
    getOptionalScreenStorage()?.device.set(DRAWER_WIDTH_STORAGE_KEY, width === null ? "" : String(width));
  } catch {
    // 저장소 미지원 환경에서는 현재 세션 폭만 유지한다.
  }
}

export interface WorldDrawerResizeHandle {
  readonly isResizing: boolean;
  readonly resizeWidth: number | null;
  readonly effectiveWidth: number | null;
  readonly hasCustomWidth: boolean;
  readonly drawerStyle: CSSProperties | undefined;
  readonly currentWidth: number;
  readonly minWidth: number;
  readonly maxWidth: number;
  readonly startResize: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly handleResizeKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  readonly resetWidth: () => void;
}

/**
 * 더 월드 우측 인월드 플로팅 드로어(사령관 수첩 · 원탁 회의 드로어) 공통 폭 리사이즈 훅.
 * 동일한 영속 키(`fleet.theWorld.drawerWidth.v1`)와 포인터/키보드 클램프 규칙을 공유한다.
 */
export function useWorldDrawerResize(
  drawerRef: RefObject<HTMLElement | null>,
): WorldDrawerResizeHandle {
  const [customWidth, setCustomWidth] = useState<number | null>(loadDrawerWidth);
  const [resizeWidth, setResizeWidth] = useState<number | null>(null);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => {
    resizeCleanupRef.current?.();
    resizeCleanupRef.current = null;
  }, []);

  const resetWidth = useCallback(() => {
    resizeCleanupRef.current?.();
    resizeCleanupRef.current = null;
    setResizeWidth(null);
    setCustomWidth(null);
    persistDrawerWidth(null);
  }, []);

  const startResize = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    resizeCleanupRef.current?.();

    const target = event.currentTarget;
    const pointerId = event.pointerId;
    try {
      target.setPointerCapture(pointerId);
    } catch {
      // 합성 이벤트 환경에서는 window 리스너 폴백으로 처리한다.
    }

    const startWidth = Math.round(drawerRef.current?.getBoundingClientRect().width || customWidth || 480);
    const startX = event.clientX;
    let latestWidth = startWidth;
    let moved = false;
    setResizeWidth(startWidth);

    const onPointerMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      if (!moved && Math.abs(dx) < 2) return;
      moved = true;
      latestWidth = clampDrawerWidth(startWidth - dx, getDrawerStageWidth(drawerRef.current));
      setResizeWidth(latestWidth);
    };

    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      resizeCleanupRef.current = null;
      try {
        if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
      } catch {
        // noop
      }
      setResizeWidth(null);
      if (commit && moved) {
        setCustomWidth(latestWidth);
        persistDrawerWidth(latestWidth);
      }
    };

    const onPointerUp = () => finish(true);
    const onPointerCancel = () => finish(false);

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    resizeCleanupRef.current = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
    };
  }, [customWidth, drawerRef]);

  const handleResizeKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Home" || event.key === "0") {
      event.preventDefault();
      event.stopPropagation();
      resetWidth();
      return;
    }
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.shiftKey ? 64 : 32;
    const delta = event.key === "ArrowLeft" ? step : -step;
    const baseWidth = Math.round(drawerRef.current?.getBoundingClientRect().width || customWidth || 480);
    const nextWidth = clampDrawerWidth(baseWidth + delta, getDrawerStageWidth(drawerRef.current));
    setCustomWidth(nextWidth);
    persistDrawerWidth(nextWidth);
  }, [customWidth, drawerRef, resetWidth]);

  const effectiveWidth = resizeWidth ?? customWidth;
  const drawerStyle = useMemo<CSSProperties | undefined>(() => (
    effectiveWidth !== null
      ? ({ "--world-drawer-width": `${effectiveWidth}px` } as CSSProperties)
      : undefined
  ), [effectiveWidth]);

  return {
    isResizing: resizeWidth !== null,
    resizeWidth,
    effectiveWidth,
    hasCustomWidth: effectiveWidth !== null,
    drawerStyle,
    currentWidth: effectiveWidth ?? 480,
    minWidth: DRAWER_MIN_WIDTH,
    maxWidth: DRAWER_MAX_WIDTH,
    startResize,
    handleResizeKeyDown,
    resetWidth,
  };
}
