import {
  useCallback,
  useEffect,
  useLayoutEffect,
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
/** 드로어 오른쪽 경계와 화면 오른쪽 끝 사이 여백(CSS `--world-drawer-gap`과 같은 값). */
const DRAWER_EDGE_GAP_PX = 12;
/** 상단 HUD 아래 배치에서 좌우 나란히 배치로 복귀할 때 필요한 여유 폭(진동 방지). */
const DRAWER_HUD_CLEAR_HYSTERESIS_PX = 16;
/** 열린 드로어가 루트에 싣는 오른쪽 경계(px, 루트 좌측 기준) — 토스트·우측 상단 HUD·대화 카메라 프레이밍이 읽는다. */
export const WORLD_DRAWER_EDGE_VAR = "--world-drawer-edge";
/** 우측 상단 HUD와 가로로 겹칠 때 드로어 상단을 HUD 아래로 내리는 루트 변수(px). */
const WORLD_DRAWER_TOP_VAR = "--world-drawer-top";
const WORLD_DRAWER_CLEARS_HUD_ATTR = "data-drawer-clears-hud";

function getDrawerStage(el: HTMLElement | null): HTMLElement | null {
  return el?.closest<HTMLElement>(".the-world-root") ?? null;
}

function getDrawerStageWidth(el: HTMLElement | null): number {
  const stage = getDrawerStage(el);
  if (stage && stage.clientWidth > 0) return stage.clientWidth;
  if (typeof window === "undefined") return 1440;
  return window.innerWidth || 1440;
}

/** 슬라이드-인 transform 영향 없이 루트 좌측 기준 드로어 레이아웃 좌표(left)를 구한다. */
function measureDrawerLeft(el: HTMLElement, stage: HTMLElement): number {
  let left = 0;
  let node: HTMLElement | null = el;
  while (node && node !== stage) {
    left += node.offsetLeft;
    node = node.offsetParent instanceof HTMLElement ? node.offsetParent : null;
  }
  if (node === stage) return left;
  return el.getBoundingClientRect().left - stage.getBoundingClientRect().left;
}

/**
 * 좌측 드로어가 오른쪽으로 넓어질 수 있는 최대 폭: 루트 폭에서 드로어 시작선·우측 여백·윈도우 캡션(trailing) 컷아웃을 뺀다.
 * CSS `--world-drawer-max-width`와 같은 규칙을 포인터/키보드 클램프에도 적용해 저장 폭이 뷰포트 밖으로 넘치지 않게 한다.
 */
function getDrawerAvailableWidth(el: HTMLElement | null): number | null {
  const stage = getDrawerStage(el);
  if (!el || !stage || stage.clientWidth <= 0) return null;
  let trailing = 0;
  try {
    trailing = Number.parseFloat(window.getComputedStyle(stage).getPropertyValue("--titlebar-trailing-width")) || 0;
  } catch {
    trailing = 0;
  }
  return stage.clientWidth - measureDrawerLeft(el, stage) - DRAWER_EDGE_GAP_PX - Math.max(0, trailing);
}

function clampDrawerWidth(width: number, el: HTMLElement | null = null): number {
  const stageWidth = getDrawerStageWidth(el);
  const available = getDrawerAvailableWidth(el);
  const stageCap = Math.floor(stageWidth * 0.85);
  const viewportCap = available === null ? stageCap : Math.min(stageCap, Math.floor(available));
  const maxAllowed = Math.min(DRAWER_MAX_WIDTH, Math.max(DRAWER_MIN_WIDTH, viewportCap));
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
 * 더 월드 좌측(사이드바 오른쪽) 인월드 플로팅 드로어(사령관 수첩 · 승인 · 원탁 회의 드로어) 공통 폭 리사이즈 훅.
 * 동일한 영속 키(`fleet.theWorld.drawerWidth.v1`)와 포인터/키보드 클램프 규칙을 공유한다.
 * 핸들은 드로어 오른쪽(월드 쪽) 경계에 있으므로 오른쪽으로 끌거나 `ArrowRight`를 누르면 넓어진다.
 * 열린 동안 드로어 오른쪽 경계를 루트의 `--world-drawer-edge`로 실어 토스트·우측 상단 HUD·대화 카메라가 같은 값을 쓰게 한다.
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
      latestWidth = clampDrawerWidth(startWidth + dx, drawerRef.current);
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
    const delta = event.key === "ArrowRight" ? step : -step;
    const baseWidth = Math.round(drawerRef.current?.getBoundingClientRect().width || customWidth || 480);
    const nextWidth = clampDrawerWidth(baseWidth + delta, drawerRef.current);
    setCustomWidth(nextWidth);
    persistDrawerWidth(nextWidth);
  }, [customWidth, drawerRef, resetWidth]);

  const effectiveWidth = resizeWidth ?? customWidth;

  // 드로어 오른쪽 경계(`--world-drawer-edge`)와 상단 HUD 회피 오프셋(`--world-drawer-top`)을 루트에 실측해 싣는다.
  useLayoutEffect(() => {
    const drawer = drawerRef.current;
    const stage = getDrawerStage(drawer);
    if (!drawer || !stage) return;
    let writtenEdge: string | null = null;
    let writtenTop: string | null = null;
    let wroteClearsHud = false;
    let clearsHud = false;
    let requiredSideBySideWidth = 0;
    let observedHudCluster: HTMLElement | null = null;

    const readTrailingInset = (): number => {
      try {
        return Math.max(
          0,
          Number.parseFloat(window.getComputedStyle(stage).getPropertyValue("--titlebar-trailing-width")) || 0,
        );
      } catch {
        return 0;
      }
    };

    const setClearsHud = (next: boolean) => {
      if (next) {
        if (stage.getAttribute(WORLD_DRAWER_CLEARS_HUD_ATTR) !== "true") {
          stage.setAttribute(WORLD_DRAWER_CLEARS_HUD_ATTR, "true");
        }
        wroteClearsHud = true;
      } else {
        if (wroteClearsHud && stage.getAttribute(WORLD_DRAWER_CLEARS_HUD_ATTR) === "true") {
          stage.removeAttribute(WORLD_DRAWER_CLEARS_HUD_ATTR);
        }
        wroteClearsHud = false;
        if (writtenTop !== null && stage.style.getPropertyValue(WORLD_DRAWER_TOP_VAR) === writtenTop) {
          stage.style.removeProperty(WORLD_DRAWER_TOP_VAR);
        }
        writtenTop = null;
      }
      clearsHud = next;
    };

    const measureHudCollision = (
      hudCluster: HTMLElement,
      stageRect: DOMRect,
      drawerEdge: number,
      availableRight: number,
    ): { collides: boolean; maxBarWidth: number } => {
      const clusterRect = hudCluster.getBoundingClientRect();
      if (clusterRect.height <= 0 || clusterRect.width <= 0) {
        return { collides: false, maxBarWidth: 0 };
      }
      const bars = hudCluster.querySelectorAll<HTMLElement>(".the-world-bar");
      let maxBarWidth = 0;
      let minBarLeft = Number.POSITIVE_INFINITY;
      let overflowsBar = false;
      for (const bar of bars) {
        const rect = bar.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const borderX = Math.max(0, bar.offsetWidth - bar.clientWidth);
        const barOverflows = bar.scrollWidth > bar.clientWidth + 1;
        const padRight = barOverflows ? (Number.parseFloat(window.getComputedStyle(bar).paddingRight) || 0) : 0;
        const contentWidth = bar.scrollWidth + borderX + padRight;
        if (barOverflows) overflowsBar = true;
        maxBarWidth = Math.max(maxBarWidth, Math.ceil(Math.max(bar.offsetWidth, rect.width, contentWidth)));
        minBarLeft = Math.min(minBarLeft, rect.left - stageRect.left);
      }
      if (maxBarWidth <= 0) {
        return { collides: false, maxBarWidth: 0 };
      }
      const collides = overflowsBar || availableRight < maxBarWidth || minBarLeft < drawerEdge + DRAWER_EDGE_GAP_PX - 1;
      return { collides, maxBarWidth };
    };

    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => publish());
    const hudMutationObserver = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => publish());

    const syncHudObservers = (hudCluster: HTMLElement | null) => {
      if (hudCluster === observedHudCluster) return;
      if (observedHudCluster) {
        resizeObserver?.unobserve(observedHudCluster);
        hudMutationObserver?.disconnect();
      }
      observedHudCluster = hudCluster;
      if (hudCluster) {
        resizeObserver?.observe(hudCluster);
        hudMutationObserver?.observe(hudCluster, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["class", "style"],
        });
      }
    };

    const syncHudClearance = (drawerEdge: number) => {
      if (stage.clientWidth <= 0) return;
      const hudTop = stage.querySelector<HTMLElement>(".the-world-hud-top");
      const hudCluster = hudTop?.querySelector<HTMLElement>(".the-world-hud-cluster") ?? null;
      syncHudObservers(hudCluster);
      if (!hudTop || !hudCluster) {
        if (clearsHud) setClearsHud(false);
        return;
      }
      const hudTopStyle = window.getComputedStyle(hudTop);
      if (
        hudTopStyle.display === "none"
        || hudTopStyle.visibility === "hidden"
        || Number.parseFloat(hudTopStyle.opacity) === 0
      ) {
        if (clearsHud) setClearsHud(false);
        return;
      }

      const stageRect = stage.getBoundingClientRect();
      const availableRight = stage.clientWidth - drawerEdge - readTrailingInset() - DRAWER_EDGE_GAP_PX * 2;

      if (clearsHud) {
        if (availableRight >= requiredSideBySideWidth + DRAWER_HUD_CLEAR_HYSTERESIS_PX) {
          setClearsHud(false);
          const recheck = measureHudCollision(hudCluster, stageRect, drawerEdge, availableRight);
          if (recheck.collides) {
            requiredSideBySideWidth = Math.max(requiredSideBySideWidth, recheck.maxBarWidth);
            setClearsHud(true);
          }
        }
      } else {
        const check = measureHudCollision(hudCluster, stageRect, drawerEdge, availableRight);
        if (check.collides) {
          requiredSideBySideWidth = check.maxBarWidth;
          setClearsHud(true);
        }
      }

      if (clearsHud) {
        const clusterBottom = Math.ceil(hudCluster.getBoundingClientRect().bottom - stageRect.top);
        const nextTop = `${Math.max(DRAWER_EDGE_GAP_PX, clusterBottom + DRAWER_EDGE_GAP_PX)}px`;
        if (nextTop !== writtenTop) {
          writtenTop = nextTop;
          stage.style.setProperty(WORLD_DRAWER_TOP_VAR, nextTop);
        }
      }
    };

    const publish = () => {
      const measuredWidth = Math.max(drawer.offsetWidth, drawer.getBoundingClientRect().width);
      const edge = Math.max(0, Math.ceil(measureDrawerLeft(drawer, stage) + measuredWidth));
      const nextEdge = `${edge}px`;
      if (nextEdge !== writtenEdge) {
        writtenEdge = nextEdge;
        stage.style.setProperty(WORLD_DRAWER_EDGE_VAR, nextEdge);
      }
      syncHudClearance(edge);
    };

    publish();
    resizeObserver?.observe(drawer);
    resizeObserver?.observe(stage);
    const mutationObserver = typeof MutationObserver === "undefined" ? null : new MutationObserver(publish);
    const host = stage.closest<HTMLElement>(".the-world-stage-host");
    if (host) mutationObserver?.observe(host, { attributes: true, attributeFilter: ["style"] });
    if (typeof document !== "undefined") {
      mutationObserver?.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    }
    window.addEventListener("resize", publish);
    return () => {
      resizeObserver?.disconnect();
      hudMutationObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener("resize", publish);
      if (writtenEdge !== null && stage.style.getPropertyValue(WORLD_DRAWER_EDGE_VAR) === writtenEdge) {
        stage.style.removeProperty(WORLD_DRAWER_EDGE_VAR);
      }
      if (writtenTop !== null && stage.style.getPropertyValue(WORLD_DRAWER_TOP_VAR) === writtenTop) {
        stage.style.removeProperty(WORLD_DRAWER_TOP_VAR);
      }
      if (wroteClearsHud && stage.getAttribute(WORLD_DRAWER_CLEARS_HUD_ATTR) === "true") {
        stage.removeAttribute(WORLD_DRAWER_CLEARS_HUD_ATTR);
      }
    };
  }, [drawerRef]);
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
